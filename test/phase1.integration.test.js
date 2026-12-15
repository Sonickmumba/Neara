const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { Pool } = require('pg');
const express = require('express');

// Opt in to a local database with PostGIS. No live provider calls or real user data.
test('Phase 1 through 6 API with PostgreSQL', { skip: !process.env.NEARA_TEST_DB }, async (t) => {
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

  await pool.query(readFileSync('db/migration_phase2.sql', 'utf8'));

  await pool.query(readFileSync('db/migration_phase3.sql', 'utf8'));

  await pool.query(readFileSync('db/migration_phase4.sql', 'utf8'));
  await pool.query(readFileSync('db/migration_phase5.sql', 'utf8'));
  await pool.query(readFileSync('db/migration_phase6.sql', 'utf8'));
  await pool.query(readFileSync('db/migration_sms.sql', 'utf8'));
  process.env.PROMOTIONS_ENABLED = 'false';
  const stub = (name, data) => {
    require.cache[require.resolve(name)] = { exports: data, loaded: true };
  };
  stub('../config/database', pool);
  const pushes = [];
  stub('../utils/pushService', { sendPushToUser: async userId => pushes.push(userId) });
  let sms, emailCode, smsCalls = 0, acceptSms = true;
  stub('../utils/smsService', { sendVerificationSms: async (_, code) => {
    sms = code;
    smsCalls++;
    return { configured: true, ok: acceptSms };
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
    promotions: 'promotion', auth: 'auth', listings: 'listing', users: 'user', trades: 'trade', reviews: 'review',
    conversations: 'conversation', favorites: 'favorite', activity: 'activity', notifications: 'notification', safety: 'safety',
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

  await t.test('SMS burst across accounts and phone formats reserves exactly one send', async () => {
    const phone = '+260770000001';
    const actors = [buyer, other, owner];
    const before = smsCalls;
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) =>
      request(actors[i % 3], 'auth/phone/send-code', { phone: i % 2 ? phone : '0770000001' })));
    assert.equal(results.filter(r => r.status === 200).length, 1);
    assert.equal(results.filter(r => r.status === 429 && r.retryAfter > 0).length, 29);
    assert.equal(smsCalls - before, 1);
    const actor = actors[results.findIndex(r => r.status === 200) % 3];
    const previous = sms;
    const verify = code => request(actor, 'auth/phone/verify-code', { phone, code });
    assert.equal((await request(actor, 'auth/phone/send-code', { phone: '+260970000002' })).status, 429);
    await pool.query("UPDATE phone_verification_codes SET created_at=now()-interval '61 seconds' WHERE phone=$1", [phone]);
    acceptSms = false;
    try {
      assert.equal((await request(actor, 'auth/phone/send-code', { phone })).status, 502);
      assert.equal((await request(actor, 'auth/phone/send-code', { phone })).status, 429);
      const failed = await pool.query('SELECT submission_status FROM phone_verification_codes WHERE phone=$1 ORDER BY created_at DESC', [phone]);
      assert.deepEqual(failed.rows.map(r => r.submission_status), ['failed','accepted']);
      assert.equal((await verify(previous)).status, 200);
      assert.equal((await verify(previous)).status, 400);
    } finally {
      acceptSms = true;
      await pool.query('UPDATE users SET phone=$1 WHERE id=$2', [actor.slice(0,10), actor]);
    }
  });

  await t.test('SMS verification respects expiry, attempt ceiling and pending reservations', async () => {
    const phone = '+260970000003';
    await pool.query("UPDATE phone_verification_codes SET created_at=now()-interval '16 minutes'");
    assert.equal((await request(unverified, 'auth/phone/send-code', { phone })).status, 200);
    const verify = code => request(unverified, 'auth/phone/verify-code', { phone, code });
    await pool.query("UPDATE phone_verification_codes SET submission_status='pending' WHERE phone=$1", [phone]);
    assert.equal((await verify(sms)).status, 400);
    await pool.query("UPDATE phone_verification_codes SET submission_status='accepted',expires_at=now()-interval '1 minute' WHERE phone=$1", [phone]);
    assert.equal((await verify(sms)).status, 400);
    await pool.query("UPDATE phone_verification_codes SET expires_at=now()+interval '1 minute' WHERE phone=$1", [phone]);
    for (let i = 0; i < 5; i++) assert.equal((await verify('000000')).status, 400);
    assert.equal((await verify(sms)).status, 400);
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
    await pool.query('UPDATE listings SET expires_at=NOW() WHERE id=$1', [listing]);
    assert.equal((await request(owner, 'listings/' + listing)).data.status, 'reserved');
    assert.equal((await request(owner, 'listings/' + listing, { status: 'cancelled' }, 'PUT')).status, 409);
    assert.equal((await request(owner, 'listings/' + listing, undefined, 'DELETE')).status, 409);
    assert.equal((await request(buyer, 'conversations', { listingId: listing, participantId: owner })).data.id, chat);
    assert.equal((await update(owner, 'completed')).data.status, 'accepted');
    assert.equal((await update(owner, 'completed')).status, 409);
    const results = await Promise.all([1,2].map(() => update(buyer, 'completed')));
    assert.equal(results.filter(r => r.data?.status === 'completed').length, 1);
    const counts = await pool.query('SELECT completed_trades FROM users WHERE id IN ($1,$2)', [buyer,owner]);
    assert.deepEqual(counts.rows.map(row => row.completed_trades), [1,1]);
    assert.equal((await request(buyer, 'reviews', { tradeId: id, revieweeId: owner, rating: 5 })).status, 201);
  });

  await t.test('stable filtered cursor pages with tied microsecond timestamps', async () => {
    await pool.query(`INSERT INTO listings (id,user_id,type,category,title,description,created_at)
      SELECT gen_random_uuid()::text,$1,'need','skills','Book ' || i,'English lessons',
      '2025-01-02 00:00:00.123456'::timestamp FROM generate_series(1,23) i`, [buyer]);
    const url = 'listings?category=skills&type=need&search=english';
    const page = await request(other, url);
    assert.equal(page.count, 20);
    const more = await request(other, url + '&' + new URLSearchParams(page.nextCursor));
    assert.equal(more.nextCursor, null);
    assert.equal(new Set([...page.data,...more.data].map(row => row.id)).size, 23);
    assert.equal((await request(other, 'listings?search=%25')).count, 0);
    assert.equal((await request(other, 'listings?before=invalid')).status, 400);
    assert.equal((await request(other, 'listings?category=bad')).status, 400);
  });

  await t.test('saved alerts overlap, respect location privacy, and ignore the old ten-user cap', async () => {
    const saved = 'listings/saved-searches';
    const filter = { search: 'bike', type: 'offer', radius: 5 };
    const first = await request(buyer, saved, filter);
    assert.equal(first.status, 201);
    assert.equal((await request(buyer, saved, filter)).status, 409);
    assert.equal((await request(buyer, saved, { category: 'goods', radius: 1 })).status, 201);
    assert.equal((await request(buyer, saved)).data.length, 2);
    assert.equal((await request(other, saved + '/' + first.data.id, undefined, 'DELETE')).status, 404);
    const payload = { type: 'offer', category: 'goods', title: 'Bike for sale',
      description: 'Comfortable and fast', availability: 'Saturday', trading_for: 'Desk',
      location_label: 'Library plaza', image_urls: [] };
    const hidden = await request(owner, 'listings', payload);
    assert.equal(hidden.status, 201);
    assert.equal((await request(other, 'listings?search=plaza')).count, 0);
    const alerts = id => pool.query('SELECT * FROM notifications WHERE reference_id=$1', [id]);
    assert.equal((await alerts(hidden.data.id)).rowCount, 0);
    const prefs = await request(owner, 'users/settings', { notifications: { listings: false } }, 'PATCH');
    assert.equal(prefs.status, 200);
    await pool.query(`INSERT INTO users(id,name,email,password_hash,neighborhood)
      SELECT gen_random_uuid()::text,'Tester',i || '@example.org','test','Test area'
      FROM generate_series(1,12) i`);
    const post = await request(other, 'listings', payload);
    assert.equal(post.status, 201);
    const rows = (await alerts(post.data.id)).rows;
    assert.ok(rows.length > 10);
    assert.equal(rows.filter(n => n.user_id === buyer).length, 1);
    assert.equal(rows.find(n => n.user_id === buyer).title, 'Saved search match');
    assert.ok(rows.every(n => ![owner,other].includes(n.user_id)));
    assert.equal((await request(buyer, saved + '/' + first.data.id, undefined, 'DELETE')).status, 200);
    const path = 'listings/' + post.data.id;
    const edit = (id, changes) => request(id, path, changes, 'PUT');
    assert.equal((await edit(buyer, { availability: 'Sunday' })).status, 404);
    assert.equal((await edit(other, { availability: 'Sunday' })).data.availability, 'Sunday');
    assert.equal((await edit(other, { status: 'cancelled' })).data.status, 'cancelled');
    assert.equal((await request(buyer, 'listings?search=plaza')).count, 0);
    const contact = { listingId: post.data.id, participantId: other };
    assert.equal((await request(buyer, 'conversations', contact)).status, 409);
    await edit(other, { status: 'active' });
    assert.equal((await request(buyer, 'conversations', contact)).status, 201);
    await pool.query('UPDATE listings SET expires_at=NOW() WHERE id=$1', [post.data.id]);
    assert.equal((await request(buyer, path)).data.status, 'expired');
    assert.equal((await request(buyer, 'listings?search=plaza')).count, 0);
    assert.equal((await edit(other, { status: 'active' })).status, 200);
    assert.equal((await request(buyer, 'listings?search=plaza')).count, 1);
  });

  await t.test('notification cursors keep timestamp precision and reads are idempotent', async () => {
    await pool.query(`INSERT INTO notifications(id,user_id,type,title,description,created_at)
      SELECT gen_random_uuid()::text,$1,'listing','Notice','Detail','2099-01-01 00:00:00.123456'
      FROM generate_series(1,4)`, [buyer]);
    const url = 'notifications?limit=2';
    const page = await request(buyer, url);
    const more = await request(buyer, url + '&' + new URLSearchParams(page.nextCursor));
    assert.equal(more.data.filter(n => n.title === 'Notice').length, 2);
    const read = 'notifications/' + page.data[0].id + '/read';
    for (let i=0; i<2; i++) await request(buyer, read, {}, 'PATCH');
    assert.equal((await request(buyer, url)).unreadCount, page.unreadCount - 1);
  });

  await t.test('reports are private, participant-only and reviewed once by an independent moderator', async () => {
    const mid = randomUUID();
    await pool.query(`INSERT INTO messages (id,conversation_id,sender_id,content) VALUES ($1,$2,$3,'Message to review')`,
      [mid, chat, owner]);
    const report = { type: 'message', id: mid, reason: 'harassment', details: 'Repeated' };
    const url = 'safety/reports';
    assert.equal((await request('guest', url, report)).status, 401);
    for (const actor of [owner, other]) assert.equal((await request(actor, url, report)).status, 404);
    assert.equal((await request(buyer, url, { ...report, reason: 'bad' })).status, 400);
    const sent = await request(buyer, url, report);
    assert.equal(sent.status, 201);
    assert.equal((await request(buyer, url, report)).status, 409);
    const queue = 'safety/queue';
    const path = queue + '/' + sent.data.id;
    const decision = { decision: 'resolved', note: 'reviewed' };
    process.env.MODERATOR_USER_IDS = other;
    assert.equal((await request(buyer, queue)).status, 403);
    assert.equal((await request(owner, path, decision, 'PATCH')).status, 403);
    assert.equal((await request(owner, 'safety')).data.reports.length, 0);
    const item = (await request(other, queue)).data[0];
    assert.equal(item.evidence, 'Message to review');
    assert.equal(item.reporter_id, undefined);
    process.env.MODERATOR_USER_IDS = [buyer, other, owner].join(',');
    assert.equal((await request(owner, queue)).data.length, 0);
    assert.equal((await request(buyer, path, decision, 'PATCH')).status, 409);
    const results = await Promise.all([1,2].map(() => request(other, path, decision, 'PATCH')));
    assert.deepEqual(results.map(r => r.status).sort(), [200,409]);
    const mine = (await request(buyer, 'safety')).data.reports[0];
    assert.equal(mine.status, 'resolved');
    assert.equal(mine.review_note, undefined);
  });

  await t.test('moderator hides and restores listings without deleting history', async () => {
    process.env.MODERATOR_USER_IDS = owner;
    const post = await request(other, 'listings', { type:'offer', category:'goods', title:'Sample keyboard',
      description:'Mechanical keyboard' });
    const id = post.data.id;
    const report = await request(buyer, 'safety/reports', { type:'listing', id, reason:'spam' });
    const path = 'safety/queue/' + report.data.id;
    const review = decision => request(owner, path, { decision, note:'Listing reviewed' }, 'PATCH');
    assert.equal((await review('hidden')).status, 200);
    assert.equal((await request(buyer, 'listings/' + id)).status, 404);
    assert.equal((await request('guest', 'listings?search=keyboard')).count, 0);
    assert.equal((await request(other, 'listings/' + id, { status:'active' }, 'PUT')).status, 404);
    assert.equal((await request(owner, 'safety/queue?status=hidden')).data.length, 1);
    assert.equal((await review('restore')).status, 200);
    assert.equal((await request('guest', 'listings/' + id)).status, 200);
    delete process.env.MODERATOR_USER_IDS;
  });

  await t.test('blocks are reciprocal for contact, discovery and alerts, with readable history', async () => {
    const block = (actor, id, method = 'PUT') => request(actor, 'safety/blocks/' + id, {}, method);
    const mid = randomUUID();
    const { rows } = await pool.query(`SELECT id FROM listings WHERE title='Sample keyboard'`);
    const listingId = rows[0].id;
    await pool.query(`INSERT INTO conversations(id, listing_id, participant1_id, participant2_id)
      VALUES ($1,$2,$3,$4)`, [mid,listingId,other,buyer]);
    const proposal = { listingId, requesterOffer:'Old keyboard', location:'Office', tradeDate:'2030-01-01', tradeTime:'10:30' };
    const pending = await request(buyer, 'trades', proposal);
    assert.equal(pending.status, 201);
    assert.equal((await request(buyer, 'safety/reports', { type:'user', id:other, reason:'spam' })).status, 201);
    assert.equal((await block(buyer,buyer)).status, 400);
    assert.equal((await block(buyer,other)).status, 200);
    assert.equal((await block(buyer,other)).status, 200);
    assert.equal((await request(buyer, 'safety')).data.blocks.length, 1);
    assert.equal((await request(other, 'safety')).data.blocks.length, 0);
    const route = 'conversations/' + mid;
    for (const [actor,partner] of [[buyer,other],[other,buyer]]) {
      assert.equal((await request(actor, 'users/' + partner)).status, 404);
      assert.equal((await request(actor, 'listings')).data.some(l => l.user_id === partner), false);
      assert.equal((await request(actor, route)).data.contactBlocked, true);
      assert.equal((await request(actor, route + '/messages')).status, 200);
      assert.equal((await request(actor, route + '/messages', { content:'Hello!' })).status, 403);
      const form = new FormData();
      form.append('file', new Blob(['test'], { type:'image/png' }), 'test.png');
      assert.equal((await request(actor, route + '/attachments', form)).status, 403);
    }
    assert.equal((await request(buyer,'listings/' + listingId)).status, 404);
    assert.equal((await request(buyer,'favorites', { listingId })).status, 404);
    assert.equal((await request(buyer,'conversations', { listingId, participantId:other })).status, 403);
    assert.equal((await request(buyer,'trades', proposal)).status, 404);
    assert.equal((await request(other,'trades/' + pending.trade.id + '/status', { status:'accepted' }, 'PATCH')).status, 409);
    const post = await request(other, 'listings', { type:'offer', category:'goods', title:'Another keyboard',
      description:'Test keyboard' });
    assert.equal((await pool.query('SELECT 1 FROM notifications WHERE reference_id=$1 AND user_id=$2',
      [post.data.id,buyer])).rowCount, 0);
    await block(other,buyer);
    await block(buyer,other,'DELETE');
    assert.equal((await request(buyer, route)).data.contactBlocked, true);
    await block(other,buyer,'DELETE');
    assert.equal((await request(buyer, route)).data.contactBlocked, false);
    assert.equal((await request(buyer, 'listings/' + listingId)).status, 200);
  });

  await t.test('recommendations use editable interests, private signals and stable ranked pages', async () => {
    const url = 'listings/recommendations';
    const edit = interests => request(owner, 'users/interests', { interests }, 'PUT');
    assert.equal((await request('guest', url)).status, 401);
    assert.equal((await request('guest', 'users/interests')).status, 401);
    assert.equal((await edit(['tech'])).status, 200);
    assert.equal((await edit(['invalid'])).status, 400);
    assert.equal((await edit(['food','food'])).status, 400);
    const prefs = (await request(owner, 'users/interests')).data;
    assert.deepEqual(prefs.filter(i => i.selected).map(i => i.id), ['tech']);
    const incoming = await request(other, 'listings', { type:'offer', category:'goods',
      title:'Laptop computer', description:'Computer with case' });
    const first = await request(owner, url + '?limit=2');
    assert.equal(first.status, 200);
    assert.equal(first.data[0].id, incoming.data.id);
    assert.equal(first.data[0].recommendation_reason, 'Tech & Electronics');
    const seen = new Set(first.data.map(item => item.id));
    let cursor = first.nextCursor;
    assert.ok(cursor);
    while (cursor) {
      const page = await request(owner, url + '?limit=7&' + new URLSearchParams(cursor));
      assert.equal(page.status, 200);
      for (const row of page.data) {
        assert.notEqual(row.user_id, owner);
        assert.ok(!seen.has(row.id));
        seen.add(row.id);
      }
      cursor = page.nextCursor;
    }
    assert.ok(seen.size >= 25);
    assert.equal((await request(owner, url + '?beforeRank=3')).status, 400);
    assert.equal((await edit([])).status, 200);
    assert.ok((await request(owner, url)).data.length);
  });

  await t.test('opposite listings match by topic and opt-in alerts are deduplicated', async () => {
    const url = 'listings/recommendations';
    const post = async (id, type, title, category='goods') => {
      const result = await request(id, 'listings', { type, category, title, description:'A fixture for matching' });
      assert.equal(result.status, 201);
      return result.data.id;
    };
    const alerts = async id => (await pool.query(
      'SELECT title FROM notifications WHERE reference_id=$1 AND user_id=$2', [id, buyer])).rows;
    const own = await post(buyer, 'need', 'Wanted camping tents');
    const matches = url + '?listingId=' + own;
    assert.equal((await request(other, matches)).status, 404);
    assert.equal((await request(buyer, 'users/settings')).data.notifications.matches, false);
    const earlier = await post(owner,'offer','Blue camping tent');
    assert.deepEqual(await alerts(earlier), []);
    const prefs = await request(buyer,'users/settings',{ notifications:{ matches:true } },'PATCH');
    assert.equal(prefs.data.notifications.matches, true);
    assert.equal((await request(buyer,'listings/saved-searches',{ search:'tent' })).status, 201);
    await post(other,'need','Second camping tent');
    await post(other,'offer','Camping tent repair','services');
    await post(other,'offer','Wanted books');
    await post(buyer,'offer','Spare camping tent');
    const exact = await post(other,'offer','Camping tent for sale');
    assert.deepEqual(await alerts(exact), [{ title:'New match for your listing' }]);
    const results = await request(buyer, matches);
    assert.deepEqual(new Set(results.data.map(row => row.id)), new Set([exact,earlier]));
    assert.equal(results.data.find(row => row.id === earlier).distance, null);
    const ranked = await request(buyer, url);
    assert.equal(ranked.data[0].id, exact);
    assert.equal(ranked.data[0].recommendation_reason, 'Matches: Wanted camping tents');
    assert.ok((await request(owner, url + '?listingId=' + earlier)).data.some(row => row.id === own));
    await request(buyer,'safety/blocks/' + other, {}, 'PUT');
    const blocked = await post(other,'offer','Extra tents for sale');
    assert.deepEqual(await alerts(blocked), []);
    assert.deepEqual((await request(buyer, matches)).data.map(row => row.id), [earlier]);
    await request(buyer,'safety/blocks/' + other, {}, 'DELETE');
    await pool.query('UPDATE listings SET moderation_hidden_at=NOW() WHERE id=$1', [earlier]);
    await pool.query('UPDATE listings SET expires_at=NOW() WHERE id=$1', [exact]);
    await request(other, 'listings/' + blocked, { status:'cancelled' }, 'PUT');
    assert.equal((await request(buyer, matches)).data.length, 0);
    await request(buyer, 'listings/' + own, { status:'cancelled' }, 'PUT');
    assert.equal((await request(buyer, matches)).status, 404);
  });

  await t.test('older direct matches survive the recent pool cutoff until reserved', async () => {
    const viewer = randomUUID();
    await pool.query(`INSERT INTO users(id,name,email,password_hash)
      VALUES ($1,'New viewer','new-viewer@example.org','test')`, [viewer]);
    const need = randomUUID();
    const offer = randomUUID();
    await pool.query(`INSERT INTO listings (id,user_id,type,category,title,description,created_at)
      VALUES ($1,$2,'need','goods','Electric drill wanted','Test description',NOW()),
             ($3,$4,'offer','goods','Cordless drill','Test description',NOW() - INTERVAL '2 days')`,
      [need, viewer, offer, other]);
    await pool.query(`INSERT INTO listings (id,user_id,type,category,title,description)
      SELECT gen_random_uuid()::text,$1,'offer','goods','Office chair ' || i,'Test description'
      FROM generate_series(1,505) i`, [other]);
    const url = 'listings/recommendations';
    assert.equal((await request(viewer,url + '?limit=1')).data[0].id, offer);
    await pool.query(`INSERT INTO trades(id, listing_id, requester_id, owner_id, status, requester_offer)
      VALUES ($1,$2,$3,$4,'accepted','Another item')`, [randomUUID(),offer,owner,other]);
    assert.deepEqual((await request(viewer, url + '?listingId=' + need)).data, []);
    assert.equal((await request(other, url + '?listingId=' + offer)).status, 404);
  });

  await t.test('message retries broadcast once and visible reads clear both unread records', async () => {
    const events = [];
    pushes.length = 0;
    const io = {
      isConversationVisible: () => false,
      to: room => ({ emit: (type, data) => events.push({ room, type, data }) }),
    };
    app.set('io', io);
    const prefix = 'conversations/' + second;
    const path = prefix + '/messages';
    const body = { content: 'One delivery', client_message_id: randomUUID() };
    assert.equal((await request(buyer, path, body)).status, 403);
    const sent = await Promise.all([1,2].map(() => request(owner, path, body)));
    assert.deepEqual(sent.map(r => r.status).sort(), [200,201]);
    assert.equal(sent[0].data.id, sent[1].data.id);
    assert.equal(events.filter(e => e.type === 'new_message').length, 1);
    assert.equal((await request(owner,path,{ ...body, content:'Changed' })).status, 409);
    const unread = async () => (await pool.query(
      "SELECT 1 FROM notifications WHERE reference_id=$1 AND user_id=$2 AND type='message' AND NOT is_read",
      [second,other])).rowCount;
    assert.equal(await unread(), 1);
    const page = await request(other, path + '?markRead=false');
    assert.equal(page.data.at(-1).is_read, false);
    assert.equal(await unread(), 1);
    const result = await request(other, prefix + '/read', {}, 'PATCH');
    assert.equal(result.data.messagesRead, 1);
    assert.equal(await unread(), 0);
    assert.deepEqual(events.at(-1), { room: second, type: 'messages_read',
      data: { conversationId:second, readerId:other, ids:[sent[0].data.id] } });
    await request(other, prefix + '/read', {}, 'PATCH');
    assert.equal(events.length, 2);
    assert.deepEqual(pushes, [other]);
    io.isConversationVisible = (room, userId) => room === second && userId === owner;
    assert.equal((await request(other, path, { content: 'Visible reply' })).status, 201);
    assert.deepEqual(pushes, [other]);
    app.set('io', null);
  });

  await t.test('history and inbox keep tied timestamps at full precision', async () => {
    await pool.query(`INSERT INTO messages(id,conversation_id,sender_id,content,created_at)
      SELECT gen_random_uuid()::text,$1,$2,'History ' || i,'2099-01-01 12:34:56.654321'
      FROM generate_series(1,83) i`, [second,owner]);
    const path = 'conversations/' + second + '/messages?limit=40&markRead=false';
    const ids = new Set();
    let page = await request(other, path);
    assert.equal(page.cursor.before, '2099-01-01 12:34:56.654321');
    assert.equal(typeof page.nextCursor, 'string');
    for (let i = 0; i < 3; i++) {
      for (const msg of page.data) {
        assert.ok(!ids.has(msg.id));
        ids.add(msg.id);
      }
      if (!page.hasMore) break;
      page = await request(other, path + '&' + new URLSearchParams(page.cursor));
    }
    assert.equal(ids.size, 85);
    assert.equal(page.hasMore, false);
    assert.equal((await request(other, path + '&beforeId=invalid')).status, 400);
    await pool.query("UPDATE conversations SET last_message_at='2099-01-02 00:00:00.123456' WHERE id IN ($1,$2)", [chat,second]);
    const first = await request(owner,'conversations?limit=1');
    assert.equal(first.nextCursor.before, '2099-01-02 00:00:00.123456');
    const more = await request(owner,'conversations?limit=1&includeCounts=false&' + new URLSearchParams(first.nextCursor));
    assert.equal(more.counts, null);
    assert.deepEqual(new Set([first.data[0].id, more.data[0].id]), new Set([chat,second]));
  });

  await t.test('private upload is bound to the sender, conversation and a single message', async () => {
    const prefix = 'conversations/' + chat;
    const form = new FormData();
    form.append('file', new Blob(['test'], { type: 'image/png' }), 'test.png');
    assert.equal((await request(other, prefix + '/attachments', form)).status, 403);
    const { data } = await request(owner, prefix + '/attachments', form);
    const payload = { attachment_id: data.attachment_id, client_message_id: randomUUID() };
    assert.equal(data.attachment_url, undefined);
    assert.equal((await request(buyer, prefix + '/messages', payload)).status, 400);
    assert.equal((await request(owner, 'conversations/' + second + '/messages', payload)).status, 400);
    const sent = await request(owner, prefix + '/messages', payload);
    assert.equal(sent.status, 201);
    assert.equal((await request(owner, prefix + '/messages', payload)).data.id, sent.data.id);
    assert.equal((await request(owner, prefix + '/messages', { ...payload, client_message_id:randomUUID() })).status, 400);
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
  await t.test('promotions require verified ownership and independent payment confirmation', async () => {
    const id = randomUUID();
    const id2 = randomUUID();
    await pool.query(`INSERT INTO listings(id,user_id,type,category,title,description)
      SELECT unnest($1::varchar[]),$2,'offer','goods','Sponsored test','Promotion description'`, [[id,id2],owner]);
    const payload = { listingId: id, amount: 2500, days: 7 };
    assert.equal((await request(owner, 'promotions', payload)).status, 404);
    Object.assign(process.env, {
      PROMOTIONS_ENABLED: 'true', PROMOTION_PRICE_NGWEE: '2500', PROMOTION_DAYS: '7',
      PROMOTION_PAYMENT_INSTRUCTIONS: 'Fixture', PROMOTION_REVIEWER_IDS: [owner,other].join(','),
    });
    assert.equal((await request(unverified, 'promotions', payload)).status, 403);
    assert.equal((await request(buyer, 'promotions', payload)).status, 409);
    assert.equal((await request(owner, 'promotions', { ...payload, amount: 1 })).status, 409);
    const attempts = await Promise.all([1,2].map(() => request(owner, 'promotions', payload)));
    assert.deepEqual(attempts.map(x => x.status).sort(), [201,409]);
    const promoId = attempts.find(x => x.status === 201).data.id;
    const review = 'promotions/' + promoId + '/review';
    const payment = { decision: 'confirmed', reference: 'receipt-101' };
    assert.equal((await request(buyer,'promotions')).status, 403);
    assert.equal((await request(other,'promotions')).data[0].id, promoId);
    assert.equal((await request(owner,'listings/' + id)).data.promotion.latest.status, 'pending');
    assert.equal((await request(buyer,'listings/' + id)).data.promotion, undefined);
    const feed = async actor => (await request(actor,'listings?sponsored=true')).sponsored;
    assert.equal(await feed(buyer), null);
    assert.equal((await request(buyer, review, payment, 'PATCH')).status, 403);
    assert.equal((await request(owner, review, payment, 'PATCH')).status, 409);
    assert.equal((await request(other, review, {}, 'PATCH')).status, 400);
    const results = await Promise.all([1,2].map(() => request(other,review,payment,'PATCH')));
    assert.deepEqual(results.map(r => r.status).sort(), [200,409]);
    assert.equal((await request(owner,'promotions',payload)).status,409);
    assert.equal((await feed(buyer)).id,id);
    assert.equal(await feed(owner),null);
    const second = await request(owner,'promotions',{ ...payload, listingId:id2 });
    const secondPath = 'promotions/' + second.data.id;
    assert.equal((await request(other, secondPath + '/review', { ...payment, reference:'RECEIPT-101' }, 'PATCH')).status,409);
    assert.equal((await request(buyer,secondPath+'/cancel',{},'PATCH')).status,409);
    assert.equal((await request(owner,secondPath+'/cancel',{},'PATCH')).status,200);
    await pool.query('INSERT INTO user_blocks(blocker_id,blocked_id) VALUES ($1,$2)', [buyer,owner]);
    assert.equal(await feed(buyer), null);
    await pool.query('UPDATE listings SET moderation_hidden_at=NOW() WHERE id=$1',[id]);
    assert.equal(await feed(other), null);
    await pool.query('UPDATE listings SET moderation_hidden_at=NULL WHERE id=$1',[id]);
    await pool.query('UPDATE listing_promotions SET ends_at=NOW() WHERE id=$1',[promoId]);
    assert.equal(await feed(other), null);
    assert.equal((await request(owner,'listings/' + id)).data.promotion.latest.status, 'expired');
  });
});
