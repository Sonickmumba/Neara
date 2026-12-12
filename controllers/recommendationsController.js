const pool = require('../config/database');
const { publicListingsSql, sanitizeListing } = require('../utils/publicListings');
const { availableListing, matchesListing, topics } = require('../utils/listingMatches');
const { blockedSql } = require('../utils/communitySafety');
const { hasPostgisLocationColumns, listingDistanceKmExpression, listingLocationNotNullSql } = require('../utils/spatial');
const { timeAgo, roundDistance, toFiniteNumberOrNull } = require('../utils/helpers');

exports.getInterests = async (req, res) => {
  const { rows } = await pool.query(`
    SELECT i.id, i.name, i.emoji, ui.user_id IS NOT NULL AS selected
    FROM interests i LEFT JOIN user_interests ui ON ui.interest_id=i.id AND ui.user_id=$1
    ORDER BY i.name`, [req.user.id]);
  res.json({ data: rows });
};

exports.updateInterests = async (req, res) => {
  const ids = req.body?.interests;
  if (!Array.isArray(ids) || ids.length > 30 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !id || id.length > 36)) {
    return res.status(400).json({ message: 'Invalid interests.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
    const { rows } = await client.query(
      'SELECT id, name, emoji FROM interests WHERE id = ANY($1::varchar[]) ORDER BY name', [ids]);
    if (rows.length !== ids.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Unknown interest.' });
    }
    await client.query('DELETE FROM user_interests WHERE user_id=$1', [req.user.id]);
    await client.query(`INSERT INTO user_interests (user_id, interest_id)
      SELECT $1, id FROM unnest($2::varchar[]) AS id`, [req.user.id, ids]);
    await client.query('COMMIT');
    res.json({ success: true, data: rows });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

function validCursor({ before, beforeId, beforeRank, asOf }) {
  const parts = [before, beforeId, beforeRank, asOf];
  if (parts.every(v => v === undefined)) return true;
  if (!parts.every(v => typeof v === 'string')) return false;
  return [before, asOf].every(v => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?$/.test(v) &&
    Number.isFinite(Date.parse(v))) && /^[a-zA-Z0-9-]{1,36}$/.test(beforeId) && /^\d{1,3}$/.test(beforeRank);
}

exports.recommendations = async (req, res) => {
  const { before, beforeId, beforeRank, asOf, listingId } = req.query;
  const limit = Number(req.query.limit ?? 20);
  if (!validCursor(req.query) || !Number.isInteger(limit) || limit < 1 || limit > 50 ||
      (listingId !== undefined && (typeof listingId !== 'string' || !/^[a-f0-9-]{36}$/i.test(listingId)))) {
    return res.status(400).json({ message: 'Invalid listing or page.' });
  }
  const user = req.user.id;
  if (listingId) {
    const source = await pool.query(`SELECT 1 FROM listings own
      WHERE own.id=$1 AND own.user_id=$2 AND ${availableListing('own')}`, [listingId, user]);
    if (!source.rowCount) return res.status(404).json({ message: 'Active listing not found.' });
  }
  const geo = await hasPostgisLocationColumns(pool);
  const lat = toFiniteNumberOrNull(req.user.location_lat);
  const lng = toFiniteNumberOrNull(req.user.location_lng);
  // Keep general discovery bounded. Direct matches use the full active inventory.
  const { rows } = await pool.query(`
    WITH snapshot AS (SELECT COALESCE($3::timestamp, LOCALTIMESTAMP) AS stamp),
    direct AS (
      SELECT DISTINCT ON (c.id) c.id, own.title AS source_title
      FROM listings own JOIN listings c ON ${matchesListing('own', 'c')}
      WHERE own.user_id = $1 AND ($2::varchar IS NULL OR own.id = $2)
        AND ${availableListing('own')} AND ${availableListing('c')}
        AND c.created_at <= (SELECT stamp FROM snapshot)
        AND NOT ${blockedSql('$1', 'c.user_id')}
      ORDER BY c.id, own.created_at DESC, own.id DESC
    ), recent AS (
      SELECT c.id FROM listings c
      WHERE $2::varchar IS NULL AND c.user_id <> $1 AND ${availableListing('c')}
        AND c.created_at <= (SELECT stamp FROM snapshot)
        AND NOT ${blockedSql('$1', 'c.user_id')}
      ORDER BY c.created_at DESC, c.id DESC LIMIT 500
    ), interests AS MATERIALIZED (
      SELECT i.id, i.name, neara_match_words($4::jsonb ->> i.id) AS words
      FROM user_interests ui JOIN interests i ON i.id=ui.interest_id WHERE ui.user_id=$1
    ), signals AS MATERIALIZED (
      SELECT l.id, l.created_at, d.source_title,
        (SELECT i.name FROM interests i WHERE i.id=l.category::text
           OR i.words && neara_match_words(l.title)
         ORDER BY (i.id=l.category::text), i.id LIMIT 1) AS interest,
        CASE WHEN $5::double precision IS NOT NULL AND $6::double precision IS NOT NULL
          AND ${listingLocationNotNullSql(geo)}
          THEN ${listingDistanceKmExpression(geo, '$5', '$6')} END AS distance
      FROM (SELECT id FROM direct UNION SELECT id FROM recent) candidates
      JOIN ${publicListingsSql(geo)} l ON l.id=candidates.id
      LEFT JOIN direct d ON d.id=l.id
    ), ranked AS (
      SELECT signals.*,
        (CASE WHEN source_title IS NOT NULL THEN 100 ELSE 0 END +
         CASE WHEN interest IS NOT NULL THEN 30 ELSE 0 END +
         CASE WHEN distance <= 5 THEN 10 WHEN distance <= 25 THEN 5 ELSE 0 END) AS score
      FROM signals
    ), page AS (
      SELECT * FROM ranked WHERE $7::integer IS NULL OR
        (score, created_at, id) < ($7::integer, $8::timestamp, $9::varchar)
      ORDER BY score DESC, created_at DESC, id DESC LIMIT $10
    )
    SELECT l.*, p.distance, p.interest, p.source_title, p.score AS recommendation_rank,
      p.created_at::text AS cursor_time, (SELECT stamp::text FROM snapshot) AS snapshot_time,
      u.name AS author_name, u.neighborhood, u.rating AS author_rating, u.total_ratings AS totalrating,
      (u.email_verified AND u.phone_verified AND u.phone IS NOT NULL) AS isverified,
      u.profile_image_url,
      EXISTS (SELECT 1 FROM favorites f WHERE f.listing_id=l.id AND f.user_id=$1) AS is_favorited,
      (SELECT count(*) FROM conversations c WHERE c.listing_id=l.id) AS responses_count
    FROM page p JOIN ${publicListingsSql()} l ON l.id=p.id JOIN users u ON u.id=l.user_id
    ORDER BY p.score DESC, p.created_at DESC, p.id DESC
  `, [user, listingId ?? null, asOf ?? null, JSON.stringify(topics), lat, lng,
      beforeRank ?? null, before ?? null, beforeId ?? null, limit + 1]);

  const hasMore = rows.length > limit;
  if (hasMore) rows.pop();
  const last = rows.at(-1);
  const nextCursor = hasMore ? {
    before: last.cursor_time, beforeId: last.id, beforeRank: last.recommendation_rank, asOf: last.snapshot_time,
  } : null;
  for (const item of rows) {
    sanitizeListing(item);
    item.timeAgo = timeAgo(item.created_at);
    item.recommendation_reason = item.source_title ? 'Matches: ' + item.source_title
      : item.interest || (item.distance != null && item.distance <= 25 ? 'Nearby' : 'Recently listed');
    if (item.distance != null) item.distance = roundDistance(item.distance);
    delete item.snapshot_time;
    delete item.cursor_time;
    delete item.source_title;
    delete item.interest;
  }
  res.set('Cache-Control', 'private, no-store');
  res.json({ success: true, data: rows, hasMore, nextCursor });
};
