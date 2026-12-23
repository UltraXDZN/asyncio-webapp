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
  $('hint').textContent = hints[scenario.value];
  $('count-label').textContent = http ? 'Requests' : 'Tasks';
  for (const input of form.querySelectorAll('input')) {
    const hide = !http && !['requests', 'latency_ms'].includes(input.name);
    input.disabled = hide;
    input.parentElement.hidden = hide;
  }
}
scenario.onchange = configure;
configure();

let socket, deadline, timer, config;
let events = [];
let position = 0;

function render() {
  const busy = Boolean(socket);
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
  const resources = [];
  if (network(name)) {
    resources.push(`Permits occupied: ${owners.length}/${config.concurrency} (${owners.join(', ') || 'none'})`);
  } else if (name !== 'event') {
    resources.push(`Lock owner: ${owners.join(', ') || 'none'}`);
  }
  resources.push(`Queued or waiting: ${waiting.join(', ') || 'none'}`);
  if (signal) resources.push(`Last signal: ${signal}`);
  $('resources').textContent = resources.join(' · ');
  $('tasks').replaceChildren();
  for (const {task, kind, detail} of tasks.values()) {
    const card = document.createElement('article');
    card.dataset.kind = kind;
    card.textContent = `${task} · ${kind}`;
    const description = document.createElement('p');
    description.textContent = detail;
    card.append(description);
    $('tasks').append(card);
  }
  const log = $('log');
  while (log.childElementCount > position) log.lastChild.remove();
  for (const event of prefix.slice(log.childElementCount)) {
    const row = document.createElement('li');
    row.dataset.kind = event.kind;
    row.textContent = `#${event.seq} +${event.elapsed_ms} ms · ${event.task} ${event.kind} — ${event.detail}`;
    log.append(row);
  }
  log.scrollTop = log.scrollHeight;
}

function seek(index) {
  clearInterval(timer);
  timer = null;
  position = index;
  render();
}
$('back').onclick = () => seek(position - 1);
$('forward').onclick = () => seek(position + 1);
$('seek').oninput = e => seek(e.target.valueAsNumber);
$('play').onclick = () => {
  if (timer) return seek(position);
  if (position === events.length) position = 0;
  timer = setInterval(() => {
    if (++position === events.length) seek(position);
    else render();
  }, 500);
  render();
};

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function finish(message, error = false) {
  clearTimeout(deadline);
  const previous = socket;
  socket = null;
  previous?.close();
  form.querySelector('fieldset').disabled = false;
  $('run').hidden = false;
  $('cancel').hidden = true;
  status(message, error);
  render();
}
$('cancel').onclick = () => finish('Run cancelled.');
window.addEventListener('pagehide', () => {
  if (socket) finish('Disconnected.');
  seek(position);
});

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
    if (event.kind === 'done') return finish('Recording complete. Replay runs locally.');
    events.push(event);
    position = events.length;
    render();
  };
  ws.onerror = ws.onclose = () => {
    if (socket === ws) finish('Connection lost. Check the Python service and try again.', true);
  };
};
render();
