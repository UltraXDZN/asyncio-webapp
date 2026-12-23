"""One validated scenario per socket. The endpoint owns errors and close."""

import asyncio

from starlette.websockets import WebSocket, WebSocketDisconnect


def _runner(scenario):
    if scenario in ('http', 'semaphore'):
        from .networking import run_http
        return run_http
    if scenario in ('lock', 'event', 'condition'):
        from .synchronization import run_sync
        return run_sync
    raise ValueError('unknown scenario')


async def stream_run(ws: WebSocket, config: dict) -> None:
    run = _runner(config['scenario'])
    loop = asyncio.get_running_loop()
    started = loop.time()
    seq = 0
    lock = asyncio.Lock()
    disconnected = loop.create_future()

    async def send(message):
        if disconnected.done():
            return
        try:
            await ws.send_json(message)
        except (WebSocketDisconnect, OSError):
            # A write can discover a lost peer before receive does.
            if not disconnected.done():
                disconnected.set_result(None)

    async def emit(kind: str, task: str, detail: str) -> None:
        nonlocal seq
        # Keep numbering and delivery together, including under backpressure.
        async with lock:
            seq += 1
            await send({
                'seq': seq, 'elapsed_ms': int((loop.time() - started) * 1000),
                'kind': kind, 'task': task, 'detail': detail,
            })

    async def watch_close():
        try:
            while (await ws.receive())['type'] != 'websocket.disconnect':
                # Extra frames cannot start another run on this connection.
                await asyncio.sleep(0)
        except (WebSocketDisconnect, OSError):
            pass
        if not disconnected.done():
            disconnected.set_result(None)

    async def produce():
        await run(config, emit)
        await send({'kind': 'done'})

    reader = asyncio.create_task(watch_close())
    worker = asyncio.create_task(produce())
    try:
        await asyncio.wait((reader, worker, disconnected),
                           return_when=asyncio.FIRST_COMPLETED)
        if reader.done():
            reader.result()
        if not disconnected.done():
            worker.result()  # Propagate scenario errors to the endpoint.
    finally:
        # Also drain both tasks on endpoint timeout or server cancellation.
        disconnected.cancel()
        reader.cancel()
        worker.cancel()
        await asyncio.gather(reader, worker, return_exceptions=True)
