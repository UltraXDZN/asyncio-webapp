"""One isolated HTTP/1.0 loopback demo per validated run, without proxies or redirects."""

import asyncio
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from http import HTTPStatus

_HOST = '127.0.0.1'
_MAX_BACKOFF_MS = 2000
_TRANSIENT = {408, 429, 500, 502, 503, 504}
Emit = Callable[[str, str, str], Awaitable[None]]


async def _close(writer):
    writer.close()
    with suppress(OSError):
        await writer.wait_closed()


async def _reply(task, attempt, latency_ms, fail_times):
    await asyncio.sleep(latency_ms / 1000)
    return 503 if attempt <= fail_times else 200


async def _serve(reader, writer, routes, latency_ms, fail_times):
    try:
        async with asyncio.timeout(3):
            header = await reader.readuntil(b'\r\n\r\n')
            route = routes.get(header.split(b'\r\n', 1)[0])
            status = await _reply(*route, latency_ms, fail_times) if route else 404
            writer.write(
                f'HTTP/1.0 {status} {HTTPStatus(status).phrase}\r\n'
                'Content-Length: 0\r\nConnection: close\r\n\r\n'.encode('ascii')
            )
            await writer.drain()
    except (OSError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        # A timed-out client can disconnect before the server replies.
        pass
    finally:
        await _close(writer)


def _request_line(task, attempt):
    return f'GET /demo/{task}/{attempt} HTTP/1.0'.encode('ascii')


@asynccontextmanager
async def _server(latency_ms, fail_times):
    if type(latency_ms) is not int or not 0 <= latency_ms <= 2000:
        raise ValueError('Invalid latency_ms')
    if type(fail_times) is not int or not 0 <= fail_times <= 4:
        raise ValueError('Invalid fail_times')
    routes = {
        _request_line(f't{i}', n): (f't{i}', n)
        for i in range(1, 11) for n in range(1, 5)
    }
    connections = {}
    closing = False

    def accept(reader, writer):
        if closing or len(connections) >= len(routes):
            writer.close()
            return
        handler = asyncio.create_task(_serve(reader, writer, routes, latency_ms, fail_times))
        connections[handler] = writer
        handler.add_done_callback(connections.pop)

    server = await asyncio.start_server(accept, _HOST, 0, limit=1024)
    try:
        yield server.sockets[0].getsockname()[1]
    finally:
        closing = True
        server.close()
        # Close even writers whose handlers haven't started, before wait_closed.
        for handler, writer in connections.items():
            writer.close()
            handler.cancel()
        await asyncio.gather(*connections, return_exceptions=True)
        await server.wait_closed()


async def _get(port, task, attempt):
    reader, writer = await asyncio.open_connection(_HOST, port, limit=1024)
    try:
        writer.write(_request_line(task, attempt) + b'\r\n\r\n')
        await writer.drain()
        header = await reader.readuntil(b'\r\n\r\n')
        protocol, code, _ = header.split(b' ', 2)
        if protocol != b'HTTP/1.0' or len(code) != 3 or not code.isdigit():
            raise ValueError('Invalid HTTP response')
        return int(code)
    finally:
        await _close(writer)


async def _attempt(port, task, attempt, timeout_ms, emit):
    await emit('request', task, f'GET /demo/{task}/{attempt} (attempt {attempt})')
    loop = asyncio.get_running_loop()
    start = loop.time()
    try:
        async with asyncio.timeout(timeout_ms / 1000):
            status = await _get(port, task, attempt)
    except TimeoutError:
        reason = f'Attempt {attempt} timed out after {timeout_ms} ms'
        await emit('timeout', task, reason)
        return False, True, reason
    except (OSError, asyncio.IncompleteReadError):
        reason = f'Connection error on attempt {attempt}'
        await emit('response', task, reason)
        return False, True, reason
    except (ValueError, asyncio.LimitOverrunError):
        return False, False, 'Invalid HTTP response'
    elapsed = (loop.time() - start) * 1000
    result = f'HTTP {status} in {elapsed:.1f} ms (attempt {attempt})'
    await emit('response', task, result)
    return 200 <= status < 300, status in _TRANSIENT, result


async def run_http(config: dict, emit: Emit) -> None:
    """Run HTTP and semaphore scenarios. The caller validates and bounds config."""
    if any(key in config for key in ('url', 'host', 'port', 'destination')):
        raise ValueError('Destinations are fixed')
    limit = config['concurrency']
    permits = asyncio.Semaphore(limit)
    occupied = waiting = 0
    attempts = config['retries'] + 1

    async def worker(task):
        nonlocal occupied, waiting
        await emit('queued', task, 'Ready for HTTP')
        for n in range(1, attempts + 1):
            waiting += 1
            try:
                await emit('waiting', task, f'{waiting} queued; {occupied}/{limit} occupied')
                await permits.acquire()
            finally:
                waiting -= 1
            occupied += 1
            try:
                await emit('acquired', task, f'{occupied}/{limit} occupied; {waiting} queued')
                ok, transient, detail = await _attempt(port, task, n, config['timeout_ms'], emit)
            finally:
                occupied -= 1
                permits.release()
            await emit('released', task, f'{occupied}/{limit} occupied; {waiting} queued')
            if ok or not transient or n == attempts:
                await emit('completed' if ok else 'failed', task, detail)
                return
            delay = min(_MAX_BACKOFF_MS, config['backoff_ms'] * 2 ** (n - 1))
            await emit('retry', task, f'Retry {n}/{attempts - 1}: {detail}')
            await emit('backoff', task, f'Waiting {delay} ms')
            await asyncio.sleep(delay / 1000)

    async with _server(config['latency_ms'], config['fail_times']) as port:
        async with asyncio.TaskGroup() as group:
            for i in range(1, config['requests'] + 1):
                group.create_task(worker(f't{i}'))
