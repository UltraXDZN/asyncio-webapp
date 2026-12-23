import { cpSync, existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../frontend", import.meta.url));
const output = fileURLToPath(new URL("../dist", import.meta.url));
const api = process.env.ASYNCIO_API_URL;

// Only a public HTTPS origin belongs in a hosted build. No path, auth or JS.
const url = URL.canParse(api) ? new URL(api) : null;
if (!url || url.protocol !== "https:" || ![url.origin, `${url.origin}/`].includes(api) ||
    !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(url.hostname) ||
    url.hostname.endsWith(".localhost")) {
  throw new Error("Set ASYNCIO_API_URL to the canonical HTTPS backend origin, e.g. https://api.example.org");
}

function publicAsset(path) {
  if (basename(path).startsWith(".")) return false;
  if (lstatSync(path).isSymbolicLink()) throw new Error(`Unexpected symlink: ${path}`);
  return true;
}

publicAsset(source);
if (existsSync(join(source, "js/sandbox-editor.js"))) await import("./build-editor.mjs");
for (const page of ["index.html", "sandbox.html", "live.html"]) {
  const path = join(source, page);
  publicAsset(path);
  const html = readFileSync(path, "utf8");
  if (page === "live.html" && !/<script\b[^>]*\bsrc=["'](?:\.\/|\/)?config\.js(?:\?[^"']*)?["']/i.test(html)) {
    throw new Error("live.html must load config.js before the live client");
  }
}

rmSync(output, { recursive: true, force: true });
cpSync(source, output, { recursive: true, filter: publicAsset });
writeFileSync(join(output, "config.js"), `window.ASYNCIO_API_URL = ${JSON.stringify(url.origin)};\n`);
