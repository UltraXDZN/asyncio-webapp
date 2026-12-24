const local = host => ['localhost', '127.0.0.1', '[::1]'].includes(host);

export function socketUrl(base, page, endpoint = 'run') {
  const development = local(page.hostname) && page.protocol === 'http:';
  const url = new URL(base || (development ? 'http://localhost:8000' : ''));
  const secure = url.protocol === 'https:';
  if ((!secure && !(development && local(url.hostname) && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid API URL');
  }
  url.protocol = secure ? 'wss:' : 'ws:';
  url.pathname = url.pathname.replace(/\/+$/, '') + `/ws/${endpoint}`;
  return url.href;
}

const kinds = new Set(['queued', 'running', 'waiting', 'acquired', 'released', 'request',
  'response', 'timeout', 'retry', 'backoff', 'completed', 'failed', 'cancelled', 'signal']);
const finished = new Set(['completed', 'failed', 'cancelled']);

export function parseEvent(raw, previous) {
  const event = JSON.parse(raw);
  const {kind, seq, elapsed_ms, task, detail} = event;
  if (kind === 'done' || (kind === 'error' && typeof detail === 'string')) return event;
  if (!kinds.has(kind) || seq !== (previous?.seq ?? 0) + 1 ||
      !Number.isFinite(elapsed_ms) || elapsed_ms < (previous?.elapsed_ms ?? 0) ||
      typeof task !== 'string' || typeof detail !== 'string') {
    throw new Error('Invalid or out-of-order event');
  }
  return event;
}

// Derive each frame from the immutable prefix. A release during cleanup must
// remove ownership without resurrecting a failed or cancelled task.
export function snapshot(events, ended) {
  const tasks = new Map();
  const owners = new Set();
  let signal = '';
  for (const event of events) {
    const {task, kind, detail} = event;
    if (kind === 'signal') signal = detail;
    if (kind === 'released' || kind === 'waiting' || finished.has(kind)) owners.delete(task);
    if (finished.has(tasks.get(task)?.kind)) continue;
    if (kind === 'acquired') owners.add(task);
    tasks.set(task, event);
  }
  if (ended) {
    owners.clear();
    for (const [id, event] of tasks) {
      if (!finished.has(event.kind)) tasks.delete(id);
    }
  }
  const waiting = [...tasks.values()].filter(e => e.kind === 'queued' || e.kind === 'waiting');
  return {tasks, owners: [...owners], waiting: waiting.map(e => e.task), signal};
}
