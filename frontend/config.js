// Source-tree development only. The Netlify build replaces the published copy.
window.ASYNCIO_API_URL = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)
  ? "http://localhost:8000"
  : "";
