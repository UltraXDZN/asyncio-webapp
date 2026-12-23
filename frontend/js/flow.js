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
  const plate = `<path fill="#444" d="M-42 0 0 21 42 0v8L0 29-42 8Z"/><path fill="#888" d="M0 21 42 0v8L0 29Z"/><path fill="url(#alloy)" d="M-42 0 0-21 42 0 0 21Z"/><path stroke="white" stroke-width="2" d="M-33 9l8 4"/>`;
  // Only fixed SVG and static labels here; program data goes through textContent.
  figure.innerHTML = `<svg viewBox="0 0 460 112" aria-hidden="true">
    <defs>
      <linearGradient id="alloy" x2="1" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#999"/></linearGradient>
      <linearGradient id="glass" x2="1" y2="1"><stop stop-color="#444"/><stop offset="1" stop-color="#101010"/></linearGradient>
      <g id="slab" stroke="#555" stroke-width=".8" stroke-linejoin="round">${plate}</g>
    </defs>
    <path d="M89 61H373" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="3 4"/>
    <path d="M151 57l7 4-7 4m153-8 7 4-7 4" fill="none" stroke="currentColor" stroke-width="1.6"/>
    <g fill="currentColor" opacity=".1"><path d="M6 62l48-24 75 37-48 24Z"/><path d="M180 72l50-25 50 25-50 25Z"/><path d="M346 72l50-25 50 25-50 25Z"/></g>
    <g class="flow-pulses"></g>
    <g transform="translate(-6 0) scale(.71)" stroke="#555" stroke-linejoin="round">
      <path fill="#777" d="M24 89l90 45 58-29v-5L24 84Z"/>
      <path fill="url(#alloy)" d="M24 84l90 45 58-29-90-45Z"/>
      <path fill="url(#glass)" stroke="url(#alloy)" stroke-width="3" d="M82 55l5-52 90 45-5 52Z"/>
      <g transform="matrix(1 .5 -.075 .8 97 19)" stroke="white" stroke-width="2.4" stroke-linecap="round">
        <path d="M0 0l5 4-5 4M10 8h7M0 19h12m6 0h25M8 28h23m6 0h19M8 37h10"/>
        <path class="flow-cursor" d="M24 37h40"/>
      </g>
      <g transform="matrix(1 .5 -1 .5 82 61)"><path d="M0 0h77M0 6h77M0 12h77M0 18h77" stroke="#484848" stroke-width="4" stroke-dasharray="6 1"/><rect x="26" y="25" width="26" height="13" rx="2" fill="#bbb"/></g>
    </g>
    <g transform="translate(230 65)">
      <use href="#slab"/><use href="#slab" class="flow-middle"/>
      <g class="flow-top"><use href="#slab"/><g transform="scale(1 .5)" fill="none" stroke="#333" stroke-width="3"><path d="M-18 0a18 18 0 1 1 5 13M-25 1l7 7 8-7"/></g></g>
    </g>
    <g transform="translate(396 62)"><use href="#slab"/>
      <g class="flow-timer" transform="matrix(1 .38 0 1 0 -18)">
        <circle cx="6" cy="-4" r="27" fill="#777" stroke="#aaa"/><circle r="27" fill="url(#glass)" stroke="url(#alloy)" stroke-width="3"/>
        <circle r="21" fill="none" stroke="#aaa" stroke-dasharray="2 9" stroke-width="3"/><path stroke="white" stroke-width="3" fill="none" d="M0-15V0l10 5"/>
      </g>
      <g class="flow-worker"><use href="#slab" y="-14"/><use href="#slab" y="-28"/><path fill="#333" d="M-19-28 0-38 19-28 0-18Z"/></g>
      <g class="flow-lock" transform="matrix(1 .38 0 1 0 -18)">
        <path class="shackle" d="M-13 0v-24a13 13 0 0 1 26 0V0" stroke="#aaa" stroke-width="6" fill="none"/>
        <path fill="#666" d="M-22-12l10-8h44v32l-10 8Z"/><rect x="-22" y="-12" width="44" height="32" rx="4" fill="url(#alloy)"/>
        <circle cy="1" r="4" fill="#333"/><path stroke="#333" stroke-width="4" d="M0 1v10"/>
      </g>
      <g class="flow-signal" stroke="#aaa" fill="none" stroke-width="4">
        <path d="M0 0v-30"/><circle cy="-30" r="6" fill="currentColor"/>
        <path d="M-11-41a16 16 0 0 0 0 22m22 0a16 16 0 0 0 0-22M-19-49a27 27 0 0 0 0 38m38 0a27 27 0 0 0 0-38"/>
      </g>
    </g>
  </svg>
  <figcaption><span>Python</span><span>${sync ? 'Main thread' : 'Event loop'}</span><span></span></figcaption>`;
  root.prepend(figure);
  const labels = figure.querySelectorAll('figcaption span');
  const pulses = figure.querySelector('.flow-pulses');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const cards = pane => [...root.querySelectorAll(`#${pane}-column > .card:not([data-ghost])`)];
  let previous = 0, pending = new Set(), running, resourceState, mockHttp;
  function pulse(from, to, delay = 0) {
    if (reduced.matches) return;
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('cy', 61);
    dot.setAttribute('r', 4);
    dot.setAttribute('fill', 'currentColor');
    pulses.append(dot);
    dot.animate([from, to].map(x => ({ transform:`translateX(${x}px)` })), {
      duration: 280, delay, easing:'ease-in-out'
    }).onfinish = () => dot.remove();
  }
  return (step, total) => {
    figure.hidden = !total;
    const loop = cards('loop');
    const io = cards('io');
    const active = new Set(io.filter(card => card.classList.contains('IO-status')));
    if (!step && sandbox) mockHttp = document.getElementById('sb-code-lines').textContent.includes('http_get(');
    const resource = sandbox && loop.find(card => /^(Lock|Event|Condition|Semaphore)\(/.test(card.querySelector('h3').textContent));
    const task = loop.find(card => card !== resource && card.classList.contains('running-status'));
    const work = io.map(card => card.textContent).join(' ');
    const blocked = /blocking/i.test(work) || loop.some(card => card.matches('.running-status') && card.querySelector('h3').textContent.startsWith('time.sleep('));
    const state = resource ? resource.querySelector('.card-body').textContent : '';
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
    figure.classList.toggle('stack-open', !!step && step < total && !!(task || active.size));
    labels[0].textContent = !step ? 'Python' : step === total ? 'Finished' : blocked && sync ? 'Blocked' : 'Python';
    labels[1].textContent = sync ? 'Main thread' : blocked ? 'Loop blocked' : loop.length ? `Event loop · ${loop.length}` : 'Event loop';
    labels[2].textContent = active.size ? `${endpoint} · ${active.size}` : endpoint;
    if (step <= previous || step === total) pulses.replaceChildren();
    else {
      let delay = 0;
      if (state && state !== resourceState && !io.length && !mockHttp) pulse(230,396);
      for (const card of active) if (!pending.has(card)) pulse(230, 396, delay++ * 35);
      for (const card of pending) if (!active.has(card)) pulse(396, 230, delay++ * 35);
      if (running !== task || step === 1) pulse(task || !running ? 66 : 230, task || !running ? 230 : 66);
      if (!reduced.matches) figure.querySelector('.flow-cursor').animate([{opacity:0}, {opacity:1}], 180);
    }
    previous = step;
    resourceState = state;
    pending = active;
    running = task;
  };
}
