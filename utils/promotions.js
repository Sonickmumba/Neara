const { publicListingsSql, sanitizeListing } = require('./publicListings');
const { timeAgo } = require('./helpers');

function reviewers() {
  return (process.env.PROMOTION_REVIEWER_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
}

function canReview(id) {
  return Boolean(id && reviewers().includes(id));
}

function offer() {
  if (process.env.PROMOTIONS_ENABLED !== 'true') return null;
  const amount = Number(process.env.PROMOTION_PRICE_NGWEE);
  const days = Number(process.env.PROMOTION_DAYS || 7);
  const instructions = process.env.PROMOTION_PAYMENT_INSTRUCTIONS?.trim();
  if (!Number.isInteger(amount) || amount < 1 || amount > 2147483647 ||
      !Number.isInteger(days) || days < 1 || days > 30 || !instructions || !reviewers().length) {
    throw new Error('Invalid promotion configuration');
  }
  return { amount, days, instructions };
}

async function ownerOffer(db, listing) {
  const config = offer();
  if (!config) return null;
  const { rows } = await db.query(
    `SELECT id, amount_ngwee AS amount, duration_days AS days, ends_at, status
       FROM listing_promotions WHERE listing_id=$1 AND owner_id=$2
       ORDER BY created_at DESC LIMIT 1`, [listing.id, listing.user_id]);
  const latest = rows[0];
  if (latest?.status === 'confirmed' && new Date(latest.ends_at) <= new Date()) latest.status = 'expired';
  return { ...config, latest };
}

async function sponsoredListing(db, viewer) {
  const { rows } = await db.query(
    `SELECT l.*, u.name AS author_name, u.neighborhood, u.rating AS author_rating,
            u.total_ratings AS totalrating, u.profile_image_url,
            (u.email_verified AND u.phone_verified AND u.phone IS NOT NULL) AS isverified,
            EXISTS (SELECT 1 FROM favorites f WHERE f.user_id=$1 AND f.listing_id=l.id) AS is_favorited,
            p.ends_at AS promoted_until
       FROM listing_promotions p
       JOIN ${publicListingsSql(false, null, '$1')} l ON l.id=p.listing_id AND l.user_id=p.owner_id
       JOIN users u ON u.id=l.user_id
       WHERE p.status='confirmed' AND p.ends_at>NOW() AND l.status='active'
         AND l.user_id IS DISTINCT FROM $1
       ORDER BY random() LIMIT 1`, [viewer]);
  if (!rows.length) return null;
  const item = sanitizeListing(rows[0]);
  item.timeAgo = timeAgo(item.created_at);
  return item;
}

module.exports = { offer, canReview, ownerOffer, sponsoredListing };
