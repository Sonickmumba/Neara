BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
  ON messages(conversation_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_second_participant
  ON conversations(participant2_id, participant1_id);
CREATE INDEX IF NOT EXISTS idx_messages_unread_conversation
  ON messages(conversation_id, sender_id) WHERE is_read = FALSE;
CREATE INDEX IF NOT EXISTS idx_notifications_unread_user
  ON notifications(user_id, type, reference_id) WHERE is_read = FALSE;
CREATE INDEX IF NOT EXISTS idx_trades_active_listing
  ON trades(listing_id, requester_id, owner_id) WHERE status IN ('pending', 'accepted');
ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_message_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_id
  ON messages(conversation_id, sender_id, client_message_id)
  WHERE client_message_id IS NOT NULL;

COMMIT;
