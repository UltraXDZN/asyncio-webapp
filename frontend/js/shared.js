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
  card.classList.add("card-entering");
  parent.appendChild(card);

  // Cosmetic cleanup after the entrance animation; excluded from undo history.
  card.addEventListener(
    "animationend",
    () => {
      card.classList.remove("card-entering");
    },
    { once: true }
  );
}

// Removing a card with animation.
// The real card is removed synchronously so each step's DOM mutations are
// deterministic and undoable; an animated ghost clone (data-ghost) provides
// the exit visual and is never referenced by animation steps.
function removeCard(parent, card) {
  const ghost = card.cloneNode(true);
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
function createStepper() {
  let steps = [];
  let cur = 0;
  const undoStack = [];

  // The observer callback MUST buffer records: between steps the microtask
  // fires and delivers records to the callback, clearing them from the
  // takeRecords() queue. An empty callback would silently lose every mutation.
  let pending = [];
  const observer = new MutationObserver((records) => {
    pending.push(...records);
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
    if (window.parent !== window) {
      window.parent.postMessage(
        {
          source: "asyncio-stepper",
          type: "progress",
          current: cur,
          total: steps.length,
        },
        "*"
      );
    }
  }

  // Purely cosmetic async mutations (ghost clones, entering-class cleanup)
  // are excluded from undo history.
  function isCosmetic(r) {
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
    undoStack[cur] = { records: [], scrolls };
    cur++;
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

  return { advance, back, reset };
}

function setupStepper(steps) {
  const stepper = createStepper();
  stepper.reset(steps);

  document.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight") {
      stepper.advance();
    } else if (event.key === "ArrowLeft") {
      stepper.back();
    }
  });

  // Click anywhere on the animation to advance one step.
  document.addEventListener("click", (event) => {
    if (event.button === 0 && !event.target.closest("a")) {
      stepper.advance();
    }
  });
}