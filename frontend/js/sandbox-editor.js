import { editor, languages } from "monaco-editor/editor/editor.api.js";
import "../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css";
import "monaco-editor/editor/browser/coreCommands.js";
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/indentation/browser/indentation.js";
import "monaco-editor/editor/contrib/snippet/browser/snippetController2.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/editor/contrib/toggleTabFocusMode/browser/toggleTabFocusMode.js";
import "monaco-editor/editor/contrib/tokenization/browser/tokenization.js";
import "monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js";
import "monaco-editor/languages/definitions/python/register.js";

self.MonacoEnvironment = {
  getWorker: () => new Worker(new URL("worker.js", import.meta.url), { type: "module" }),
};

// Suggest only APIs the offline simulator understands. Snippet fields use Tab.
const asyncio = {
  create_task: "create_task(${1:fetch_data(1)})",
  gather: "gather(${1:task1}, ${2:task2})",
  sleep: "sleep(${1:1})",
  to_thread: "to_thread(fetch_data, ${1:2})",
  Semaphore: "Semaphore(${1:2})",
  Lock: "Lock()",
  Event: "Event()",
  Condition: "Condition()",
  run: "run(main())",
};
const snippets = {
  asyncio: "asyncio",
  await: "await ",
  "async def": "async def ${1:worker}(${2:url}):\n    ${3:return await http_get(url)}",
  "async with": "async with ${1:sem}:\n    ${2:await asyncio.sleep(1)}",
  "import asyncio": "import asyncio",
  fetch_data: "fetch_data(${1:1})",
  http_get: 'http_get("${1:url}", latency=${2:1}, timeout=${3:3})',
  print: "print(${1:result})",
  return: "return ",
};

languages.registerCompletionItemProvider("python", {
  triggerCharacters: ["."],
  provideCompletionItems(model, position) {
    const { lineNumber, column } = position;
    const { startColumn } = model.getWordUntilPosition(position);
    const range = { startLineNumber: lineNumber, endLineNumber: lineNumber, startColumn, endColumn: column };
    const before = model.getLineContent(lineNumber).slice(0, startColumn - 1);
    const receiver = before.match(/\b(\w+)\.$/)?.[1];
    const choices = new Map();
    const add = (items, kind) => {
      for (const [label, insertText] of Object.entries(items)) {
        choices.set(label, { label, insertText, kind, range,
          insertTextRules: languages.CompletionItemInsertTextRule.InsertAsSnippet });
      }
    };
    const kinds = languages.CompletionItemKind;
    if (receiver === "asyncio") add(asyncio, kinds.Method);
    else if (receiver === "time") add({ sleep: "sleep(${1:1})" }, kinds.Method);
    else if (!receiver) add(snippets, kinds.Snippet);

    const source = model.getValueInRange({ startLineNumber: 1, startColumn: 1, endLineNumber: lineNumber, endColumn: startColumn });
    for (const [, name, type] of source.matchAll(/^[ \t]*(\w+)\s*=\s*(?:asyncio\.(Event|Condition)\()?/gm)) {
      if (!receiver) choices.set(name, { label: name, insertText: name, kind: kinds.Variable, range });
      if (receiver === name && type === "Event") add({ set: "set()", wait: "wait()" }, kinds.Method);
      if (receiver === name && type === "Condition") add({ notify: "notify()", wait: "wait()" }, kinds.Method);
    }
    if (!receiver) {
      for (const [, name] of source.matchAll(/^[ \t]*async def (\w+)\(/gm)) {
        add({ [name]: name + "($0)" }, kinds.Function);
      }
    }
    return { suggestions: [...choices.values()] };
  },
});

// The sandbox initializes its preset first. Keep the textarea usable if the bundle fails.
function mountEditor() {
  const field = document.getElementById("sb-editor");
  const models = new Map();
  const states = new Map();
  let currentId = field.dataset.documentId;
  const modelFor = (id) => {
    if (!models.has(id)) models.set(id, editor.createModel(field.value, "python"));
    return models.get(id);
  };
  let preferences = { wordWrap: true, lineNumbers: true };
  try {
    const saved = JSON.parse(localStorage.getItem("asyncio-studio.editor.v1"));
    for (const key of Object.keys(preferences)) {
      if (typeof saved?.[key] === "boolean") preferences[key] = saved[key];
    }
  } catch { /* Defaults remain usable without storage. */ }
  const view = editor.create(document.getElementById("sb-monaco"), {
    model: modelFor(currentId),
    ariaLabel: field.getAttribute("aria-label"),
    theme: "vs-dark",
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 14,
    lineHeight: 22,
    lineNumbersMinChars: 3,
    padding: { top: 10, bottom: 10 },
    tabSize: 4,
    insertSpaces: true,
    detectIndentation: false,
    scrollBeyondLastLine: false,
    fixedOverflowWidgets: true,
    wordWrap: "on",
    wrappingIndent: "indent",
    quickSuggestions: { other: true, comments: false, strings: false },
  });
  // Preserve the selection if typing started while the bundle was loading.
  if (document.activeElement === field) {
    const model = view.getModel();
    const start = model.getPositionAt(field.selectionStart);
    const end = model.getPositionAt(field.selectionEnd);
    view.setSelection({ startLineNumber: start.lineNumber, startColumn: start.column,
      endLineNumber: end.lineNumber, endColumn: end.column });
    view.focus();
  }
  field.hidden = true;
  requestAnimationFrame(() => document.getElementById('sb-initial-code')?.remove());
  let switching = false;
  view.onDidChangeModelContent(() => {
    if (switching) return;
    field.value = view.getValue();
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  field.addEventListener("change", () => {
    const id = field.dataset.documentId;
    switching = true;
    if (id !== currentId) {
      if (currentId && view.getModel()) states.set(currentId, view.saveViewState());
      view.setModel(modelFor(id));
      currentId = id;
      if (states.has(id)) view.restoreViewState(states.get(id));
    }
    if (view.getValue() !== field.value) view.setValue(field.value);
    switching = false;
    view.layout();
  });
  field.addEventListener("sandbox-dispose-document", ({ detail }) => {
    const model = models.get(detail.id);
    if (view.getModel() === model) view.setModel(null);
    model?.dispose();
    models.delete(detail.id);
    states.delete(detail.id);
  });
  const applyPreferences = () => view.updateOptions({
    wordWrap: preferences.wordWrap ? "on" : "off",
    lineNumbers: preferences.lineNumbers ? "on" : "off",
  });
  for (const [id, key] of [["sb-wrap", "wordWrap"], ["sb-line-numbers", "lineNumbers"]]) {
    const input = document.getElementById(id);
    input.checked = preferences[key];
    input.addEventListener("change", () => {
      preferences[key] = input.checked;
      applyPreferences();
      try { localStorage.setItem("asyncio-studio.editor.v1", JSON.stringify(preferences)); } catch { /* Session-only settings. */ }
    });
  }
  applyPreferences();
  // Read semantic CSS tokens after the global appearance script changes either
  // the theme attribute or inline --code-size. Monaco needs explicit updates.
  const appearance = () => {
    const root = document.documentElement;
    const css = getComputedStyle(root);
    const color = (token, fallback) => {
      const value = css.getPropertyValue(token).trim();
      if (/^#[0-9a-f]{6}$/i.test(value)) return value;
      // Resolve rgb(), named and color-mix() tokens through the browser.
      const probe = document.createElement("span");
      probe.style.color = value || fallback;
      root.append(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      const channels = resolved.match(/^rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)/);
      return channels ? "#" + channels.slice(1).map((part) => Number(part).toString(16).padStart(2, "0")).join("") : fallback;
    };
    const dark = root.dataset.theme !== "light";
    const surface = color("--canvas", dark ? "#181b20" : "#ffffff");
    const foreground = color("--text", dark ? "#e4e6eb" : "#20242c");
    editor.defineTheme("studio", {
      base: dark ? "vs-dark" : "vs", inherit: false,
      rules: [
        { token: "", foreground: foreground.slice(1), background: surface.slice(1) },
        { token: "keyword", foreground: color("--py-keyword", foreground).slice(1), fontStyle: "bold" },
        { token: "identifier", foreground: color("--py-call", foreground).slice(1) },
        { token: "string", foreground: color("--py-string", foreground).slice(1) },
        { token: "number", foreground: color("--py-number", foreground).slice(1) },
        { token: "comment", foreground: color("--py-comment", foreground).slice(1), fontStyle: "italic" },
      ],
      colors: {
        "editor.selectionBackground": dark ? "#464646" : "#cccccc",
        "editor.lineHighlightBackground": dark ? "#151515" : "#eaeaea",
        "editorLineNumber.activeForeground": foreground,
        "focusBorder": foreground,
        "editor.background": surface,
        "editor.foreground": foreground,
        "editorLineNumber.foreground": color("--secondary", "#808080"),
        "editorGutter.background": surface,
        "editorWidget.background": color("--panel", surface),
        "editorWidget.border": color("--line", "#808080"),
        "editorSuggestWidget.selectedBackground": color("--selected", dark ? "#303844" : "#dce7f3"),
        "editorCursor.foreground": color("--accent", foreground),
      },
    });
    editor.setTheme("studio");
    const size = parseFloat(css.getPropertyValue("--code-size"));
    view.updateOptions({ fontSize: Number.isFinite(size) ? Math.min(28, Math.max(10, size)) : 14,
      lineHeight: 0, fontFamily: css.getPropertyValue("--mono").trim() || "monospace" });
    view.layout();
  };
  appearance();
  new MutationObserver(appearance).observe(document.documentElement, {
    attributes: true, attributeFilter: ["data-theme", "style"],
  });
  document.getElementById("sb-edit").addEventListener("click", () => {
    view.layout();
    view.focus();
  });
}

// Async modules can finish on either side of sandbox initialization.
if (document.getElementById("sb-editor")?.dataset.documentId) mountEditor();
else document.addEventListener("DOMContentLoaded", mountEditor, { once: true });
