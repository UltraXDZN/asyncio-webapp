/* Deterministic, deliberately small Python/asyncio teaching interpreter. */
(function () {
  'use strict';
  const ID = /^[A-Za-z_]\w*$/;
  const CALL = /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(([\s\S]*)\)$/;
  function error(line, message) {
    const e = new Error(`Line ${line || 1}: ${message}`);
    e.sandbox = true;
    return e;
  }
  // Split only at the outer level, never inside a string, call, or list.
  function split(text, separator, line) {
    const result = []; let start = 0, quote = '', escaped = false; const stack = [];
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '(' || c === '[') stack.push(c);
      else if (c === ')' || c === ']') {
        if (stack.pop() !== (c === ')' ? '(' : '[')) throw error(line, 'unbalanced brackets');
      } else if (!stack.length && c === separator) { result.push(text.slice(start, i).trim()); start = i + 1; }
    }
    if (quote || stack.length) throw error(line, 'unclosed string or brackets');
    result.push(text.slice(start).trim());
    return result;
  }
  function uncomment(text) {
    let q = '', escape = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (escape) escape = false; else if (c === '\\') escape = true; else if (c === q) q = ''; }
      else if (c === '"' || c === "'") q = c;
      else if (c === '#') return text.slice(0, i);
    }
    return text;
  }
  function stringValue(s, line) {
    const q = s[0];
    if (s[s.length - 1] !== q) throw error(line, 'unclosed string');
    let value = '';
    for (let i = 1; i < s.length - 1; i++) {
      if (s[i] === q) throw error(line, 'unexpected quote');
      if (s[i] === '\\') {
        const c = s[++i];
        if (i >= s.length - 1) throw error(line, 'invalid escape');
        value += ({ n: '\n', t: '\t', r: '\r' })[c] || c;
      } else value += s[i];
    }
    return value;
  }
  function expr(text, line) {
    const s = text.trim(); let m;
    if (!s) throw error(line, 'expected expression');
    if (s.startsWith('await ')) return { kind: 'await', value: expr(s.slice(6), line) };
    if (/^f["']/.test(s)) {
      const value = stringValue(s.slice(1), line);
      if (/[{}]/.test(value.replace(/\{[A-Za-z_]\w*\}/g, ''))) throw error(line, 'f-strings accept {name} substitutions only');
      return { kind: 'fstr', value };
    }
    if (s[0] === '"' || s[0] === "'") return { kind: 'literal', value: stringValue(s, line) };
    if (/^-?\d+(?:\.\d+)?$/.test(s)) return { kind: 'literal', value: Number(s) };
    if (s === 'None' || s === 'True' || s === 'False') return { kind: 'literal', value: s === 'None' ? null : s === 'True' };
    if (s[0] === '[' && s.endsWith(']')) return { kind: 'list', items: s.slice(1, -1).trim() ? split(s.slice(1, -1), ',', line).map(x => expr(x, line)) : [] };
    if ((m = s.match(CALL))) {
      const args = [], kwargs = Object.create(null);
      for (const a of m[2].trim() ? split(m[2], ',', line) : []) {
        const kv = split(a, '=', line);
        if (kv.length === 2 && ID.test(kv[0])) {
          if (Object.hasOwn(kwargs, kv[0])) throw error(line, 'duplicate keyword');
          kwargs[kv[0]] = expr(kv[1], line);
        } else {
          if (kv.length !== 1 || Object.keys(kwargs).length) throw error(line, 'invalid argument');
          args.push(expr(a, line));
        }
      }
      return { kind: 'call', name: m[1], args, kwargs, text: s };
    }
    if (ID.test(s)) return { kind: 'var', name: s };
    throw error(line, `cannot parse expression '${s}'`);
  }
  function parse(source) {
    if (typeof source !== 'string') throw error(1, 'source must be a string');
    const lines = [];
    source.split(/\r?\n/).forEach((raw, i) => {
      const text = uncomment(raw).trim(); if (!text) return;
      const prefix = raw.match(/^[ \t]*/)[0];
      const width = [...prefix].reduce((n, c) => n + (c === '\t' ? 4 : 1), 0);
      if (width % 4) throw error(i + 1, 'indentation must use four spaces or a tab');
      lines.push({ text, line: i + 1, indent: width / 4 });
    });
    let pos = 0, count = 0;
    function block(indent, inDef) {
      const body = [];
      while (pos < lines.length && lines[pos].indent >= indent) {
        const item = lines[pos++], { text: s, line } = item;
        if (item.indent !== indent) throw error(line, 'unexpected indentation');
        if (++count > 200) throw error(line, 'program too long (max 200 statements)');
        let m, st;
        if (/^(import (asyncio|time)|from concurrent\.futures import .+|asyncio\.run\s*\(\s*main\s*\(\s*\)\s*\))$/.test(s)) continue;
        if ((m = s.match(/^async def ([A-Za-z_]\w*)\s*\((.*?)\)\s*:$/))) {
          const params = m[2].trim() ? m[2].split(',').map(x => x.trim()) : [];
          if (params.some(x => !ID.test(x)) || new Set(params).size !== params.length) throw error(line, 'invalid parameters');
          st = { kind: 'def', name: m[1], params };
        } else if ((m = s.match(/^async with ([A-Za-z_]\w*)\s*:$/))) st = { kind: 'with', name: m[1] };
        else if ((m = s.match(/^return(?:\s+(.+))?$/))) {
          if (!inDef) throw error(line, 'return is only valid inside a coroutine');
          st = { kind: 'return', value: m[1] ? expr(m[1], line) : { kind: 'literal', value: null } };
        } else if ((m = s.match(/^print\s*\((.*)\)$/))) st = { kind: 'print', value: expr(m[1], line) };
        else if ((m = s.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/))) st = { kind: 'assign', name: m[1], value: expr(m[2], line) };
        else {
          const value = expr(s, line);
          if (!['await', 'call'].includes(value.kind)) throw error(line, 'unsupported statement');
          st = { kind: 'expression', value };
        }
        st.line = line;
        if (st.kind === 'def' || st.kind === 'with') {
          if (pos >= lines.length || lines[pos].indent !== indent + 1) throw error(line, 'expected an indented block');
          st.body = block(indent + 1, inDef || st.kind === 'def');
        }
        body.push(st);
      }
      return body;
    }
    const top = block(0, false);
    const mains = top.filter(s => s.kind === 'def' && s.name === 'main');
    if (mains.length > 1 || (mains[0] && mains[0].params.length)) throw error(mains[0].line, 'main must have no parameters and be defined once');
    // Static scope checking catches typos even in coroutine bodies not run yet.
    function validate(body, outer, params = []) {
      const scope = new Set([...outer, ...params]);
      function collect(stmts) {
        for (const st of stmts) {
          if (st.kind === 'assign' || st.kind === 'def') scope.add(st.name);
          // async-with does not introduce a Python variable scope.
          if (st.kind === 'with') collect(st.body);
        }
      }
      collect(body);
      function check(e, line) {
        if (e.kind === 'var' && !scope.has(e.name) && e.name !== 'fetch_data') throw error(line, `unknown variable '${e.name}'`);
        if (e.kind === 'fstr') for (const m of e.value.matchAll(/\{(\w+)\}/g)) if (!scope.has(m[1])) throw error(line, `unknown variable '${m[1]}'`);
        if (e.kind === 'await') check(e.value, line);
        if (e.kind === 'list') e.items.forEach(x => check(x, line));
        if (e.kind === 'call') {
          const signatures = { fetch_data: [1, 1], http_get: [1, 1], 'asyncio.sleep': [1, 1], 'time.sleep': [1, 1], 'asyncio.to_thread': [2, 2], 'asyncio.create_task': [1, 1], 'asyncio.gather': [1, 12], 'asyncio.Semaphore': [1, 1], 'asyncio.Lock': [0, 0], 'asyncio.Event': [0, 0], 'asyncio.Condition': [0, 0] };
          const sig = signatures[e.name];
          if (sig) {
            if (e.args.length < sig[0] || e.args.length > sig[1]) throw error(line, `invalid arguments for ${e.name}`);
          } else if (/\.(wait|set|notify)$/.test(e.name)) {
            if (!scope.has(e.name.split('.')[0]) || e.args.length) throw error(line, 'invalid resource operation');
          } else if (!scope.has(e.name)) throw error(line, `unknown coroutine '${e.name}'`);
          for (const key of Object.keys(e.kwargs)) if (e.name !== 'http_get' || !['latency', 'timeout', 'retries', 'backoff', 'fail_times'].includes(key)) throw error(line, `unsupported keyword '${key}'`);
          const numericLiteral = (arg, integer, min, max) => {
            if (arg && arg.kind === 'literal' && (typeof arg.value !== 'number' || !Number.isFinite(arg.value) || arg.value < min || arg.value > max || (integer && !Number.isInteger(arg.value)))) throw error(line, 'invalid numeric argument');
          };
          if (['fetch_data', 'asyncio.sleep', 'time.sleep'].includes(e.name)) numericLiteral(e.args[0], false, 0, 60);
          if (e.name === 'asyncio.to_thread') numericLiteral(e.args[1], false, 0, 60);
          if (e.name === 'asyncio.Semaphore') numericLiteral(e.args[0], true, 1, 12);
          if (e.name === 'http_get') {
            if (e.args[0].kind === 'literal' && typeof e.args[0].value !== 'string') throw error(line, 'http_get URL must be a string');
            for (const [key, arg] of Object.entries(e.kwargs)) if (!(key === 'timeout' && arg.kind === 'literal' && arg.value === null)) numericLiteral(arg, key === 'retries' || key === 'fail_times', 0, Infinity);
          }
          if (e.name === 'asyncio.create_task' && (e.args[0].kind !== 'call' || !(e.args[0].name === 'fetch_data' || e.args[0].name === 'http_get' || scope.has(e.args[0].name)))) throw error(line, 'create_task requires a coroutine call');
          e.args.forEach(x => check(x, line)); Object.values(e.kwargs).forEach(x => check(x, line));
        }
      }
      for (const st of body) {
        if (st.value) check(st.value, st.line);
        if (st.kind === 'with') { if (!scope.has(st.name)) throw error(st.line, `unknown resource '${st.name}'`); validate(st.body, scope); }
        if (st.kind === 'def') validate(st.body, scope, st.params);
      }
    }
    validate(top, new Set());
    if (!top.length || (mains.length && !mains[0].body.length)) throw error(1, 'nothing to run');
    return { kind: 'program', body: top };
  }
  function render(value, nested = false) {
    if (value == null) return 'None';
    if (Array.isArray(value)) return '[' + value.map(v => render(v, true)).join(', ') + ']';
    if (typeof value === 'boolean') return value ? 'True' : 'False';
    if (typeof value === 'string' && nested) return "'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
    return String(value);
  }
  function simulate(ast) {
    const actions = [], ready = [], timers = [], all = [], resources = new Map(), usedIds = new Set();
    let time = 0, serial = 0, steps = 0, thread = 0, depth = 0;
    const tick = line => { if (++steps > 20000) throw error(line, 'simulation iteration limit exceeded'); };
    function emit(a) { if (actions.length >= 6000) throw error(1, 'simulation action limit exceeded'); actions.push(a); }
    const status = (id, state, despin = false) => emit({ t: 'card-status', id, status: state, despin });
    function card(col, id, title, body, state, spinner = false) {
      if (usedIds.has(id)) throw error(1, `card name '${id}' already used`);
      usedIds.add(id); emit({ t: 'card-add', col, id, title, body, status: state, spinner });
    }
    const remove = id => emit({ t: 'card-remove', id });
    const out = text => emit({ t: 'out', text });
    const clock = v => { if (!Number.isFinite(v) || v < time) throw error(1, 'invalid virtual time'); time = v; emit({ t: 'clock', v }); };
    const uid = key => `sb-io-${key}-${++serial}`;
    function number(v, line, integer = false, max = Infinity) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max || (integer && !Number.isInteger(v))) throw error(line, 'expected a non-negative finite ' + (integer ? 'integer' : 'number'));
      return v;
    }
    function value(e, env, line) {
      switch (e.kind) {
        case 'literal': return e.value;
        case 'list': return e.items.map(x => value(x, env, line));
        case 'fstr': return e.value.replace(/\{(\w+)\}/g, (_, n) => render(lookup(n, env, line)));
        case 'var': return lookup(e.name, env, line);
        default: throw error(line, 'expected a plain value');
      }
    }
    function lookup(name, env, line) { if (!(name in env)) throw error(line, `unknown variable '${name}'`); return env[name]; }
    function update(r) {
      const body = r.type === 'Semaphore' ? `permits: ${r.used}/${r.capacity}` : r.type === 'Event' ? `flag: ${r.flag}` : r.type === 'Condition' ? `waiters: ${r.waiters.length}` : r.used ? 'locked' : 'unlocked';
      emit({ t: 'card-body', id: r.id, body }); status(r.id, r.type === 'Event' ? (r.flag ? 'running' : 'ready') : (r.used ? 'running' : 'ready'));
    }
    function resource(type, args, name, line) {
      if (!name) throw error(line, 'resources must be assigned a name');
      const capacity = type === 'Semaphore' ? number(args[0], line, true, 12) : 1;
      if (!capacity) throw error(line, 'Semaphore needs at least one permit');
      const r = { type, capacity, used: 0, owner: null, queue: [], waiters: [], flag: false, id: `sb-res-${name}` };
      resources.set(r.id, r);
      card('loop', r.id, type === 'Semaphore' ? `Semaphore(${capacity})` : `${type}()`, type === 'Semaphore' ? `permits: 0/${capacity}` : type === 'Event' ? 'flag: false' : type === 'Condition' ? 'waiters: 0' : 'unlocked', 'ready');
      return r;
    }
    function wake(task, result) { task.input = result; task.state = 'ready'; ready.push(task); }
    function acquire(r, task, line) {
      if (!r || !['Semaphore', 'Lock', 'Condition'].includes(r.type)) throw error(line, 'async with requires a Semaphore, Lock, or Condition');
      if (r.used < r.capacity) { r.used++; r.owner = task; update(r); return true; }
      r.queue.push(task); return false;
    }
    function release(r) {
      r.used--; r.owner = null;
      if (r.queue.length) { const next = r.queue.shift(); r.used++; r.owner = next; wake(next, null); }
      update(r);
    }
    function* io(title, body, duration, result) {
      const id = uid('request'); card('io', id, title, body, 'IO', true);
      yield { block: 'timer', duration };
      status(id, 'complete', true); remove(id); return result;
    }
    function* request(e, env, line) {
      const url = value(e.args[0], env, line);
      if (typeof url !== 'string') throw error(line, 'http_get URL must be a string');
      const opts = { latency: 1, timeout: null, retries: 0, backoff: 0.5, fail_times: 0 };
      for (const key of Object.keys(e.kwargs)) opts[key] = value(e.kwargs[key], env, line);
      for (const key of ['latency', 'backoff', 'retries', 'fail_times']) number(opts[key], line, key === 'retries' || key === 'fail_times');
      if (opts.timeout !== null) number(opts.timeout, line);
      for (let k = 1; k <= opts.retries + 1; k++) {
        tick(line);
        const timeout = opts.timeout !== null && opts.latency > opts.timeout;
        const id = uid('request');
        card('io', id, `GET ${url}`, `attempt ${k} · latency ${opts.latency}s`, 'IO', true);
        yield { block: 'timer', duration: timeout ? opts.timeout : opts.latency };
        const success = !timeout && k > opts.fail_times;
        out(success ? `200 OK: GET ${url} (attempt ${k})` : timeout ? `TimeoutError: GET ${url} exceeded ${opts.timeout}s` : `ConnectionError: GET ${url} (attempt ${k})`);
        status(id, 'complete', true); remove(id);
        if (success) return `Response(${url})`;
        if (k > opts.retries) { out(`Failed: GET ${url} after ${k} attempts`); return `Error(${url})`; }
        const duration = number(opts.backoff * Math.pow(2, k - 1), line);
        const backoffId = uid('backoff'); card('loop', backoffId, 'backoff', `retry ${k} · waiting ${duration}s`, 'suspended');
        yield { block: 'timer', duration }; remove(backoffId);
      }
    }
    function* awaitable(e, env, task, line) {
      tick(line);
      if (e.kind !== 'call') {
        const v = value(e, env, line);
        if (v && v.task === true) { if (v.state !== 'complete') yield { block: 'tasks', tasks: [v] }; return v.result; }
        if (v && v.coroutine) { v.awaited = true; return yield* awaitable(v.expr, v.env, task, line); }
        return v;
      }
      const n = e.name;
      if (n === 'http_get') return yield* request(e, env, line);
      if (n === 'fetch_data' || n === 'asyncio.sleep' || n === 'asyncio.to_thread') {
        const threaded = n === 'asyncio.to_thread';
        if (threaded && (e.args[0].kind !== 'var' || e.args[0].name !== 'fetch_data')) throw error(line, 'to_thread supports fetch_data only');
        const duration = number(value(e.args[threaded ? 1 : 0], env, line), line, false, 60);
        if (threaded) {
          const id = `sb-thread-${++thread}`;
          card('loop', id, `to_thread(fetch_data, ${duration})`, 'Ready — thread pool', 'ready');
          const th = { task: true, id, name: 'thread pool', state: 'ready', result: null, line };
          th.gen = io(`fetch_data(${duration})`, `thread pool · ${duration}s of work`, duration, `Result of ${duration}`);
          all.push(th); ready.push(th);
          yield { block: 'tasks', tasks: [th] };
          return th.result;
        }
        return yield* io(n === 'asyncio.sleep' ? `asyncio.sleep(${duration})` : `fetch_data(${duration})`, `${task.name} · ${duration}s of I/O`, duration, n === 'asyncio.sleep' ? null : `Result of ${duration}`);
      }
      if (n === 'asyncio.gather') {
        const tasks = e.args.map(a => value(a, env, line));
        if (tasks.some(t => !t || !t.task)) throw error(line, 'gather requires named tasks');
        if (tasks.some(t => t.state !== 'complete')) yield { block: 'tasks', tasks };
        return tasks.map(t => t.result);
      }
      const m = n.match(/^([A-Za-z_]\w*)\.wait$/);
      if (m) {
        const r = lookup(m[1], env, line);
        if (r.type === 'Event') { if (!r.flag) yield { block: 'event', resource: r }; return true; }
        if (r.type === 'Condition') {
          if (r.owner !== task) throw error(line, 'condition wait requires ownership of its lock');
          yield { block: 'condition', resource: r }; return true;
        }
        throw error(line, 'wait requires an Event or Condition');
      }
      const def = lookup(n, env, line);
      if (!def || !def.definition) throw error(line, `'${n}' is not a coroutine`);
      if (e.args.length !== def.node.params.length || Object.keys(e.kwargs).length) throw error(line, `wrong argument count for ${n}`);
      if (++depth > 100) throw error(line, 'coroutine nesting limit exceeded');
      try {
        const local = Object.create(def.env);
        def.node.params.forEach((p, i) => { local[p] = value(e.args[i], env, line); });
        const result = yield* body(def.node.body, local, task);
        return result && result.returned ? result.value : null;
      } finally { depth--; }
    }
    function createTask(e, env, name, line) {
      if (!name) throw error(line, 'create_task must be assigned a name');
      if (all.filter(t => t.id !== 'sb-main').length >= 12) throw error(line, 'too many tasks (max 12)');
      const t = { task: true, id: `sb-task-${name}`, name, state: 'ready', result: null, line };
      card('loop', t.id, name, e.text, 'ready');
      // Calling a coroutine binds its arguments now; its body starts on yield.
      // Resources/task handles remain references, just as in Python.
      const call = { ...e, args: e.args.map(a => ({ kind: 'literal', value: value(a, env, line) })), kwargs: Object.create(null) };
      for (const [key, arg] of Object.entries(e.kwargs)) call.kwargs[key] = { kind: 'literal', value: value(arg, env, line) };
      t.gen = awaitable(call, env, t, line); all.push(t); ready.push(t); return t;
    }
    function* evaluate(e, env, task, line, name) {
      if (e.kind === 'await') return yield* awaitable(e.value, env, task, line);
      if (e.kind !== 'call') return value(e, env, line);
      if (e.name === 'asyncio.create_task') return createTask(e.args[0], env, name, line);
      const ctor = e.name.match(/^asyncio\.(Semaphore|Lock|Event|Condition)$/);
      if (ctor) return resource(ctor[1], e.args.map(a => value(a, env, line)), name, line);
      if (e.name === 'time.sleep') {
        const duration = number(value(e.args[0], env, line), line, false, 60), id = uid('block');
        card('loop', id, `time.sleep(${duration})`, 'Blocking the event loop!', 'running'); clock(time + duration); status(id, 'complete'); remove(id); return null;
      }
      const m = e.name.match(/^([A-Za-z_]\w*)\.(set|notify)$/);
      if (m) {
        const r = lookup(m[1], env, line);
        if (m[2] === 'set' && r.type === 'Event') { r.flag = true; for (const t of r.waiters.splice(0)) wake(t, true); update(r); return null; }
        if (m[2] === 'notify' && r.type === 'Condition') {
          if (r.owner !== task) throw error(line, 'notify requires ownership of the condition lock');
          const t = r.waiters.shift(); if (t && acquire(r, t, line)) wake(t, true); update(r); return null;
        }
        throw error(line, 'invalid resource operation');
      }
      const v = { coroutine: true, expr: e, env, awaited: false };
      // Keep v1's immediate warning, while retaining a coroutine value for later await.
      out(`RuntimeWarning: coroutine '${e.name}' was never awaited`); return v;
    }
    function* body(stmts, env, task) {
      for (const st of stmts) if (st.kind === 'def') env[st.name] = { definition: true, node: st, env };
      for (const st of stmts) {
        tick(st.line); task.line = st.line;
        if (st.kind === 'def') continue;
        emit({ t: 'hl', line: st.line });
        if (st.kind === 'print') out(render(value(st.value, env, st.line)));
        else if (st.kind === 'return') return { returned: true, value: yield* evaluate(st.value, env, task, st.line) };
        else if (st.kind === 'assign') env[st.name] = yield* evaluate(st.value, env, task, st.line, st.name);
        else if (st.kind === 'expression') yield* evaluate(st.value, env, task, st.line);
        else if (st.kind === 'with') {
          const r = lookup(st.name, env, st.line);
          yield { block: 'acquire', resource: r, line: st.line };
          let result;
          try { result = yield* body(st.body, env, task); } finally { release(r); }
          if (result && result.returned) return result;
        }
      }
      return null;
    }
    // Unwrap an explicit return without exposing the internal control-flow marker.
    function* runMain(env) {
      const mains = ast.body.filter(st => st.kind === 'def' && st.name === 'main');
      if (!mains.length) return yield* body(ast.body, env, main);
      yield* body(ast.body.filter(st => !(st.kind === 'def' && st.name === 'main')), env, main);
      const d = mains[0]; env.main = { definition: true, node: d, env };
      return yield* body(d.body, Object.create(env), main);
    }
    const main = { task: true, id: 'sb-main', name: 'main()', state: 'ready', result: null, line: 1 };
    main.gen = runMain(Object.create(null)); all.push(main); ready.push(main);
    card('loop', 'sb-main', 'main()', 'async def main()', 'running'); clock(0);
    while (true) {
      tick(1);
      if (ready.length) {
        const task = ready.shift(); task.state = 'running'; status(task.id, 'running');
        while (task.state === 'running') {
          tick(task.line);
          const step = task.gen.next(task.input); task.input = undefined;
          if (step.done) {
            task.state = 'complete'; task.result = step.value && step.value.returned ? step.value.value : step.value;
            status(task.id, 'complete');
            for (const waiter of all) if (waiter.state === 'suspended' && waiter.wait && waiter.wait.every(t => t.state === 'complete')) { waiter.wait = null; wake(waiter); }
            break;
          }
          const b = step.value;
          if (b.block === 'acquire' && acquire(b.resource, task, b.line)) continue;
          task.state = 'suspended'; status(task.id, 'suspended');
          if (b.block === 'timer') timers.push({ at: time + b.duration, order: ++serial, task });
          else if (b.block === 'tasks') task.wait = b.tasks;
          else if (b.block === 'event') b.resource.waiters.push(task);
          else if (b.block === 'condition') { b.resource.waiters.push(task); release(b.resource); update(b.resource); }
        }
        continue;
      }
      if (timers.length) {
        timers.sort((a, b) => a.at - b.at || a.order - b.order);
        const first = timers.shift(); clock(Math.max(time, first.at)); wake(first.task);
        // Enqueue other due completions in deterministic registration order.
        while (timers.length && timers[0].at <= time) wake(timers.shift().task);
        continue;
      }
      if (all.some(t => t.state !== 'complete')) throw error(all.find(t => t.state !== 'complete').line, 'deadlock: no runnable coroutine or pending timer');
      break;
    }
    emit({ t: 'end' }); return actions;
  }
  const api = { parse, simulate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SandboxEngine = api;
}());
