const { offer, ownerOffer, sponsoredListing } = require('../utils/promotions');
const { publicListingsSql, sanitizeListing } = require('../utils/publicListings');
const { validationResult } = require('express-validator');
const pool = require('../config/database');
const {
  generateId,
  timeAgo,
  toFiniteNumberOrNull,
  roundDistance,
} = require('../utils/helpers');
const {
  distanceBetweenGeographiesKm,
  hasPostgisLocationColumns,
  haversineDistanceKmExpression,
  listingDistanceKmExpression,
  listingLocationNotNullSql,
  listingWithinRadiusKmExpression,
} = require('../utils/spatial');
const { validFilters, matchesText, notifyMatches } = require('./listingSearch');

/**
 * GET /listings
 * Scalable home feed with SQL-level distance computation
 */
exports.getAllListings = async (req, res, next) => {
  try {
    const usePostgis = await hasPostgisLocationColumns(pool);
    const {
      type,
      category,
      status = 'active',
      search,
      lat,
      lng,
      radius,
      minLat,
      maxLat,
      minLng,
      maxLng,
      before, beforeId,
      page = 1,
      limit = 20,
    } = req.query;

    /* ---------------------------
       Pagination safety
    ---------------------------- */
    const parsedLimit = Number(limit);
    const parsedPage = Number(page);
    const safeLimit = Math.min(
      Math.max(Math.floor(Number.isFinite(parsedLimit) ? parsedLimit : 20), 1),
      50
    );
    const safePage = Math.max(
      Math.floor(Number.isFinite(parsedPage) ? parsedPage : 1),
      1
    );
    const offset = (safePage - 1) * safeLimit;

    /* ---------------------------
       Viewer reference location
       (viewer → listing relationship)
    ---------------------------- */
    const queryLat = toFiniteNumberOrNull(lat);
    const queryLng = toFiniteNumberOrNull(lng);
    const userLat = toFiniteNumberOrNull(req.user?.location_lat);
    const userLng = toFiniteNumberOrNull(req.user?.location_lng);
    const refLat = queryLat ?? userLat;
    const refLng = queryLng ?? userLng;

    if (!validFilters(req.query) ||
        !['active', 'completed', 'reserved', 'expired', 'cancelled'].includes(status) ||
        ((before !== undefined || beforeId !== undefined) &&
          (typeof before !== 'string' || !Number.isFinite(Date.parse(before)) ||
           typeof beforeId !== 'string' || !beforeId || beforeId.length > 36))) {
      return res.status(400).json({ message: 'Invalid search filters or cursor.' });
    }
    if (radius !== undefined && (refLat == null || refLng == null ||
        !(toFiniteNumberOrNull(radius) > 0))) {
      return res.status(400).json({ message: 'Choose a valid radius and set a profile location.' });
    }
    const params = [req.user?.id ?? null];
    let idx = 2;

    /* ---------------------------
       Distance SQL fragment
    ---------------------------- */
    let distanceSelect = 'NULL::double precision AS distance';
    let distanceWhere = '';
    let radiusFilter;
    let boundsWhere = '';

    const parsedMinLat = Number(minLat);
    const parsedMaxLat = Number(maxLat);
    const parsedMinLng = Number(minLng);
    const parsedMaxLng = Number(maxLng);
    const hasViewportBounds = [
      parsedMinLat,
      parsedMaxLat,
      parsedMinLng,
      parsedMaxLng,
    ].every(Number.isFinite);

    if (hasViewportBounds) {
      const south = Math.max(-90, Math.min(parsedMinLat, parsedMaxLat));
      const north = Math.min(90, Math.max(parsedMinLat, parsedMaxLat));
      const west = Math.max(-180, Math.min(parsedMinLng, parsedMaxLng));
      const east = Math.min(180, Math.max(parsedMinLng, parsedMaxLng));

      boundsWhere = `
        AND l.location_lat IS NOT NULL
        AND l.location_lng IS NOT NULL
        AND l.location_lat BETWEEN $${idx++} AND $${idx++}
        AND l.location_lng BETWEEN $${idx++} AND $${idx++}
      `;

      params.push(south, north, west, east);
    }

    if (refLat != null && refLng != null) {
      distanceSelect = `
        CASE WHEN ${listingLocationNotNullSql(usePostgis)}
          THEN (${listingDistanceKmExpression(usePostgis, `$${idx}`, `$${idx + 1}`)})
        END AS distance
      `;
      params.push(refLat, refLng);
      idx += 2;

      const parsedRadius = toFiniteNumberOrNull(radius);
      if (parsedRadius !== null && parsedRadius > 0) {
        const safeRadius = Math.min(parsedRadius, 100);
        radiusFilter = { lat: `$${idx - 2}`, lng: `$${idx - 1}`, radius: `$${idx}` };
        distanceWhere = `
          AND ${listingLocationNotNullSql(usePostgis)}
          AND ${listingWithinRadiusKmExpression(
            usePostgis,
            `$${idx - 2}`,
            `$${idx - 1}`,
            `$${idx}`
          )}
        `;
        params.push(safeRadius);
        idx++;
      }
    }

    /* ---------------------------
       Base query
    ---------------------------- */
    let query = `
      SELECT
        l.*, l.created_at::text AS cursor_time,
        EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = $1 AND f.listing_id = l.id) AS is_favorited,
        u.name AS author_name,
        u.neighborhood,
        u.rating AS author_rating,
        u.total_ratings as totalRating,
        (u.email_verified AND u.phone_verified AND u.phone IS NOT NULL) as isVerified,
        u.profile_image_url as profile_image_url,
        ${distanceSelect},
        COALESCE(cc.count, 0) AS responses_count
      FROM ${publicListingsSql(usePostgis, radiusFilter, '$1')} l
      JOIN users u ON l.user_id = u.id
      LEFT JOIN LATERAL (
        SELECT COUNT(*) FROM conversations c WHERE c.listing_id = l.id
      ) cc(count) ON true
      WHERE l.status = $${idx++}
    `;

    params.push(status);

    if (type) {
      query += ` AND l.type = $${idx++}`;
      params.push(type);
    }

    if (category) {
      query += ` AND l.category = $${idx++}`;
      params.push(category);
    }

    if (search?.trim()) {
      query += ' AND ' + matchesText('$' + idx++);
      params.push(search.trim());
    }
    if (before) {
      query += ` AND (l.created_at, l.id) < ($${idx++}::timestamp, $${idx++})`;
      params.push(before, beforeId);
    }

    query += `
      ${boundsWhere}
      ${distanceWhere}
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT $${idx++} OFFSET $${idx}
    `;

    params.push(safeLimit + 1, before ? 0 : offset);

    const { rows } = await pool.query(query, params);

    const hasMore = rows.length > safeLimit;
    if (hasMore) rows.pop();
    const last = rows.at(-1);
    const nextCursor = hasMore ? { before: last.cursor_time, beforeId: last.id } : null;
    rows.forEach((listing) => {
      delete listing.cursor_time;
      sanitizeListing(listing);
      listing.timeAgo = timeAgo(listing.created_at);
      if (listing.distance !== null) {
        listing.distance = roundDistance(listing.distance);
      }
    });

    const showSponsor = req.query.sponsored === 'true' && !before && safePage === 1 && status === 'active'
      && !type && !category && !search && !radius && !hasViewportBounds && offer();
    const sponsored = showSponsor ? await sponsoredListing(pool, req.user?.id ?? null) : null;
    res.json({
      success: true, sponsored,
      page: safePage, hasMore, nextCursor,
      limit: safeLimit,
      count: rows.length,
      data: rows,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /listings/:id
 * Distance is computed using the authenticated viewer's stored location
 * (req.user.location_lat / location_lng). Returns NULL when not available.
 */
exports.getListingsById = async (req, res, next) => {
  try {
    const usePostgis = await hasPostgisLocationColumns(pool);
    const { id } = req.params;

    // Use the viewer's stored location as the reference point for distance
    const refLat = toFiniteNumberOrNull(req.user?.location_lat);
    const refLng = toFiniteNumberOrNull(req.user?.location_lng);
    const hasLocation = refLat != null && refLng != null;

    const distanceExpr = hasLocation
      ? `CASE WHEN ${listingLocationNotNullSql(usePostgis)} THEN (${listingDistanceKmExpression(usePostgis, '$2', '$3')}) END AS distance`
      : 'NULL::double precision AS distance';

    const params = hasLocation ? [id, refLat, refLng] : [id];
    const viewer = '$' + params.push(req.user?.id ?? null);

    const { rows } = await pool.query(
      `
      SELECT
        l.*,
        u.name AS author_name,
        u.neighborhood,
        u.rating AS author_rating,
        u.total_ratings AS totalRating,
        (u.email_verified AND u.phone_verified AND u.phone IS NOT NULL) AS isVerified,
        u.completed_trades AS completedTrades,
        u.profile_image_url AS profile_image_url,
        COALESCE(cc.count, 0) AS responses_count,
        ${distanceExpr}
      FROM ${publicListingsSql(usePostgis, null, viewer)} l
      JOIN users u ON l.user_id = u.id
      LEFT JOIN LATERAL (
        SELECT COUNT(*) FROM conversations c WHERE c.listing_id = l.id
      ) cc(count) ON true
      WHERE l.id = $1
      `,
      params
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        message: 'Listing not found',
      });
    }

    const listing = rows[0];
    sanitizeListing(listing);
    if (listing.user_id === req.user?.id && offer()) listing.promotion = await ownerOffer(pool, listing);
    listing.timeAgo = timeAgo(listing.created_at);

    // Round to 1 decimal place — consistent with getAllListings
    if (listing.distance != null) {
      listing.distance = roundDistance(listing.distance);
    }

    res.json({ success: true, data: listing });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /listings/:id/similar
 * This is a Scalable similar-listings endpoint with SQL-level ranking.
 */
exports.getSimilarListings = async (req, res, next) => {
  try {
    const usePostgis = await hasPostgisLocationColumns(pool);
    const { id } = req.params;
    const limit = Math.min(Number(req.query.limit) || 4, 20);

    const baseListingResult = await pool.query(
      `
      SELECT id
      FROM ${publicListingsSql(false, null, '$2')} visible
      WHERE id = $1
      LIMIT 1
      `,
      [id, req.user?.id ?? null]
    );

    if (!baseListingResult.rows.length) {
      return res.status(404).json({
        success: false,
        message: 'Listing not found',
      });
    }

    const listingDistanceExpr = usePostgis
      ? distanceBetweenGeographiesKm('b.location_geog', 'l.location_geog')
      : haversineDistanceKmExpression(
          'b.location_lat',
          'b.location_lng',
          'l.location_lat',
          'l.location_lng'
        );
    const baseLocationSelect = usePostgis
      ? 'location_lat, location_lng, location_geog'
      : 'location_lat, location_lng';
    const hasSimilarLocations = usePostgis
      ? 'b.location_geog IS NOT NULL AND l.location_geog IS NOT NULL'
      : `b.location_lat IS NOT NULL
              AND b.location_lng IS NOT NULL
              AND l.location_lat IS NOT NULL
              AND l.location_lng IS NOT NULL`;

    const { rows } = await pool.query(
      `
      WITH base AS (
        SELECT id, user_id, category, type, ${baseLocationSelect}
        FROM ${publicListingsSql(usePostgis, null, '$3')} base_listing
        WHERE id = $1
      )
      SELECT
        l.*,
        u.name AS author_name,
        u.neighborhood,
        u.rating AS author_rating,
        u.total_ratings AS totalrating,
        (u.email_verified AND u.phone_verified AND u.phone IS NOT NULL) AS isverified,
        COALESCE(cc.count, 0) AS responses_count,
        CASE
          WHEN ${hasSimilarLocations}
          THEN (${listingDistanceExpr})
          ELSE NULL
        END AS distance,
        (
          CASE WHEN l.category = b.category THEN 3 ELSE 0 END +
          CASE WHEN l.type = b.type THEN 2 ELSE 0 END +
          CASE
            WHEN ${hasSimilarLocations}
            THEN GREATEST(
              0,
              1 - (
                (${listingDistanceExpr}) / 25
              )
            )
            ELSE 0
          END
        ) AS similarity_score
      FROM base b
      JOIN ${publicListingsSql(usePostgis, null, '$3')} l ON l.id <> b.id
      JOIN users u ON l.user_id = u.id
      LEFT JOIN LATERAL (
        SELECT COUNT(*)
        FROM conversations c
        WHERE c.listing_id = l.id
      ) cc(count) ON true
      WHERE l.status = 'active'
        AND l.user_id <> b.user_id
      ORDER BY similarity_score DESC, distance ASC NULLS LAST, l.created_at DESC
      LIMIT $2
      `,
      [id, limit, req.user?.id ?? null]
    );

    rows.forEach((listing) => {
      sanitizeListing(listing);
      listing.timeAgo = timeAgo(listing.created_at);
      if (listing.distance !== null) {
        listing.distance = roundDistance(listing.distance);
      }
      delete listing.similarity_score;
    });

    res.json({
      success: true,
      count: rows.length,
      data: rows,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /listings
 * Creates a listing and returns it with author metadata and distance computed
 * from the creator's stored location (req.user.location_lat / location_lng).
 */
exports.createListing = async (req, res, next) => {
  let client;
  try {
    const usePostgis = await hasPostgisLocationColumns(pool);
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const {
      type,
      category,
      title,
      description,
      location_lat,
      location_lng,
      image_url, // Keep for backward compatibility
      image_urls,
    } = req.body;

    // Handle image URLs
    let finalImageUrls = [];
    if (image_urls) {
      try {
        finalImageUrls = Array.isArray(image_urls) ? image_urls : JSON.parse(image_urls);
        // Validate that all URLs are proper HTTP/HTTPS URLs
        const urlRegex = /^https?:\/\/.+/;
        finalImageUrls = finalImageUrls.filter((url) => urlRegex.test(url));
      } catch (error) {
        return res.status(400).json({
          success: false,
          message: 'Invalid image_urls format',
        });
      }
    } else if (image_url) {
      // Backward compatibility: if image_url is provided, use it as single image
      finalImageUrls = [image_url];
    }

    // If location is not provided, use the user's (the listing owner) location
    let finalLocationLat = location_lat;
    let finalLocationLng = location_lng;

    if (finalLocationLat == null || finalLocationLng == null) {
      // Fetch user's location
      const userResult = await pool.query(
        'SELECT location_lat, location_lng FROM users WHERE id = $1',
        [req.user.id]
      );

      if (userResult.rows[0]) {
        finalLocationLat = userResult.rows[0].location_lat;
        finalLocationLng = userResult.rows[0].location_lng;
      }
    }

    const listingId = generateId();

    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(
      `
      INSERT INTO listings (
        id, user_id, type, category, title,
        description, location_lat, location_lng, image_urls, availability, trading_for, location_label
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      `,
      [
        listingId,
        req.user.id,
        type,
        category,
        title,
        description,
        finalLocationLat,
        finalLocationLng,
        JSON.stringify(finalImageUrls),
        req.body.availability, req.body.trading_for, req.body.location_label,
      ]
    );

    // Fetch the listing back with author metadata and distance, matching the
    // shape returned by GET /api/listings so the frontend can display it immediately
    const refLat = toFiniteNumberOrNull(req.user?.location_lat);
    const refLng = toFiniteNumberOrNull(req.user?.location_lng);
    const hasLocation = refLat != null && refLng != null;

    const distanceExpr = hasLocation
      ? `CASE WHEN ${listingLocationNotNullSql(usePostgis)} THEN (${listingDistanceKmExpression(usePostgis, '$2', '$3')}) END AS distance`
      : 'NULL::double precision AS distance';

    const fetchParams = hasLocation ? [listingId, refLat, refLng] : [listingId];

    const { rows: listingRows } = await client.query(
      `
      SELECT
        l.*,
        u.name AS author_name,
        u.neighborhood,
        u.rating AS author_rating,
        u.total_ratings AS totalRating,
        (u.email_verified AND u.phone_verified AND u.phone IS NOT NULL) AS isVerified,
        ${distanceExpr}
      FROM ${publicListingsSql(usePostgis)} l
      JOIN users u ON l.user_id = u.id
      WHERE l.id = $1
      `,
      fetchParams
    );

    const listing = listingRows[0];
    sanitizeListing(listing);
    listing.timeAgo = timeAgo(listing.created_at);

    // Round to 1 decimal place — consistent with getAllListings
    if (listing.distance != null) {
      listing.distance = roundDistance(listing.distance);
    }

    await notifyMatches(client, listingId, usePostgis);
    await client.query('COMMIT');
    res.status(201).json({
      success: true,
      message: 'Listing created successfully',
      data: listing,
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    next(error);
  } finally {
    client?.release();
  }
};

// Use the same row lock as acceptance, then check history in a fresh snapshot.
async function changeOwnedListing(req, res, sql, params, deleting = false) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT status FROM listings WHERE id=$1 AND user_id=$2 AND moderation_hidden_at IS NULL FOR UPDATE',
      [req.params.id, req.user.id]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Listing not found or unauthorized' });
    }
    const history = deleting
      ? 'SELECT 1 FROM trades WHERE listing_id=$1 UNION ALL SELECT 1 FROM conversations WHERE listing_id=$1 LIMIT 1'
      : "SELECT 1 FROM trades WHERE listing_id=$1 AND status='accepted' LIMIT 1";
    if (rows[0].status === 'completed' || (await client.query(history, [req.params.id])).rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: deleting
        ? 'Listing history must be preserved. Pause an active listing instead.'
        : 'Reserved and completed listings cannot be changed.' });
    }
    const result = await client.query(sql, params);
    await client.query('COMMIT');
    if (deleting) return res.json({ success: true, message: 'Listing deleted successfully' });
    const listing = result.rows[0];
    delete listing.location_geog;
    delete listing.location_lat;
    delete listing.location_lng;
    res.json({ success: true, data: listing });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * DELETE /listings/:id
 */
exports.deleteListing = async (req, res, next) => {
  try {
    const { id } = req.params;

    await changeOwnedListing(req, res,
      'DELETE FROM listings WHERE id=$1 AND user_id=$2', [id, req.user.id], true);
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /listings/:id
 */
exports.updateListing = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    const fields = [];
    const params = [];
    let idx = 1;

    ['title', 'description', 'status', 'availability', 'trading_for', 'location_label'].forEach((field) => {
      if (req.body[field] !== undefined) {
        fields.push(`${field} = $${idx++}`);
        params.push(req.body[field]);
      }
    });

    if (req.body.image_urls !== undefined || req.body.image_url !== undefined) {
      let imageUrls = [];

      if (req.body.image_urls !== undefined) {
        imageUrls = Array.isArray(req.body.image_urls)
          ? req.body.image_urls
          : JSON.parse(req.body.image_urls);
      } else if (req.body.image_url) {
        imageUrls = [req.body.image_url];
      }

      fields.push(`image_urls = $${idx++}`);
      params.push(JSON.stringify(imageUrls));
    }

    if (!fields.length) {
      return res
        .status(400)
        .json({ success: false, message: 'No fields to update' });
    }

    if (req.body.status === 'active') {
      fields.push("expires_at = NOW() + INTERVAL '30 days'");
    }
    params.push(id, userId);

    await changeOwnedListing(req, res,
      `
      UPDATE listings
      SET ${fields.join(', ')}, updated_at = NOW()
      WHERE id = $${idx++} AND user_id = $${idx}
      RETURNING *
      `,
      params
    );

  } catch (error) {
    next(error);
  }
};
