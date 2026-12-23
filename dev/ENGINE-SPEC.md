# Sandbox Engine v2 — Implementation Contract

You are implementing a PURE JavaScript module `js/sandbox-engine.js` for an
educational asyncio animation sandbox. It exports two functions:

- `parse(source: string) -> ast`            (throws Error with `.sandbox = true` and a `Line N: ...` message on bad input)
- `simulate(ast) -> actions[]`             (pure; NO DOM access; returns a flat array of visual actions)

The module MUST load in BOTH Node (CommonJS `module.exports`) and the browser
(attaches `window.SandboxEngine = { parse, simulate }`). Use a footer like:

```js
const api = { parse, simulate };
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof window !== "undefined") window.SandboxEngine = api;
```

No other globals, no DOM, no timers, no randomness. Deterministic output.

A reference implementation of the CURRENT (v1) parser+simulator is at
`dev/sandbox-reference.js` (functions `parse` and `simulate` inside the
DOMContentLoaded closure). READ IT to match the existing action format and the
semantics of the features that must keep working (regression list below).

## Visual action format (keep EXACTLY compatible with v1)

Each action is a plain object. The renderer (owned by another worker) understands:

- `{ t:"hl", line }`                       highlight source line number (1-based)
- `{ t:"out", text }`                      append a line to the Output panel
- `{ t:"clock", v }`                       set virtual clock to v seconds (number)
- `{ t:"card-add", col, id, title, body, status, spinner }`
    col: "loop" | "io"; id: unique string; title/body: strings;
    status: "ready"|"running"|"suspended"|"complete"|"IO"; spinner: bool
- `{ t:"card-status", id, status, despin }`  change card status; despin removes spinner
- `{ t:"card-remove", id }`                  remove card
- `{ t:"card-body", id, body }`              NEW: replace a card's body text (for semaphore permit counts, retry attempt numbers, event flag, etc.)
- `{ t:"end" }`                              final action; clears highlight

Rules:
- Every simulation starts with `card-add` for main: `{col:"loop", id:"sb-main", title:"main()", body:"async def main()", status:"running"}` then `{t:"clock", v:0}`.
- End with exactly one `{t:"end"}`.
- Card ids must be unique and stable; use a counter for I/O cards.
- Emit `hl` for the source line of each statement as it executes (main and any
  defined-coroutine body lines map to their original source line numbers).
- The clock only advances via `clock` actions; never emit negative time.

## Language v2 (indentation-aware)

The parser must handle indentation (4 spaces or a tab = one level). Top-level
`async def main():` body is the program. Imports (`import asyncio`, `import time`,
`from concurrent.futures import ...`), bare `async def main():` header lines and
`asyncio.run(main())` are accepted and ignored as in v1.

### Resources (assignment RHS)
- `sem = asyncio.Semaphore(N)`   N integer >=1 (max 12)
- `lock = asyncio.Lock()`
- `ev = asyncio.Event()`
- `cond = asyncio.Condition()`
These create resource objects tracked by name. A resource card is added to the
"loop" column when created: id `sb-res-<name>`, title e.g. `Semaphore(2)`,
body showing state (see semantics), status "ready".

### Coroutine definitions
- `async def NAME(PARAMS):` followed by an indented body. PARAMS are simple
  identifiers (may be empty). The body is a list of statements (same grammar as
  main). A def may contain `return EXPR`. Definitions are stored, not executed
  until awaited or scheduled as a task.

### Statements (main or def body)
- `print(EXPR)`
- `NAME = RHS`  (RHS = awaitable | resource constructor | create_task | literal/expr)
- `await AWAITABLE`  (bare, no assignment)
- `return EXPR`  (only inside a def; sets the coroutine result)
- `time.sleep(N)`  (BLOCKING — freezes the whole loop, advances clock, no other progress)
- `ev.set()`  (Event.set — sets flag, wakes all waiters)
- `await ev.wait()`  (blocks until flag set; if already set, returns immediately)
- `cond.notify()`  (wake one condition waiter)
- `await cond.wait()`  (release the condition's lock, wait for notify, re-acquire)
- `async with RES:` followed by an indented block. RES is a Semaphore, Lock, or
  Condition. Acquire before block, release after (even if block awaits). For a
  Condition, `async with cond:` acquires its underlying lock.

### Awaitables
- `fetch_data(N)`                      v1 generic I/O, N seconds, result `Result of N`
- `asyncio.sleep(N)`                   timer, result None
- `asyncio.to_thread(fetch_data, N)`   thread-pool I/O (v1 semantics)
- `asyncio.gather(t1, t2, ...)`        wait for all named tasks; result = list of results in arg order
- `NAME`                               a task variable (wait for it) or a plain value (immediate)
- `NAME(args)`                         call a defined coroutine; awaiting runs it inline (same coroutine), returns its `return` value (or None)
- `ev.wait()` / `cond.wait()`          as above
- `http_get(URL, key=val, ...)`        NETWORK REQUEST — see below

### create_task
- `asyncio.create_task(fetch_data(N))`
- `asyncio.create_task(http_get(...))`
- `asyncio.create_task(NAME(args))`    schedule a defined coroutine as a task
Task card: id `sb-task-<name>`, title = task variable name, body = a short call
description (e.g. `http_get("a")` or `worker("a")`), status "ready". Tasks start
when the loop next gets control (main yields or ends), as in v1.

### http_get — network request model
`http_get(URL, latency=L, timeout=T, retries=N, backoff=B, fail_times=F)`
- URL: string literal (required). Others are optional keyword args (numbers).
- Defaults: latency=1, timeout=None (no timeout), retries=0, backoff=0.5, fail_times=0.
- Deterministic failure: the first `F` attempts FAIL (simulated connection error);
  attempt F+1 onwards succeeds. (No randomness.)
- Each attempt: emit an I/O card in "io" column titled `GET <URL>` with body
  `attempt k · latency Ls`, status "IO", spinner. The attempt takes `latency`
  seconds of virtual time.
- TIMEOUT: if `timeout=T` is set and `latency > T`, the attempt times out at
  `T` seconds (not latency): emit output `TimeoutError: GET <URL> exceeded Ts`,
  mark the I/O card complete (despin) and remove it, count as a failed attempt.
  If `latency <= T`, the attempt completes normally at `latency`.
- FAILURE (fail_times): a failed attempt emits output
  `ConnectionError: GET <URL> (attempt k)` and removes the I/O card.
- RETRY + BACKOFF: after a failed/timed-out attempt, if attempts remain
  (k <= retries+1 total attempts), wait `backoff * 2^(k-1)` seconds (exponential
  backoff) before the next attempt. During the backoff wait emit a card in "loop"
  column titled `backoff` body `retry k · waiting Xs` status "suspended", and a
  clock advance; remove it when the wait ends. The coroutine is suspended during
  backoff (loop is free to run other tasks).
- SUCCESS: emit output `200 OK: GET <URL> (attempt k)`; result string
  `Response(<URL>)`. Remove the I/O card (complete+despin first).
- EXHAUSTED retries: if all attempts fail, emit output
  `Failed: GET <URL> after k attempts` and the result is the string
  `Error(<URL>)` (do NOT throw; the program continues).
- A semaphore/lock acquired around the request (via `async with`) is held for the
  WHOLE request including retries/backoff, and released after.

## Sync primitive semantics

- Semaphore(N): permits=N. `async with sem:` acquires one permit (blocks if 0).
  Card body shows `permits: used/N` (update via card-body on acquire/release).
  Waiters queue FIFO; on release, wake the first waiter. Status "running" while
  permits in use, "ready" when all free.
- Lock(): a Semaphore(1) with ownership; same acquire/release visuals, body
  `locked` / `unlocked`.
- Event(): flag=false. Card body `flag: false` → `flag: true` on set(). Waiters
  block until set(); set() wakes ALL waiters and stays set. Status "ready" when
  unset, "running" when set.
- Condition(): has an underlying lock + waiter queue. `async with cond:` acquires
  the lock. `await cond.wait()` releases the lock, blocks until notify(), then
  re-acquires the lock before continuing. `cond.notify()` wakes one waiter.
  Card body `waiters: K`. (Model the underlying lock as a Lock resource named
  `<cond>._lock` internally; you may show a single condition card.)

## Scheduler model (recommended)

Use generator-based coroutines: compile each coroutine body to a JS generator
that `yield`s blocking descriptors ({block:"io"|"acquire"|"event"|"cond"|"backoff", ...})
and returns results. The scheduler drives runnable coroutines until they block or
finish; when none are runnable, advance the clock to the earliest pending timer
(I/O completion, timeout, backoff) and resume, or wake resource waiters on release.
`time.sleep` is blocking: advance clock immediately, run no other coroutine, then
continue. Preserve v1 ordering: main runs first until it yields; ready tasks run
FIFO; pending tasks finish after main ends.

Guard against infinite loops (cap iterations, e.g. 20000) and cap total actions
(e.g. 6000) — throw a `.sandbox` Error if exceeded.

## REGRESSION — these v1 programs MUST still simulate correctly

1. concurrent: create_task(fetch_data(1)) + create_task(fetch_data(2)), await both,
   print([r1,r2]) → both I/O cards coexist; final clock 2.0; output `['Result of 1', 'Result of 2']`.
2. sequential: await fetch_data(1); await fetch_data(2) → clock 3.0; outputs in order.
3. gather: gather(task1=fetch2, task2=fetch1) → clock 2.0; `['Result of 2', 'Result of 1']`.
4. blocking: create_task(fetch_data(1)); time.sleep(3); await task → clock hits 3.0
   BEFORE the task I/O starts; task finishes at 4.0.
5. thread: await asyncio.to_thread(fetch_data,2) → clock 2.0; `Result of 2`.
6. never-awaited: x = fetch_data(1) (no await) → output `RuntimeWarning: coroutine 'fetch_data' was never awaited`.

## NEW acceptance scenarios (must produce correct clock/output)

A. timeout: `await http_get("slow", latency=5, timeout=2)` → output TimeoutError at
   clock 2.0; result `Error(slow)` (retries=0).
B. retry+backoff: `await http_get("flaky", latency=1, fail_times=2, retries=3, backoff=0.5)`
   → attempt1 fail@1.0, backoff 0.5 → attempt2 fail@2.5, backoff 1.0 → attempt3 success@4.5;
   final clock 4.5; output ends `200 OK: GET flaky (attempt 3)`; result `Response(flaky)`.
C. semaphore concurrency: sem=Semaphore(2); 3 tasks each `async with sem: await http_get(url, latency=2)`
   (define a worker def). Only 2 I/O cards active at once; third waits for a permit;
   total clock 4.0 (2 batches of 2s).
D. lock: two tasks `async with lock: await fetch_data(1)` → serialized, clock 2.0.
E. event: task waits `await ev.wait()`; main does fetch_data(1) then ev.set() → waiter
   resumes after set; correct ordering.
F. simple HTTP server preset semantics: a Semaphore(3) limiting concurrent
   `http_get` requests handled by worker tasks; gather results; demonstrate >3
   requests with only 3 in flight.

## Deliverables

1. `js/sandbox-engine.js` — the pure module.
2. `dev/engine-test.cjs` — a Node test harness (require the module) that asserts the
   regression + new scenarios above by inspecting the actions array (clock values,
   output text, card-add/remove counts, concurrency). It must PRINT a clear PASS/FAIL
   summary and exit non-zero on failure. Run it with `node dev/engine-test.cjs` and
   iterate until ALL pass.
3. Report: the exact final syntax accepted, any deviations from this spec, and the
   test summary output.

Do NOT modify sandbox.js, sandbox.html, index.html, or any renderer/UI file — another
worker owns those. Only create js/sandbox-engine.js and dev/engine-test.cjs (you may
read dev/sandbox-reference.js). Keep the action format EXACTLY as specified so the
renderer integrates without changes beyond the new card-body action.