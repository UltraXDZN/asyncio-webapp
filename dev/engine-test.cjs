'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
// The host app declares type:module, but this artifact intentionally supports
// classic browser scripts and CommonJS. Compile ONLY this file as CommonJS;
// leave the application's package metadata and all other loaders untouched.
const enginePath = require.resolve('../frontend/js/sandbox-engine.js');
const jsLoader = require.extensions['.js'];
let engine;
try {
  require.extensions['.js'] = (mod, filename) => filename === enginePath
    ? mod._compile(fs.readFileSync(filename, 'utf8'), filename)
    : jsLoader(mod, filename);
  engine = require(enginePath);
} finally { require.extensions['.js'] = jsLoader; }
const { parse, simulate } = engine;
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`PASS ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.stack}`); }
}
function inspect(source) {
  const ast = parse(source), a = simulate(ast);
  assert.deepEqual(simulate(ast), a, 'simulation must be repeatable on the same AST');
  assert.deepEqual(a[0], { t: 'card-add', col: 'loop', id: 'sb-main', title: 'main()', body: 'async def main()', status: 'running', spinner: false });
  assert.deepEqual(a[1], { t: 'clock', v: 0 });
  assert.deepEqual(a.at(-1), { t: 'end' });
  assert.equal(a.filter(x => x.t === 'end').length, 1);
  const active = new Map(), ids = new Set(), io = [], outputs = [], clocks = [];
  let t = 0, peak = 0, adds = 0, removes = 0;
  const types = new Set(['hl', 'out', 'clock', 'card-add', 'card-status', 'card-remove', 'card-body', 'end']);
  for (const x of a) {
    assert.ok(types.has(x.t), `unknown action ${x.t}`);
    if (x.t === 'clock') { assert.ok(Number.isFinite(x.v) && x.v >= t); t = x.v; clocks.push(t); }
    if (x.t === 'hl') assert.ok(Number.isInteger(x.line) && x.line > 0 && x.line <= source.split('\n').length);
    if (x.t === 'out') { assert.equal(typeof x.text, 'string'); outputs.push({ text: x.text, time: t }); }
    if (x.t === 'card-add') {
      assert.ok(!ids.has(x.id), `duplicate card id ${x.id}`); ids.add(x.id); active.set(x.id, x);
      assert.ok(['loop', 'io'].includes(x.col)); assert.equal(typeof x.spinner, 'boolean');
      assert.equal(typeof x.title, 'string'); assert.equal(typeof x.body, 'string');
      assert.ok(['ready', 'running', 'suspended', 'complete', 'IO'].includes(x.status));
      if (x.col === 'io') { adds++; io.push({ ...x, time: t }); }
    }
    if (x.t === 'card-status' || x.t === 'card-body') assert.ok(active.has(x.id), `unknown card ${x.id}`);
    if (x.t === 'card-remove') {
      assert.ok(active.has(x.id)); if (active.get(x.id).col === 'io') removes++;
      const before = a[a.indexOf(x) - 1];
      if (active.get(x.id).col === 'io') assert.ok(before.t === 'card-status' && before.id === x.id && before.status === 'complete' && before.despin);
      active.delete(x.id);
    }
    peak = Math.max(peak, [...active.values()].filter(c => c.col === 'io').length);
  }
  assert.equal(adds, removes, 'every I/O card must be removed');
  return { a, t, peak, outputs, out: outputs.map(x => x.text), io, clocks, adds, removes };
}
function main(lines) { return 'import asyncio\nimport time\n\nasync def main():\n' + lines.map(s => '    ' + s).join('\n') + '\n\nasyncio.run(main())'; }
function sandboxError(fn, pattern) {
  assert.throws(fn, e => e.sandbox === true && /^Line \d+: /.test(e.message) && (!pattern || pattern.test(e.message)));
}

test('regression 1: concurrent tasks overlap; clock 2; ordered results', () => {
  const r = inspect(main(['t1 = asyncio.create_task(fetch_data(1))', 't2 = asyncio.create_task(fetch_data(2))', 'r1 = await t1', 'r2 = await t2', 'print([r1, r2])']));
  assert.equal(r.t, 2); assert.equal(r.peak, 2); assert.equal(r.adds, 2);
  assert.deepEqual(r.out, ["['Result of 1', 'Result of 2']"]);
});
test('regression 2: sequential I/O; clock 3; output order', () => {
  const r = inspect(main(['r1 = await fetch_data(1)', 'print("Fetch 1 fully completed")', 'r2 = await fetch_data(2)', 'print("Fetch 2 fully completed")', 'print([r1, r2])']));
  assert.equal(r.t, 3); assert.equal(r.peak, 1);
  assert.deepEqual(r.outputs, [{ text: 'Fetch 1 fully completed', time: 1 }, { text: 'Fetch 2 fully completed', time: 3 }, { text: "['Result of 1', 'Result of 2']", time: 3 }]);
});
test('regression 3: gather preserves argument order; clock 2', () => {
  const r = inspect(main(['t1 = asyncio.create_task(fetch_data(2))', 't2 = asyncio.create_task(fetch_data(1))', 'results = await asyncio.gather(t1, t2)', 'print(results)']));
  assert.equal(r.t, 2); assert.equal(r.peak, 2); assert.deepEqual(r.out, ["['Result of 2', 'Result of 1']"]);
});
test('regression 4: blocking sleep precedes task start; clock 4', () => {
  const r = inspect(main(['t = asyncio.create_task(fetch_data(1))', 'time.sleep(3)', 'r = await t', 'print(r)']));
  assert.equal(r.t, 4); assert.equal(r.io[0].time, 3); assert.deepEqual(r.clocks, [0, 3, 4]); assert.deepEqual(r.out, ['Result of 1']);
});
test('regression 5: to_thread returns result with thread card; clock 2', () => {
  const r = inspect(main(['r = await asyncio.to_thread(fetch_data, 2)', 'print(r)']));
  assert.equal(r.t, 2); assert.deepEqual(r.out, ['Result of 2']);
  assert.equal(r.a.filter(x => x.t === 'card-add' && x.id === 'sb-thread-1').length, 1);
});
test('regression 6: never-awaited warning; no I/O or elapsed time', () => {
  const r = inspect(main(['x = fetch_data(1)', 'y = fetch_data(2)']));
  assert.equal(r.t, 0); assert.equal(r.adds, 0);
  assert.deepEqual(r.out, Array(2).fill("RuntimeWarning: coroutine 'fetch_data' was never awaited"));
});
test('A: timeout fires at 2, not latency 5; Error(slow)', () => {
  const r = inspect(main(['r = await http_get("slow", latency=5, timeout=2)', 'print(r)']));
  assert.equal(r.t, 2); assert.equal(r.adds, 1);
  assert.deepEqual(r.outputs, [{ text: 'TimeoutError: GET slow exceeded 2s', time: 2 }, { text: 'Failed: GET slow after 1 attempts', time: 2 }, { text: 'Error(slow)', time: 2 }]);
});
test('B: retries fail at 1/2.5 and succeed at 4.5; exponential backoff', () => {
  const r = inspect(main(['r = await http_get("flaky", latency=1, fail_times=2, retries=3, backoff=0.5)']));
  assert.equal(r.t, 4.5); assert.equal(r.adds, 3);
  assert.deepEqual(r.outputs, [{ text: 'ConnectionError: GET flaky (attempt 1)', time: 1 }, { text: 'ConnectionError: GET flaky (attempt 2)', time: 2.5 }, { text: '200 OK: GET flaky (attempt 3)', time: 4.5 }]);
  assert.deepEqual(r.a.filter(x => x.t === 'card-add' && x.title === 'backoff').map(x => x.body), ['retry 1 · waiting 0.5s', 'retry 2 · waiting 1s']);
  const result = inspect(main(['r = await http_get("flaky", latency=1, fail_times=2, retries=3, backoff=0.5)', 'print(r)']));
  assert.equal(result.out.at(-1), 'Response(flaky)');
});
const worker = 'async def worker(url, sem):\n    async with sem:\n        r = await http_get(url, latency=2)\n        return r\n\n';
test('C: Semaphore(2) caps 3 workers at 2 in flight; clock 4', () => {
  const r = inspect(worker + main(['sem = asyncio.Semaphore(2)', 'a = asyncio.create_task(worker("a", sem))', 'b = asyncio.create_task(worker("b", sem))', 'c = asyncio.create_task(worker("c", sem))', 'results = await asyncio.gather(a, b, c)', 'print(results)']));
  assert.equal(r.t, 4); assert.equal(r.peak, 2); assert.equal(r.adds, 3);
  assert.deepEqual(r.io.map(x => x.time), [0, 0, 2]);
  assert.equal(r.out.at(-1), "['Response(a)', 'Response(b)', 'Response(c)']");
  assert.equal(r.a.filter(x => x.t === 'card-body' && x.id === 'sb-res-sem').at(-1).body, 'permits: 0/2');
});
test('D: Lock serializes two tasks; clock 2', () => {
  const r = inspect('async def worker(lock):\n    async with lock:\n        return await fetch_data(1)\n\n' + main(['lock = asyncio.Lock()', 'a = asyncio.create_task(worker(lock))', 'b = asyncio.create_task(worker(lock))', 'r = await asyncio.gather(a, b)', 'print(r)']));
  assert.equal(r.t, 2); assert.equal(r.peak, 1); assert.deepEqual(r.io.map(x => x.time), [0, 1]);
  assert.equal(r.out.at(-1), "['Result of 1', 'Result of 1']");
  assert.equal(r.a.filter(x => x.t === 'card-body' && x.id === 'sb-res-lock').at(-1).body, 'unlocked');
});
test('E: Event wait resumes only after set; clock 1', () => {
  const r = inspect('async def waiter(ev):\n    print("waiting")\n    await ev.wait()\n    print("resumed")\n\n' + main(['ev = asyncio.Event()', 'task = asyncio.create_task(waiter(ev))', 'await fetch_data(1)', 'print("setting")', 'ev.set()', 'await task']));
  assert.equal(r.t, 1); assert.deepEqual(r.outputs, [{ text: 'waiting', time: 0 }, { text: 'setting', time: 1 }, { text: 'resumed', time: 1 }]);
  assert.ok(r.a.some(x => x.t === 'card-body' && x.body === 'flag: true'));
});
test('F: HTTP server Semaphore(3), 7 requests in 3 batches; clock 6', () => {
  const lines = ['sem = asyncio.Semaphore(3)'];
  for (let i = 1; i <= 7; i++) lines.push(`t${i} = asyncio.create_task(worker("/${i}", sem))`);
  lines.push('results = await asyncio.gather(t1, t2, t3, t4, t5, t6, t7)', 'print(results)');
  const r = inspect(worker + main(lines));
  assert.equal(r.t, 6); assert.equal(r.peak, 3); assert.equal(r.adds, 7); assert.equal(r.removes, 7);
  assert.deepEqual(r.io.map(x => x.time), [0, 0, 0, 2, 2, 2, 4]);
  assert.equal(r.out.at(-1), "['Response(/1)', 'Response(/2)', 'Response(/3)', 'Response(/4)', 'Response(/5)', 'Response(/6)', 'Response(/7)']");
});
test('Condition: wait releases lock; notify reacquires before continuation', () => {
  const r = inspect('async def consumer(cond):\n    async with cond:\n        print("waiting")\n        await cond.wait()\n        print("notified")\n        await fetch_data(1)\n\nasync def producer(cond):\n    await asyncio.sleep(1)\n    async with cond:\n        cond.notify()\n        print("notify")\n        await asyncio.sleep(1)\n        print("release")\n\n' + main(['cond = asyncio.Condition()', 'a = asyncio.create_task(consumer(cond))', 'b = asyncio.create_task(producer(cond))', 'await asyncio.gather(a, b)']));
  assert.equal(r.t, 3); assert.deepEqual(r.outputs, [{ text: 'waiting', time: 0 }, { text: 'notify', time: 1 }, { text: 'release', time: 2 }, { text: 'notified', time: 2 }]);
  assert.ok(r.a.some(x => x.t === 'card-body' && x.body === 'waiters: 1'));
  assert.equal(r.a.filter(x => x.t === 'card-body' && x.id === 'sb-res-cond').at(-1).body, 'waiters: 0');
});
test('Event.set wakes all waiters and remains set for subsequent wait', () => {
  const r = inspect('async def waiter(ev, name):\n    await ev.wait()\n    print(name)\n\n' + main(['ev = asyncio.Event()', 'a = asyncio.create_task(waiter(ev, "a"))', 'b = asyncio.create_task(waiter(ev, "b"))', 'await asyncio.sleep(1)', 'ev.set()', 'await asyncio.gather(a, b)', 'await ev.wait()', 'print("still set")']));
  assert.equal(r.t, 1); assert.deepEqual(r.out, ['a', 'b', 'still set']);
});
test('Lock is held through retry backoff; blocked tasks cannot enter', () => {
  const r = inspect('async def worker(url, lock):\n    async with lock:\n        return await http_get(url, fail_times=1, retries=1, backoff=0.5)\n\n' + main(['lock = asyncio.Lock()', 'a = asyncio.create_task(worker("a", lock))', 'b = asyncio.create_task(worker("b", lock))', 'await asyncio.gather(a, b)']));
  assert.equal(r.t, 5); assert.equal(r.peak, 1); assert.deepEqual(r.io.map(x => x.time), [0, 1.5, 2.5, 4]);
});
test('Backoff frees loop for independent I/O', () => {
  const r = inspect(main(['a = asyncio.create_task(http_get("retry", latency=1, retries=1, fail_times=1, backoff=2))', 'b = asyncio.create_task(fetch_data(2))', 'x = await b', 'print(x)', 'await a']));
  assert.equal(r.t, 4); assert.ok(r.outputs.some(x => x.text === 'Result of 2' && x.time === 2));
});
test('Timeout equality succeeds; defaults and zero latency work', () => {
  const r = inspect(main(['r = await http_get("equal", latency=2, timeout=2)', 'print(r)', 'await http_get("zero", latency=0, timeout=0)', 'await http_get("default")']));
  assert.equal(r.t, 3); assert.ok(!r.out.some(x => x.startsWith('TimeoutError'))); assert.equal(r.adds, 3);
});
test('Timeout retries exhaust exactly retries + 1 attempts', () => {
  const r = inspect(main(['r = await http_get("slow", latency=9, timeout=1, retries=2, backoff=0.5)', 'print(r)']));
  assert.equal(r.t, 4.5); assert.equal(r.adds, 3); assert.equal(r.out.filter(x => x.startsWith('TimeoutError')).length, 3);
  assert.equal(r.out.at(-2), 'Failed: GET slow after 3 attempts'); assert.equal(r.out.at(-1), 'Error(slow)');
});
test('Tasks finish after main returns without an await', () => {
  const r = inspect(main(['a = asyncio.create_task(fetch_data(1))', 'print("main done")']));
  assert.equal(r.t, 1); assert.equal(r.io[0].time, 0); assert.equal(r.outputs[0].time, 0);
  assert.ok(r.a.findIndex(x => x.t === 'card-status' && x.id === 'sb-main' && x.status === 'complete') < r.a.findIndex(x => x.t === 'card-add' && x.col === 'io'));
});
test('Inline calls share task card; return unwinds nested async-with blocks', () => {
  const r = inspect('async def inner(lock):\n    async with lock:\n        return "answer"\n    print("unreachable")\n\nasync def outer(lock):\n    r = await inner(lock)\n    return r\n\n' + main(['lock = asyncio.Lock()', 'r = await outer(lock)', 'print(r)', 'async with lock:', '    print("released")']));
  assert.deepEqual(r.out, ['answer', 'released']); assert.equal(r.t, 0);
  assert.equal(r.a.filter(x => x.t === 'card-add' && x.id.startsWith('sb-task-')).length, 0);
});
test('Inline coroutine without return produces None', () => {
  const r = inspect('async def nothing():\n    await asyncio.sleep(0)\n\n' + main(['r = await nothing()', 'print(r)']));
  assert.deepEqual(r.out, ['None']);
});
test('Tabs, comments, original line highlights, lists and f-strings', () => {
  const source = 'import asyncio\nfrom concurrent.futures import ThreadPoolExecutor\n# comment\nasync def main():\n\tx = "a,#b" # ignored\n\tprint(f"value {x}")\n\tprint([x, [1, None, True]])\nasyncio.run(main())';
  const r = inspect(source); assert.deepEqual(r.out, ['value a,#b', "['a,#b', [1, None, True]]"]);
  assert.deepEqual(r.a.filter(x => x.t === 'hl').map(x => x.line), [5, 6, 7]);
});
test('Await plain value and already-complete task is immediate', () => {
  const r = inspect(main(['x = 7', 'y = await x', 'a = asyncio.create_task(fetch_data(1))', 'await asyncio.sleep(2)', 'r = await a', 'print([y, r])']));
  assert.equal(r.t, 2); assert.equal(r.out.at(-1), "[7, 'Result of 1']");
});
test('Blocking sleep delays already-started I/O without reversing clock', () => {
  const r = inspect('async def blocker():\n    await asyncio.sleep(1)\n    time.sleep(3)\n\n' + main(['a = asyncio.create_task(fetch_data(2))', 'b = asyncio.create_task(blocker())', 'await asyncio.gather(a, b)']));
  assert.equal(r.t, 4); assert.equal(r.peak, 2); assert.deepEqual(r.clocks, [0, 1, 4, 4]);
});
test('Condition.notify wakes one FIFO waiter, not all', () => {
  const r = inspect('async def waiter(cond, name):\n    async with cond:\n        await cond.wait()\n        print(name)\n\n' + main(['cond = asyncio.Condition()', 'a = asyncio.create_task(waiter(cond, "a"))', 'b = asyncio.create_task(waiter(cond, "b"))', 'await asyncio.sleep(1)', 'async with cond:', '    cond.notify()', 'await asyncio.sleep(1)', 'async with cond:', '    cond.notify()', 'await asyncio.gather(a, b)']));
  assert.deepEqual(r.outputs, [{ text: 'a', time: 1 }, { text: 'b', time: 2 }]);
});
test('Malformed and unsupported input throws tagged line errors', () => {
  for (const s of ['', 'async def main():\n  print("x")', 'async def main():\nprint("x")', 'print(missing)', 'return 1', 'print("unclosed)', 'print([1, 2)', 'while True:\n    print("x")', 'await http_get("x", mystery=1)', 'x = asyncio.Lock(1)', 'x = asyncio.create_task(3)', 'async def a(x,x):\n    return x']) sandboxError(() => parse(s));
});
test('Runtime resource validation and deadlocks produce tagged errors', () => {
  for (const s of ['sem = asyncio.Semaphore(0)', 'sem = asyncio.Semaphore(13)', 'await fetch_data(-1)', 'await http_get("a", retries=-1)', 'await http_get("a", latency=-2)', 'await http_get(2)', 'ev = asyncio.Event()\nawait ev.wait()', 'cond = asyncio.Condition()\nawait cond.wait()', 'cond = asyncio.Condition()\ncond.notify()']) sandboxError(() => simulate(parse(s)));
});
test('Recursive inline calls are capped with a sandbox error', () => {
  sandboxError(() => simulate(parse('async def recurse():\n    await recurse()\n\nawait recurse()')), /limit/);
});
test('Action count is capped for excessive retries', () => {
  sandboxError(() => simulate(parse('await http_get("a", latency=0, retries=100000, fail_times=100001, backoff=0)')), /limit/);
});
test('Thread work starts after previously queued tasks get control (v1 order)', () => {
  const r = inspect('async def blocker():\n    time.sleep(3)\n\n' + main(['a = asyncio.create_task(blocker())', 'r = await asyncio.to_thread(fetch_data, 2)', 'print(r)']));
  assert.equal(r.io[0].time, 3); assert.equal(r.t, 5); assert.deepEqual(r.out, ['Result of 2']);
});
test('Task arguments bind at create_task, before the task body starts', () => {
  const r = inspect('async def echo(x):\n    return x\n\n' + main(['x = "before"', 'a = asyncio.create_task(echo(x))', 'x = "after"', 'r = await a', 'print(r)']));
  assert.deepEqual(r.out, ['before']);
});
test('Nested definitions capture main resources; statements retain source lines', () => {
  const source = main(['sem = asyncio.Semaphore(1)', 'async def worker(url):', '    async with sem:', '        return await http_get(url)', 'a = asyncio.create_task(worker("a"))', 'r = await a', 'print(r)']);
  const r = inspect(source); assert.equal(r.t, 1); assert.equal(r.out.at(-1), 'Response(a)');
  assert.ok(r.a.some(x => x.t === 'hl' && x.line === 8));
});
test('Assignments in async-with remain visible after the block', () => {
  const r = inspect('async def worker(sem):\n    async with sem:\n        result = await http_get("scoped")\n    return result\n\n' + main(['sem = asyncio.Semaphore(1)', 'r = await worker(sem)', 'print(r)']));
  assert.equal(r.t, 1); assert.equal(r.out.at(-1), 'Response(scoped)');
});
test('Top-level coroutine closures do not see shadowing main locals', () => {
  const r = inspect('x = "global"\nasync def worker():\n    return x\n\n' + main(['x = "local"', 'r = await worker()', 'print(r)', 'print(x)']));
  assert.deepEqual(r.out, ['global', 'local']);
});
test('Literal numeric range errors are rejected by parse itself', () => {
  for (const s of ['sem = asyncio.Semaphore(0)', 'sem = asyncio.Semaphore(13)', 'sem = asyncio.Semaphore(1.5)', 'await fetch_data(-1)', 'await asyncio.sleep(61)', 'await http_get("x", retries=1.2)', 'await http_get("x", timeout=-1)']) sandboxError(() => parse(s));
});
test('Task and resource cards are counted and uniquely named', () => {
  const r = inspect(worker + main(['sem = asyncio.Semaphore(2)', 'a = asyncio.create_task(worker("a", sem))', 'b = asyncio.create_task(worker("b", sem))', 'c = asyncio.create_task(worker("c", sem))', 'await asyncio.gather(a, b, c)']));
  const cards = r.a.filter(x => x.t === 'card-add');
  assert.equal(cards.filter(x => x.id.startsWith('sb-task-')).length, 3);
  assert.equal(cards.filter(x => x.id.startsWith('sb-res-')).length, 1);
  assert.deepEqual(r.io.map(x => x.title), ['GET a', 'GET b', 'GET c']);
  assert.deepEqual(cards.filter(x => x.id.startsWith('sb-task-')).map(x => x.status), ['ready', 'ready', 'ready']);
});
test('CommonJS and browser exports; no leaked globals or DOM/timer dependencies', () => {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frontend/js/sandbox-engine.js'), 'utf8'), context);
  assert.deepEqual(Object.keys(context).sort(), ['window']);
  assert.deepEqual(Object.keys(context.window.SandboxEngine).sort(), ['parse', 'simulate']);
  const api = context.window.SandboxEngine;
  const a = api.simulate(api.parse('await fetch_data(1)'));
  assert.equal(a.filter(x => x.t === 'clock').at(-1).v, 1);
});
console.log(`\n${passed} PASS / ${failed} FAIL (${passed + failed} tests)`);
process.exitCode = failed ? 1 : 0;
