BEGIN;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS availability VARCHAR(200),
  ADD COLUMN IF NOT EXISTS trading_for VARCHAR(300),
  ADD COLUMN IF NOT EXISTS location_label VARCHAR(150),
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '30 days');

ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS new_listings BOOLEAN DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS saved_searches (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  search VARCHAR(150) NOT NULL DEFAULT '',
  type VARCHAR(10) NOT NULL DEFAULT '',
  category VARCHAR(10) NOT NULL DEFAULT '',
  radius INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, search, type, category, radius)
);

CREATE INDEX IF NOT EXISTS idx_listings_feed ON listings(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_reserved_listings ON trades(listing_id) WHERE status = 'accepted';
CREATE INDEX IF NOT EXISTS idx_notifications_feed ON notifications(user_id, created_at DESC, id DESC);

COMMIT;
