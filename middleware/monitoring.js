const { randomUUID, timingSafeEqual } = require('node:crypto');
const { Registry, Histogram, Gauge, collectDefaultMetrics } = require('@prometheus-io/client');

function monitor(app, { db, io, checkRedis, draining, token = process.env.METRICS_TOKEN }) {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry, prefix: 'neara_' });
  const submissions = new Histogram({
    registers: [registry], name: 'neara_sms_submission_seconds',
    help: 'SMS submission latency by provider outcome, not handset delivery',
    labelNames: ['outcome'], buckets: [0.1, 0.5, 1, 2, 5, 10, 30],
  });
  app.set('smsSubmissions', submissions);
  const duration = new Histogram({
    registers: [registry], name: 'neara_http_duration_seconds',
    help: 'API response latency, including errors', labelNames: ['group', 'method', 'status'],
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
  });
  for (const [name, read] of Object.entries({
    pg_connections: () => db.totalCount,
    pg_idle: () => db.idleCount,
    pg_waiting: () => db.waitingCount,
    sockets: () => io.engine.clientsCount,
  })) {
    new Gauge({ registers: [registry], name: 'neara_' + name, help: name, collect() { this.set(read()); } });
  }
  app.get('/health/live', (req, res) => res.set('Cache-Control', 'no-store').json({ live: true }));
  let checking;
  app.get('/health/ready', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let timer;
    try {
      if (draining()) return res.status(503).json({ ready: false });
      checking ??= Promise.all([db.query({ text: 'SELECT 1', query_timeout: 2000 }), checkRedis?.()])
        .finally(() => { checking = null; });
      await Promise.race([checking, new Promise((_, reject) => {
        timer = setTimeout(reject, 2000);
      })]);
      if (!draining()) return res.json({ ready: true });
    } catch {
      // Do not expose connection or query details to probes.
    } finally {
      clearTimeout(timer);
    }
    res.status(503).json({ ready: false });
  });
  app.get('/metrics', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!token) return res.sendStatus(404);
    const provided = Buffer.from(req.get('authorization') || '');
    const expected = Buffer.from('Bearer ' + token);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return res.sendStatus(401);
    res.set('Content-Type', registry.contentType).send(await registry.metrics());
  });
  const groups = new Set('auth listings users safety notifications conversations reviews trades favorites activity images push promotions'.split(' '));
  app.use('/api', (req, res, next) => {
    const start = performance.now();
    const id = randomUUID();
    res.set('X-Request-Id', id);
    const group = req.path.split('/')[1];
    const method = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'].includes(req.method) ? req.method : 'other';
    res.once('close', () => {
      const ms = Math.round(performance.now() - start);
      const status = res.writableFinished ? res.statusCode : 499;
      const labels = { group: groups.has(group) ? group : 'other', method, status };
      duration.observe(labels, ms / 1000);
      if (ms >= 1000 || status >= 500) {
        console.warn(JSON.stringify({ event: 'api_request', id, ...labels, ms }));
      }
    });
    if (draining()) return res.status(503).json({ message: 'Service restarting' });
    next();
  });
}

module.exports = { monitor };
