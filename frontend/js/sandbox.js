// Sandbox mode: write a tiny asyncio program, simulate it on a virtual event
// loop, and play the generated animation with the same visual language as
// the original examples (code highlights, loop cards, background I/O cards).
//
// Simplified model, documented in the UI help:
//  - fetch_data(n) is a coroutine doing n seconds of I/O.
//  - Tasks start when the loop next gets control (main yields or ends).
//  - Pending tasks finish after main() returns (real asyncio.run cancels them).
document.addEventListener("DOMContentLoaded", () => {
  const PRESETS = {
    concurrent: `import asyncio

async def main():
    task1 = asyncio.create_task(fetch_data(1))
    task2 = asyncio.create_task(fetch_data(2))
    result1 = await task1
    result2 = await task2
    print([result1, result2])

asyncio.run(main())`,
    sequential: `import asyncio

async def main():
    result1 = await fetch_data(1)
    print("Fetch 1 fully completed")
    result2 = await fetch_data(2)
    print("Fetch 2 fully completed")
    print([result1, result2])

asyncio.run(main())`,
    gather: `import asyncio

async def main():
    task1 = asyncio.create_task(fetch_data(2))
    task2 = asyncio.create_task(fetch_data(1))
    results = await asyncio.gather(task1, task2)
    print(results)

asyncio.run(main())`,
    blocking: `import asyncio
import time

async def main():
    task1 = asyncio.create_task(fetch_data(1))
    time.sleep(3)
    result1 = await task1
    print(result1)

asyncio.run(main())`,
    thread: `import asyncio

async def main():
    result1 = await asyncio.to_thread(fetch_data, 2)
    print(result1)

asyncio.run(main())`,
    "never-awaited": `import asyncio

async def main():
    result1 = fetch_data(1)
    result2 = fetch_data(2)
    print("Nothing ran — the coroutines were never awaited!")

asyncio.run(main())`,
    "http-timeout": `import asyncio

async def main():
    result = await http_get("slow", latency=5, timeout=2)
    print(result)

asyncio.run(main())`,
    "http-retry": `import asyncio

async def main():
    result = await http_get("flaky", latency=1, fail_times=2, retries=3, backoff=0.5)
    print(result)

asyncio.run(main())`,
    semaphore: `import asyncio

sem = asyncio.Semaphore(2)

async def worker(url):
    async with sem:
        return await http_get(url, latency=2)

async def main():
    t1 = asyncio.create_task(worker("a"))
    t2 = asyncio.create_task(worker("b"))
    t3 = asyncio.create_task(worker("c"))
    results = await asyncio.gather(t1, t2, t3)
    print(results)

asyncio.run(main())`,
    lock: `import asyncio

lock = asyncio.Lock()

async def worker(name):
    async with lock:
        return await fetch_data(1)

async def main():
    t1 = asyncio.create_task(worker("one"))
    t2 = asyncio.create_task(worker("two"))
    results = await asyncio.gather(t1, t2)
    print(results)

asyncio.run(main())`,
    event: `import asyncio

ev = asyncio.Event()

async def waiter():
    await ev.wait()
    return "released"

async def main():
    t = asyncio.create_task(waiter())
    await fetch_data(1)
    ev.set()
    result = await t
    print(result)

asyncio.run(main())`,
    condition: `import asyncio

cond = asyncio.Condition()

async def consumer():
    async with cond:
        await cond.wait()
        return "notified"

async def main():
    t = asyncio.create_task(consumer())
    await fetch_data(1)
    async with cond:
        cond.notify()
    result = await t
    print(result)

asyncio.run(main())`,
    "http-server": `import asyncio

# Simple async HTTP server: at most 3 requests in flight.
server = asyncio.Semaphore(3)

async def handle(request):
    async with server:
        return await http_get(request, latency=1)

async def main():
    t1 = asyncio.create_task(handle("/a"))
    t2 = asyncio.create_task(handle("/b"))
    t3 = asyncio.create_task(handle("/c"))
    t4 = asyncio.create_task(handle("/d"))
    t5 = asyncio.create_task(handle("/e"))
    results = await asyncio.gather(t1, t2, t3, t4, t5)
    print(results)

asyncio.run(main())`,
  };

  const source = document.getElementById("sb-source");
  const editor = document.getElementById("sb-editor");
  const runBtn = document.getElementById("sb-run");
  const editBtn = document.getElementById("sb-edit");
  const presetSel = document.getElementById("sb-preset");
  const errorBox = document.getElementById("sb-error");
  const reference = document.getElementById('sb-reference');
  const guide = document.getElementById('sb-guide');
  const search = reference.querySelector('input');
  function filterGuide() {
    const term = search.value.trim().toLowerCase();
    for (const section of guide.children) section.hidden = !section.textContent.toLowerCase().includes(term);
    reference.querySelector('[role=status]').hidden = !!guide.querySelector('section:not([hidden])');
    guide.scrollTop = 0;
  }
  search.addEventListener('input', filterGuide);
  document.getElementById('sb-info').onclick = () => {
    guide.querySelectorAll('pre code').forEach(colorPython);
    search.value = '';
    filterGuide();
    reference.showModal();
  };
  reference.querySelector('button').onclick = () => reference.close();
  reference.addEventListener('click', event => {
    if (event.target === reference && !reference.matches(':hover')) reference.close();
  });
  const playback = document.getElementById("sb-playback");
  const codeLines = document.getElementById("sb-code-lines");
  const outLines = document.getElementById("sb-out-lines");
  const clockEl = document.getElementById("sb-clock");
  const loopColumn = document.getElementById("loop-column");
  const ioColumn = document.getElementById("io-column");

  let playbackMode = false;
  let ioCounter = 0;


  // ------------------------------------------------------------------
  // Stepper: shared undoable stepper from js/shared.js (same postMessage
  // protocol). Listeners are registered once; the step list is swapped per
  // run via reset(), and Back inverts recorded DOM mutations.
  // ------------------------------------------------------------------
  const stepper = createStepper();
  const localPlay = document.getElementById('sb-local-play');
  let localTimer;
  function pauseLocal() {
    clearInterval(localTimer);
    localTimer = null;
    localPlay.textContent = stepper.finished ? 'Replay' : 'Play';
  }
  function playLocal() {
    if (stepper.finished) return pauseLocal();
    localPlay.textContent = 'Pause';
    localTimer = setInterval(() => {
      stepper.advance();
      if (stepper.finished) pauseLocal();
    }, 210);
  }
  localPlay.onclick = () => {
    if (localTimer) pauseLocal();
    else if (stepper.finished) { exitPlayback(); runBtn.click(); }
    else playLocal();
  };

  function pauseForStep() {
    if (localTimer) pauseLocal();
    if (window.parent !== window) window.parent.postMessage({ source: 'asyncio-stepper', type: 'pause' }, location.origin);
  }

  document.addEventListener("keydown", (e) => {
    if (!playbackMode) return;
    if (e.target.closest("button, select, textarea, input, [role=tab], .monaco-editor, [data-workspace-ui]")) return;
    if (e.isTrusted && ['ArrowRight', 'ArrowLeft'].includes(e.key)) pauseForStep();
    if (e.code === 'Space') {
      e.preventDefault();
      if (window.parent === window) localPlay.click();
      else window.parent.postMessage({ source: 'asyncio-stepper', type: 'toggle' }, location.origin);
    }
    if (e.key === "ArrowRight") stepper.advance();
    else if (e.key === "ArrowLeft") stepper.back();
  });

  document.addEventListener("click", (e) => {
    if (!playbackMode || e.button !== 0) return;
    if (e.target.closest("button, select, textarea, a, summary, details, input")) return;
    pauseForStep();
    stepper.advance();
  });

  // ------------------------------------------------------------------
  // Parser
  // ------------------------------------------------------------------
  const NUM = "(\\d+(?:\\.\\d+)?)";
  const ID = "([A-Za-z_]\\w*)";

  function perr(line, msg) {
    const e = new Error((line ? "Line " + line + ": " : "") + msg);
    e.sandbox = true;
    return e;
  }

  function parseExpr(s, line, defined) {
    s = s.trim();
    let m;
    if ((m = s.match(/^\[(.*)\]$/))) {
      const inner = m[1].trim();
      if (!inner) return { kind: "list", items: [] };
      return { kind: "list", items: inner.split(",").map((p) => parseExpr(p, line, defined)) };
    }
    if ((m = s.match(/^f"(.*)"$/))) {
      const parts = m[1].split(/(\{[A-Za-z_]\w*\})/g).map((p) => {
        const v = p.match(/^\{([A-Za-z_]\w*)\}$/);
        if (v) {
          if (!defined.has(v[1])) throw perr(line, `unknown variable '${v[1]}' in f-string`);
          return { name: v[1] };
        }
        return p;
      });
      return { kind: "fstr", parts };
    }
    if ((m = s.match(/^"([^"]*)"$/)) || (m = s.match(/^'([^']*)'$/))) {
      return { kind: "lit", value: m[1] };
    }
    if (/^-?\d+(\.\d+)?$/.test(s)) return { kind: "num", value: Number(s) };
    if (/^[A-Za-z_]\w*$/.test(s)) {
      if (!defined.has(s)) throw perr(line, `unknown variable '${s}'`);
      return { kind: "var", name: s };
    }
    throw perr(line, `cannot parse expression '${s}'`);
  }

  function parse(source) {
    const lines = source.split("\n");
    const stmts = [];
    const defined = new Map(); // name -> 'task' | 'value'
    let taskCount = 0;

    const dur = (s, line) => {
      const n = Number(s);
      if (!(n >= 0 && n <= 60)) throw perr(line, "duration must be between 0 and 60 seconds");
      return n;
    };
    const needTask = (name, line) => {
      if (defined.get(name) !== "task") throw perr(line, `'${name}' is not a task`);
    };
    const countTask = (line) => {
      if (++taskCount > 12) throw perr(line, "too many tasks (max 12)");
    };

    lines.forEach((raw, i) => {
      const line = i + 1;
      const s = raw.trim();
      if (!s || s.startsWith("#")) return;
      if (
        /^(import\s+(asyncio|time)|from\s+concurrent\.futures\s+import\s+.+|async\s+def\s+main\s*\(\s*\)\s*:|asyncio\.run\s*\(\s*main\s*\(\s*\)\s*\))$/.test(s)
      )
        return;

      let m;
      // print(...)
      if ((m = s.match(/^print\s*\((.*)\)$/))) {
        stmts.push({ line, kind: "print", expr: parseExpr(m[1], line, defined) });
        return;
      }
      // assignment
      if ((m = s.match(new RegExp("^" + ID + "\\s*=\\s*(.+)$")))) {
        const name = m[1];
        const rhs = m[2].trim();
        let r;
        if ((r = rhs.match(new RegExp("^await\\s+fetch_data\\s*\\(\\s*" + NUM + "\\s*\\)$")))) {
          stmts.push({ line, kind: "await_fetch", arg: dur(r[1], line), assignTo: name });
          defined.set(name, "value");
        } else if ((r = rhs.match(new RegExp("^fetch_data\\s*\\(\\s*" + NUM + "\\s*\\)$")))) {
          stmts.push({ line, kind: "unawaited", arg: dur(r[1], line) });
          defined.set(name, "value");
        } else if ((r = rhs.match(new RegExp("^asyncio\\.create_task\\s*\\(\\s*fetch_data\\s*\\(\\s*" + NUM + "\\s*\\)\\s*\\)$")))) {
          if (defined.get(name) === "task") throw perr(line, `task name '${name}' already used — pick a new name`);
          countTask(line);
          stmts.push({ line, kind: "create_task", arg: dur(r[1], line), name });
          defined.set(name, "task");
        } else if ((r = rhs.match(new RegExp("^await\\s+" + ID + "$")))) {
          if (!defined.has(r[1])) throw perr(line, `unknown variable '${r[1]}'`);
          stmts.push({ line, kind: "await_var", target: r[1], assignTo: name });
          defined.set(name, "value");
        } else if ((r = rhs.match(/^await\s+asyncio\.gather\s*\(([^)]*)\)$/))) {
          const names = r[1].split(",").map((x) => x.trim()).filter(Boolean);
          if (!names.length) throw perr(line, "gather() needs at least one task");
          names.forEach((n) => {
            if (!/^[A-Za-z_]\w*$/.test(n)) throw perr(line, `invalid task name '${n}'`);
            needTask(n, line);
          });
          stmts.push({ line, kind: "gather", names, assignTo: name });
          defined.set(name, "value");
        } else if ((r = rhs.match(new RegExp("^await\\s+asyncio\\.to_thread\\s*\\(\\s*fetch_data\\s*,\\s*" + NUM + "\\s*\\)$")))) {
          countTask(line);
          stmts.push({ line, kind: "to_thread", arg: dur(r[1], line), assignTo: name });
          defined.set(name, "value");
        } else if ((r = rhs.match(new RegExp("^await\\s+asyncio\\.sleep\\s*\\(\\s*" + NUM + "\\s*\\)$")))) {
          stmts.push({ line, kind: "async_sleep", arg: dur(r[1], line), assignTo: name });
          defined.set(name, "value");
        } else {
          const expr = parseExpr(rhs, line, defined);
          stmts.push({ line, kind: "assign", expr, name });
          defined.set(name, "value");
        }
        return;
      }
      // bare statements
      if ((m = s.match(new RegExp("^time\\.sleep\\s*\\(\\s*" + NUM + "\\s*\\)$")))) {
        stmts.push({ line, kind: "block", arg: dur(m[1], line) });
      } else if ((m = s.match(new RegExp("^await\\s+asyncio\\.sleep\\s*\\(\\s*" + NUM + "\\s*\\)$")))) {
        stmts.push({ line, kind: "async_sleep", arg: dur(m[1], line) });
      } else if ((m = s.match(new RegExp("^await\\s+fetch_data\\s*\\(\\s*" + NUM + "\\s*\\)$")))) {
        stmts.push({ line, kind: "await_fetch", arg: dur(m[1], line) });
      } else if ((m = s.match(new RegExp("^fetch_data\\s*\\(\\s*" + NUM + "\\s*\\)$")))) {
        stmts.push({ line, kind: "unawaited", arg: dur(m[1], line) });
      } else if ((m = s.match(new RegExp("^await\\s+" + ID + "$")))) {
        if (!defined.has(m[1])) throw perr(line, `unknown variable '${m[1]}'`);
        stmts.push({ line, kind: "await_var", target: m[1] });
      } else {
        throw perr(line, `unsupported statement: '${s}' — open "Supported syntax" below`);
      }
    });

    if (!stmts.length) throw perr(0, "nothing to run — add at least one statement");
    if (stmts.length > 200) throw perr(0, "program too long (max 200 statements)");
    return stmts;
  }

  // ------------------------------------------------------------------
  // Expression evaluation (runtime)
  // ------------------------------------------------------------------
  function quote(v) {
    if (v === null || v === undefined) return "None";
    return typeof v === "string" ? `'${v}'` : String(v);
  }

  function renderValue(v) {
    if (Array.isArray(v)) return "[" + v.map(quote).join(", ") + "]";
    if (v === null || v === undefined) return "None";
    return String(v);
  }

  function evalExpr(e, vars) {
    switch (e.kind) {
      case "lit": return e.value;
      case "num": return e.value;
      case "var": return vars[e.name];
      case "fstr":
        return e.parts.map((p) => (typeof p === "string" ? p : renderValue(vars[p.name]))).join("");
      case "list": return e.items.map((it) => evalExpr(it, vars));
    }
  }

  // ------------------------------------------------------------------
  // Simulator: cooperative event loop producing a list of visual actions
  // ------------------------------------------------------------------
  function simulate(stmts) {
    const A = [];
    let t = 0;
    const vars = {};
    const tasks = new Map();
    const threads = [];
    let pending = [];
    let order = 0;
    const main = { state: "running", pc: 0, wait: null };

    const clock = (v) => A.push({ t: "clock", v });
    const hl = (line) => A.push({ t: "hl", line });
    const out = (text) => A.push({ t: "out", text });
    const addCard = (col, id, title, body, status, spinner) =>
      A.push({ t: "card-add", col, id, title, body, status, spinner: !!spinner });
    const cardStatus = (id, status, despin) => A.push({ t: "card-status", id, status, despin: !!despin });
    const cardRemove = (id) => A.push({ t: "card-remove", id });
    const ioId = (key) => "sb-io-" + key + "-" + ++ioCounter;

    function startTaskIO(task) {
      task.state = "suspended";
      cardStatus("sb-task-" + task.name, "suspended");
      const id = ioId("task-" + task.name);
      task.ioId = id;
      addCard("io", id, `fetch_data(${task.arg})`, `${task.name} · ${task.arg}s of I/O`, "IO", true);
      pending.push({ end: t + task.arg, type: "task-io", name: task.name, ord: order++ });
    }

    function runTask(task) {
      task.state = "running";
      cardStatus("sb-task-" + task.name, "running");
      startTaskIO(task);
    }

    function runThread(th) {
      th.state = "running";
      cardStatus("sb-thread-" + th.id, "running");
      const id = ioId("th-" + th.id);
      th.ioId = id;
      addCard("io", id, `fetch_data(${th.arg})`, `thread pool · ${th.arg}s of work`, "IO", true);
      th.state = "suspended";
      pending.push({ end: t + th.arg, type: "thread-io", id: th.id, ord: order++ });
    }

    function resumeMain() {
      main.state = "running";
      cardStatus("sb-main", "running");
      const w = main.wait;
      main.wait = null;
      if (w) {
        if (w.type === "io" && w.assignTo) vars[w.assignTo] = w.kind === "fetch" ? `Result of ${w.arg}` : null;
        if (w.type === "tasks" && w.assignTo) {
          vars[w.assignTo] = w.names.length === 1 && !w.gather
            ? tasks.get(w.names[0]).result
            : w.names.map((n) => tasks.get(n).result);
        }
        if (w.type === "thread" && w.assignTo) vars[w.assignTo] = `Result of ${w.arg}`;
      }
      main.pc++;
      runMain();
    }

    function tasksDone(names) {
      return names.every((n) => tasks.get(n).state === "complete");
    }

    function runMain() {
      while (main.state === "running" && main.pc < stmts.length) {
        const st = stmts[main.pc];
        hl(st.line);
        switch (st.kind) {
          case "print":
            out(renderValue(evalExpr(st.expr, vars)));
            main.pc++;
            break;
          case "assign":
            vars[st.name] = evalExpr(st.expr, vars);
            main.pc++;
            break;
          case "unawaited":
            out(`RuntimeWarning: coroutine 'fetch_data' was never awaited`);
            main.pc++;
            break;
          case "create_task":
            tasks.set(st.name, { name: st.name, arg: st.arg, state: "ready", result: null });
            addCard("loop", "sb-task-" + st.name, st.name, `fetch_data(${st.arg})`, "ready");
            main.pc++;
            break;
          case "block": {
            const blockId = ioId("block");
            addCard("loop", blockId, `time.sleep(${st.arg})`, "Blocking the event loop!", "running");
            t += st.arg;
            clock(t);
            cardStatus(blockId, "complete");
            cardRemove(blockId);
            main.pc++;
            break;
          }
          case "await_fetch":
          case "async_sleep": {
            const isFetch = st.kind === "await_fetch";
            main.state = "suspended";
            cardStatus("sb-main", "suspended");
            const id = ioId("main");
            main.wait = { type: "io", kind: isFetch ? "fetch" : "sleep", arg: st.arg, assignTo: st.assignTo, ioId: id };
            addCard(
              "io", id,
              isFetch ? `fetch_data(${st.arg})` : `asyncio.sleep(${st.arg})`,
              isFetch ? `main() awaits ${st.arg}s of I/O` : `main() sleeps ${st.arg}s — loop is free`,
              "IO", true
            );
            pending.push({ end: t + st.arg, type: "main-io", ord: order++ });
            return;
          }
          case "await_var": {
            const task = tasks.get(st.target);
            if (!task) {
              if (st.assignTo) vars[st.assignTo] = vars[st.target];
              main.pc++;
              break;
            }
            if (task.state === "complete") {
              if (st.assignTo) vars[st.assignTo] = task.result;
              main.pc++;
              break;
            }
            main.state = "suspended";
            main.wait = { type: "tasks", names: [st.target], assignTo: st.assignTo, gather: false };
            cardStatus("sb-main", "suspended");
            return;
          }
          case "gather": {
            if (tasksDone(st.names)) {
              if (st.assignTo) vars[st.assignTo] = st.names.map((n) => tasks.get(n).result);
              main.pc++;
              break;
            }
            main.state = "suspended";
            main.wait = { type: "tasks", names: st.names, assignTo: st.assignTo, gather: true };
            cardStatus("sb-main", "suspended");
            return;
          }
          case "to_thread": {
            const th = { id: threads.length + 1, arg: st.arg, state: "ready" };
            threads.push(th);
            addCard("loop", "sb-thread-" + th.id, `to_thread(fetch_data, ${st.arg})`, "Ready — thread pool", "ready");
            main.state = "suspended";
            main.wait = { type: "thread", id: th.id, arg: st.arg, assignTo: st.assignTo };
            cardStatus("sb-main", "suspended");
            return;
          }
        }
      }
      if (main.pc >= stmts.length && main.state === "running") {
        main.state = "done";
        cardStatus("sb-main", "complete");
      }
    }

    function processCompletion(p) {
      if (p.type === "main-io") {
        const w = main.wait;
        cardStatus(w.ioId, "complete", true);
        cardRemove(w.ioId);
        resumeMain();
      } else if (p.type === "task-io") {
        const task = tasks.get(p.name);
        cardStatus(task.ioId, "complete", true);
        cardRemove(task.ioId);
        task.state = "complete";
        task.result = `Result of ${task.arg}`;
        cardStatus("sb-task-" + task.name, "complete");
        if (main.wait && main.wait.type === "tasks" && tasksDone(main.wait.names)) resumeMain();
      } else if (p.type === "thread-io") {
        const th = threads.find((x) => x.id === p.id);
        cardStatus(th.ioId, "complete", true);
        cardRemove(th.ioId);
        th.state = "complete";
        cardStatus("sb-thread-" + th.id, "complete");
        if (main.wait && main.wait.type === "thread" && main.wait.id === th.id) resumeMain();
      }
    }

    // --- run ---
    addCard("loop", "sb-main", "main()", "async def main()", "running");
    clock(0);
    runMain();

    let guard = 0;
    while (guard++ < 5000) {
      if (main.state === "running") { runMain(); continue; }
      const readyTask = [...tasks.values()].find((x) => x.state === "ready");
      if (readyTask) { runTask(readyTask); continue; }
      const readyThread = threads.find((x) => x.state === "ready");
      if (readyThread) { runThread(readyThread); continue; }
      if (pending.length) {
        t = Math.min(...pending.map((p) => p.end));
        clock(t);
        const due = pending.filter((p) => p.end <= t).sort((a, b) => a.end - b.end || a.ord - b.ord);
        pending = pending.filter((p) => p.end > t);
        for (const p of due) processCompletion(p);
        continue;
      }
      break;
    }
    A.push({ t: "end" });
    return A;
  }

  // ------------------------------------------------------------------
  // Rendering actions onto the stage
  // ------------------------------------------------------------------
  function setHighlight(line) {
    // Derive the previous highlight from the DOM (not a JS variable) so that
    // Back/forward undo — which restores DOM classes — stays consistent.
    const cur = codeLines.querySelector(".highlight");
    if (cur) {
      cur.classList.remove("highlight");
      cur.classList.add("highlight-inactive");
    }
    const el = document.getElementById("sb-line-" + line);
    if (el) {
      el.classList.remove("highlight-inactive");
      el.classList.add("highlight");
      el.scrollIntoView({ block: "nearest" });
    }
  }

  function apply(a) {
    switch (a.t) {
      case "hl":
        setHighlight(a.line);
        break;
      case "out": {
        const span = document.createElement("span");
        span.textContent = a.text;
        outLines.appendChild(span);
        span.scrollIntoView({ block: "nearest" });
        break;
      }
      case "clock":
        clockEl.textContent = "t = " + a.v.toFixed(1) + "s";
        break;
      case "card-add": {
        const card = createCard(a.id, a.spinner);
        card.querySelector("h3").textContent = a.title;
        if (a.body) {
          const body = card.querySelector(".card-body");
          body.classList.add("card-code-block");
          body.textContent = a.body;
        }
        setCardStatus(card, a.status);
        addCard(a.col === "loop" ? loopColumn : ioColumn, card);
        break;
      }
      case "card-status": {
        const card = document.getElementById(a.id);
        if (!card) break;
        if (a.despin) {
          const sp = card.querySelector(".spinner");
          if (sp) sp.remove();
        }
        setCardStatus(card, a.status);
        break;
      }
      case "card-body": {
        const card = document.getElementById(a.id);
        if (!card) break;
        const body = card.querySelector(".card-body");
        if (body) {
          body.classList.add("card-code-block");
          body.textContent = a.body;
          colorPython(body);
        }
        break;
      }
      case "card-remove": {
        const card = document.getElementById(a.id);
        if (!card) break;
        removeCard(card.parentElement, card);
        break;
      }
      case "end": {
        const cur = codeLines.querySelector(".highlight");
        if (cur) {
          cur.classList.remove("highlight");
          cur.classList.add("highlight-inactive");
        }
        break;
      }
    }
  }

  function resetStage() {
    // innerHTML is only ever assigned "" here (clearing containers);
    // all user-derived content is inserted via textContent.
    for (const col of [loopColumn, ioColumn]) {
      col.querySelectorAll(".card").forEach((c) => c.remove());
    }

    outLines.innerHTML = "";
    codeLines.querySelectorAll(".highlight, .highlight-inactive").forEach((el) => {
      el.classList.remove("highlight", "highlight-inactive");
    });
    clockEl.textContent = "t = 0.0s";
  }

  function buildCodeView(source) {
    codeLines.innerHTML = "";
    source.split("\n").forEach((raw, i) => {
      const span = document.createElement("span");
      span.id = "sb-line-" + (i + 1);
      span.textContent = raw.length ? raw : "\u00A0";
      codeLines.appendChild(span);
    });
    colorPython(codeLines);
  }

  // ------------------------------------------------------------------
  // Editor / playback switching
  // ------------------------------------------------------------------
  function enterPlayback() {
    playbackMode = true;
    source.hidden = true;
    errorBox.classList.remove("show");
    runBtn.style.display = "none";
    presetSel.style.display = "none";
    editBtn.style.display = "";
    playback.classList.add("show");
  }

  function exitPlayback() {
    if (localTimer) pauseLocal();
    localPlay.hidden = true;
    playbackMode = false;
    stepper.reset([]);
    resetStage();
    playback.classList.remove("show");
    source.hidden = false;
    runBtn.style.display = "";
    presetSel.style.display = "";
    editBtn.style.display = "none";
  }

  runBtn.addEventListener("click", () => {
    let stmts, actions;
    try {
      // Prefer the v2 engine (networking + sync primitives) when loaded;
      // fall back to the built-in v1 parser/simulator otherwise.
      const eng = window.SandboxEngine;
      const parseFn = eng ? eng.parse : parse;
      const simFn = eng ? eng.simulate : simulate;
      stmts = parseFn(editor.value);
      ioCounter = 0;
      actions = simFn(stmts);
    } catch (err) {
      errorBox.textContent = err.sandbox ? err.message : "Unexpected error: " + err.message;
      errorBox.classList.add("show");
      return;
    }
    buildCodeView(editor.value);
    resetStage();
    // Clock updates belong to the next visible action, not an idle beat.
    const steps = [];
    let clock;
    for (const action of actions) {
      if (action.t === 'clock') { clock = action; continue; }
      const tick = clock;
      clock = null;
      steps.push(() => { if (tick) apply(tick); apply(action); });
    }
    if (clock) steps.push(() => apply(clock));
    enterPlayback();
    stepper.reset(steps);
    stepper.advance();
    if (window.parent === window) {
      localPlay.hidden = false;
      playLocal();
    } else {
      window.parent.postMessage({ source: 'asyncio-stepper', type: 'play' }, location.origin);
    }
  });

  editBtn.addEventListener("click", exitPlayback);

  // Every document owns its source and Monaco model; simulations never share state.
  const settings = document.getElementById("sb-settings");
  document.addEventListener("click", (event) => {
    if (!settings.contains(event.target)) settings.open = false;
  });
  settings.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      settings.open = false;
      settings.querySelector("summary").focus();
      event.stopPropagation();
    }
  });
  const tabList = document.getElementById("sb-tabs");
  const status = document.getElementById("sb-save-status");
  const restored = window.SandboxDrafts.read();
  let blocked = !!restored.blocked;
  let unsaved = blocked;
  const makeTab = (name, value) => ({
    id: "doc-" + (globalThis.crypto?.randomUUID?.() || Date.now() + "-" + Math.random().toString(36).slice(2)),
    name, source: value,
  });
  const initial = makeTab("concurrent.py", PRESETS.concurrent);
  const state = restored.data || { version: 1, tabs: [initial], activeId: initial.id };
  let notice = restored.warning || "";
  const active = () => state.tabs.find((tab) => tab.id === state.activeId);
  let saveTimer;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    active().source = editor.value;
    unsaved = blocked || !window.SandboxDrafts.write(state);
    status.textContent = unsaved ? "Not saved · keep this page open" : (notice || "Saved on this device");
    status.title = unsaved ? "Browser storage is unavailable or changed in another window. Copy your programs before leaving." : status.textContent;
  };
  const renderTabs = () => {
    tabList.replaceChildren();
    state.tabs.forEach((tab) => {
      const item = document.createElement("div");
      item.className = "sb-tab";
      item.classList.toggle("active", tab.id === state.activeId);
      const button = document.createElement("button");
      button.type = "button";
      button.id = "tab-" + tab.id;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(tab.id === state.activeId));
      button.setAttribute("aria-controls", "sb-source");
      button.tabIndex = tab.id === state.activeId ? 0 : -1;
      button.textContent = tab.name;
      button.addEventListener("click", () => select(tab.id));
      button.addEventListener("keydown", (event) => {
        const index = state.tabs.indexOf(tab);
        let next;
        if (event.key === "ArrowRight") next = (index + 1) % state.tabs.length;
        if (event.key === "ArrowLeft") next = (index - 1 + state.tabs.length) % state.tabs.length;
        if (event.key === "Home") next = 0;
        if (event.key === "End") next = state.tabs.length - 1;
        if (next !== undefined) { event.preventDefault(); select(state.tabs[next].id); }
        if (event.key === "Delete") { event.preventDefault(); close(tab.id); }
      });
      const closeButton = document.createElement("button");
      closeButton.type = "button";
      closeButton.className = "sb-tab-close";
      closeButton.textContent = "×";
      closeButton.setAttribute("aria-label", "Close " + tab.name);
      closeButton.addEventListener("click", () => close(tab.id));
      item.append(button, closeButton);
      tabList.append(item);
    });
    source.setAttribute("aria-labelledby", "tab-" + state.activeId);
  };
  function select(id, focus = true) {
    const previous = state.activeId;
    active().source = editor.value;
    if (playbackMode) exitPlayback();
    state.activeId = id;
    editor.value = active().source;
    editor.dataset.documentId = id;
    editor.dispatchEvent(new Event("change"));
    errorBox.classList.remove("show");
    if (tabList.childElementCount !== state.tabs.length || !document.getElementById("tab-" + id)) {
      renderTabs();
    } else if (previous !== id) {
      for (const key of [previous, id]) {
        const button = document.getElementById("tab-" + key);
        button.parentElement.classList.toggle("active", key === id);
        button.setAttribute("aria-selected", String(key === id));
        button.tabIndex = key === id ? 0 : -1;
      }
      source.setAttribute("aria-labelledby", "tab-" + id);
    }
    save();
    if (focus) document.getElementById("tab-" + id).focus();
  }
  function open(name, value) {
    if (state.tabs.length >= 50) {
      status.textContent = "50 programs open. Close a tab to add another.";
      return;
    }
    active().source = editor.value;
    const tab = makeTab(name, value);
    state.tabs.push(tab);
    select(tab.id);
  }
  function close(id) {
    active().source = editor.value;
    const index = state.tabs.findIndex((tab) => tab.id === id);
    const tab = state.tabs[index];
    if (tab.source.trim() && !window.confirm("Close " + tab.name + "? Its saved draft will be removed.")) return;
    if (playbackMode) exitPlayback();
    state.tabs.splice(index, 1);
    editor.dispatchEvent(new CustomEvent("sandbox-dispose-document", { detail: { id } }));
    if (!state.tabs.length) state.tabs.push(makeTab("untitled.py", ""));
    if (id === state.activeId) {
      state.activeId = state.tabs[Math.min(index, state.tabs.length - 1)].id;
      editor.value = active().source;
    }
    select(state.activeId);
  }
  presetSel.addEventListener("change", () => {
    const key = presetSel.value;
    if (Object.hasOwn(PRESETS, key)) open(key + ".py", PRESETS[key]);
    presetSel.value = "";
  });
  document.getElementById("sb-new").addEventListener("click", () => open("untitled.py", ""));
  editor.addEventListener("input", () => {
    notice = "";
    if (blocked) return;
    if (!saveTimer) status.textContent = "Saving…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 180);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) save(); });
  window.addEventListener("pagehide", save);
  window.addEventListener("beforeunload", (event) => {
    if (saveTimer) save();
    if (unsaved) { event.preventDefault(); event.returnValue = ""; }
  });
  // A second browser window must not silently overwrite this window's drafts.
  window.addEventListener("storage", (event) => {
    if (event.key === window.SandboxDrafts.key) {
      blocked = true;
      save();
      status.textContent = "Drafts changed in another window · local saving paused";
    }
  });
  editor.value = active().source;
  editor.dataset.documentId = state.activeId;
  // Show real syntax-colored source before the editor bundle is ready.
  // The textarea underneath stays usable even if Monaco never loads.
  if (editor.value.length < 16000) {
    const preview = document.createElement('pre');
    preview.id = 'sb-initial-code';
    preview.setAttribute('aria-hidden', 'true');
    preview.textContent = editor.value;
    colorPython(preview);
    source.append(preview);
    for (const event of ['focus', 'input', 'change', 'scroll']) {
      editor.addEventListener(event, () => preview.remove(), { once: true });
    }
  }
  renderTabs();
  status.textContent = notice || "Saved on this device";
  stepper.reset([]);
});