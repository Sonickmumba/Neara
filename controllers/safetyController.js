const pool = require('../config/database');
const { generateId } = require('../utils/helpers');
const { canModerate } = require('../utils/communitySafety');
const { publicListingsSql } = require('../utils/publicListings');

const reasons = ['spam', 'scam', 'harassment', 'unsafe', 'other'];
const validId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id);
const unavailable = res => res.status(404).json({ message: 'Item unavailable.' });

exports.getSafety = async (req, res) => {
  const user = req.user.id;
  const blocks = await pool.query(`
    SELECT u.id, u.name FROM user_blocks b JOIN users u ON u.id = b.blocked_id
    WHERE b.blocker_id = $1 ORDER BY b.created_at DESC`, [user]);
  const reports = await pool.query(`
    SELECT id, target_type, reason, created_at, status FROM safety_reports
    WHERE reporter_id = $1 ORDER BY created_at DESC LIMIT 25`, [user]);
  res.json({ data: { blocks: blocks.rows, reports: reports.rows, moderator: canModerate(req.user) } });
};

// Snapshot only the reported content, never a whole conversation or attachment URL.
const targets = {
  message: `SELECT m.sender_id AS subject,
      concat_ws(' ', m.content, m.attachment_name) AS evidence
    FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.id = $1 AND $2 IN (c.participant1_id, c.participant2_id)`,
  listing: `SELECT l.user_id AS subject,
      concat_ws(E'\\n', l.title, l.description, l.availability, l.trading_for) AS evidence
    FROM ${publicListingsSql()} l WHERE l.id = $1 AND l.user_id <> $2`,
  user: `SELECT u.id AS subject, concat_ws(E'\\n', u.name,
      CASE WHEN COALESCE(p.public_profile, true) THEN u.bio END) AS evidence
    FROM users u LEFT JOIN user_privacy_settings p ON p.user_id = u.id
    WHERE u.id = $1 AND u.id <> $2`,
};

exports.report = async (req, res) => {
  const { type, id, reason, details = '' } = req.body || {};
  if (typeof type !== 'string' || !Object.hasOwn(targets, type) || !validId(id) ||
      !reasons.includes(reason) || typeof details !== 'string' || details.length > 1000 ||
      (reason === 'other' && !details.trim())) {
    return res.status(400).json({ message: 'Choose a reason and provide details for Other.' });
  }
  const user = req.user.id;
  const { rows } = await pool.query(targets[type], [id, user]);
  if (!rows.length || rows[0].subject === user) return unavailable(res);
  const result = await pool.query(`
    INSERT INTO safety_reports (id, reporter_id, subject_id, target_type, target_id, reason, details, evidence)
    SELECT $1, $2::varchar, $3, $4, $5, $6, $7, $8
    WHERE (SELECT count(*) FROM safety_reports
      WHERE reporter_id=$2 AND created_at > NOW() - INTERVAL '1 hour') < 20
    ON CONFLICT DO NOTHING RETURNING id`,
    [generateId(), user, rows[0].subject, type, id, reason, details.trim(), rows[0].evidence]);
  if (!result.rowCount) return res.status(409).json({ message: 'Report already pending or hourly report limit reached.' });
  res.status(201).json({ success: true, data: result.rows[0] });
};

exports.block = async (req, res) => {
  const user = req.user.id;
  const other = req.params.id;
  if (!validId(other) || other === user) return res.status(400).json({ message: 'Invalid account.' });
  const result = await pool.query(`
    INSERT INTO user_blocks (blocker_id, blocked_id)
    SELECT $1, id FROM users WHERE id = $2
    ON CONFLICT (blocker_id, blocked_id) DO UPDATE SET blocked_id = EXCLUDED.blocked_id
    RETURNING blocked_id`, [user, other]);
  if (!result.rowCount) return unavailable(res);
  const { rows } = await pool.query(`
    SELECT id FROM conversations WHERE (participant1_id=$1 AND participant2_id=$2)
      OR (participant1_id=$2 AND participant2_id=$1)`, [user, other]);
  for (const { id } of rows) req.app.get('io')?.closeBlockedRoom?.(id);
  res.json({ success: true });
};

exports.unblock = async (req, res) => {
  await pool.query('DELETE FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2',
    [req.user.id, req.params.id]);
  res.json({ success: true });
};

exports.queue = async (req, res) => {
  const status = req.query.status || 'pending';
  const page = Number(req.query.page || 1);
  if (!['pending','hidden'].includes(status) || !Number.isSafeInteger(page) || page < 1 || page > 100000) {
    return res.status(400).json({ message: 'Invalid queue filter.' });
  }
  const { rows } = await pool.query(`
    SELECT r.id, r.target_type, r.target_id, r.subject_id, r.reason, r.details, r.evidence,
      r.created_at, r.status, r.review_note, u.name AS subject_name
    FROM safety_reports r LEFT JOIN users u ON u.id=r.subject_id
    WHERE r.status=$1 AND r.reporter_id IS DISTINCT FROM $2 AND r.subject_id IS DISTINCT FROM $2
    ORDER BY r.created_at, r.id LIMIT 21 OFFSET $3`, [status, req.user.id, (page - 1) * 20]);
  res.json({ data: rows.slice(0,20), hasMore: rows.length > 20 });
};

exports.review = async (req, res) => {
  const { decision, note = '' } = req.body || {};
  if (!['resolved','dismissed','hidden','restore'].includes(decision) ||
      typeof note !== 'string' || !note.trim() || note.length > 500) {
    return res.status(400).json({ message: 'A decision and a review note are required.' });
  }
  const restore = decision === 'restore';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(`
      UPDATE safety_reports SET status=$1, review_note=$2, reviewed_by=$3, reviewed_at=NOW()
      WHERE id=$4 AND status=$5 AND reporter_id IS DISTINCT FROM $3 AND subject_id IS DISTINCT FROM $3
      RETURNING target_type, target_id`,
      [restore ? 'resolved' : decision, note.trim(), req.user.id, req.params.id, restore ? 'hidden' : 'pending']);
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'This report is not available for review.' });
    }
    if (restore || decision === 'hidden') {
      const result = rows[0].target_type === 'listing' && await client.query(
        restore
          ? 'UPDATE listings SET moderation_hidden_at=NULL WHERE id=$1 AND moderation_hidden_at IS NOT NULL'
          : 'UPDATE listings SET moderation_hidden_at=NOW() WHERE id=$1 AND moderation_hidden_at IS NULL',
        [rows[0].target_id]);
      if (!result?.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ message: 'Listing unavailable for that action.' });
      }
    }
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};
