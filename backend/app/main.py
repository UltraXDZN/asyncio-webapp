"""HTTP health and single-run WebSocket boundary for the live examples."""

import asyncio
import json
import logging
import os
from threading import BoundedSemaphore
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from starlette.websockets import WebSocketState

DEFAULT_ORIGINS = 'http://localhost:8090,http://127.0.0.1:8090'
SCENARIOS = ('http', 'lock', 'event', 'condition', 'semaphore')
# default, minimum, maximum
FIELDS = {
    'requests': (5, 1, 10),
    'concurrency': (3, 1, 5),
    'latency_ms': (200, 0, 2000),
    'timeout_ms': (1000, 1, 5000),
    'retries': (0, 0, 3),
    'backoff_ms': (100, 0, 1000),
    'fail_times': (0, 0, 4),
}
MAX_MESSAGE_BYTES = 4096
INPUT_SECONDS = 5
RUN_SECONDS = 30
# Per worker, including clients still submitting their first message. Never queue.
slots = BoundedSemaphore(8)
logger = logging.getLogger(__name__)


def allowed_origins(value: str) -> frozenset[str]:
    origins = frozenset(item.strip() for item in value.split(','))
    for origin in origins:
        url = urlsplit(origin)
        local = url.hostname in ('localhost', '127.0.0.1', '::1')
        if (not url.hostname or '*' in origin or '@' in origin or '\\' in origin
                or any(c.isspace() for c in origin) or url.netloc.endswith(':')
                or url.port == 0 or origin != f'{url.scheme}://{url.netloc}'
                or not (url.scheme == 'https' or (local and url.scheme == 'http'))):
            raise ValueError('ALLOWED_ORIGINS requires exact HTTPS origins or local HTTP origins')
    return origins


ORIGINS = allowed_origins(os.getenv('ALLOWED_ORIGINS', DEFAULT_ORIGINS))
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(CORSMiddleware, allow_origins=list(ORIGINS), allow_methods=['GET'])


@app.middleware('http')
async def check_origin(request: Request, call_next):
    origins = request.headers.getlist('origin')
    # Non-browser health probes don't send Origin. Reject duplicate headers.
    if origins and (len(origins) != 1 or origins[0] not in ORIGINS):
        return Response(status_code=403)
    return await call_next(request)


@app.get('/health')
async def health():
    return {'status': 'ok'}


def unique_fields(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('Duplicate field')
    return obj


def parse_config(text: str | None) -> dict:
    if not text or len(text.encode()) > MAX_MESSAGE_BYTES:
        raise ValueError('Expected a small text message')
    data = json.loads(text, object_pairs_hook=unique_fields)
    if not isinstance(data, dict) or data.get('scenario') not in SCENARIOS:
        raise ValueError('Unknown scenario')
    if data.keys() - FIELDS.keys() - {'scenario'}:
        raise ValueError('Unknown field')
    for name, (default, minimum, maximum) in FIELDS.items():
        value = data.setdefault(name, default)
        if type(value) is not int or not minimum <= value <= maximum:
            raise ValueError('Invalid integer option')
    return data


async def error(ws: WebSocket, detail: str):
    await ws.send_json({'kind': 'error', 'detail': detail})


async def execute(ws: WebSocket):
    try:
        async with asyncio.timeout(INPUT_SECONDS):
            message = await ws.receive()
    except TimeoutError:
        return await error(ws, 'Configuration timed out.')
    if message['type'] == 'websocket.disconnect':
        return
    try:
        config = parse_config(message.get('text'))
    except (ValueError, RecursionError):
        return await error(ws, 'Invalid scenario configuration.')

    try:
        from .stream import stream_run

        async with asyncio.timeout(RUN_SECONDS):
            await stream_run(ws, config)
    except WebSocketDisconnect:
        raise
    except TimeoutError:
        await error(ws, 'Run timed out.')
    except Exception:
        logger.exception('Scenario failed')
        await error(ws, 'Run failed.')


async def accept_origin(ws: WebSocket) -> bool:
    origins = ws.headers.getlist('origin')
    if len(origins) != 1 or origins[0] not in ORIGINS:
        await ws.close(code=1008)
        return False
    await ws.accept()
    return True


@app.websocket('/ws/status')
async def status(ws: WebSocket):
    if not await accept_origin(ws):
        return
    try:
        await ws.send_json({'status': 'ok'})
        await ws.close()
    except WebSocketDisconnect:
        return


@app.websocket('/ws/run')
async def run(ws: WebSocket):
    if not await accept_origin(ws):
        return
    try:
        if not slots.acquire(blocking=False):
            return await error(ws, 'Server busy. Try again later.')
        try:
            await execute(ws)
        finally:
            slots.release()
    except WebSocketDisconnect:
        return
    finally:
        if (ws.client_state == WebSocketState.CONNECTED
                and ws.application_state == WebSocketState.CONNECTED):
            await ws.close()
