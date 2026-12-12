const { matchesListing, availableListing } = require('../utils/listingMatches');
const { blockedSql } = require('../utils/communitySafety');
const pool = require('../config/database');
const { generateId, toFiniteNumberOrNull } = require('../utils/helpers');
const { publicListingsSql } = require('../utils/publicListings');
const { listingWithinRadiusKmExpression } = require('../utils/spatial');

function validFilters({ search = '', type = '', category = '' }) {
  return typeof search === 'string' && search.length <= 150 &&
    ['', 'offer', 'need'].includes(type) &&
    ['', 'goods', 'skills', 'services'].includes(category);
}

// Only search values that would also be visible in the public response.
function matchesText(term) {
  return `strpos(lower(concat_ws(' ', l.title, l.description, l.category,
    l.availability, l.trading_for, l.location_label, u.name,
    CASE WHEN l.show_location THEN u.neighborhood END)), lower(${term})) > 0`;
}

async function notifyMatches(client, id, usePostgis) {
  const within = listingWithinRadiusKmExpression(
    usePostgis, 'viewer.location_lat', 'viewer.location_lng', 's.radius'
  );
  // Select each recipient once, even if several searches and the area overlap.
  await client.query(`
    WITH item AS (
      SELECT l.*, u.name, u.neighborhood FROM ${publicListingsSql(usePostgis)} l
      JOIN users u ON u.id = l.user_id WHERE l.id = $1
    ), recipients AS (
      SELECT own.user_id, 2 AS priority
      FROM item l JOIN listings own ON ${matchesListing('l', 'own')}
      JOIN notification_settings prefs ON prefs.user_id=own.user_id AND prefs.match_alerts
      WHERE ${availableListing('own')}
      UNION ALL
      SELECT s.user_id, 1
      FROM item l
      JOIN users u ON u.id = l.user_id
      JOIN saved_searches s ON s.user_id <> l.user_id
      JOIN users viewer ON viewer.id = s.user_id
      WHERE (s.type = '' OR s.type = l.type::text)
        AND (s.category = '' OR s.category = l.category::text)
        AND (s.search = '' OR ${matchesText('s.search')})
        AND (s.radius = 0 OR (l.location_lat IS NOT NULL AND l.location_lng IS NOT NULL
          AND viewer.location_lat IS NOT NULL AND viewer.location_lng IS NOT NULL AND ${within}))
      UNION ALL
      SELECT viewer.id, 0 FROM item l
      JOIN users viewer ON lower(trim(viewer.neighborhood)) = lower(trim(l.neighborhood))
      LEFT JOIN notification_settings n ON n.user_id = viewer.id
      WHERE viewer.id <> l.user_id AND l.show_location AND COALESCE(n.new_listings, true)
        AND lower(trim(l.neighborhood)) NOT IN ('', 'unknown')
    )
    INSERT INTO notifications (id, user_id, type, title, description, reference_id)
    SELECT gen_random_uuid()::text, r.user_id, 'listing',
      CASE max(r.priority) WHEN 2 THEN 'New match for your listing'
        WHEN 1 THEN 'Saved search match' ELSE 'New listing in your area' END,
      l.title, l.id
    FROM recipients r CROSS JOIN item l
    WHERE NOT ${blockedSql('r.user_id', 'l.user_id')}
    GROUP BY r.user_id, l.title, l.id
  `, [id]);
}

async function listSearches(req, res, next) {
  try {
    const { rows } = await pool.query(`
      SELECT id, search, type, category, radius FROM saved_searches
      WHERE user_id = $1 ORDER BY created_at DESC`, [req.user.id]);
    res.json({ success: true, data: rows });
  } catch (error) { next(error); }
}

async function saveSearch(req, res, next) {
  try {
    const filters = req.body || {};
    const { type = '', category = '', search = '', radius = 0 } = filters;
    if (!validFilters(filters) || ![0, 1, 5, 10, 25, 50].includes(radius) ||
        !(type || category || search.trim() || radius)) {
      return res.status(400).json({ message: 'Choose a search term or filter.' });
    }
    if (radius && [req.user.location_lat, req.user.location_lng].some(v => toFiniteNumberOrNull(v) === null)) {
      return res.status(400).json({ message: 'Set a profile location before saving a radius.' });
    }
    const { rows } = await pool.query(`
      INSERT INTO saved_searches (id, user_id, search, type, category, radius)
      SELECT $1,$2::varchar,$3,$4,$5,$6 WHERE (SELECT count(*) FROM saved_searches WHERE user_id=$2) < 20
      ON CONFLICT DO NOTHING RETURNING id, search, type, category, radius`,
      [generateId(), req.user.id, search.trim(), type, category, radius]);
    if (!rows.length) return res.status(409).json({ message: 'Search already saved or limit of 20 reached.' });
    res.status(201).json({ success: true, data: rows[0] });
  } catch (error) { next(error); }
}

async function removeSearch(req, res, next) {
  try {
    const result = await pool.query('DELETE FROM saved_searches WHERE id=$1 AND user_id=$2',
      [req.params.id, req.user.id]);
    if (!result.rowCount) return res.status(404).json({ message: 'Search not found.' });
    res.json({ success: true });
  } catch (error) { next(error); }
}

module.exports = { validFilters, matchesText, notifyMatches, listSearches, saveSearch, removeSearch };
