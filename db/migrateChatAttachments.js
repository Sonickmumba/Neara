require('dotenv').config({ quiet: true });
const { randomUUID } = require('node:crypto');
const pool = require('../config/database');
const cloudinary = require('cloudinary').v2;
const { legacyAsset, attachmentPath } = require('../utils/chatAttachments');

async function moveAsset(asset) {
  const { public_id, resource_type } = asset;
  try {
    await cloudinary.uploader.rename(public_id, public_id, {
      type: 'upload', to_type: 'authenticated', resource_type, invalidate: true, overwrite: false,
    });
  } catch (error) {
    // A previous run may have moved the asset before the database commit.
    if (error.http_code !== 404) throw error;
    await cloudinary.api.resource(public_id, { type: 'authenticated', resource_type });
  }
}

async function migrate() {
  const apply = process.argv.includes('--apply');
  const { rows } = await pool.query(
    `SELECT id, conversation_id, sender_id, attachment_url, attachment_name
     FROM messages WHERE attachment_url IS NOT NULL AND attachment_url NOT LIKE '/api/conversations/%'`
  );
  const unique = new Map();
  for (const row of rows) {
    const asset = legacyAsset(row.attachment_url);
    if (!asset) continue;
    // Never automatically associate a reused legacy asset with multiple conversations.
    unique.set(asset.public_id, unique.has(asset.public_id) ? null : { row, asset });
  }
  const candidates = [...unique.values()].filter(Boolean);
  console.log(`Legacy attachments: ${rows.length}, eligible: ${candidates.length}, manual review: ${rows.length - candidates.length}`);
  if (!apply) return;
  for (const { row, asset } of candidates) {
    await moveAsset(asset);
    await pool.query(
      `WITH linked AS (
         UPDATE messages SET attachment_url = $1 WHERE id = $2 AND attachment_url = $3
         RETURNING id, conversation_id, sender_id
       )
       INSERT INTO chat_attachments
         (id, conversation_id, sender_id, message_id, public_id, resource_type, format, filename)
       SELECT $4, conversation_id, sender_id, id, $5, $6, $7, $8 FROM linked`,
      [attachmentPath(row.conversation_id, row.id), row.id, row.attachment_url, randomUUID(),
        asset.public_id, asset.resource_type, asset.format, row.attachment_name || 'attachment']
    );
  }
}

migrate().catch((error) => {
  console.error('Attachment migration failed:', error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
