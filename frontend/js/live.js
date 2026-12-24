import {parseEvent, snapshot, socketUrl} from './trace.js';

const $ = id => document.getElementById(id);
const form = $('settings');
const scenario = form.elements.scenario;
const hints = {
  http: 'Send requests to a temporary local server. Try a timeout shorter than the latency.',
  semaphore: 'Each request needs a permit. Try five requests with three permits.',
  lock: 'Only the owner can update the shared resource. Watch the other tasks wait.',
  event: 'Setting the event wakes waiters. Clearing it makes new waiters block again.',
  condition: 'Waiters release the lock, then reacquire it to check the predicate after notification.'
};
const network = name => name === 'http' || name === 'semaphore';
function configure() {
  const http = network(scenario.value);
  if (!$('log').childElementCount) renderSync([], {tasks: new Map(), owners: [], waiting: [], signal: ''}, scenario.value);
  $('hint').textContent = hints[scenario.value];
  $('count-label').textContent = http ? 'Requests' : 'Tasks';
  for (const input of form.querySelectorAll('input')) {
    const hide = !http && !['requests', 'latency_ms'].includes(input.name);
    input.disabled = hide;
    input.parentElement.hidden = hide;
  }
}
let socket, deadline, timer, config;
let events = [];
let position = 0;
let pendingFrame = 0;
const cards = new Map();
const packets = $('packets');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let painted = 0;
function renderTraffic(prefix, visible) {
  $('network').hidden = !visible;
  if (!visible) return;
  let sent = 0, received = 0, expired = 0;
  for (const {kind} of prefix) {
    if (kind === 'request') sent++;
    if (kind === 'response') received++;
    if (kind === 'timeout') expired++;
  }
  $('traffic').textContent = `Sent: ${sent} · Received: ${received} · Timeouts: ${expired}`;
  if (!reduced.matches) {
    const lanes = {request: 0, response: 0};
    for (const {kind, task} of prefix.slice(painted)) {
      if (kind !== 'request' && kind !== 'response') continue;
      const out = kind === 'request';
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('cy', out ? 85 : 103);
      dot.setAttribute('r', 4);
      dot.dataset.task = task;
      dot.dataset.direction = kind;
      packets.append(dot);
      const motion = dot.animate([160, 340].map(x => ({transform:`translateX(${x}px)`})), {
        duration: 320, delay: lanes[kind]++ * 24, direction: out ? 'normal' : 'reverse', fill: 'backwards'
      });
      motion.onfinish = () => dot.remove();
    }
  }
  painted = position;
}

// Rebuild the synchronization object from the selected trace prefix, never a timer.
function renderSync(prefix, {tasks, owners, waiting, signal}, name) {
  const figure = $('network');
  const isNetwork = network(name);
  const current = prefix.at(-1);
  figure.hidden = false;
  figure.dataset.scenario = name;
  figure.dataset.direction = ['request', 'response'].includes(current?.kind) ? current.kind : '';
  $('current-action').textContent = current ? explainEvent(current) : events.length
    ? 'Press Step to see which task starts first.'
    : 'Waiting for the first task to start.';
  $('traffic-routes').setAttribute('display', isNetwork ? 'inline' : 'none');
  $('route-key').hidden = !isNetwork;
  $('sync-explanation').hidden = isNetwork && name !== 'semaphore';
  $('server').setAttribute('display', isNetwork ? 'inline' : 'none');
  $('sync-object').setAttribute('display', isNetwork ? 'none' : 'inline');
  $('sync-lock').setAttribute('display', name === 'event' ? 'none' : 'inline');
  $('sync-signal').setAttribute('display', name === 'event' ? 'inline' : 'none');
  // SVG does not consistently implement the HTML hidden attribute.
  $('sync-object').removeAttribute('hidden');
  $('sync-signal').removeAttribute('hidden');
  const svg = figure.querySelector('svg');
  svg.setAttribute('viewBox', isNetwork ? '0 0 480 156' : '0 -24 480 180');
  $('target-label').textContent = isNetwork ? 'Local server' : name === 'event' ? 'Event flag' : name === 'condition' ? 'Condition' : 'Shared lock';
  if (isNetwork) {
    if (name === 'semaphore') $('sync-explanation').textContent = `Permit holders: ${owners.join(', ') || 'none'}. Each request must acquire a permit before sending; releasing it lets another task proceed. Queued or waiting: ${waiting.join(', ') || 'none'}.`;
    svg.setAttribute('aria-label', 'Python client on the left, local HTTP server on the right. Requests travel right and responses travel left.');
    return;
  }
  const raised = name === 'event' ? signal.startsWith('Event.set()') : owners.length > 0;
  figure.dataset.active = String(raised);
  figure.dataset.ready = String(name === 'condition' && signal.includes('ready = True'));
  const counter = prefix.filter(e => e.kind === 'running' && e.detail.startsWith('Write counter')).at(-1)?.detail.match(/counter = (\d+)/)?.[1] ?? '0';
  const state = name === 'event' ? `Flag ${raised ? 'set · waiters may pass' : 'clear · waiters block'}` : `Owner: ${owners.join(', ') || 'none'}${name === 'lock' ? ` · Counter: ${counter}` : ` · ready = ${signal.includes('ready = True') ? 'True' : 'False'}`}`;
  const caption = `${state} · Waiting: ${waiting.length}`;
  const waiters = waiting.join(', ') || 'none';
  $('sync-explanation').textContent = name === 'event'
    ? `An event has no owner. ${raised ? 'The flag is set, so tasks may pass wait().' : 'The flag is clear, so tasks reaching wait() pause until it is set.'} Queued or waiting: ${waiters}.`
    : `${owners.length ? `${owners.join(', ')} holds the lock; other tasks cannot enter yet.` : 'No task holds the lock; a task may acquire it.'} ${name === 'condition' ? 'A task waiting for ready releases the lock. A notification wakes it, but it must reacquire the lock and check ready before continuing.' : 'A waiting task pauses until it can acquire the lock; only the owner may update the counter.'} Queued or waiting: ${waiters}. Solid task tiles mark owners; dashed tiles mark queued or waiting tasks.`;
  $('traffic').textContent = caption;
  svg.setAttribute('aria-label', `${$('target-label').textContent}. ${caption}. Stacked plates lift only while the resource is held or the event is set.`);
  const root = $('sync-waiters');
  const ids = new Set(tasks.keys());
  for (const tile of [...root.children]) if (!ids.has(tile.dataset.task)) tile.remove();
  let index = 0;
  for (const [task, event] of tasks) {
    let tile = [...root.children].find(el => el.dataset.task === task);
    if (!tile) {
      tile = document.createElementNS(svg.namespaceURI, 'g');
      tile.dataset.task = task;
      // Static SVG template only; trace task names are assigned via textContent.
      tile.innerHTML = '<path class="task-edge" d="M1 0H33V4L19 11Q17 12 15 11L1 4Z"/><path class="task-top" d="M2-1 15-7.5Q17-8.5 19-7.5L32-1Q34 0 32 1L19 7.5Q17 8.5 15 7.5L2 1Q0 0 2-1Z"/><text x="17" y="23" text-anchor="middle" stroke="none" font-size="11" fill="currentColor"></text>';
      tile.querySelector('text').textContent = task;
      root.append(tile);
    }
    tile.dataset.state = owners.includes(task) ? 'owner' : event.kind;
    tile.style.transform = `translate(${192 + index % 3 * 40}px, ${10 + Math.floor(index / 3) * 36}px)`;
    tile.setAttribute('aria-label', `${task}: ${owners.includes(task) ? 'owns the lock' : event.kind}`);
    index++;
  }
}

const embedded = window.parent !== window && window.frameElement?.closest('.frame-wrap');
if (embedded) {
  document.body.classList.add('embedded');
  window.tracePlayback = action => {
    if (socket || !events.length) return;
    if (action === 'reset') seek(0);
    if (action === 'back' && position > 0) seek(position - 1);
    if (action === 'next' && position < events.length) {
      position++;
      render();
    }
  };
}

function explainEvent(event) {
  if (!event) return 'Press Step or Play to review the recorded events.';
  const {task, kind, detail} = event;
  const action = {
    queued: 'joins the queue', running: 'runs its next instruction',
    waiting: 'pauses until it can continue', acquired: 'gets access to the shared resource',
    released: 'releases the resource for another task', request: 'sends an HTTP request',
    response: 'receives an HTTP response', timeout: 'reaches its deadline before a response arrives',
    retry: 'schedules another attempt', backoff: 'waits before retrying',
    completed: 'finishes successfully', failed: 'cannot finish', cancelled: 'stops after cancellation',
    signal: 'changes the synchronization state'
  }[kind];
  return `${task} ${action || kind}: ${detail.replace(/[.!]+$/, '')}.`;
}

function render(manual = false) {
  cancelAnimationFrame(pendingFrame);
  pendingFrame = 0;
  const busy = Boolean(socket);
  if (embedded) window.parent.postMessage({
    source: 'asyncio-stepper', type: 'progress', current: position,
    total: events.length, busy, manual: manual === true
  }, location.origin);
  $('back').disabled = busy || position === 0;
  $('forward').disabled = busy || position === events.length;
  $('play').disabled = $('seek').disabled = busy || !events.length;
  $('play').textContent = timer ? 'Pause' : position && position < events.length ? 'Resume' : 'Replay';
  $('seek').max = events.length;
  $('seek').value = position;
  const prefix = events.slice(0, position);
  const time = prefix.at(-1)?.elapsed_ms ?? 0;
  $('position').textContent = `${position} / ${events.length} · ${time} ms`;
  if (!config) return;

  const {tasks, owners, waiting, signal} = snapshot(prefix, !busy && position === events.length);
  const name = config.scenario;
  renderSync(prefix, {tasks, owners, waiting, signal}, name);
  if (network(name)) renderTraffic(prefix, true);
  const resources = [];
  if (network(name)) {
    resources.push(`Permits occupied: ${owners.length}/${config.concurrency} (${owners.join(', ') || 'none'})`);
  } else if (name !== 'event') {
    resources.push(`Lock owner: ${owners.join(', ') || 'none'}`);
  }
  resources.push(`Queued or waiting: ${waiting.join(', ') || 'none'}`);
  if (signal) resources.push(`Last signal: ${signal}`);
  $('resources').textContent = resources.join(' · ');
  for (const [name, card] of cards) {
    if (tasks.has(name)) continue;
    card.remove();
    cards.delete(name);
  }
  for (const {task, kind, detail} of tasks.values()) {
    let card = cards.get(task);
    if (!card) {
      card = document.createElement('article');
      card.append(document.createElement('span'), document.createElement('p'));
      cards.set(task, card);
      $('tasks').append(card);
    }
    if (card.dataset.kind !== kind) {
      card.dataset.kind = kind;
      card.firstChild.textContent = `${task} · ${kind}`;
    }
    if (card.lastChild.textContent !== detail) card.lastChild.textContent = detail;
  }
  const log = $('log');
  log.firstElementChild?.removeAttribute('aria-current');
  while (log.childElementCount > position) log.firstElementChild.remove();
  for (const event of prefix.slice(log.childElementCount)) {
    const row = document.createElement('li');
    row.dataset.kind = event.kind;
    row.textContent = `#${event.seq} +${event.elapsed_ms} ms · ${event.task} ${event.kind} — ${event.detail}`;
    log.prepend(row);
  }
  log.firstElementChild?.setAttribute('aria-current', 'step');
}

function seek(index, manual = false) {
  packets.replaceChildren();
  painted = index;
  clearInterval(timer);
  timer = null;
  position = index;
  render(manual);
}
$('back').onclick = () => seek(position - 1);
$('forward').onclick = () => seek(position + 1);
$('seek').oninput = e => seek(e.target.valueAsNumber, true);
$('play').onclick = () => {
  if (timer) return seek(position);
  if (position === events.length) seek(0);
  timer = setInterval(() => {
    if (++position === events.length) seek(position);
    else render();
  }, 220);
  render();
};

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function notifyStudio(type) {
  if (embedded) window.parent.postMessage({ source: 'asyncio-live', type }, location.origin);
}
function finish(message, error = false, complete = false) {
  clearTimeout(deadline);
  if (error) notifyStudio('failed');
  else if (complete) notifyStudio('complete');
  const previous = socket;
  socket = null;
  previous?.close();
  form.querySelector('fieldset').disabled = false;
  $('run').hidden = false;
  $('cancel').hidden = true;
  status(message, error);
  if (!complete) {
    packets.replaceChildren();
    painted = position;
  }
  render();
}
$('cancel').onclick = () => finish('Run cancelled.');
function pauseLive() {
  if (socket) finish('Disconnected.');
  seek(position);
}
window.addEventListener('pagehide', pauseLive);
window.addEventListener('studio-hide', pauseLive);

form.onsubmit = e => {
  e.preventDefault();
  if (socket) return;
  let ws;
  try {
    ws = new WebSocket(socketUrl(window.ASYNCIO_API_URL, location));
  } catch {
    status('Live Python needs a valid API address. Use HTTPS outside local development.', true);
    return;
  }
  socket = ws;
  config = {scenario: scenario.value};
  for (const input of form.querySelectorAll('input:enabled')) config[input.name] = input.valueAsNumber;
  form.querySelector('fieldset').disabled = true;
  $('cancel').hidden = false;
  $('run').hidden = true;
  $('title').textContent = `${scenario.selectedOptions[0].textContent} · execution trace`;
  $('log').replaceChildren();
  events = [];
  seek(0);
  status('Connecting…');
  deadline = setTimeout(() => finish('Connection timed out.', true), 60000);
  ws.onopen = () => {
    if (socket !== ws) return;
    notifyStudio('connected');
    status('Recording live events…');
    ws.send(JSON.stringify(config));
  };
  ws.onmessage = ({data}) => {
    if (socket !== ws) return;
    let event;
    try {
      event = parseEvent(data, events.at(-1));
    } catch {
      finish('Invalid or out-of-order event. Recording stopped.', true);
      return;
    }
    if (event.kind === 'error') return finish(event.detail, true);
    if (event.kind === 'done') return finish('Recording complete. Replay runs locally.', false, true);
    events.push(event);
    position = events.length;
    // Keep every event, but paint bursts only once per display frame.
    if (!pendingFrame) pendingFrame = requestAnimationFrame(render);
  };
  ws.onerror = ws.onclose = () => {
    if (socket === ws) finish('Connection lost. Check the Python service and try again.', true);
  };
};
scenario.onchange = configure;
configure();
render();
