const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { Pool } = require('pg');
const express = require('express');

// Opt in to a local database with PostGIS. No live provider calls or real user data.
test('Phase 1 API with PostgreSQL', { skip: !process.env.NEARA_TEST_DB }, async (t) => {
  require('dotenv').config({ quiet: true });
  const host = process.env.DATABASE_URL
    ? new URL(process.env.DATABASE_URL).hostname : process.env.DB_HOST || 'localhost';
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(host));
  const schema = 'phase1_' + randomUUID().replaceAll('-', '');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    host, user: process.env.DB_USER || 'postgres', database: process.env.DB_NAME || 'Neara',
    password: process.env.DB_PASSWORD, port: process.env.DB_PORT || 5432,
    options: '-c search_path=' + schema + ',public',
  });
  await pool.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
    await pool.end();
  });
  assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name, schema);
  assert.ok((await pool.query("SELECT 1 FROM pg_extension WHERE extname='postgis'")).rowCount);
  await pool.query(readFileSync('db/schema.sql', 'utf8'));
  await pool.query(readFileSync('db/migration_phase1.sql', 'utf8'));

  const stub = (name, data) => {
    require.cache[require.resolve(name)] = { exports: data, loaded: true };
  };
  stub('../config/database', pool);
  stub('../utils/pushService', { sendPushToUser: async () => {} });
  let sms, emailCode;
  stub('../utils/smsService', { sendVerificationSms: async (_, code) => {
    sms = code;
    return { configured: true, ok: true };
  } });
  stub('../utils/emailService', { sendVerificationEmail: async (_, code) => {
    emailCode = code;
    return true;
  } });
  Object.assign(process.env, {
    CLOUDINARY_CLOUD_NAME: 'fixture', CLOUDINARY_API_KEY: 'test', CLOUDINARY_API_SECRET: 'test',
  });
  const images = require('../utils/imageService');
  images.uploadToCloudinary = async (_, folder, options) => {
    assert.equal(options.type, 'authenticated');
    return { public_id: folder + '/' + options.public_id, format: 'png' };
  };
  const app = express();
  app.use(express.json());
  const sessions = new Map();
  app.use(async (req, res, next) => {
    const id = req.get('actor');
    req.user = (await pool.query('SELECT * FROM users WHERE id=$1', [id])).rows[0];
    req.isAuthenticated = () => !!req.user;
    if (!sessions.has(id)) sessions.set(id, { save: (cb) => cb() });
    req.session = sessions.get(id);
    req.login = (_, callback) => callback();
    next();
  });
  for (const [name, file] of Object.entries({
    auth: 'auth', listings: 'listing', users: 'user', trades: 'trade', reviews: 'review',
    conversations: 'conversation', favorites: 'favorite', activity: 'activity',
  })) app.use('/api/' + name, require('../routes/' + file + 'Routes'));
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => server.close());
  const request = async (actor, route, body, method = body ? 'POST' : 'GET') => {
    const multipart = body instanceof FormData;
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
      method, headers: multipart ? { actor } : { actor, 'Content-Type': 'application/json' },
      body: multipart ? body : JSON.stringify(body),
    });
    const raw = await response.text();
    return { status: response.status, ...(raw.startsWith('{') ? JSON.parse(raw) : { raw }) };
  };
  const [owner, buyer, other, unverified, listing, chat, second] =
    Array.from({ length: 7 }, () => randomUUID());
  for (const id of [owner, buyer, other, unverified]) {
    await pool.query(`INSERT INTO users
      (id,name,email,phone,password_hash,email_verified,phone_verified,location_lat,location_lng,neighborhood)
      VALUES ($1,'Test',$2,$3,'test',true,$4,-15.412345,28.284321,'Test area')`,
      [id, id + '@example.org', id.slice(0,10), id !== unverified]);
  }
  await pool.query(`INSERT INTO listings
    (id,user_id,type,category,title,description,location_lat,location_lng)
    VALUES ($1,$2,'offer','goods','Test listing',$3,-15.412345,28.284321)`,
    [listing, owner, 'Test description\n\nLocation: Test area']);
  await pool.query('INSERT INTO conversations (id,listing_id,participant1_id,participant2_id) VALUES ($1,$2,$3,$4),($5,$2,$3,$6)',
    [chat, listing, owner, buyer, second, other]);

  await t.test('coarse positions, distances, hidden listings and private profiles', async () => {
    const feed = await request('guest', 'listings?lat=-15.42&lng=28.25&radius=10');
    assert.equal(feed.status, 200);
    assert.equal(Number(feed.data[0].location_lat), -15.41);
    assert.equal(Number(feed.data[0].location_lng), 28.28);
    assert.equal(feed.data[0].location_geog, undefined);
    assert.ok(feed.data[0].distance > 0);
    assert.equal((await request(buyer, 'listings/' + listing + '/similar')).status, 200);
    assert.equal((await request(buyer, 'activity/recent')).data[0].distance_km, undefined);
    for (const route of ['users/', 'auth/user/']) {
      const { data } = await request(buyer, route + owner);
      assert.equal(data.email, undefined);
      assert.equal(data.phone, undefined);
      assert.equal(data.location_lat, undefined);
    }
    await pool.query('INSERT INTO user_privacy_settings (user_id,show_location,public_profile) VALUES ($1,false,false)', [owner]);
    await request(buyer, 'favorites', { listingId: listing });
    for (const route of ['listings?lat=-15&lng=28', 'listings/' + listing, 'favorites', 'activity/trending']) {
      const { data } = await request(buyer, route);
      const item = Array.isArray(data) ? data[0] : data;
      assert.equal(item.location_lat, null);
      assert.equal(item.location_lng, null);
      assert.equal(item.neighborhood, null);
      assert.equal(item.distance, null);
      assert.doesNotMatch(item.description, /Test area/);
    }
    assert.equal((await request(buyer, 'activity/recent')).data.length, 0);
    assert.equal((await request(buyer, 'listings?lat=-15.41&lng=28.28&radius=10')).data.length, 0);
    for (const route of ['users/' + owner, 'auth/user/' + owner, 'users/' + owner + '/listings', 'reviews/user/' + owner]) {
      assert.equal((await request(buyer, route)).status, 404);
    }
    assert.equal((await request(owner, 'users/' + owner)).data.email, owner + '@example.org');
  });

  await t.test('registration proof stays in its session, OTP is single use', async () => {
    const email = 'signup@example.org';
    const signup = { email, name: 'Signup', password: 'ExampleTest123' };
    await request('first', 'auth/send-verification', { email });
    const verify = { email, code: emailCode };
    assert.equal((await request('first', 'auth/verify-email', verify)).status, 200);
    assert.equal((await request('second', 'auth/verify-email', verify)).status, 400);
    assert.equal((await request('second', 'auth/register', signup)).status, 400);
    const rejected = await request('first', 'auth/register', {
      ...signup, password: 'lowercase123',
    });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.errors[0].field, 'password');
    assert.match(rejected.errors[0].message, /uppercase/);
    assert.equal((await request('first', 'auth/register', signup)).status, 201);
    const phone = '+260970000001';
    await request(unverified, 'auth/phone/send-code', { phone });
    const attempts = await Promise.all([1,2].map(() =>
      request(unverified, 'auth/phone/verify-code', { phone, code: sms })));
    assert.deepEqual(attempts.map(r => r.status).sort(), [200,400]);
    assert.equal((await request(unverified, 'users/profile', { phone }, 'PATCH')).data.phone_verified, true);
    assert.equal((await request(unverified, 'users/profile', { phone: null }, 'PATCH')).data.phone_verified, false);
  });

  await t.test('only verified users trade and both parties must confirm once', async () => {
    const proposal = { listingId: listing, ownerId: owner, requesterOffer: 'Other item',
      location: 'Library', tradeDate: '2030-01-01', tradeTime: '10:30' };
    assert.equal((await request(unverified, 'trades', proposal)).status, 403);
    assert.equal((await request(unverified, 'reviews', {})).status, 403);
    assert.equal((await request(buyer, 'trades', { ...proposal, ownerId: other })).status, 400);
    assert.equal((await request(owner, 'trades', proposal)).status, 400);
    const proposals = await Promise.all([1,2].map(() => request(buyer, 'trades', proposal)));
    assert.deepEqual(proposals.map(r => r.status).sort(), [201,409]);
    const id = proposals.find(r => r.trade).trade.id;
    const update = (actor, status) => request(actor, 'trades/' + id + '/status', { status }, 'PATCH');
    assert.equal((await update(other, 'accepted')).status, 404);
    assert.equal((await update(buyer, 'accepted')).status, 403);
    assert.equal((await update(owner, 'accepted')).status, 200);
    assert.equal((await update(owner, 'completed')).data.status, 'accepted');
    assert.equal((await update(owner, 'completed')).status, 409);
    const results = await Promise.all([1,2].map(() => update(buyer, 'completed')));
    assert.equal(results.filter(r => r.data?.status === 'completed').length, 1);
    const counts = await pool.query('SELECT completed_trades FROM users WHERE id IN ($1,$2)', [buyer,owner]);
    assert.deepEqual(counts.rows.map(row => row.completed_trades), [1,1]);
    assert.equal((await request(buyer, 'reviews', { tradeId: id, revieweeId: owner, rating: 5 })).status, 201);
  });

  await t.test('private upload is bound to the sender, conversation and a single message', async () => {
    const prefix = 'conversations/' + chat;
    const form = new FormData();
    form.append('file', new Blob(['test'], { type: 'image/png' }), 'test.png');
    assert.equal((await request(other, prefix + '/attachments', form)).status, 403);
    const { data } = await request(owner, prefix + '/attachments', form);
    const payload = { attachment_id: data.attachment_id };
    assert.equal(data.attachment_url, undefined);
    assert.equal((await request(buyer, prefix + '/messages', payload)).status, 400);
    assert.equal((await request(owner, 'conversations/' + second + '/messages', payload)).status, 400);
    const sent = await request(owner, prefix + '/messages', payload);
    assert.equal(sent.status, 201);
    assert.equal((await request(owner, prefix + '/messages', payload)).status, 400);
    const route = prefix + '/attachments/' + sent.data.id;
    assert.equal(sent.data.attachment_url, '/api/' + route);
    assert.equal((await request(other, route)).status, 404);
    const realFetch = global.fetch;
    t.mock.method(global, 'fetch', (url, options) => {
      if (url.startsWith('http://127.0.0.1:')) return realFetch(url, options);
      assert.match(url, /fixture\/image\/authenticated\/s--/);
      return Promise.resolve(new Response('image', { headers: { 'Content-Type': 'image/png' } }));
    });
    assert.equal((await request(buyer, route)).raw, 'image');
  });
});
