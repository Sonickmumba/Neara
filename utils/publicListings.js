const { blockedSql } = require('./communitySafety');
const { locationPoint, withinRadiusKmExpression } = require('./spatial');

// Filter and measure against the same approximate point that the map displays.
// Filtering on the original point would disclose extra precision through bounds.
function publicListingsSql(usePostgis = false, radiusFilter, viewer) {
  const lat = 'round(source.location_lat::numeric, 2)';
  const lng = 'round(source.location_lng::numeric, 2)';
  const geography = usePostgis
    ? `, CASE WHEN visible THEN ${locationPoint(lat, lng)} END AS location_geog`
    : '';
  // Rounding to 0.01 degrees moves a point by less than 1 km. Expand the
  // indexed candidate search so it never excludes a matching public point.
  const candidates = usePostgis && radiusFilter
    ? 'AND ' + withinRadiusKmExpression(
        'source.location_geog', radiusFilter.lat, radiusFilter.lng,
        `(${radiusFilter.radius})::double precision + 1`
      )
    : '';
  return `(
    SELECT source.id, source.user_id, source.type, source.category,
           source.title,
           CASE WHEN visible THEN source.description
                ELSE regexp_replace(source.description, E'\\n\\nLocation: [^\\n]*', '', 'g')
           END AS description,
           source.availability, source.trading_for, source.expires_at,
           CASE WHEN visible THEN source.location_label END AS location_label,
           CASE
             WHEN source.status <> 'active' THEN source.status::text
             WHEN EXISTS (SELECT 1 FROM trades t WHERE t.listing_id = source.id
                          AND t.status = 'accepted') THEN 'reserved'
             WHEN source.expires_at <= NOW() THEN 'expired'
             ELSE 'active'
           END AS status, source.image_urls,
           source.responses_count, source.favorites_count, source.created_at,
           source.updated_at, visible AS show_location,
           CASE WHEN visible THEN ${lat} END AS location_lat,
           CASE WHEN visible THEN ${lng} END AS location_lng
           ${geography}
    FROM listings source
    LEFT JOIN user_privacy_settings privacy ON privacy.user_id = source.user_id
    CROSS JOIN LATERAL (SELECT COALESCE(privacy.show_location, true) AS visible) visibility
    WHERE source.moderation_hidden_at IS NULL
    ${viewer ? 'AND NOT ' + blockedSql(viewer, 'source.user_id') : ''}
    ${candidates}
  )`;
}

function sanitizeListing(listing) {
  delete listing.location_geog;
  delete listing.distance_km;
  if (!listing.show_location) {
    listing.neighborhood = null;
    listing.author_neighborhood = null;
    listing.distance = null;
  }
  delete listing.show_location;
  return listing;
}

module.exports = { publicListingsSql, sanitizeListing };
