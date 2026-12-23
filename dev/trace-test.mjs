import test from 'node:test';
import assert from 'node:assert/strict';
import {socketUrl, parseEvent, snapshot} from '../frontend/js/trace.js';

test('only local development can fall back to plaintext', () => {
  const local = new URL('http://127.0.0.1:8090');
  const site = new URL('https://example.org');
  assert.equal(socketUrl('', local), 'ws://localhost:8000/ws/run');
  assert.equal(socketUrl('https://api.example.org/', site), 'wss://api.example.org/ws/run');
  for (const base of ['', 'http://localhost:8000', 'http://api.example.org', 'https://user@api.example.org', 'ftp://example.org']) {
    assert.throws(() => socketUrl(base, site));
  }
  assert.throws(() => socketUrl('http://api.example.org', local));
});

test('reject malformed events, sequence gaps and backwards clocks', () => {
  const first = {seq: 1, elapsed_ms: 10, task: 't1', detail: '', kind: 'queued'};
  assert.deepEqual(parseEvent(JSON.stringify(first)), first);
  for (const patch of [{}, {seq: 3}, {seq: 2, elapsed_ms: 9}, {seq: 2, task: 1}, {seq: 2, kind: 'unknown'}]) {
    assert.throws(() => parseEvent(JSON.stringify({...first, ...patch}), first));
  }
  assert.equal(parseEvent('{"kind":"done"}').kind, 'done');
  assert.equal(parseEvent('{"kind":"error","detail":"busy"}').detail, 'busy');
});

test('replay restores ownership and queue without leaving failed tasks active', () => {
  const events = ['acquired','acquired','acquired','waiting','waiting'].map((kind,i) => ({task:`t${i+1}`,kind}));
  const before = snapshot(events);
  assert.deepEqual(before.owners, ['t1','t2','t3']);
  assert.deepEqual(before.waiting, ['t4','t5']);
  events.push({task:'t2', kind:'failed'}, {task:'t2', kind:'released'}, {task:'t4', kind:'acquired'});
  assert.deepEqual(snapshot(events).owners, ['t1','t3','t4']);
  assert.deepEqual(snapshot(events.slice(0,5)), before);
  const ended = snapshot(events, true);
  assert.equal(ended.tasks.get('t2').kind, 'failed');
  assert.equal(ended.tasks.size, 1);
  assert.deepEqual(ended.owners, []);
});
