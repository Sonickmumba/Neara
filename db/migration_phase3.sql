BEGIN;

CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_blocks_reverse ON user_blocks(blocked_id, blocker_id);

CREATE TABLE IF NOT EXISTS safety_reports (
  id VARCHAR(36) PRIMARY KEY,
  reporter_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  subject_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('user','listing','message')),
  target_id VARCHAR(36) NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('spam','scam','harassment','unsafe','other')),
  details VARCHAR(1000) NOT NULL DEFAULT '',
  evidence TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','resolved','dismissed','hidden')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note VARCHAR(500),
  CHECK (reporter_id <> subject_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_open ON safety_reports(reporter_id, target_type, target_id)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_reports_queue ON safety_reports(status, created_at, id);
CREATE INDEX IF NOT EXISTS idx_reports_reporter ON safety_reports(reporter_id, created_at DESC);

ALTER TABLE listings ADD COLUMN IF NOT EXISTS moderation_hidden_at TIMESTAMPTZ;

COMMIT;
