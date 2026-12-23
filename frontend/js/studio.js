(() => {
  const $ = id => document.getElementById(id);
  const stage = document.querySelector('.frame-wrap');
  // Follow the active iframe's resizable code column without shrinking the frame.
  const dock = stage.querySelector('.playback-overlay');
  function positionDock() {
    const frame = $('stage-frame');
    const doc = frame?.contentDocument;
    if (!doc?.documentElement) return;
    const code = doc.getElementById('code-column');
    const left = frame.clientWidth > 820 && code ? code.getBoundingClientRect().right + 9 : 0;
    dock.style.setProperty('--dock-left', `${left}px`);
    doc.documentElement.style.setProperty('--dock-height', `${dock.offsetHeight}px`);
  }
  const sizes = new ResizeObserver(positionDock);
  function followFrame() {
    sizes.disconnect();
    sizes.observe(stage);
    sizes.observe(dock);
    const code = $('stage-frame')?.contentDocument?.getElementById('code-column');
    if (code) sizes.observe(code);
    positionDock();
  }
  stage.addEventListener('load', followFrame, true);
  new MutationObserver(followFrame).observe(stage, {subtree:true, attributes:true, attributeFilter:['id']});
  followFrame();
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
  const info = $('step-info');
  info.open = read('stepInfo') === 'open';
  new MutationObserver(() => save('stepInfo', info.open ? 'open' : 'closed'))
    .observe(info, { attributes: true, attributeFilter: ['open'] });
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
    start.disabled = state !== 'error';
  }
  async function checkServer(afterStart = false) {
    if (check.disabled || (document.hidden && !afterStart)) return;
    check.disabled = true;
    start.disabled = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(`${api}/health`, { cache: 'no-store', signal: controller.signal });
      if (response.ok && (await response.json()).status === 'ok') {
        report('online', 'Online', api);
      } else {
        report('error', 'Unhealthy', `${api} · HTTP ${response.status}`);
      }
    } catch {
      if (afterStart) report('blocked', 'Unreachable', `Python is running, but this page cannot connect. Check allowed origins for ${location.origin}.`);
      else report('error', 'Unreachable', `Cannot reach ${api} from this page.`);
    } finally {
      clearTimeout(timeout);
      check.disabled = false;
    }
  }
  if (api) {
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
      await checkServer(true);
    };
    check.onclick = () => checkServer();
    document.addEventListener('visibilitychange', () => checkServer());
    setInterval(checkServer, 30000);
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
