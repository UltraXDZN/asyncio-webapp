import { socketUrl } from './trace.js';

(() => {
  const $ = id => document.getElementById(id);
  const stage = document.querySelector('.frame-wrap');
  // Give the active frame scroll clearance below the centered controls.
  const dock = stage.querySelector('.playback-overlay');
  function positionDock() {
    const frame = $('stage-frame');
    const doc = frame?.contentDocument;
    if (!doc?.documentElement) return;
    doc.documentElement.style.setProperty('--dock-height', `${dock.offsetHeight}px`);
  }
  const sizes = new ResizeObserver(positionDock);
  sizes.observe(dock);
  stage.addEventListener('load', positionDock, true);
  new MutationObserver(positionDock).observe(stage, {subtree:true, attributes:true, attributeFilter:['id']});
  const palette = $('palette');
  const query = $('query');
  const matches = $('matches');
  const toggle = $('toggle-nav');
  const full = $('fullscreen');
  const narrow = matchMedia('(max-width: 900px)');
  // Construct Design AppSidebar and Tooltip Follow, adapted to the native DOM.
  const nav = $('sidebar');
  const items = [...nav.querySelectorAll('.example-btn')];
  const tip = document.querySelector('.asb-tip');
  for (const item of items) item.setAttribute('aria-label', item.dataset.tooltip || item.textContent);
  for (const button of document.querySelectorAll('.controls button[title]')) {
    button.dataset.tooltip = button.title;
    button.removeAttribute('title');
  }
  let stretch, delay, warmUntil = 0;
  function alignSelection() {
    const active = nav.querySelector('.active');
    if (!active || !nav.offsetWidth) return;
    nav.style.setProperty('--hy', `${active.offsetTop}px`);
    nav.style.setProperty('--hh', `${active.offsetHeight}px`);
  }
  nav.addEventListener('selectionchange', () => {
    alignSelection();
    nav.dataset.go = '1';
    clearTimeout(stretch);
    stretch = setTimeout(() => delete nav.dataset.go, 150);
  });
  const resize = new ResizeObserver(alignSelection);
  items.forEach(item => resize.observe(item));
  nav.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '[') toggle.click();
    const i = items.indexOf(e.target);
    if (i < 0 || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  });
  function hideTip() {
    clearTimeout(delay);
    if (!tip.hidden) warmUntil = performance.now() + 300;
    tip.hidden = true;
  }
  function showTip(item, keyboard) {
    clearTimeout(delay);
    const show = () => {
      const box = item.getBoundingClientRect();
      if (!box.width) return hideTip();
      tip.textContent = item.dataset.tooltip || item.getAttribute('aria-label') || item.textContent;
      tip.hidden = false;
      const rail = nav.contains(item);
      const x = rail ? nav.getBoundingClientRect().right + 6 : box.left + (box.width - tip.offsetWidth) / 2;
      tip.style.left = `${Math.max(6, Math.min(x, innerWidth - tip.offsetWidth - 6))}px`;
      tip.style.top = `${rail ? box.top + (box.height - tip.offsetHeight) / 2 : box.top - tip.offsetHeight - 10}px`;
    };
    if (keyboard || !tip.hidden || performance.now() < warmUntil) show();
    else delay = setTimeout(show, 450);
  }
  for (const group of [nav, document.querySelector('.controls')]) {
    group.addEventListener('pointerover', e => {
      const item = e.target.closest('.example-btn, .ctrl-btn');
      if (e.pointerType === 'touch' || item?.contains(e.relatedTarget)) return;
      const label = item?.querySelector('.example-title');
      if (item && (!label || document.body.classList.contains('collapsed') || label.scrollWidth > label.clientWidth)) showTip(item, false);
      else hideTip();
    });
    group.addEventListener('pointerout', e => {
      const item = e.target.closest('button');
      if (item && !item.contains(e.relatedTarget) && !e.relatedTarget?.closest?.('.example-btn, .ctrl-btn')) hideTip();
    });
    group.addEventListener('focusin', e => {
      if (e.target.matches('.example-btn:focus-visible, .ctrl-btn:focus-visible')) showTip(e.target, true);
    });
    group.addEventListener('focusout', hideTip);
    group.addEventListener('click', hideTip, true);
  }
  nav.addEventListener('scroll', hideTip);
  window.addEventListener('resize', hideTip);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hideTip(); });
  function read(name) {
    try { return localStorage.getItem('studio.' + name); } catch { return null; }
  }
  function save(name, value) {
    try { localStorage.setItem('studio.' + name, value); } catch { /* session only */ }
  }

  function sidebar(open) {
    hideTip();
    document.body.classList.toggle('collapsed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.title = open ? 'Collapse sidebar' : 'Expand sidebar';
    toggle.setAttribute('aria-label', toggle.title);
  }
  toggle.setAttribute('aria-controls', 'sidebar');
  sidebar(read('sidebar') !== 'closed');
  alignSelection();
  requestAnimationFrame(() => nav.dataset.glide = 'true');
  toggle.onclick = () => {
    const open = document.body.classList.contains('collapsed');
    sidebar(open);
    save('sidebar', open ? 'open' : 'closed');
  };

  function updateFull() {
    const active = Boolean(document.fullscreenElement) || document.body.classList.contains('focus-mode');
    full.title = active ? 'Exit full screen' : 'Full screen';
    full.setAttribute('aria-label', full.title);
    full.querySelector('use').setAttribute('href', 'img/studio.svg#' + (active ? 'minimize' : 'maximize'));
  }
  full.onclick = async () => {
    if (document.fullscreenElement) return document.exitFullscreen();
    if (document.body.classList.contains('focus-mode')) document.body.classList.remove('focus-mode');
    else {
      try { await document.documentElement.requestFullscreen(); }
      catch { document.body.classList.add('focus-mode'); }
    }
    updateFull();
  };
  document.addEventListener('fullscreenchange', updateFull);

  $('preferences').onclick = () => $('settings').showModal();
  $('server-info').onclick = () => {
    $('settings').showModal();
    $('check-server').focus();
  };
  const api = window.ASYNCIO_API_URL;
  const check = $('check-server');
  const start = $('start-server');
  start.hidden = !api || location.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(location.hostname);
  function report(state, label, detail) {
    for (const badge of document.querySelectorAll('.health')) {
      badge.dataset.state = state;
      if (badge.textContent !== label) badge.textContent = label;
    }
    $('server-detail').textContent = detail;
    start.disabled = state !== 'error' && state !== 'unknown';
  }
  let pendingCheck;
  // A run lasts at most 60 seconds. Don't let a blocked probe contradict it.
  let liveUntil = 0;
  function unknown() {
    report('unknown', 'Status unknown', 'Could not verify the server. Try running a Live Python example.');
  }
  function online() {
    pendingCheck?.abort();
    report('online', 'Online', api);
  }
  function probeServer(signal) {
    return new Promise(resolve => {
      const ws = new WebSocket(socketUrl(api, location, 'status'));
      const stop = () => finish(false);
      const timeout = setTimeout(stop, 30000);
      function finish(healthy) {
        clearTimeout(timeout);
        signal.removeEventListener('abort', stop);
        ws.onmessage = ws.onerror = ws.onclose = null;
        ws.close();
        resolve(healthy);
      }
      signal.addEventListener('abort', stop, { once: true });
      ws.onerror = ws.onclose = stop;
      ws.onmessage = ({ data }) => {
        try { finish(JSON.parse(data)?.status === 'ok'); }
        catch { stop(); }
      };
    });
  }
  async function checkServer({ afterStart = false, background = false } = {}) {
    if (check.disabled || (document.hidden && !afterStart) || (background && Date.now() < liveUntil)) return;
    check.disabled = true;
    start.disabled = true;
    pendingCheck = new AbortController();
    const { signal } = pendingCheck;
    if (!background && $('server-info').querySelector('.health').dataset.state !== 'online') {
      report('pending', 'Connecting…', `Checking ${api}…`);
    }
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const healthy = await probeServer(signal).catch(() => false);
        if (signal.aborted || Date.now() < liveUntil) return;
        if (healthy) return online();
        if (attempt) {
          if (afterStart) report('blocked', 'Status unknown', `Python started, but the browser could not verify it. Check allowed origins for ${location.origin}.`);
          else unknown();
          return;
        }
        if (!background) report('pending', 'Connecting…', `Retrying ${api}…`);
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (signal.aborted) return;
      }
    } finally {
      pendingCheck = null;
      check.disabled = false;
    }
  }
  if (api) {
    window.addEventListener('message', event => {
      if (event.origin !== location.origin || event.source !== $('stage-frame')?.contentWindow) return;
      if (event.data?.source !== 'asyncio-live') return;
      if (event.data.type === 'connected' || event.data.type === 'complete') {
        liveUntil = Date.now() + 60000;
        online();
      } else if (event.data.type === 'failed') {
        liveUntil = 0;
        unknown();
        checkServer({ background: true });
      }
    });
    start.onclick = async () => {
      check.disabled = true;
      report('pending', 'Starting…', 'Waiting for Live Python…');
      try {
        const response = await fetch('/_studio/start', {
          method: 'POST', headers: { 'X-Studio-Action': 'start' }, signal: AbortSignal.timeout(12000),
        });
        if (!response.ok) throw new Error();
      } catch {
        report('error', 'Start failed', 'Check the local Node server and Python dependencies, then retry.');
        return;
      } finally {
        check.disabled = false;
      }
      await checkServer({ afterStart: true });
    };
    check.onclick = () => checkServer();
    const refresh = () => checkServer({ background: true });
    document.addEventListener('visibilitychange', refresh);
    setInterval(refresh, 30000);
    checkServer();
  } else {
    check.hidden = true;
    report('unknown', 'Not configured', 'No Python server is configured for this address.');
  }
  $('theme').value = read('theme') || 'dark';
  $('size').value = parseInt(document.documentElement.style.getPropertyValue('--code-size'), 10);
  for (const name of ['theme', 'size']) {
    $(name).onchange = () => {
      save(name, $(name).value);
      for (const doc of [document, ...Array.from(stage.querySelectorAll('iframe'), f => f.contentDocument)]) {
        doc?.dispatchEvent(new CustomEvent('studio-appearance', {
          detail: { theme: $('theme').value, size: Number($('size').value) },
        }));
      }
    };
  }

  function filter() {
    const term = query.value.toLowerCase().trim();
    const commands = [...document.querySelectorAll('.example-btn, #preferences, #fullscreen')];
    if (!narrow.matches && !document.fullscreenElement) commands.push(toggle);
    if (document.querySelector('.transport').offsetHeight) commands.push($('btn-play'), $('btn-step'), $('btn-restart'));
    matches.replaceChildren();
    for (const target of commands) {
      const label = target.querySelector('.example-title')?.textContent || target.getAttribute('aria-label');
      if (target.disabled || !`${label} ${target.dataset.tooltip || target.title}`.toLowerCase().includes(term)) continue;
      const item = document.createElement('button');
      item.textContent = label;
      item.onclick = () => { palette.close(); target.click(); };
      matches.append(item);
    }
    if (!matches.childElementCount) matches.textContent = 'No matching commands';
  }
  $('commands').onclick = () => {
    query.value = '';
    filter();
    palette.showModal();
    query.focus();
  };
  query.oninput = filter;
  palette.onkeydown = event => {
    if (event.target === query && event.key === 'Enter') {
      event.preventDefault();
      matches.firstElementChild?.click();
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const items = [query, ...matches.children];
    items[(items.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  };
  function shortcut(event) {
    if (event.key === 'Escape' && document.body.classList.contains('focus-mode') && !document.querySelector('dialog[open]')) {
      document.body.classList.remove('focus-mode');
      updateFull();
    }
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
    event.preventDefault();
    event.stopPropagation();
    if (palette.open) palette.close();
    else if (!$('settings').open) $('commands').click();
  }
  window.addEventListener('keydown', shortcut, true);
  function connect(frame) { frame.contentWindow.addEventListener('keydown', shortcut, true); }
  stage.addEventListener('load', event => {
    if (event.target instanceof HTMLIFrameElement) connect(event.target);
  }, true);
  stage.querySelectorAll('iframe').forEach(connect);
})();
