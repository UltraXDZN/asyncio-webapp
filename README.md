# AsyncIO Animations — Webapp

Interactive web player for the AsyncIO animation examples from
[CoreyMSchafer/AsyncIO-Animations](https://github.com/CoreyMSchafer/AsyncIO-Animations)
(Corey Schafer's Python AsyncIO tutorial series).

The upstream repo is a set of standalone static pages stepped through with the
right-arrow key. This project turns them into a single webapp:

- **App shell** (`index.html`) — sidebar with all 7 examples, hash routing
  (`#/example/1` … `#/example/7`), prev/next navigation.
- **Sandbox mode** (`#/sandbox`, `sandbox.html` + `js/sandbox.js`) — write your
  own tiny asyncio program and watch it animate on a simulated event loop:
  - Supported subset: `await fetch_data(n)`, `asyncio.create_task`,
    `await task`, `asyncio.gather`, `asyncio.to_thread`, `await asyncio.sleep`,
    blocking `time.sleep`, `print` (literals, variables, f-strings, lists),
    and the classic "coroutine was never awaited" bug.
  - **Networking:** `await http_get(url, latency=, timeout=, retries=,
    backoff=, fail_times=)` — simulated requests with **timeout handling**
    (`TimeoutError`), deterministic failures, **retries with exponential
    backoff**, and `Response(url)` / `Error(url)` results.
  - **Sync primitives:** `asyncio.Semaphore(n)` (limit concurrent requests),
    `asyncio.Lock()`, `asyncio.Event()` (`set()` / `await wait()`),
    `asyncio.Condition()` (`notify()` / `await wait()`), used via
    `async with sem:` / `async with lock:` blocks.
  - **Reusable coroutines:** `async def worker(url):` bodies (indented) with
    `return`, scheduled via `asyncio.create_task(worker("a"))`.
  - Presets include a **simple HTTP server** that handles many requests with a
    semaphore capping how many are in flight at once.
  - A discrete-event simulator generates the step timeline (code highlights,
    event-loop cards, background I/O cards, virtual clock), played back with
    the same Step / Play / Restart controls and progress bar.
  - Six presets, inline syntax help, and line-numbered parse errors.
  - Simplification (documented in-app): tasks pending when `main()` ends run
    to completion; real `asyncio.run` cancels them.
- **Playback controls** — Step, auto-play/pause, Restart, progress bar and
  step counter for each animation.
- **Click-to-advance** — clicking anywhere inside an animation advances one
  step (in addition to the original right-arrow key).
- **Progress reporting** — `js/shared.js` posts step progress to the shell
  via `postMessage`; the original animation logic is unchanged.
- **Zero-dependency server** (`server.mjs`) — plain Node.js static server.

## Run

```bash
npm ci               # install Monaco and build tools
npm start            # http://localhost:8090
PORT=3000 npm start  # custom port
```

`npm start` builds Monaco locally. For another static server, run `npm run build:editor` first and serve only `frontend/`. In the sandbox use Ctrl+Space for suggestions and Tab for snippet fields.

For Live Python, install `python -m pip install -r backend/requirements.txt` in the same environment used to run `npm start`. Open **Settings → Server status → Start server** on localhost. This starts the loopback API on port 8000 and stops it when the Node server exits. An already-running API is left alone. Static deployments cannot launch Python.

## Controls

| Input | Action |
| --- | --- |
| `→` / Step button / click on animation | Advance one step |
| `←` / Back button | Go back one step (exact state restore) |
| `Space` / Play button | Auto-play / pause |
| `R` / Restart button | Restart the current animation |
| Sidebar / prev-next arrows | Switch example |
| Sidebar flask icon / `#/sandbox` | Sandbox: edit a program, press **Run**, then step through it |

Playback controls are icon-only (hover for tooltips). Back/forward works in
both the examples and the sandbox: each step's DOM mutations are recorded and
inverted, so stepping back restores the exact previous state and stepping
forward again re-applies it cleanly.

## Example list

1. Synchronous Version (No AsyncIO or Event Loop)
2. Running Await Directly on a Coroutine
3. Schedule Tasks with `asyncio.create_task`
4. Awaiting in Different Orders
5. Blocking the Event Loop
6. Running Threads and Processes
7. Different Ways to Schedule and Run Tasks

## Attribution

All animations, code samples and the Excalifont asset come from Corey
Schafer's upstream repository (see link above). This fork adds the player
shell, playback controls and local server; original example pages are
preserved and still open standalone (e.g. `/example_3.html`).