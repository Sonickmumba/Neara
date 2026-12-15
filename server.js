const express = require('express');
const path = require('path');

// Load environment variables FIRST before any other imports
const dotenv = require('dotenv');
dotenv.config();

const validateProductionEnv = () => {
  if (process.env.NODE_ENV !== 'production') return;

  const requiredCoreVars = [
    'DATABASE_URL',
    'SESSION_SECRET',
    'JWT_SECRET',
    'CORS_ORIGIN',
    'FRONTEND_URL',
  ];
  const requiredTwilioVars = [
    'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN',
    'TWILIO_FROM_NUMBER',
  ];
  const requiredAfricasTalkingVars = [
    'AFRICASTALKING_USERNAME',
    'AFRICASTALKING_API_KEY',
  ];
  const smsProvider = String(process.env.SMS_PROVIDER || 'africas_talking')
    .trim()
    .toLowerCase();
  const hasEmailProvider =
    Boolean(String(process.env.RESEND_API_KEY || '').trim()) ||
    (Boolean(String(process.env.EMAIL_USER || '').trim()) &&
      Boolean(String(process.env.EMAIL_PASSWORD || '').trim()));

  const requiredSmsVars =
    smsProvider === 'twilio' ? requiredTwilioVars : requiredAfricasTalkingVars;

  const missingVars = [...requiredCoreVars, ...requiredSmsVars].filter((key) =>
    !String(process.env[key] || '').trim()
  );

  if (!['africas_talking', 'africastalking', 'twilio'].includes(smsProvider)) {
    missingVars.push('SMS_PROVIDER must be africas_talking or twilio');
  }

  if (smsProvider !== 'twilio' && process.env.AFRICASTALKING_USERNAME?.trim().toLowerCase() === 'sandbox') {
    missingVars.push('AFRICASTALKING_USERNAME must be a live app in production');
  }

  if (!hasEmailProvider) {
    missingVars.push('RESEND_API_KEY or EMAIL_USER/EMAIL_PASSWORD');
  }

  if (process.env.SECURE_COOKIE !== 'true') {
    missingVars.push('SECURE_COOKIE=true');
  }

  if (process.env.SESSION_SECRET === 'your-secret-key') {
    missingVars.push('SESSION_SECRET must not use the default value');
  }

  if (missingVars.length > 0) {
    console.error(
      `❌ Startup blocked: missing required production env vars: ${missingVars.join(', ')}`
    );
    process.exit(1);
  }
};

validateProductionEnv();
const promotions = require('./utils/promotions').offer();

const http = require('http');
const { Server } = require('socket.io');

const cors = require('cors');
const cookieParser = require('cookie-parser');
const session = require('express-session');
const passport = require('passport');

const db = require('./config/database');
const PgSession = require('connect-pg-simple')(session);

const securityHeaders = require('./middleware/securityHeaders');
const requireJson = require('./middleware/requireJson');
const {
  csrfProtection,
  getCsrfToken,
} = require('./middleware/csrfProtection');
const { createLimiters } = require('./middleware/rateLimits');
const { monitor } = require('./middleware/monitoring');
const { connectScaling } = require('./config/scaling');
const { registerChat } = require('./utils/chatSockets');

// imports routes here
const authRoutes = require('./routes/authRoutes');
const listingsRoutes = require('./routes/listingRoutes');
const usersRoutes = require('./routes/userRoutes');
const notificationsRoutes = require('./routes/notificationRoutes');
const conversationRoutes = require('./routes/conversationRoutes');
const reviewRoutes = require('./routes/reviewRoutes');
const tradeRoutes = require('./routes/tradeRoutes');
const favoriteRoutes = require('./routes/favoriteRoutes');
const activityRoutes = require('./routes/activityRoutes');
const imageRoutes = require('./routes/imageRoutes');
const pushRoutes = require('./routes/pushRoutes');

const app = express();
const server = http.createServer(app);

// Trust the first proxy hop (required on Render, Heroku, etc. for correct IP + HTTPS detection)
app.set('trust proxy', 1);
/* ======================
   SOCKET.IO SETUP
====================== */

const io = new Server(server, {
  cors: {
    origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    credentials: true,
  },
});

app.set('io', io);
let scaling;
let draining = false;

// cors for cross-origin requests here
app.use(securityHeaders);
monitor(app, { db, io, draining: () => draining, checkRedis: () => scaling?.check() });
app.use(
  cors({
    origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    credentials: true,
    exposedHeaders: [
      'X-Request-Id',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'Retry-After',
    ],
  })
);

// cookie-parser and express-session for session management here
app.use(cookieParser());

const sessionMiddleware =
  session({
    secret: process.env.SESSION_SECRET || 'your-secret-key',
    store: new PgSession({
      pool: db,
      tableName: 'session',
      createTableIfMissing: true,
    }),
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: process.env.SECURE_COOKIE === 'true',
      httpOnly: true,
      sameSite: 'strict',
      maxAge: 24 * 60 * 60 * 1000,
    },
  });

// Middleware to parse JSON requests here
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Reject mutating requests with wrong Content-Type (CSRF hardening)
app.use(requireJson);

app.use('/api', sessionMiddleware);

// 🔐 Passport middleware here
app.use('/api', passport.initialize());
app.use('/api', passport.session());

app.get('/api/csrf-token', getCsrfToken);

io.engine.use(sessionMiddleware);
io.engine.use(passport.initialize());
io.engine.use(passport.session());

io.use((socket, next) => {
  if (!socket.request.isAuthenticated || !socket.request.isAuthenticated()) {
    return next(new Error('Unauthorized'));
  }

  return next();
});

app.use('/api', csrfProtection);

const limited = express.Router();
app.use(limited);

async function configureLimits() {
  const { ready, authLimiter, verificationLimiter, passwordResetLimiter, uploadLimiter, pushLimiter } =
    createLimiters(scaling?.pub);
  await ready;
  limited.use(
    ['/api/auth/login', '/api/auth/register'],
    authLimiter
  );
  limited.use(
    [
      '/api/auth/send-verification',
      '/api/auth/verify-email',
      '/api/auth/phone/send-code',
      '/api/auth/phone/verify-code',
    ],
    verificationLimiter
  );
  limited.use(
    ['/api/auth/request-password-reset', '/api/auth/reset-password'],
    passwordResetLimiter
  );
  limited.use(['/api/images/upload', /\/api\/conversations\/[^/]+\/attachments$/], uploadLimiter);
  limited.use(['/api/push/subscribe', '/api/push/unsubscribe'], pushLimiter);
}

// API Routes here
app.use('/api/auth', authRoutes);
app.use('/api/listings', listingsRoutes);
app.use('/api/promotions', require('./routes/promotionRoutes'));
app.use('/api/users', usersRoutes);
app.use('/api/safety', require('./routes/safetyRoutes'));
app.use('/api/notifications', notificationsRoutes);
app.use('/api/conversations', conversationRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/trades', tradeRoutes);
app.use('/api/favorites', favoriteRoutes);
app.use('/api/activity', activityRoutes);
app.use('/api/images', imageRoutes);
app.use('/api/push', pushRoutes);

app.get('/api/status', (req, res) => {
  res.json({ success: true, message: 'API is running' });
});

app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'API route not found',
  });
});

app.use((err, req, res, next) => {
  if (res.headersSent || !req.path.startsWith('/api')) return next(err);

  console.error(JSON.stringify({ event: 'api_error', id: res.get('X-Request-Id'), type: err.name }));

  const status =
    err.name === 'MulterError' && err.code === 'LIMIT_FILE_SIZE'
      ? 413
      : err.name === 'MulterError'
        ? 400
        : err.status || err.statusCode || 500;
  res.status(status).json({
    success: false,
    message:
      process.env.NODE_ENV === 'production' && status >= 500
        ? 'Internal server error'
        : err.message || 'Internal server error',
  });
});

// Serve React frontend
app.use(express.static(path.join(__dirname, 'views/dist')));
app.get('/{*path}', (req, res) => {
  res.sendFile(path.join(__dirname, 'views/dist', 'index.html'));
});

/* ======================
   START SERVER
====================== */
const PORT = process.env.PORT || 3000;
async function shutdown(code = 0) {
  if (draining) return;
  draining = true;
  const deadline = setTimeout(() => process.exit(1), 15000);
  deadline.unref();
  await new Promise(resolve => io.close(resolve));
  await scaling?.close();
  await db.end();
  process.exit(code);
}

async function start() {
  if (promotions) await db.query('SELECT amount_ngwee, payment_reference FROM listing_promotions LIMIT 0');
  scaling = await connectScaling(io, process.env.REDIS_URL, () => {
    console.error('Redis connection lost; restarting worker');
    void shutdown(1);
  });
  await configureLimits();
  registerChat(io, db, Boolean(scaling));
  process.once('SIGTERM', () => shutdown());
  process.once('SIGINT', () => shutdown());
  server.listen(PORT, () => console.log('API server listening on port ' + PORT));
}

start().catch(err => {
  console.error('Server startup failed:', err.code || err.name);
  process.exit(1);
});
