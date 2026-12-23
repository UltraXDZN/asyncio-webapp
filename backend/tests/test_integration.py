"""Exercise the assembled ASGI endpoint and real runners without a TCP WS server."""

import asyncio
import json
import unittest
from importlib.util import find_spec


@unittest.skipUnless(find_spec('app.main'), 'pending assembly of app.main and runners')
class IntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def exchange(self, config, *, disconnect=False):
        from app.main import app

        incoming = asyncio.Queue()
        incoming.put_nowait({'type': 'websocket.connect'})
        incoming.put_nowait({'type': 'websocket.receive', 'text': json.dumps(config)})
        messages = []
        frames = []

        async def send(frame):
            frames.append(frame['type'])
            if frame['type'] == 'websocket.send':
                messages.append(json.loads(frame['text']))
                if disconnect and len(messages) == 1:
                    incoming.put_nowait({'type': 'websocket.disconnect', 'code': 1000})

        scope = {
            'type': 'websocket', 'asgi': {'version': '3.0', 'spec_version': '2.3'},
            'scheme': 'ws', 'path': '/ws/run', 'query_string': b'',
            'headers': [(b'origin', b'http://localhost:8090'), (b'host', b'localhost')],
            'client': ('127.0.0.1', 34567), 'server': ('localhost', 8000),
            'subprotocols': [], 'root_path': '', 'http_version': '1.1',
        }
        async with asyncio.timeout(5):
            await app(scope, incoming.get, send)
        self.assertEqual(frames[0], 'websocket.accept')
        if not disconnect:
            self.assertEqual(frames[-1], 'websocket.close')
        return messages

    async def test_all_scenarios(self):
        for scenario in ('http', 'semaphore', 'lock', 'event', 'condition'):
            with self.subTest(scenario=scenario):
                messages = await self.exchange({'scenario': scenario, 'requests': 3,
                                                'concurrency': 2, 'latency_ms': 5})
                self.assertEqual(messages[-1]['kind'], 'done', messages[-1])
                events = messages[:-1]
                self.assertTrue(events)
                elapsed = 0
                for seq, event in enumerate(events, 1):
                    self.assertEqual(event['seq'], seq)
                    self.assertIs(type(event['elapsed_ms']), int)
                    self.assertGreaterEqual(event['elapsed_ms'], elapsed)
                    elapsed = event['elapsed_ms']
                    for field in ('kind', 'task', 'detail'):
                        self.assertIsInstance(event[field], str)
                    self.assertNotIn(event['kind'], ('error', 'done', 'failed'))
                completed = {e['task'] for e in events if e['kind'] == 'completed'}
                self.assertTrue({'t1', 't2', 't3'} <= completed)

    async def test_validation_error_only(self):
        messages = await self.exchange({'scenario': 'http', 'requests': True})
        self.assertEqual([m['kind'] for m in messages], ['error'])
        self.assertTrue(messages[0]['detail'])

    async def test_task_failure_is_not_protocol_error(self):
        messages = await self.exchange({'scenario': 'http', 'requests': 1,
                                        'latency_ms': 1, 'fail_times': 1, 'retries': 0})
        self.assertIn('failed', [m['kind'] for m in messages])
        self.assertEqual(messages[-1]['kind'], 'done')

    async def test_disconnect_interrupts_slow_run(self):
        before = asyncio.all_tasks()
        async with asyncio.timeout(1):
            messages = await self.exchange({'scenario': 'http', 'requests': 1,
                                            'latency_ms': 2000, 'timeout_ms': 5000},
                                           disconnect=True)
        self.assertTrue(messages)
        self.assertFalse(any(m['kind'] in ('done', 'error') for m in messages))
        await asyncio.sleep(0)
        self.assertFalse(asyncio.all_tasks() - before)
