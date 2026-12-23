import { build } from "esbuild";
import { copyFileSync } from "node:fs";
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
for (const name of ["LICENSE", "ThirdPartyNotices.txt"]) {
  copyFileSync(new URL(`node_modules/monaco-editor/${name}`, root), new URL(name, out));
}
