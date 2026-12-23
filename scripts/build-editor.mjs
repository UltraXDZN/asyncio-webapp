import { build } from "esbuild";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { marked } from "marked";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const out = new URL("frontend/generated/", root);
await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: {
    editor: "frontend/js/sandbox-editor.js",
    worker: "monaco-editor/editor/editor.worker.js",
  },
  outdir: fileURLToPath(out),
  bundle: true,
  minify: true,
  format: "esm",
  loader: { ".ttf": "file" },
});
// Render only the bundled, repository-owned guide. No Markdown runtime in the editor.
const guide = readFileSync(new URL("docs/playground.md", root), "utf8");
const sections = guide.trim().split(/\n(?=## )/).map(part => `<section>${marked.parse(part)}</section>`);
writeFileSync(new URL("reference.js", out), `document.getElementById('sb-guide').innerHTML = ${JSON.stringify(sections.join(''))};\n`);
for (const name of ["LICENSE", "ThirdPartyNotices.txt"]) {
  copyFileSync(new URL(`node_modules/monaco-editor/${name}`, root), new URL(name, out));
}
