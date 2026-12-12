const router = require('express').Router();
const { randomUUID } = require('node:crypto');
const db = require('../config/database');
const auth = require('../middleware/auth');
const { offer, canReview } = require('../utils/promotions');

router.use(auth, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!offer()) return res.sendStatus(404);
  next();
});

const eligible = `l.status='active' AND l.moderation_hidden_at IS NULL
  AND l.expires_at >= NOW() + make_interval(days => $3::integer)
  AND NOT EXISTS (SELECT 1 FROM trades t WHERE t.listing_id=l.id AND t.status='accepted')
  AND NOT EXISTS (SELECT 1 FROM listing_promotions p
    WHERE p.listing_id=l.id AND p.status='confirmed' AND p.ends_at>NOW())`;

router.post('/', auth.requireVerified, async (req, res) => {
  const { amount, days } = offer();
  const { listingId, amount: quoted, days: duration } = req.body || {};
  if (typeof listingId !== 'string' || !listingId || listingId.length > 36) return res.sendStatus(400);
  if (quoted !== amount || duration !== days) {
    return res.status(409).json({ message: 'Offer changed. Refresh the listing for the current price.' });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Serialize with confirmation, then take a fresh snapshot of active promotions.
    await client.query('SELECT id FROM listings WHERE id=$1 AND user_id=$2 FOR UPDATE', [listingId, req.user.id]);
    const { rows } = await client.query(
      `INSERT INTO listing_promotions(id,listing_id,owner_id,duration_days,amount_ngwee)
       SELECT $4,l.id,l.user_id,$3,$5 FROM listings l
       WHERE l.id=$1 AND l.user_id=$2 AND ${eligible}
       ON CONFLICT DO NOTHING RETURNING id`, [listingId, req.user.id, days, randomUUID(), amount]);
    await client.query('COMMIT');
    if (!rows.length) return res.status(409).json({ message: 'Already requested or unavailable. Renew an expiring listing first.' });
    res.status(201).json({ data: rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

router.patch('/:id/cancel', async (req, res) => {
  const result = await db.query(
    "UPDATE listing_promotions SET status='cancelled' WHERE id::text=$1 AND owner_id=$2 AND status='pending'",
    [req.params.id, req.user.id]);
  if (!result.rowCount) return res.sendStatus(409);
  res.json({ success: true });
});

router.use((req, res, next) => canReview(req.user.id) ? next() : res.sendStatus(403));

router.get('/', async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.id,p.created_at,p.amount_ngwee AS amount,p.duration_days AS days,l.title,u.name
       FROM listing_promotions p LEFT JOIN listings l ON l.id=p.listing_id
       LEFT JOIN users u ON u.id=p.owner_id
       WHERE p.status='pending' AND p.owner_id<>$1 ORDER BY p.created_at LIMIT 50`, [req.user.id]);
  res.json({ data: rows });
});

router.patch('/:id/review', async (req, res) => {
  const { decision, reference } = req.body || {};
  const confirm = decision === 'confirmed';
  const ref = typeof reference === 'string' ? reference.trim().toUpperCase() : '';
  if ((!confirm && decision !== 'rejected') || (confirm && !/^[A-Z0-9._:-]{4,100}$/.test(ref))) {
    return res.status(400).json({ message: 'Invalid decision or payment reference.' });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [request] } = await client.query(
      `SELECT listing_id,owner_id,duration_days FROM listing_promotions
       WHERE id::text=$1 AND status='pending' AND owner_id<>$2 FOR UPDATE`,
      [req.params.id, req.user.id]);
    if (!request) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Request unavailable.' });
    }
    if (confirm) {
      const listing = await client.query(
        `SELECT id FROM listings l WHERE id=$1 AND user_id=$2 AND ${eligible} FOR UPDATE`,
        [request.listing_id, request.owner_id, request.duration_days]);
      if (!listing.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ message: 'Listing unavailable or expiring too soon.' });
      }
    }
    await client.query(
      `UPDATE listing_promotions SET status=$2, reviewed_by=$3, reviewed_at=NOW(), payment_reference=$4,
        ends_at=CASE WHEN $2='confirmed' THEN NOW()+make_interval(days => duration_days) END
       WHERE id=$1`, [req.params.id, decision, req.user.id, confirm ? ref : null]);
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ message: 'Payment reference already used.' });
    throw err;
  } finally {
    client.release();
  }
});

module.exports = router;
