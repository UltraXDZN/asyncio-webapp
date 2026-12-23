import asyncio
import unittest
from unittest.mock import patch

from app.synchronization import run_sync


class SynchronizationTests(unittest.IsolatedAsyncioTestCase):
    async def trace(self, scenario, count=3):
        events = []

        async def emit(kind, task, detail):
            await asyncio.sleep(0)
            events.append((kind, task, detail))

        async with asyncio.timeout(2):
            config = dict(scenario=scenario, requests=count, latency_ms=0)
            self.assertIsNone(await run_sync(config, emit))
        return events

    async def test_lock_serializes_shared_updates(self):
        events = await self.trace('lock')
        owner = None
        writes = []
        for kind, task, detail in events:
            if kind == 'acquired':
                self.assertIsNone(owner)
                owner = task
            elif kind == 'running':
                self.assertEqual(task, owner)
                writes.append(detail)
            elif kind == 'released':
                self.assertEqual(task, owner)
                owner = None
        self.assertIsNone(owner)
        self.assertEqual(writes, [f'Write counter = {i}' for i in (1, 2, 3)])
        self.assertTrue(any(kind == 'waiting' for kind, *_ in events))

    async def test_lock_released_on_exception(self):
        lock = asyncio.Lock()

        async def fail(kind, task, detail):
            if kind == 'running':
                self.assertTrue(lock.locked())
                raise RuntimeError('transport closed')

        with patch('app.synchronization.asyncio.Lock', return_value=lock):
            with self.assertRaises(ExceptionGroup) as error:
                await run_sync(dict(scenario='lock', requests=3, latency_ms=0), fail)
        self.assertIsInstance(error.exception.exceptions[0], RuntimeError)
        self.assertFalse(lock.locked())

    async def test_event_wakes_every_waiter_then_blocks_new_arrival(self):
        events = await self.trace('event')
        signals = [(i, text) for i, (kind, _, text) in enumerate(events) if kind == 'signal']
        (first, start), (clear, reset), (second, restart) = signals
        self.assertIn('set()', start)
        self.assertIn('clear()', reset)
        self.assertIn('set()', restart)
        for low, signal, high, expected in [
            (-1, first, clear, {'t1', 't2', 't3'}), (clear, second, len(events), {'t4'})
        ]:
            self.assertEqual({t for k, t, _ in events[low+1:signal] if k == 'waiting'}, expected)
            self.assertFalse(any(k == 'running' for k, *_ in events[low+1:signal]))
            self.assertEqual({t for k, t, _ in events[signal+1:high] if k == 'running'}, expected)

    async def test_condition_rechecks_predicate_after_reacquiring(self):
        condition = asyncio.Condition()
        events = []

        async def emit(kind, task, detail):
            if kind in {'waiting', 'acquired', 'signal', 'running'}:
                self.assertTrue(condition.locked())
            events.append((kind, task, detail))
            await asyncio.sleep(0)

        with patch('app.synchronization.asyncio.Condition', return_value=condition):
            async with asyncio.timeout(2):
                await run_sync(dict(scenario='condition', requests=3, latency_ms=0), emit)
        self.assertFalse(condition.locked())
        order = [(k, t) for k, t, _ in events]
        signal = order.index(('signal', 'producer'))
        release = order.index(('released', 'producer'))
        self.assertLess(signal, release)
        for task in ('t1', 't2', 't3'):
            self.assertLess(order.index(('waiting', task)), signal)
            self.assertEqual([k for k, t in order[release:] if t == task],
                             ['acquired', 'running', 'released', 'completed'])
            self.assertIn('ready = True', events[order.index(('running', task))][2])

    async def test_cancellation_joins_workers(self):
        for scenario in ('lock', 'event', 'condition'):
            with self.subTest(scenario=scenario):
                baseline = asyncio.all_tasks()
                blocked = asyncio.Event()

                async def emit(kind, task, detail):
                    if task == 't3' and kind == 'waiting':
                        blocked.set()

                config = dict(scenario=scenario, requests=3, latency_ms=2000)
                async with asyncio.timeout(2):
                    run = asyncio.create_task(run_sync(config, emit))
                    await blocked.wait()
                    run.cancel()
                    with self.assertRaises(asyncio.CancelledError):
                        await run
                self.assertEqual(asyncio.all_tasks(), baseline)
