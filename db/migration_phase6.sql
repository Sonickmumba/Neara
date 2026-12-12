BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS listing_promotions (
  id UUID PRIMARY KEY,
  listing_id VARCHAR(36) NOT NULL,
  owner_id VARCHAR(36) NOT NULL,
  amount_ngwee INTEGER NOT NULL CHECK (amount_ngwee > 0),
  duration_days INTEGER NOT NULL CHECK (duration_days BETWEEN 1 AND 30),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected','cancelled')),
  reviewed_by VARCHAR(36),
  reviewed_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  payment_reference TEXT UNIQUE,
  CHECK (reviewed_by IS DISTINCT FROM owner_id),
  CHECK ((status = 'confirmed') = (payment_reference IS NOT NULL)),
  CHECK ((status = 'confirmed') = (ends_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_promotions_pending ON listing_promotions(listing_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS idx_promotions_active ON listing_promotions(ends_at, listing_id) WHERE status='confirmed';
CREATE INDEX IF NOT EXISTS idx_promotions_listing ON listing_promotions(listing_id, created_at DESC);

COMMIT;
