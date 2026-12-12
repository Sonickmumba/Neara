const { RedisStore } = require('rate-limit-redis');
const rateLimitModule = require('express-rate-limit');

const rateLimit = rateLimitModule.rateLimit || rateLimitModule;

function createLimiters(redis) {
  const stores = [];
  const createLimiter = (name, { windowMs, max, message }) => {
    const store = redis && new RedisStore({
      prefix: 'neara:limit:' + name + ':',
      sendCommand: (...args) => redis.sendCommand(args),
    });
    if (store) stores.push(store);
    return rateLimit({
      ...(store ? { store } : {}),
      windowMs,
      max,
      standardHeaders: true,
      legacyHeaders: false,
      message: {
        success: false,
        message,
      },
    });
  };

  const authLimiter = createLimiter('auth', {
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: 'Too many authentication attempts. Please try again later.',
  });

  const verificationLimiter = createLimiter('verification', {
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: 'Too many verification attempts. Please try again later.',
  });

  const passwordResetLimiter = createLimiter('passwordReset', {
    windowMs: 60 * 60 * 1000,
    max: 8,
    message: 'Too many password reset attempts. Please try again later.',
  });

  const uploadLimiter = createLimiter('upload', {
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: 'Too many upload attempts. Please try again later.',
  });

  const pushLimiter = createLimiter('push', {
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: 'Too many push subscription attempts. Please try again later.',
  });

  return {
    // Surface missing Redis script permissions before accepting traffic.
    ready: Promise.all(stores.map(store => store.get('startup'))),
    authLimiter,
    verificationLimiter,
    passwordResetLimiter,
    uploadLimiter,
    pushLimiter,
  };
}

module.exports = { createLimiters };
