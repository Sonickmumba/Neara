const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { monitor } = require('../middleware/monitoring');

test('probes and metrics expose no raw request paths or database errors', async t => {
  let draining = false;
  const app = express();
  const db = { totalCount: 3, idleCount: 2, waitingCount: 1, query: async () => {} };
  monitor(app, { db, io: { engine: { clientsCount: 2 } }, token: 'test-token', draining: () => draining });
  app.get('/api/listings/:id', (_, res) => res.sendStatus(200));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const get = (path, token) => fetch('http://127.0.0.1:' + server.address().port + path,
    { headers: token ? { authorization: 'Bearer ' + token } : {} });
  assert.equal((await get('/health/ready')).status, 200);
  db.query = async () => { throw new Error('internal detail'); };
  assert.deepEqual(await (await get('/health/ready')).json(), { ready: false });
  db.query = async () => {};
  draining = true;
  assert.equal((await get('/health/ready')).status, 503);
  assert.equal((await get('/health/live')).status, 200);
  draining = false;
  assert.ok((await get('/api/listings/private-id?q=secret')).headers.get('x-request-id'));
  assert.equal((await get('/metrics')).status, 401);
  assert.equal((await get('/metrics', 'wrong')).status, 401);
  const metrics = await (await get('/metrics', 'test-token')).text();
  assert.match(metrics, /neara_pg_waiting 1/);
  assert.match(metrics, /neara_http_duration_seconds_count.*listings/);
  assert.doesNotMatch(metrics, /private-id|secret|internal detail/);
});

test('two workers share rate limits, presence, broadcasts and block revocation', {
  skip: process.env.NEARA_TEST_REDIS !== '1', timeout: 15000,
}, async t => {
  const { spawn } = require('node:child_process');
  const { Server } = require('socket.io');
  const { io } = require('socket.io-client');
  const { connectScaling } = require('../config/scaling');
  const { registerChat } = require('../utils/chatSockets');
  const { createLimiters } = require('../middleware/rateLimits');
  const { mkdtemp, rm } = require('node:fs/promises');
  const dir = await mkdtemp('/tmp/neara-redis-');
  const path = dir + '/test.sock';
  const redis = spawn('redis-server', ['--port', '0', '--unixsocket', path, '--save', '', '--appendonly', 'no']);
  const workers = [];
  t.after(async () => {
    for (const { socket, server, scaling } of workers) {
      socket?.disconnect();
      await new Promise(resolve => server.close(resolve));
      await scaling?.close();
    }
    redis.kill();
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    redis.stdout.on('data', data => { if (/ready to accept connections/i.test(data.toString())) resolve(); });
    redis.once('error', reject);
    redis.once('exit', () => reject(new Error('Redis exited')));
  });
  for (const user of ['first', 'second']) {
    const app = express();
    const http = app.listen(0, '127.0.0.1');
    const server = new Server(http);
    const worker = { server };
    workers.push(worker);
    const scaling = worker.scaling = await connectScaling(server, { path }, () => assert.fail('Redis lost'));
    const limits = createLimiters(scaling.pub);
    await limits.ready;
    app.get('/', limits.verificationLimiter, (_, res) => res.sendStatus(200));
    server.use((client, next) => {
      client.request.user = { id: user };
      next();
    });
    registerChat(server, { query: async () => ({ rowCount: 1 }) }, true);
    worker.url = 'http://127.0.0.1:' + http.address().port;
    const socket = worker.socket = io(worker.url, { transports: ['websocket'] });
    await once(socket, 'connect');
    assert.equal(await socket.timeout(3000).emitWithAck('join-conversation', { conversationId: 'room' }), true);
  }
  const [a, b] = workers;
  for (let i = 0; i < 10; i++) assert.equal((await fetch(a.url)).status, 200);
  assert.equal((await fetch(b.url)).status, 429);
  assert.equal(await a.server.isConversationVisible('room', 'second'), true);
  const received = once(b.socket, 'new_message');
  a.server.to('room').emit('new_message', 'hello');
  assert.deepEqual(await received, ['hello']);
  b.socket.emit('conversation_visibility', { conversationId: 'room', visible: false });
  const typing = once(a.socket, 'user_typing');
  b.socket.emit('user_typing', 'room', {});
  await typing;
  assert.equal(await a.server.isConversationVisible('room', 'second'), false);
  const revoked = once(b.socket, 'contact_unavailable');
  a.server.closeBlockedRoom('room');
  await revoked;
  await a.server.isConversationVisible('room', 'second');
  assert.equal(b.server.of('/').adapter.rooms.has('room'), false);
});
