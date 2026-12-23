import asyncio
import unittest
from unittest.mock import patch

from app import networking as net


class NetworkingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.events = []
        self.config = dict(scenario='http', requests=1, concurrency=1, latency_ms=0,
                           timeout_ms=1000, retries=0, backoff_ms=10, fail_times=0)

    async def emit(self, kind, task, detail):
        self.events.append((kind, task, detail))

    async def run_demo(self, **options):
        await net.run_http(self.config | options, self.emit)

    def details(self, kind, task='t1'):
        return [d for k, t, d in self.events if (k, t) == (kind, task)]

    async def test_real_loopback_isolation_and_shutdown(self):
        async with net._server(0, 1) as first, net._server(0, 0) as second:
            self.assertNotEqual(first, second)
            reader, writer = await asyncio.open_connection('127.0.0.1', first)
            try:
                writer.write(b'GET /demo/t1/1 HTTP/1.0\r\n\r\n')
                await writer.drain()
                self.assertTrue((await reader.read()).startswith(b'HTTP/1.0 503 '))
            finally:
                writer.close()
                await writer.wait_closed()
            self.assertEqual(await net._get(second, 't1', 1), 200)
        with self.assertRaises(OSError):
            await net._get(first, 't1', 1)

    async def test_invalid_server_options_and_custom_destination(self):
        for options in [dict(latency_ms=x) for x in (-1, 2001, True)] + [
            dict(fail_times=x) for x in (-1, 5, 1.0)
        ] + [dict(url='https://example.invalid/')]:
            with self.subTest(options=options), self.assertRaises(ValueError):
                await self.run_demo(**options)

    async def test_real_server_concurrency(self):
        original = net._reply
        active = peak = 0
        barrier = asyncio.Event()

        async def measured(*args):
            nonlocal active, peak
            active += 1
            peak = max(active, peak)
            if active == 3:
                barrier.set()
            try:
                await barrier.wait()
                return await original(*args)
            finally:
                active -= 1

        with patch.object(net, '_reply', measured):
            await self.run_demo(scenario='semaphore', requests=5, concurrency=3, latency_ms=10)
        self.assertEqual(peak, 3)
        for kind in ('acquired', 'released', 'completed'):
            self.assertEqual(sum(k == kind for k, _, _ in self.events), 5)

    async def test_timeout_does_not_cancel_fast_sibling(self):
        original = net._reply
        before = asyncio.all_tasks()

        async def mixed(task, attempt, latency, failures):
            return await original(task, attempt, 1500 if task == 't1' else 0, failures)

        with patch.object(net, '_reply', mixed):
            await self.run_demo(requests=2, concurrency=2, timeout_ms=150, retries=1)
        self.assertEqual(len(self.details('timeout')), 2)
        self.assertEqual(len(self.details('failed')), 1)
        self.assertEqual(len(self.details('completed', 't2')), 1)
        self.assertFalse(asyncio.all_tasks() - before)

    async def test_transient_retries_and_nonblocking_backoff(self):
        start = asyncio.get_running_loop().time()
        await self.run_demo(requests=2, retries=3, fail_times=2, backoff_ms=30)
        self.assertGreaterEqual(asyncio.get_running_loop().time() - start, .089)
        self.assertEqual([x.split()[1] for x in self.details('response')], ['503', '503', '200'])
        self.assertIn(' ms', self.details('completed')[0])
        self.assertEqual(self.details('backoff'), ['Waiting 30 ms', 'Waiting 60 ms'])
        order = [(k, t) for k, t, _ in self.events if k in ('backoff', 'request')]
        self.assertEqual(order[:3], [('request', 't1'), ('backoff', 't1'), ('request', 't2')])

    async def test_capped_backoff_and_retry_exhaustion(self):
        with patch.object(net, '_MAX_BACKOFF_MS', 15):
            await self.run_demo(fail_times=4, retries=3)
        self.assertEqual(self.details('backoff'), ['Waiting 10 ms', 'Waiting 15 ms', 'Waiting 15 ms'])
        self.assertEqual(len(self.details('request')), 4)
        self.assertEqual(len(self.details('failed')), 1)

    async def test_permanent_error_never_retries(self):
        async def permanent(*args):
            return 404

        with patch.object(net, '_reply', permanent):
            await self.run_demo(retries=3)
        self.assertIn('404', self.details('failed')[0])
        self.assertEqual(len(self.details('request')), 1)
        self.assertFalse(self.details('retry'))

    async def test_cancel_during_backoff(self):
        sleeping = asyncio.Event()
        record = self.emit

        async def observe(kind, task, detail):
            await record(kind, task, detail)
            if kind == 'backoff':
                sleeping.set()

        self.emit = observe
        run = asyncio.create_task(self.run_demo(fail_times=4, retries=3, backoff_ms=1000))
        await asyncio.wait_for(sleeping.wait(), 1)
        run.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await run
        self.assertEqual(len(self.details('request')), 1)
        self.assertFalse(self.details('failed'))

    async def test_cancel_releases_permit_and_closes_handlers(self):
        before = asyncio.all_tasks()
        started = asyncio.Event()
        permit = asyncio.Semaphore(1)
        original = net._reply

        async def observe(*args):
            started.set()
            return await original(*args)

        with patch.object(net, '_reply', observe), patch.object(asyncio, 'Semaphore', return_value=permit):
            run = asyncio.create_task(self.run_demo(latency_ms=2000, requests=3, retries=3))
            await asyncio.wait_for(started.wait(), 1)
            run.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await run
        self.assertFalse(permit.locked())
        self.assertFalse(self.details('timeout'))
        self.assertFalse(self.details('retry'))
        self.assertFalse(asyncio.all_tasks() - before)
