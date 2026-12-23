// Construct Design Layer Stack adapted to the stepper: the program, not an idle
// demo, opens the plates. All labels and motion are projections of the current DOM.
function createExecutionFlow() {
  const root = document.querySelector('.container');
  const figure = document.createElement('figure');
  figure.className = 'execution-flow';
  figure.dataset.workspaceUi = '';
  const sandbox = !!document.getElementById('sb-source');
  const sync = location.pathname.endsWith('example_1.html');
  const pool = location.pathname.endsWith('example_6.html');

  // Only fixed SVG and static labels here; program data goes through textContent.
  figure.innerHTML = `<svg viewBox="0 0 460 112" aria-hidden="true">
    <defs><use id="slab" href="img/devices.svg#plate"/></defs>
    <path d="M89 61H373" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="3 4"/>
    <path class="flow-arrow" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    <use href="img/devices.svg#shadow" x="230" y="78"/>
    <use href="img/devices.svg#shadow" x="396" y="75"/>
    <g class="flow-pulses"></g>
    <use href="img/devices.svg#laptop" transform="translate(-6 0) scale(.71)"/>
    <g transform="translate(230 65)">
      <use href="#slab"/><use href="#slab" class="flow-middle"/>
      <g class="flow-top"><use href="#slab"/><g transform="scale(1 .5)" fill="none" stroke="#333" stroke-width="3"><path d="M-18 0a18 18 0 1 1 5 13M-25 1l7 7 8-7"/></g></g>
    </g>
    <g transform="translate(396 62)"><use href="#slab"/>
      <use class="flow-timer" href="img/devices.svg#timer" transform="matrix(1 .38 0 1 0 -18)"/>
      <g class="flow-worker"><use href="img/devices.svg#rack" y="-14"/><use href="img/devices.svg#rack" y="-28"/></g>
      <g class="flow-lock" transform="matrix(.88 .33 0 .85 0 -11)">
        <path class="shackle" d="M-13 0v-24a13 13 0 0 1 26 0v14" stroke="#aaa" stroke-width="6" stroke-linecap="round" fill="none"/>
        <use href="img/devices.svg#lock-body"/>
      </g>
      <g class="flow-signal" stroke="#aaa" fill="none" stroke-width="4" stroke-linecap="round">
        <path d="M0 0v-30"/><circle cy="-30" r="6" fill="currentColor"/>
        <path d="M-11-41a16 16 0 0 0 0 22m22 0a16 16 0 0 0 0-22M-19-49a27 27 0 0 0 0 38m38 0a27 27 0 0 0 0-38"/>
      </g>
    </g>
  </svg>
  <figcaption>
    <div>Your code<span></span></div>
    <div>${sync ? 'Main thread' : 'Event loop'}<span></span></div>
    <div><b></b><span></span></div>
  </figcaption>
  <p class="flow-story step-caption" role="status" aria-atomic="true"></p>`;
  root.prepend(figure);
  const labels = figure.querySelectorAll('figcaption span');
  const story = figure.querySelector('.flow-story');
  const arrow = figure.querySelector('.flow-arrow');
  const title = card => card.querySelector('h3').textContent;
  const pulses = figure.querySelector('.flow-pulses');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const cards = pane => [...root.querySelectorAll(`#${pane}-column > .card:not([data-ghost])`)];
  let previous = 0, mockHttp;
  function pulse(from, to) {
    if (reduced.matches) return;
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('cy', 61);
    dot.setAttribute('r', 4);
    dot.setAttribute('fill', 'currentColor');
    pulses.append(dot);
    dot.animate([from, to].map(x => ({ transform:`translateX(${x}px)` })), {
      duration: 280, easing:'ease-in-out'
    }).onfinish = () => dot.remove();
  }
  return (step, total, note) => {
    figure.hidden = !total;
    const loop = cards('loop');
    const io = cards('io');
    const active = io.filter(card => card.matches('.IO-status'));
    const complete = io.find(card => card.matches('.complete-status'));
    if (!step && sandbox) mockHttp = document.getElementById('sb-code-lines').textContent.includes('http_get(');
    const resource = sandbox && loop.find(card => /^(Lock|Event|Condition|Semaphore)\(/.test(card.querySelector('h3').textContent));
    const task = loop.find(card => card !== resource && card.classList.contains('running-status'));
    const work = io.map(card => card.textContent).join(' ');
    const blocked = active.some(card => /blocking/i.test(title(card))) || loop.some(card => card.matches('.running-status') && title(card).startsWith('time.sleep('));
    const name = resource ? resource.querySelector('h3').textContent.split('(')[0] : '';
    let endpoint = 'Timer', device = 'timer';
    if (/GET /.test(work) || (mockHttp && !io.length)) { endpoint = 'Mock server'; device = 'worker'; }
    else if (pool || /thread pool/i.test(work)) {
      endpoint = /process:/i.test(work) ? 'Process' : /thread[: ]/i.test(work) ? 'Thread' : 'Workers';
      device = 'worker';
    } else if (name && !io.length) {
      endpoint = name;
      device = name === 'Event' || name === 'Condition' ? 'signal' : 'lock';
    } else if (sandbox && !io.length && !blocked) endpoint = 'Local I/O';
    figure.dataset.device = device;
    figure.classList.toggle('engaged', !!resource && resource.matches('.running-status'));
    const done = step === total;
    const ready = loop.filter(card => card !== resource && card.matches('.ready-status'));
    const waiting = loop.some(card => card.matches('.suspended-status'));
    const resourceVisible = resource && endpoint === name;
    const target = active.at(-1);
    const waking = complete && title(complete).match(/^Timer: Wakes (.+)/)?.[1];
    figure.querySelector('figcaption b').textContent = endpoint;
    labels[0].textContent = !step ? 'Ready' : done ? 'Finished' : blocked ? 'Paused' : task ? title(task) : waiting ? 'Waiting' : 'Running';
    labels[1].textContent = done || !step ? 'Idle' : blocked ? 'Blocked' : sync ? 'Running' : ready.length ? `${ready.length} ready` : task ? 'Running task' : waiting ? 'Waiting' : note?.includes('starts the event loop') ? 'Starting' : 'Idle';
    labels[2].textContent = done ? 'Idle' : blocked ? 'Counting down' : resourceVisible ? (resource.matches('.running-status') ? 'Active' : 'Available') : active.length ? `${active.length} in progress` : complete ? 'Done' : 'Idle';

    // Keep the direction visible after the pulse, including on Back and reduced motion.
    let direction = '', focus = 0;
    let text = note;
    if (!step) text = sync ? 'Your code runs one call at a time. A sleep pauses the whole program.' : 'The event loop picks a task to run. When it pauses, another ready task can take a turn.';
    else if (done) text = 'Finished. There are no more steps to run.';
    else if (blocked) {
      text = sync ? 'The timer must finish before the next line can run.' : 'This sleep blocks the event loop. No other task can run until it ends.';
      focus = 1;
    } else if (complete) {
      direction = 'return';
      focus = 2;
      text = waking ? `The timer has expired. ${waking} can now rejoin the queue.` : sync ? 'The wait is over. Python can continue.' : `${title(complete)} has finished. The event loop can resume the waiting task.`;
    } else if (target && (!task || /registers a timer|worker starts|HTTP request starts/.test(note))) {
      focus = 2;
      direction = 'wait';
      const sleeper = title(target).match(/^Timer: Wakes (.+)/)?.[1];
      const next = ready.length ? `${title(ready[0])} is ready to run.` : 'Other tasks can still run.';
      text = sleeper ? `${sleeper} waits for its timer. ${next}` : `${title(target)} is in progress. ${next}`;
    } else if (task && active.length) {
      focus = 0;
      direction = 'run';
      const job = title(target);
      const sleeper = job.match(/^Timer: Wakes (.+)/)?.[1];
      const worker = job.match(/^(?:Thread|Process): (.+)/)?.[1];
      const background = sleeper ? `${sleeper} waits for its timer` : worker ? `${worker} runs in a worker` : `${job} continues`;
      text = `${title(task)} runs while ${background}.`;
    } else if (!sync && ready.length && !task) {
      focus = 1;
      text = `${title(ready[0])} is ready. The event loop can give it the next turn.`;
    } else if (task && /gives control/.test(note)) direction = 'run';
    else if (/joins the queue|schedules a coroutine|starts the event loop/.test(note)) { direction = 'queue'; focus = 1; }
    else if (resourceVisible) focus = 2;
    if (story.textContent !== text) story.textContent = text;
    labels.forEach((label, i) => label.parentNode.classList.toggle('current', i === focus));
    figure.classList.toggle('stack-open', !sync && !blocked && !!step && !done && !!(task || ready.length));
    const route = { queue:[126,176], run:[176,126], wait:[283,345], return:[345,283] }[direction];
    pulses.replaceChildren();
    arrow.removeAttribute('d');
    if (route) {
      const [from, to] = route;
      const tail = to + (from < to ? -7 : 7);
      arrow.setAttribute('d', `M${from} 61H${to}M${tail} 55L${to} 61 ${tail} 67`);
      if (step > previous && direction !== figure.dataset.direction) pulse(from, to);
    }
    figure.dataset.direction = direction;
    previous = step;
  };
}
