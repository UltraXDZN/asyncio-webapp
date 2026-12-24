import asyncio
import json
import sys
import unittest
from threading import BoundedSemaphore, Event
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import WebSocketDisconnect
from fastapi.testclient import TestClient

from app import main


class BoundaryTests(unittest.TestCase):
    def setUp(self):
        self.client = self.enterContext(TestClient(main.app))
        self.origin = next(iter(main.ORIGINS))
        self.runner = AsyncMock()
        stream = SimpleNamespace(stream_run=self.runner)
        self.enterContext(patch.dict(sys.modules, {'app.stream': stream}))

    def connect(self):
        return self.client.websocket_connect('/ws/run', headers={'Origin': self.origin})

    def terminal(self, ws, kind='error'):
        result = ws.receive_json()
        self.assertEqual(result['kind'], kind)
        if kind == 'error':
            self.assertTrue(result['detail'])
        self.assertEqual(ws.receive()['type'], 'websocket.close')
        return result

    def test_settings(self):
        self.assertEqual(main.allowed_origins(main.DEFAULT_ORIGINS),
                         {'http://localhost:8090', 'http://127.0.0.1:8090'})
        self.assertEqual(main.allowed_origins('https://one.test, https://two.test'),
                         {'https://one.test', 'https://two.test'})
        for origin in ('', '*', 'http://example.org', 'https://*.test', 'null',
                       'https://a.test/path', 'https://user@a.test', 'https://a.test:99999'):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                main.allowed_origins(origin)

    def test_health_and_cors(self):
        self.assertEqual(self.client.get('/health').json(), {'status': 'ok'})
        headers = {'Origin': self.origin}
        response = self.client.get('/health', headers=headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['access-control-allow-origin'], self.origin)
        headers['Access-Control-Request-Method'] = 'GET'
        self.assertEqual(self.client.options('/health', headers=headers).status_code, 200)

    def test_status_socket_needs_no_run_slot(self):
        with patch.object(main, 'slots', BoundedSemaphore(0)):
            with self.client.websocket_connect('/ws/status', headers={'Origin': self.origin}) as ws:
                self.assertEqual(ws.receive_json(), {'status': 'ok'})
                self.assertEqual(ws.receive()['type'], 'websocket.close')
        self.runner.assert_not_awaited()

    def test_denied_origins(self):
        for origin in ('null', self.origin + '.invalid', self.origin + '/'):
            headers = {'Origin': origin}
            response = self.client.get('/health', headers=headers)
            self.assertEqual(response.status_code, 403)
            self.assertNotIn('access-control-allow-origin', response.headers)
            self.assertEqual(self.client.options('/health', headers=headers).status_code, 403)
        for headers in ({}, {'Origin': 'null'}, {'Origin': self.origin + '.invalid'}):
            for path in ('/ws/run', '/ws/status'):
                with self.assertRaises(WebSocketDisconnect) as denied:
                    with self.client.websocket_connect(path, headers=headers):
                        self.fail('unexpected handshake')
                self.assertEqual(denied.exception.code, 1008)
        self.runner.assert_not_awaited()

    def test_defaults_and_separate_runs(self):
        async def finish(ws, config):
            await ws.send_json({'kind': 'done'})

        self.runner.side_effect = finish
        for name in ('http', 'lock', 'event', 'condition', 'semaphore'):
            with self.connect() as ws:
                ws.send_json({'scenario': name})
                self.terminal(ws, 'done')
            self.assertEqual(self.runner.await_args_list[-1].args[1], dict(
                scenario=name, requests=5, concurrency=3, latency_ms=200,
                timeout_ms=1000, retries=0, backoff_ms=100, fail_times=0))
        self.assertEqual(self.runner.await_count, 5)
        calls = self.runner.await_args_list
        self.assertIsNot(calls[0].args[1], calls[-1].args[1])

    def test_integer_limits(self):
        for key, low, high in [('requests', 1, 10), ('concurrency', 1, 5),
                               ('latency_ms', 0, 2000), ('timeout_ms', 1, 5000),
                               ('retries', 0, 3), ('backoff_ms', 0, 1000), ('fail_times', 0, 4)]:
            for value in (low, high, low - 1, high + 1, True, False, '1', 1.0, None, [], {}):
                text = json.dumps({'scenario': 'http', key: value})
                with self.subTest(key=key, value=value):
                    if type(value) is int and value in (low, high):
                        self.assertEqual(main.parse_config(text)[key], value)
                    else:
                        with self.assertRaises(ValueError):
                            main.parse_config(text)

    def test_invalid_input_never_dispatched(self):
        for text in ('print(1)', '{}', '[]', 'null', '{"scenario":"other"}',
                     '{"scenario":"lock","scenario":"http"}',
                     '{"scenario":"event","source":"print(1)"}',
                     '{"scenario":"http","url":"https://example.org"}',
                     '{"scenario":"http","requests":true}', '[' * 2000 + ']' * 2000,
                     '{"scenario":"http"}' + ' ' * 4096):
            with self.connect() as ws:
                ws.send_text(text)
                self.terminal(ws)
        with self.connect() as ws:
            ws.send_bytes(b'{"scenario":"http"}')
            self.terminal(ws)
        self.runner.assert_not_awaited()

    def test_deadlines(self):
        with patch.object(main, 'INPUT_SECONDS', 0.02), self.connect() as ws:
            self.assertIn('timed out', self.terminal(ws)['detail'])
        self.runner.assert_not_awaited()
        cleaned = Event()

        async def stall(ws, config):
            try:
                await asyncio.Future()
            finally:
                cleaned.set()

        self.runner.side_effect = stall
        with patch.object(main, 'RUN_SECONDS', 0.02), self.connect() as ws:
            ws.send_json({'scenario': 'event'})
            self.assertIn('timed out', self.terminal(ws)['detail'])
            self.assertTrue(cleaned.is_set())

    def test_busy_and_disconnect_release(self):
        async def wait_for_disconnect(ws, config):
            await ws.send_json({'kind': 'waiting'})
            await ws.receive_text()

        self.runner.side_effect = wait_for_disconnect
        with patch.object(main, 'slots', BoundedSemaphore(1)):
            with self.connect() as active:
                active.send_json({'scenario': 'event'})
                self.assertEqual(active.receive_json()['kind'], 'waiting')
                with self.connect() as busy:
                    self.assertIn('busy', self.terminal(busy)['detail'])
            with self.connect() as again:
                again.send_json({'scenario': 'event'})
                self.assertEqual(again.receive_json()['kind'], 'waiting')
        self.assertEqual(self.runner.await_count, 2)

    def test_internal_error_not_exposed(self):
        self.runner.side_effect = RuntimeError('private')
        with self.assertLogs(main.logger, level='ERROR'), self.connect() as ws:
            ws.send_json({'scenario': 'lock'})
            self.assertNotIn('private', self.terminal(ws)['detail'])
