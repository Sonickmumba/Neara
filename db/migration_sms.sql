BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE phone_verification_codes ADD COLUMN IF NOT EXISTS
  submission_status TEXT NOT NULL DEFAULT 'accepted'
  CHECK (submission_status IN ('pending','accepted','failed'));
CREATE INDEX IF NOT EXISTS idx_phone_verification_phone_created
  ON phone_verification_codes(phone, created_at DESC);
COMMIT;
