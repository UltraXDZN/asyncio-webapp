import asyncio
import sys
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import ANY, AsyncMock, patch

from starlette.websockets import WebSocket, WebSocketDisconnect

from app.stream import stream_run


class Socket(WebSocket):
    def __init__(self):
        self.incoming = asyncio.Queue()
        self.messages = []
        self.reading = False
        self.sending = False

    async def receive(self):
        self.reading = True
        try:
            return await self.incoming.get()
        finally:
            self.reading = False

    async def send_json(self, data, mode='text'):

        if self.sending:
            raise AssertionError('overlapping sends')
        self.sending = True
        try:
            await asyncio.sleep(0)
            self.messages.append(data)
        finally:
            self.sending = False


class StreamTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.http = AsyncMock()
        self.sync = AsyncMock()
        self.enterContext(patch.dict(sys.modules, {
            'app.networking': SimpleNamespace(run_http=self.http),
            'app.synchronization': SimpleNamespace(run_sync=self.sync),
        }))
        self.ws = Socket()
        self.config = {'scenario': 'http'}

    async def test_dispatch_and_per_connection_sequence(self):
        async def run(config, emit):
            await emit('failed', 't1', config['scenario'])

        self.http.side_effect = self.sync.side_effect = run
        for scenario in ('http', 'semaphore', 'lock', 'condition', 'event'):
            ws = Socket()
            config = {'scenario': scenario, 'requests': 1}
            await stream_run(ws, config)
            expected = self.http if scenario in ('http', 'semaphore') else self.sync
            self.assertIs(expected.await_args.args[0], config)
            self.assertEqual(ws.messages, [
                {'seq': 1, 'elapsed_ms': ANY, 'kind': 'failed',
                 'task': 't1', 'detail': scenario}, {'kind': 'done'}])
            self.assertFalse(ws.reading)

    async def test_concurrent_emission_and_extra_input(self):
        async def run(config, emit):
            await asyncio.gather(*(emit('running', f't{i}', 'start') for i in range(1, 11)))

        self.http.side_effect = run
        self.ws.incoming.put_nowait({'type': 'websocket.receive', 'text': '{}'})
        await stream_run(self.ws, self.config)
        self.http.assert_awaited_once()
        *events, terminal = self.ws.messages
        self.assertEqual(terminal, {'kind': 'done'})
        self.assertEqual([e['seq'] for e in events], list(range(1, 11)))
        self.assertCountEqual([e['task'] for e in events], [f't{i}' for i in range(1, 11)])
        times = [e['elapsed_ms'] for e in events]
        self.assertTrue(all(type(t) is int and t >= 0 for t in times))
        self.assertEqual(times, sorted(times))

    async def test_runner_error_is_left_to_endpoint(self):
        self.http.side_effect = RuntimeError('runner failed')
        with self.assertRaisesRegex(RuntimeError, 'runner failed'):
            await stream_run(self.ws, self.config)
        self.assertEqual(self.ws.messages, [])
        self.assertFalse(self.ws.reading)

    async def test_disconnect_and_deadline_drain_children(self):
        for cause in ('disconnect', 'deadline', 'write_error', 'write_disconnect'):
            with self.subTest(cause=cause), self.assert_no_leaks():
                ws = Socket()
                started = asyncio.Event()
                cleaned = asyncio.Event()

                async def run(config, emit):
                    try:
                        started.set()
                        if cause.startswith('write'):
                            await emit('request', 't1', 'sending')
                        await asyncio.Future()
                    finally:
                        await emit('cancelled', 't1', 'stopped')
                        await asyncio.sleep(0)
                        cleaned.set()

                if cause.startswith('write'):
                    error = OSError() if cause == 'write_error' else WebSocketDisconnect()
                    ws.send_json = AsyncMock(side_effect=error)
                self.http.side_effect = run
                async with asyncio.timeout(2):
                    stream = asyncio.create_task(stream_run(ws, self.config))
                    await started.wait()
                    if cause == 'deadline':
                        stream.cancel()
                        with self.assertRaises(asyncio.CancelledError):
                            await stream
                    else:
                        if cause == 'disconnect':
                            ws.incoming.put_nowait({'type': 'websocket.disconnect'})
                        await stream
                self.assertTrue(cleaned.is_set())
                self.assertFalse(ws.reading)
                self.assertEqual(ws.messages, [])
                if isinstance(ws.send_json, AsyncMock):
                    ws.send_json.assert_awaited_once()

    async def test_disconnect_interrupts_blocked_send(self):
        interrupted = asyncio.Event()

        async def blocked_send(message):
            self.ws.incoming.put_nowait({'type': 'websocket.disconnect'})
            try:
                await asyncio.Future()
            finally:
                interrupted.set()

        async def run(config, emit):
            await emit('running', 't1', 'start')

        self.http.side_effect = run
        self.ws.send_json = AsyncMock(side_effect=blocked_send)
        async with asyncio.timeout(2):
            await stream_run(self.ws, self.config)
        self.assertTrue(interrupted.is_set())
        self.ws.send_json.assert_awaited_once()

    @contextmanager
    def assert_no_leaks(self):
        before = asyncio.all_tasks()
        yield
        self.assertFalse(asyncio.all_tasks() - before)
