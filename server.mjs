// Zero-dependency static server for the AsyncIO Animations webapp.
// Usage: node server.mjs   (PORT env var overrides the default 8090)
import http from "node:http";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "frontend");
const PORT = Number(process.env.PORT || 8090);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const gzip = promisify(gzipCallback);
const COMPRESSIBLE = /^(?:text\/|application\/(?:javascript|json|manifest\+json)|image\/svg\+xml)/;
const MIN_GZIP_BYTES = 1024;
const MAX_GZIP_BYTES = 4 * 1024 * 1024;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 128;
// LRU entries include pending work, so concurrent requests share compression.
// Reserve source size plus gzip overhead until the actual output size is known.
const compressedCache = new Map();
let cacheBytes = 0;

function discardCached(filePath) {
  const entry = compressedCache.get(filePath);
  if (entry) {
    cacheBytes -= entry.bytes;
    compressedCache.delete(filePath);
  }
}

async function compressedRepresentation(filePath, version, size) {
  let entry = compressedCache.get(filePath);
  if (entry && entry.version !== version) {
    discardCached(filePath);
    entry = null;
  }
  if (entry) {
    compressedCache.delete(filePath);
    compressedCache.set(filePath, entry);
    return entry.promise;
  }
  const reservation = size + Math.ceil(size / 1000) + 128;
  while (compressedCache.size >= MAX_CACHE_ENTRIES || cacheBytes + reservation > MAX_CACHE_BYTES) {
    discardCached(compressedCache.keys().next().value);
  }
  entry = { version, bytes: reservation, promise: null };
  compressedCache.set(filePath, entry);
  cacheBytes += reservation;
  entry.promise = (async () => {
    try {
      const original = await readFile(filePath);
      const zipped = await gzip(original);
      const result = { body: zipped, encoding: "gzip" };
      if (compressedCache.get(filePath) === entry) {
        // A file can grow between stat and read; never exceed the cache budget.
        if (result.body.length > entry.bytes) {
          discardCached(filePath);
        } else {
          cacheBytes += result.body.length - entry.bytes;
          entry.bytes = result.body.length;
        }
      }
      return result;
    } catch (error) {
      if (compressedCache.get(filePath) === entry) discardCached(filePath);
      throw error;
    }
  })();
  return entry.promise;
}

function encodingQuality(header, name) {
  const encodings = new Map((header || "").split(",").map((part) => {
    const [encoding, ...parameters] = part.trim().toLowerCase().split(";");
    const quality = parameters.map((item) => item.trim()).find((item) => item.startsWith("q="));
    const value = quality === undefined ? 1 : Number(quality.slice(2));
    return [encoding, Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0];
  }));
  if (encodings.has(name)) return encodings.get(name);
  if (name === "identity") return encodings.get("*") === 0 ? 0 : 1;
  return encodings.get("*") || 0;
}

function isFresh(req, etag, mtimeMs) {
  // If-None-Match takes precedence, using weak comparison for GET/HEAD.
  const match = req.headers["if-none-match"];
  if (match !== undefined) {
    return match.split(",").some((tag) => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === etag.replace(/^W\//, ""));
  }
  const since = Date.parse(req.headers["if-modified-since"] || "");
  return Number.isFinite(since) && Math.floor(mtimeMs / 1000) <= Math.floor(since / 1000);
}

const localHosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const backendPort = 8000;
let python;
let starting;

async function backendReady() {
  try {
    const response = await fetch(`http://127.0.0.1:${backendPort}/health`, {
      signal: AbortSignal.timeout(500), redirect: "error",
    });
    return response.ok && (await response.json()).status === "ok";
  } catch { return false; }
}

async function startBackend() {
  if (await backendReady()) return 200;
  if (!python) {
    python = spawn("python", ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(backendPort)], {
      cwd: path.join(ROOT, "..", "backend"), stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS ?? localHosts.map(host => `http://${host}`).join(",") },
    });
    python.on("error", error => console.error("Python launch failed:", error.message));
    python.once("close", () => { python = undefined; });
  }
  const deadline = Date.now() + 8000;
  while (python && Date.now() < deadline) {
    await delay(200);
    if (await backendReady()) return 201;
  }
  return 503;
}

// Only manage the child launched here, never a separately started backend.
process.on("exit", () => python?.kill());
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit());

const server = http.createServer(async (req, res) => {
  try {
    if (req.url === "/_studio/start") {
      const peer = req.socket.remoteAddress;
      if (req.method !== "POST") return res.writeHead(405, { Allow: "POST" }).end();
      if (!["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(peer) ||
          !localHosts.includes(req.headers.host) || req.headers.origin !== `http://${req.headers.host}` ||
          req.headers["x-studio-action"] !== "start") return res.writeHead(403).end();
      starting ??= startBackend().finally(() => { starting = undefined; });
      return res.writeHead(await starting, { "Cache-Control": "no-store" }).end();
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    let filePath = path.normalize(path.join(ROOT, urlPath));
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    let st = await stat(filePath).catch(() => null);
    if (st && st.isDirectory()) {
      filePath = path.join(filePath, "index.html");
      st = await stat(filePath).catch(() => null);
    }
    if (!st || !st.isFile()) {
      discardCached(filePath);
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("404 Not Found");
      return;
    }
    const contentType = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    // Weak validators describe content across identity and gzip representations.
    // ctime/inode also invalidate same-size rewrites and atomic file replacement.
    const version = `${st.dev}-${st.ino}-${st.size}-${st.mtimeMs}-${st.ctimeMs}`;
    const etag = `W/"${version}"`;
    if (compressedCache.get(filePath)?.version !== version) discardCached(filePath);
    const compressible = COMPRESSIBLE.test(contentType);
    const canGzip = compressible && st.size >= MIN_GZIP_BYTES && st.size <= MAX_GZIP_BYTES;
    const gzipQuality = encodingQuality(req.headers["accept-encoding"], "gzip");
    const identityQuality = encodingQuality(req.headers["accept-encoding"], "identity");
    const useGzip = canGzip && gzipQuality > 0 && gzipQuality >= identityQuality;
    const headers = {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      ETag: etag,
      "Last-Modified": st.mtime.toUTCString(),
      ...(compressible ? { Vary: "Accept-Encoding" } : {}),
    };
    if (!useGzip && identityQuality === 0) {
      res.writeHead(406, { ...headers, Vary: "Accept-Encoding", "Content-Length": 0 }).end();
      return;
    }
    if (isFresh(req, etag, st.mtimeMs)) {
      res.writeHead(304, headers).end();
      return;
    }
    if (useGzip) {
      const { body, encoding } = await compressedRepresentation(filePath, version, st.size);
      res.writeHead(200, { ...headers, "Content-Encoding": encoding, "Content-Length": body.length });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    // Identity HEAD needs metadata only, not a read of the entire resource.
    if (req.method === "HEAD") {
      res.writeHead(200, { ...headers, "Content-Length": st.size }).end();
      return;
    }
    const body = await readFile(filePath);
    res.writeHead(200, { ...headers, "Content-Length": body.length });
    res.end(body);
  } catch (err) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end("500 Internal Server Error");
    console.error(err);
  }
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Try: PORT=<other-port> npm start`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, () => {
  console.log(`AsyncIO Animations webapp running at http://localhost:${PORT}`);
});