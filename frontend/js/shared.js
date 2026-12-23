// Tokenize playback text without loading Monaco or replacing step targets.
const pythonTokens = /(?<comment>#[^\n]*)|(?<string>\b[frbu]{0,2}(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<keyword>\b(?:async|await|def|class|return|import|from|as|with|for|in|if|else|elif|while|try|except|finally|raise|pass|continue|break|yield|and|or|not|is|lambda)\b)|(?<number>\b(?:\d+(?:\.\d+)?|True|False|None)\b)|(?<call>\b[A-Za-z_]\w*(?=\s*\())|(?<module>\b[A-Za-z_]\w*(?=\.))/g;

function colorPython(root) {
  if (!root || root.querySelector('[data-python]')) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.data;
    let offset = 0;
    const fragment = document.createDocumentFragment();
    for (const match of text.matchAll(pythonTokens)) {
      if (match.index > offset) fragment.append(text.slice(offset, match.index));
      const token = document.createElement('span');
      token.dataset.python = Object.keys(match.groups).find(key => match.groups[key] !== undefined);
      token.textContent = match[0];
      fragment.append(token);
      offset = match.index + match[0].length;
    }
    if (!offset) continue;
    if (offset < text.length) fragment.append(text.slice(offset));
    node.replaceWith(fragment);
  }
}

document.addEventListener('DOMContentLoaded', () => colorPython(document.getElementById('code-main')));

// Utility function to create cards
function createCard(id, spinner = false) {
  const card = document.createElement("div");
  card.className = "card";
  card.id = id;

  let spinnerHTML = ""; // keep same behavior/variable as your current code
  if (spinner) {
    spinnerHTML = `<div class="spinner"></div>`;
  }

  // Static template only (spinner flag); all dynamic text is set later
  // via textContent by the callers.
  card.innerHTML = `
        <div class="card-header">
            <h3></h3>${spinnerHTML}
            <span class="status"></span>
        </div>
        <div class="card-body"></div>
    `;

  return card;
}

function setCardStatus(card, status) {
  if (card) {
    card.classList.remove(
      "ready-status",
      "running-status",
      "suspended-status",
      "complete-status",
      "IO-status"
    );
    card.classList.add(`${status}-status`);
    card.querySelector(".status").textContent =
      status.charAt(0).toUpperCase() + status.slice(1);
  }
}

// Adding a card with animation
function addCard(parent, card) {
  colorPython(card.querySelector('.card-code-block'));
  card.classList.add("card-entering");
  parent.appendChild(card);

  // Cosmetic cleanup after the entrance animation; excluded from undo history.
  card.addEventListener("animationend", function finishEntry(event) {
    if (event.target !== card || event.animationName !== 'workspace-enter') return;
    card.removeEventListener('animationend', finishEntry);
    card.classList.remove('card-entering');
  });
}

// Removing a card with animation.
// The real card is removed synchronously so each step's DOM mutations are
// deterministic and undoable; an animated ghost clone (data-ghost) provides
// the exit visual and is never referenced by animation steps.
function removeCard(parent, card) {
  const ghost = card.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.setAttribute("data-ghost", "1");
  ghost.classList.add("card-exiting");
  parent.insertBefore(ghost, card.nextSibling);
  parent.removeChild(card);

  const drop = () => {
    if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
  };
  ghost.addEventListener("animationend", drop, { once: true });
  setTimeout(drop, 700);
}

// Stepper with undo support. Every step's DOM mutations are recorded with a
// MutationObserver (old attribute/character data included) and can be
// inverted, so Back restores the exact previous state while keeping the
// original element references alive for future forward steps.
// Read the actual step mutations once; Back restores the stored explanation.
function describeStep(records) {
  const targets = records.map(r => r.target).filter(el => el.nodeType === 1);
  const title = card => card.querySelector('h3')?.textContent.trim().slice(0, 60) || 'The task';
  const added = records.flatMap(r => [...r.addedNodes]).find(n => n.matches?.('.card:not([data-ghost])'));
  const card = added || targets.find(el => el.matches('.card')) || targets.find(el => el.matches('.status'))?.closest('.card');
  if (card) {
    const name = title(card);
    if (card.matches('.loop-status')) return `The event loop checks whether ${name} can run next.`;
    if (/^(Semaphore|Lock|Event|Condition)\(/.test(name)) return `${name} now reports ${card.querySelector('.card-body').textContent}.`;
    if (card.matches('.complete-status')) {
      if (name.startsWith('Timer: Wakes ')) return `The timer expires, so ${name.slice(13)} can resume.`;
      if (/blocking|^time\.sleep/i.test(name)) return 'The blocking sleep ends and Python can continue.';
      return `${name} finishes its work.`;
    }
    if (/blocking|^time\.sleep/i.test(name)) return 'The sleep call blocks the Python thread until the timer expires.';
    if (card.matches('.IO-status')) {
      if (name.startsWith('GET ')) return 'The simulated HTTP request starts while other tasks can keep running.';
      if (/thread|process/i.test(card.textContent)) return `A worker starts ${name} outside the event loop.`;
      return `The event loop registers a timer for ${name.replace(/^Timer: Wakes /, '')}.`;
    }
    if (card.matches('.suspended-status')) return `${name} pauses so the event loop can run other tasks.`;
    if (card.matches('.ready-status')) return `${name} joins the queue of tasks ready to run.`;
    if (card.matches('.running-status')) return `The event loop gives control to ${name}.`;
  }
  const removed = records.flatMap(r => [...r.removedNodes]).find(n => n.matches?.('.card:not([data-ghost])'));
  if (removed) return `The player removes ${title(removed)} from the active list.`;
  if (targets.some(el => el.closest('#code-output, #sb-output'))) return 'Python writes the result of this operation to the console.';
  const body = targets.find(el => el.matches('.card-body'));
  if (body) return `${title(body.closest('.card'))} now reports ${body.textContent.slice(0,80)}.`;
  const line = targets.find(el => el.matches('.highlight'));
  const code = line?.textContent.trim() || '';
  const caller = line?.closest('.card');
  const who = caller ? title(caller) : 'Python';
  if (/^(from|import) /.test(code)) return `Python loads the ${code.split(/\s+/)[1]} module.`;
  if (/^(async )?def /.test(code)) {
    const fn = code.split('def ')[1].split('(')[0];
    return caller ? `Execution enters ${fn} with its arguments.` : `Python defines ${fn} without running its body yet.`;
  }
  if (code.includes('asyncio.run(')) return 'Python starts the event loop and runs the main coroutine.';
  if (code.startsWith('if __name__')) return 'Python checks whether this file is running as the main program.';
  if (code.includes('asyncio.get_running_loop(')) return 'The coroutine gets a reference to the current event loop.';
  if (code.startsWith('with ProcessPoolExecutor')) return 'Python opens a pool of worker processes for parallel work.';
  if (/^results = main\(/.test(code)) return 'Python calls main and waits for its return value.';
  if (/^coroutines = \[/.test(code)) return 'Python creates a list of coroutines without scheduling them yet.';
  if (/^task\d+ = fetch_data\(/.test(code)) return 'Calling fetch_data creates a coroutine that has not started yet.';
  if (/^result\d+ = fetch_data\(/.test(code)) return 'Python calls fetch_data and waits for it to finish before continuing.';
  if (code.startsWith('print(')) return `${who} evaluates the value to print.`;
  if (code.startsWith('return')) return `${who} prepares to return its result to the caller.`;
  if (code.includes('gather(')) return `${who} waits for the grouped tasks and collects their results in input order.`;
  if (code.includes('create_task(')) return `${who} schedules a coroutine to run as a separate task.`;
  if (code.includes('TaskGroup(')) return 'Python opens a task group that waits for all its tasks on exit.';
  if (code.includes('asyncio.sleep(')) return `${who} asks to sleep without blocking the event loop.`;
  if (code.includes('time.sleep(')) return 'Python starts a blocking sleep on the current thread.';
  if (code.includes('to_thread(')) return 'Python prepares to run the blocking function on a worker thread.';
  if (code.includes('run_in_executor(')) return 'The event loop submits work to the executor.';
  if (code.includes('await ')) return `${who} waits for ${code.split('await ')[1].split('#')[0].trim().slice(0,50)} to finish.`;
  if (code.startsWith('#')) return 'The task group waits for its remaining tasks before exiting.';
  if (code) return `${who} executes ${code.split('\n')[0].slice(0,70)}.`;
  return 'The current instruction finishes and control moves to the next step.';
}

function createStepper() {
  const paintFlow = createExecutionFlow();
  const output = document.createElement('details');
  output.id = 'step-output';
  output.dataset.workspaceUi = '';
  output.open = true;
  output.hidden = true;
  // Static markup only. Printed values are assigned via textContent in notify().
  output.innerHTML = `
    <summary>
      <svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="img/studio.svg#square-terminal"/></svg>
      Output <span aria-hidden="true">stdout</span>
    </summary>
    <pre id="printed-lines" role="log" aria-label="Printed output" tabindex="0"></pre>`;
  const printed = output.querySelector('pre');
  document.querySelector('#code-output, #sb-output').after(output);
  output.ontoggle = () => { if (output.open) printed.scrollTop = printed.scrollHeight; };
  let steps = [];
  let cur = 0;
  const undoStack = [];

  // The observer callback MUST buffer records: between steps the microtask
  // fires and delivers records to the callback, clearing them from the
  // takeRecords() queue. An empty callback would silently lose every mutation.
  let pending = [];
  const observer = new MutationObserver((records) => {
    // Monaco can generate thousands of records while editing, before step 1.
    if (cur > 0) pending.push(...records);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    characterDataOldValue: true,
  });

  const SCROLL_SEL = ".column, pre, textarea";
  const snapshotScrolls = () =>
    [...document.querySelectorAll(SCROLL_SEL)].map((el) => [
      el,
      el.scrollTop,
      el.scrollLeft,
    ]);

  function notify() {
    paintFlow(cur, steps.length, undoStack[cur - 1]?.note);
    // Derive counts from the restored DOM on Back as well as forward steps.
    for (const label of document.querySelectorAll('.workspace-count')) {
      const pane = label.closest('.column');
      const count = pane.querySelectorAll(':scope > .card:not([data-ghost])').length;
      const text = count ? `${count} ${label.dataset.unit}${count === 1 ? '' : 's'}` : '';
      if (label.textContent !== text) label.textContent = text;
    }
    // Keep the console in the code column, outside the recorded simulation nodes.
    const lines = document.querySelectorAll('#code-output code > span:not(:empty), #sb-out-lines > span');
    output.hidden = !steps.length || !lines.length;
    const text = output.hidden ? '' : Array.from(lines, line => line.textContent).join('\n');
    if (printed.textContent !== text) {
      printed.textContent = text;
      if (output.open) printed.scrollTop = printed.scrollHeight;
    }
    if (window.parent !== window) {
      window.parent.postMessage(
        {
          source: "asyncio-stepper",
          type: "progress",
          current: cur,
          total: steps.length,

        },
        location.origin
      );
    }
  }

  // Purely cosmetic async mutations (ghost clones, entering-class cleanup)
  // are excluded from undo history.
  function isCosmetic(r) {
    // Layout controls are not simulation state. Never undo a user's pane sizes.
    if (r.target.nodeType === 1 && (
      r.target === document.documentElement ||
      r.target.closest("[data-workspace-ui], #sb-source, .sb-editor-meta") ||
      (r.type === "attributes" && r.attributeName === "style" && r.target.matches(".container"))
    )) return true;
    if (r.type === "childList" && [...r.addedNodes, ...r.removedNodes].length &&
      [...r.addedNodes, ...r.removedNodes].every(n => n.nodeType === 1 && n.hasAttribute("data-workspace-ui"))) return true;
    const isGhost = (n) => n.nodeType === 1 && n.hasAttribute("data-ghost");
    if (r.type === "attributes") {
      if (isGhost(r.target)) return true;
      if (
        r.attributeName === "class" &&
        typeof r.oldValue === "string" &&
        r.oldValue.includes("card-entering") &&
        !r.target.classList.contains("card-entering")
      )
        return true;
    } else if (r.type === "childList") {
      if (isGhost(r.target)) return true;
      const nodes = [...r.addedNodes, ...r.removedNodes];
      if (nodes.length && nodes.every(isGhost)) return true;
    }
    return false;
  }

  // Attribute mutations that happen between steps (animation callbacks)
  // belong to the step that caused them.
  function flush() {
    const recs = [...pending, ...observer.takeRecords()].filter(
      (r) => !isCosmetic(r)
    );
    pending = [];
    if (cur > 0 && recs.length && undoStack[cur - 1]) {
      undoStack[cur - 1].records.push(...recs);
    }
  }

  function undoRecords(records) {
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.type === "childList") {
        r.addedNodes.forEach((n) => {
          if (n.parentNode) n.parentNode.removeChild(n);
        });
        for (let j = r.removedNodes.length - 1; j >= 0; j--) {
          const n = r.removedNodes[j];
          if (r.nextSibling && r.nextSibling.parentNode === r.target) {
            r.target.insertBefore(n, r.nextSibling);
          } else {
            r.target.appendChild(n);
          }
        }
      } else if (r.type === "attributes") {
        if (r.oldValue === null) r.target.removeAttribute(r.attributeName);
        else r.target.setAttribute(r.attributeName, r.oldValue);
      } else if (r.type === "characterData") {
        r.target.data = r.oldValue;
      }
    }
  }

  function advance() {
    if (cur >= steps.length) return;
    flush();
    const scrolls = snapshotScrolls();
    steps[cur]();
    // Follow the active line inside the code pane without moving the whole lesson.
    const line = document.querySelector("#code-main .highlight");
    if (line) {
      const pane = line.closest("#code-main");
      const bounds = pane.getBoundingClientRect();
      const active = line.getBoundingClientRect();
      if (active.top < bounds.top || active.bottom > bounds.bottom) {
        pane.scrollTop += active.top - bounds.top - pane.clientHeight / 3;
      }
    }
    undoStack[cur] = { records: [], scrolls };
    cur++;
    flush();
    undoStack[cur - 1].note = cur === steps.length ? 'The program has finished running.' : describeStep(undoStack[cur - 1].records);
    notify();
  }

  function back() {
    if (cur === 0) return;
    flush();
    const batch = undoStack.pop();
    undoRecords(batch.records);
    batch.scrolls.forEach(([el, top, left]) => {
      el.scrollTop = top;
      el.scrollLeft = left;
    });
    cur--;
    observer.takeRecords(); // discard mutations caused by the undo itself
    pending = [];
    notify();
  }

  function reset(newSteps) {
    observer.takeRecords();
    pending = [];
    steps = newSteps;
    cur = 0;
    undoStack.length = 0;
    notify();
  }

  return { advance, back, reset, get finished() { return cur >= steps.length; } };
}

function setupStepper(steps) {
  const stepper = createStepper();
  stepper.reset(steps);

  document.addEventListener("keydown", (event) => {
    if (event.target.closest("button, select, textarea, input, [contenteditable], [data-workspace-ui]")) return;
    if (event.key === "ArrowRight") {
      stepper.advance();
    } else if (event.key === "ArrowLeft") {
      stepper.back();
    }
  });

  // Click anywhere on the animation to advance one step.
  document.addEventListener("click", (event) => {
    if (event.button === 0 && !event.target.closest("a, button, select, textarea, input, summary, [contenteditable], [data-workspace-ui]")) {
      stepper.advance();
    }
  });
}

// Presentation-only pane layout, shared by lessons and sandbox playback.
document.addEventListener("DOMContentLoaded", () => {
  const root = document.querySelector(".container:has(#code-column)");
  if (!root || !document.getElementById("loop-column")) return;
  const key = "asyncio-studio-pane-layout-v1";
  const defaults = { widths: [2, 1.2, 1], output: 25 };
  let layout = { widths: [...defaults.widths], output: defaults.output };
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved && Array.isArray(saved.widths) && saved.widths.length === 3 &&
      saved.widths.every(n => Number.isFinite(n) && n > 0) &&
      Number.isFinite(saved.output) && saved.output >= 12 && saved.output <= 65) layout = saved;
  } catch (_) { /* Storage is optional, including in private/embedded contexts. */ }
  const handles = [];
  function apply(save = true) {
    ["python", "loop", "io"].forEach((name, i) => root.style.setProperty(`--${name}-grow`, `${layout.widths[i]}fr`));
    root.style.setProperty("--source-grow", 100 - layout.output);
    root.style.setProperty("--output-grow", layout.output);
    handles.forEach(({ el, pair }) => el.setAttribute("aria-valuenow", Math.round(pair === null ? layout.output : 100 * layout.widths[pair] / (layout.widths[pair] + layout.widths[pair + 1]))));
    if (save) { try { localStorage.setItem(key, JSON.stringify(layout)); } catch (_) {} }
  }
  function reset() { layout = { widths: [...defaults.widths], output: defaults.output }; apply(); }
  function ui(tag, className) {
    const el = document.createElement(tag);
    el.className = className;
    el.setAttribute("data-workspace-ui", "");
    return el;
  }
  function separator(before, pair, label, controls) {
    const el = ui("div", "workspace-resizer");
    el.tabIndex = 0;
    el.setAttribute("role", "separator");
    el.setAttribute("aria-label", label);
    el.setAttribute("aria-controls", controls);
    el.setAttribute("aria-orientation", pair === null ? "horizontal" : "vertical");
    el.setAttribute("aria-valuemin", pair === null ? "12" : "15");
    el.setAttribute("aria-valuemax", pair === null ? "65" : "85");
    el.title = "Drag or use arrow keys to resize. Shift for larger steps. Home or double-click to reset.";
    before.before(el);
    handles.push({ el, pair });
    function change(delta) {
      if (pair === null) layout.output = Math.max(12, Math.min(65, layout.output + delta));
      else {
        const total = layout.widths[pair] + layout.widths[pair + 1];
        const ratio = Math.max(.15, Math.min(.85, layout.widths[pair] / total + delta / 100));
        layout.widths[pair] = total * ratio;
        layout.widths[pair + 1] = total * (1 - ratio);
      }
      apply(!drag);
    }
    el.addEventListener("keydown", e => {
      e.stopPropagation();
      if (e.key === "Home" || e.key === "Enter") { e.preventDefault(); reset(); return; }
      const direction = pair === null ? { ArrowUp: 1, ArrowDown: -1 } : { ArrowLeft: -1, ArrowRight: 1 };
      if (direction[e.key]) { e.preventDefault(); change(direction[e.key] * (e.shiftKey ? 10 : 2)); }
    });
    el.addEventListener("click", e => e.stopPropagation());
    el.addEventListener("dblclick", e => { e.stopPropagation(); reset(); });
    let drag = null;
    el.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      el.focus(); el.setPointerCapture(e.pointerId);
      const bounds = pair === null ? before.parentElement.getBoundingClientRect() : root.getBoundingClientRect();
      drag = { position: pair === null ? e.clientY : e.clientX, size: pair === null ? bounds.height : bounds.width * (layout.widths[pair] + layout.widths[pair + 1]) / layout.widths.reduce((a, b) => a + b, 0) };
    });
    el.addEventListener("pointermove", e => {
      if (!drag) return;
      const position = pair === null ? e.clientY : e.clientX;
      change((position - drag.position) / Math.max(1, drag.size) * 100 * (pair === null ? -1 : 1));
      drag.position = position;
    });
    ["pointerup", "pointercancel", "lostpointercapture"].forEach(type => el.addEventListener(type, () => {
      if (!drag) return;
      drag = null;
      apply();
    }));
  }
  separator(document.getElementById("loop-column"), 0, "Resize Python and Event Loop", "code-column loop-column");
  separator(document.getElementById("io-column"), 1, "Resize Event Loop and Background I/O", "loop-column io-column");

  const resetButton = ui("button", "workspace-reset");
  resetButton.type = "button";
  resetButton.textContent = "Reset layout";
  resetButton.title = "Restore default pane widths";
  resetButton.addEventListener("click", e => { e.stopPropagation(); reset(); });
  resetButton.addEventListener("keydown", e => e.stopPropagation());
  const heading = document.querySelector("#code-column > h2, #code-column .sb-toolbar h2");
  if (heading) heading.append(resetButton);
  for (const [id, unit, text] of [["loop-column", "task", "No tasks scheduled"], ["io-column", "operation", "No pending I/O"]]) {
    const pane = document.getElementById(id);
    const count = ui('span', 'workspace-count');
    count.dataset.unit = unit;
    pane.querySelector('h2').append(count);
    const empty = ui("p", "workspace-empty");
    empty.textContent = text;
    pane.append(empty);
  }
  apply(false);
});
