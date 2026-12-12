BEGIN;

CREATE TABLE IF NOT EXISTS user_privacy_settings (
  user_id VARCHAR(36) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  show_email BOOLEAN DEFAULT FALSE,
  show_phone BOOLEAN DEFAULT FALSE,
  show_location BOOLEAN DEFAULT TRUE,
  public_profile BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE trades
  ADD COLUMN IF NOT EXISTS owner_confirmed_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS requester_confirmed_at TIMESTAMP;

CREATE TABLE IF NOT EXISTS chat_attachments (
  id VARCHAR(36) PRIMARY KEY,
  conversation_id VARCHAR(36) NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id VARCHAR(36) UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  public_id TEXT NOT NULL UNIQUE,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('image', 'raw')),
  format TEXT,
  filename TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_attachments_conversation ON chat_attachments(conversation_id);

COMMIT;
