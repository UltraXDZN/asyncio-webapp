# Static frontend and live asyncio API

These files describe a future release, not a deployed service. Run commands from the repository root after combining the frontend and backend changes. No provider account is needed for local checks.

## Local development

Use Python 3.11+ in a virtual environment and Node 22. In separate shells:

```sh
(cd backend && python -m pip install -r requirements.txt && python -m uvicorn app.main:app --host 127.0.0.1 --port 8000)
```

```sh
npm ci
npm start
```

Open `http://localhost:8090/#/live`. The source `frontend/config.js` sets `window.ASYNCIO_API_URL` to `http://localhost:8000` only on loopback hostnames and leaves it empty elsewhere. The API defaults to `ALLOWED_ORIGINS=http://localhost:8090,http://127.0.0.1:8090`. Check `curl -f http://localhost:8000/health` and run a live scenario. The offline sandbox at `#/sandbox` also works with the API stopped.

## Offline checks

```sh
python -m pip install PyYAML  # one-time test prerequisite if missing
python scripts/test_deployment.py -v
ASYNCIO_API_URL=https://api.example.org node scripts/build-frontend.mjs
```

Tests use disposable fixtures, parse both manifests and exercise the real build without contacting providers. The last command requires the integrated `frontend/` and only packages files; the example domain is not a running API. The build replaces `dist/`, not the source config. Check `dist/config.js` and review the public file list before release. Everything non-hidden under `frontend/` is public; keep private files elsewhere. Never publish the repository root or a failed build.

## Provider settings (only after release approval)

1. Choose the exact Netlify site origin first, e.g. `https://your-site.netlify.app`. Review the plan before provisioning; stop if paid resources are required.
2. Render: use the root `render.yaml` Blueprint. It requests a free Python web service with automatic deploys off, `backend/` as root, requirements installation, Uvicorn on `0.0.0.0:$PORT`, and `/health` as health check. Supply `ALLOWED_ORIGINS` at setup (`sync: false`); for an existing service update it directly. Use comma-separated exact HTTPS frontend origins, no paths, trailing slashes or wildcards. Include a custom domain or preview only if explicitly trusted. Origin checks are not authentication.
3. Netlify: leave base at repository root. Set **build** variable `ASYNCIO_API_URL` to the actual Render HTTPS origin, e.g. `https://your-service.onrender.com`. Use a lowercase DNS hostname with no credentials, path, query or fragment. This value is public, never a secret. Do not use a WebSocket URL. The client derives `wss://your-service.onrender.com/ws/run`; the socket connects directly to Render. `netlify.toml` runs the Node build and publishes only `dist/`. Missing or invalid settings fail the build, including previews. Rebuild whenever the API origin changes. Changing the frontend origin also requires updating Render’s allowlist and restarting the API.
4. Verify the actual HTTPS `/health` response and served `/config.js` value. On the intended site, check the browser Network panel for a successful `/ws/run` upgrade, increasing event sequence numbers, a final `done` and socket closure. Verify an unlisted origin cannot start a run. If the service is asleep, allow time for startup and retry. For a failed release, restore the previous compatible frontend artifact and backend revision with their matching origin settings.
