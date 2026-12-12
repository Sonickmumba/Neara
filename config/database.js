const { Pool } = require('pg');

// DATABASE_URL takes priority (Render, Heroku, any 12-factor host).
// Fall back to individual vars for local development.
const poolConfig = process.env.DATABASE_URL
  ? {
      connectionString: process.env.DATABASE_URL,
      ssl:
        process.env.DATABASE_SSL === 'true'
          ? { rejectUnauthorized: false }
          : false,
    }
  : {
      user: process.env.DB_USER || 'postgres',
      host: process.env.DB_HOST || 'localhost',
      database: process.env.DB_NAME || 'Neara',
      password: process.env.DB_PASSWORD || '',
      port: Number(process.env.DB_PORT) || 5432,
    };

const max = Number(process.env.DB_POOL_MAX || 10);
if (!Number.isInteger(max) || max < 1 || max > 500) throw new Error('Invalid DB_POOL_MAX');

const pool = new Pool({
  ...poolConfig,
  max,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', () => console.error('Idle database connection failed'));

// Test connection
pool
  .connect()
  .then((client) => {
    console.log('✓ Neara Database connected successfully');
    client.release();
  })
  .catch((err) => {
    console.error('Error connecting to Neara database:', err.message);
  });

module.exports = pool;
