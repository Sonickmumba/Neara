const { createClient } = require('redis');
const { createAdapter } = require('@socket.io/redis-adapter');

async function connectScaling(io, url, onLoss) {
  if (!url) return null;
  // A disconnected subscriber can miss access revocations. Replace the worker
  // rather than reconnecting with stale room membership.
  const pub = createClient({
    ...(typeof url === 'string' ? { url } : {}),
    socket: { ...(url.path ? { path: url.path } : {}), connectTimeout: 5000, reconnectStrategy: false },
  });
  const sub = pub.duplicate();
  let started = false;
  const close = async () => {
    started = false;
    await Promise.allSettled([pub, sub].filter(c => c.isOpen).map(c => c.close()));
  };
  for (const client of [pub, sub]) {
    client.on('error', () => {
      if (!started) return;
      started = false;
      onLoss();
    });
  }
  try {
    await Promise.all([pub.connect(), sub.connect()]);
    io.adapter(createAdapter(pub, sub, {
      key: 'neara:socket', requestsTimeout: 1500, publishOnSpecificResponseChannel: true,
    }));
    await sub.ping();
    started = true;
    return {
      pub, close,
      async check() {
        if (!pub.isReady || !sub.isReady) throw new Error('Redis unavailable');
        await pub.ping();
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
}

module.exports = { connectScaling };
