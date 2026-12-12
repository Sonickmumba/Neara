const { blockedSql, isBlocked } = require('../utils/communitySafety');
const pool = require('../config/database');
const { publicListingsSql } = require('../utils/publicListings');
const { generateId, timeAgo } = require('../utils/helpers');
const { CHAT_ATTACHMENT_FOLDER, uploadToCloudinary } = require('../utils/imageService');
const { attachmentPath, legacyAsset, signedAssetUrl } = require('../utils/chatAttachments');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const { sendPushToUser } = require('../utils/pushService');

const MAX_MESSAGE_CHARS = 5000;

async function markConversationReadForUser(db, conversationId, userId) {
  const messagesResult = await db.query(
    `
    UPDATE messages
    SET is_read = true
    WHERE conversation_id = $1
      AND sender_id <> $2
      AND is_read = false
    RETURNING id
    `,
    [conversationId, userId]
  );

  const notificationsResult = await db.query(
    `
    UPDATE notifications
    SET is_read = true
    WHERE user_id = $2
      AND type = 'message'
      AND reference_id = $1
      AND is_read = false
    `,
    [conversationId, userId]
  );

  return {
    ids: messagesResult.rows.map(row => row.id),
    messagesRead: messagesResult.rowCount,
    notificationsRead: notificationsResult.rowCount,
  };
}

exports.ensureConversationParticipant = async (req, res, next) => {
  try {
    const { conversationId } = req.params;
    const userId = req.user.id;

    const { rows } = await pool.query(
      `
      SELECT id
      FROM conversations
      WHERE id = $1
        AND (participant1_id = $2 OR participant2_id = $2)
        AND NOT ${blockedSql('participant1_id','participant2_id')}
      LIMIT 1
      `,
      [conversationId, userId]
    );

    if (!rows.length) {
      return res.status(403).json({
        success: false,
        message: 'Access denied',
      });
    }

    return next();
  } catch (error) {
    return next(error);
  }
};

// Get user's conversations
exports.getUserConversations = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const before = req.query.before;
    const beforeId = req.query.beforeId;
    const search = (req.query.search || '').trim();
    const allowedFilters = new Set(['all', 'unread', 'active-trades']);
    const filter = allowedFilters.has(req.query.filter)
      ? req.query.filter
      : 'all';

    const params = [userId];
    let whereClause = `
      WHERE (c.participant1_id = $1 OR c.participant2_id = $1)
    `;

    if (search) {
      params.push(`%${search}%`);
      const searchParam = `$${params.length}`;

      whereClause += `
        AND (
          l.title ILIKE ${searchParam}
          OR CASE
            WHEN c.participant1_id = $1 THEN u2.name
            ELSE u1.name
          END ILIKE ${searchParam}
          OR EXISTS (
            SELECT 1
            FROM messages sm
            WHERE sm.conversation_id = c.id
              AND sm.content ILIKE ${searchParam}
          )
        )
      `;
    }

    if (filter === 'unread') {
      whereClause += `
        AND EXISTS (
          SELECT 1
          FROM messages um
          WHERE um.conversation_id = c.id
            AND um.sender_id <> $1
            AND um.is_read = FALSE
        )
      `;
    }

    if (filter === 'active-trades') {
      whereClause += `
        AND EXISTS (
          SELECT 1
          FROM trades t
          WHERE t.listing_id = c.listing_id
            AND t.status IN ('pending', 'accepted')
            AND (t.requester_id = $1 OR t.owner_id = $1)
        )
      `;
    }

    if (before && beforeId) {
      params.push(before, beforeId);
      const beforeParam = `$${params.length - 1}`;
      const beforeIdParam = `$${params.length}`;

      whereClause += `
        AND (
          COALESCE(c.last_message_at, c.created_at), c.id
        ) < (${beforeParam}::timestamp, ${beforeIdParam})
      `;
    }

    params.push(limit + 1);
    const limitParam = `$${params.length}`;

    const result = await pool.query(
      `
      SELECT 
        c.*, COALESCE(c.last_message_at,c.created_at)::text AS cursor_time,
        l.title AS listing_title,

        CASE 
          WHEN c.participant1_id = $1 THEN u2.name
          ELSE u1.name
        END AS partner_name,

        CASE
          WHEN c.participant1_id = $1 THEN u2.rating
          ELSE u1.rating
        END AS partner_rating,

        CASE
          WHEN c.participant1_id = $1 THEN (u2.email_verified AND u2.phone_verified AND u2.phone IS NOT NULL)
          ELSE (u1.email_verified AND u1.phone_verified AND u1.phone IS NOT NULL)
        END AS partner_is_verified,

        CASE
          WHEN c.participant1_id = $1 THEN u2.total_ratings
          ELSE u1.total_ratings
        END AS partner_total_ratings,

        CASE
          WHEN c.participant1_id = $1 THEN c.participant2_id
          ELSE c.participant1_id
        END AS partner_id,

        CASE
          WHEN c.participant1_id = $1 THEN u2.profile_image_url
          ELSE u1.profile_image_url
        END AS partner_profile_image_url,

        (
          SELECT COALESCE(m.content, m.attachment_name, m.attachment_type)
          FROM messages m
          WHERE m.conversation_id = c.id
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 1
        ) AS last_message,

        (
          SELECT COUNT(*)
          FROM messages m
          WHERE m.conversation_id = c.id
            AND m.sender_id <> $1
            AND m.is_read = FALSE
        ) AS unread_count

        ,EXISTS (
          SELECT 1
          FROM trades t
          WHERE t.listing_id = c.listing_id
            AND t.status IN ('pending', 'accepted')
            AND (t.requester_id = $1 OR t.owner_id = $1)
        ) AS has_active_trade

      FROM conversations c
      JOIN listings l ON c.listing_id = l.id
      JOIN users u1 ON c.participant1_id = u1.id
      JOIN users u2 ON c.participant2_id = u2.id
      ${whereClause}
      ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id DESC
      LIMIT ${limitParam}
      `,
      params
    );

    const countsResult = req.query.includeCounts === 'false' ? null : await pool.query(
      `
      SELECT
        COUNT(*)::int AS all_count,
        COUNT(*) FILTER (
          WHERE EXISTS (
            SELECT 1
            FROM messages um
            WHERE um.conversation_id = c.id
              AND um.sender_id <> $1
              AND um.is_read = FALSE
          )
        )::int AS unread_count,
        COUNT(*) FILTER (
          WHERE EXISTS (
            SELECT 1
            FROM trades t
            WHERE t.listing_id = c.listing_id
              AND t.status IN ('pending', 'accepted')
              AND (t.requester_id = $1 OR t.owner_id = $1)
          )
        )::int AS active_trades_count
      FROM conversations c
      WHERE c.participant1_id = $1
         OR c.participant2_id = $1
      `,
      [userId]
    );

    const counts = countsResult?.rows[0] || {
      all_count: 0,
      unread_count: 0,
      active_trades_count: 0,
    };

    const hasMore = result.rows.length > limit;
    const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
    const conversations = rows;
    const nextCursor = hasMore
      ? { before: rows.at(-1).cursor_time, beforeId: rows.at(-1).id }
      : null;
    for (const conv of conversations) {
      delete conv.cursor_time;
      conv.timeAgo = timeAgo(conv.last_message_at || conv.created_at);
      conv.unread_count = Number(conv.unread_count || 0);
    }

    res.json({
      success: true,
      count: conversations.length,
      hasMore,
      nextCursor,
      counts: countsResult && {
        all: Number(counts.all_count || 0),
        unread: Number(counts.unread_count || 0),
        activeTrades: Number(counts.active_trades_count || 0),
      },
      data: conversations,
    });
  } catch (error) {
    next(error);
  }
};

// get or create conversation
exports.getOrCreateConversation = async (req, res, next) => {
  try {
    const listingId = req.body.listingId || req.body.listing_id;
    const participantId = req.body.participantId || req.body.participant_id;
    const userId = req.user.id;

    if (!listingId || !participantId) {
      return res.status(400).json({
        success: false,
        message: 'listingId and participantId are required',
      });
    }

    if (userId === participantId) {
      return res.status(400).json({
        success: false,
        message: 'Cannot conversate with yourself!',
      });
    }
    if (await isBlocked(pool, userId, participantId)) {
      return res.status(403).json({ message: 'Messaging unavailable.' });
    }
    // check if conversation already exist
    const conversationResult = await pool.query(
      `SELECT * FROM conversations WHERE listing_id = $1 AND ((participant1_id = $2 AND participant2_id = $3) OR (participant1_id = $4 AND participant2_id = $5))`,
      [listingId, userId, participantId, participantId, userId]
    );
    const conversation = conversationResult.rows;

    if (conversation.length > 0) {
      return res.json({ success: true, data: conversation[0] });
    }

    const conversationId = generateId();
    const inserted = await pool.query(
      `INSERT INTO conversations (id, listing_id, participant1_id, participant2_id)
       SELECT $1, l.id, $3, l.user_id FROM ${publicListingsSql()} l
       WHERE l.id = $2 AND l.user_id = $4 AND l.status = 'active'
       RETURNING *`,
      [conversationId, listingId, userId, participantId]
    );
    if (!inserted.rowCount) {
      return res.status(409).json({ success: false, message: 'This listing is unavailable.' });
    }

    // Increment responses_count for the listing
    await pool.query(
      `UPDATE listings SET responses_count = responses_count + 1 WHERE id = $1`,
      [listingId]
    );

    res.status(201).json({
      success: true,
      message: 'Conversation created successfully',
      data: inserted.rows[0],
    });
  } catch (error) {
    next(error);
  }
};

// Get messages in conversation
exports.getMessages = async (req, res, next) => {
  try {
    const { conversationId } = req.params;
    const userId = req.user.id;
    const { before, beforeId } = req.query;
    const limit = Math.min(Math.max(Math.floor(Number(req.query.limit) || 40), 1), 100);
    if ((before !== undefined && (typeof before !== 'string' || !Number.isFinite(Date.parse(before)))) ||
        (beforeId !== undefined && (!before || typeof beforeId !== 'string' || !beforeId || beforeId.length > 36))) {
      return res.status(400).json({ message: 'Invalid message cursor.' });
    }

    // check if user is part of the conversation
    const conversationResult = await pool.query(
      `SELECT * FROM conversations WHERE id = $1 AND (participant1_id = $2 OR participant2_id = $3)`,
      [conversationId, userId, userId]
    );
    const conversation = conversationResult.rows;

    if (conversation.length === 0) {
      return res.status(403).json({
        success: false,
        message: 'Access to messages denied ',
      });
    }

    const params = [conversationId, limit + 1];
    let boundary = '';
    if (before) {
      params.push(before);
      boundary = 'AND m.created_at < $3::timestamp';
      if (beforeId) {
        params.push(beforeId);
        boundary = 'AND (m.created_at,m.id) < ($3::timestamp,$4)';
      }
    }
    const messagesResult = await pool.query(
      `SELECT m.*, m.created_at::text AS cursor_time, u.name AS sender_name
       FROM messages m JOIN users u ON m.sender_id = u.id
       WHERE m.conversation_id = $1 ${boundary}
       ORDER BY m.created_at DESC, m.id DESC LIMIT $2`, params
    );

    const hasMore = messagesResult.rows.length > limit;
    const slice = hasMore
      ? messagesResult.rows.slice(0, limit)
      : messagesResult.rows;
    const messages = [...slice].reverse();
    const cursor = hasMore ? { before: messages[0].cursor_time, beforeId: messages[0].id } : null;
    for (const message of messages) {
      delete message.cursor_time;
      if (message.attachment_url) {
        message.attachment_url = attachmentPath(conversationId, message.id);
      }
    }

    // Older clients rely on the GET side effect. New clients acknowledge visible chats explicitly.
    if (!before && req.query.markRead !== 'false') {
      await markConversationReadForUser(pool, conversationId, userId);
    }

    res.json({
      success: true,
      count: messages.length,
      hasMore,
      nextCursor: messages.length ? messages[0].created_at : null,
      cursor,
      data: messages,
    });
  } catch (error) {
    next(error);
  }
};

exports.markConversationAsRead = async (req, res, next) => {
  const client = await pool.connect();

  try {
    const { conversationId } = req.params;
    const userId = req.user.id;

    await client.query('BEGIN');

    const { rows } = await client.query(
      `
      SELECT id
      FROM conversations
      WHERE id = $1
        AND (participant1_id = $2 OR participant2_id = $2)
      FOR UPDATE
      `,
      [conversationId, userId]
    );

    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        success: false,
        message: 'Access to conversation denied',
      });
    }

    const { ids, ...counts } = await markConversationReadForUser(
      client,
      conversationId,
      userId
    );

    await client.query('COMMIT');

    const io = req.app.get('io');
    if (io && ids.length) {
      for (let i = 0; i < ids.length; i += 100) {
        io.to(conversationId).emit('messages_read', {
          conversationId, readerId: userId, ids: ids.slice(i, i + 100),
        });
      }
    }
    res.json({
      success: true,
      message: 'Conversation marked as read',
      data: counts,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    next(error);
  } finally {
    client.release();
  }
};

// send message
exports.sendMessage = async (req, res, next) => {
  let client;
  let transactionStarted = false;

  try {
    const { conversationId } = req.params;
    const content = req.body.content || req.body.message;
    const { attachment_id: attachmentId, client_message_id: clientId } = req.body;
    const userId = req.user.id;
    const io = req.app.get('io');

    const trimmedContent = content ? String(content).trim() : null;
    if (req.body.attachment_url || req.body.attachment_type || req.body.attachment_name) {
      return res.status(400).json({ success: false, message: 'Please upload the attachment again.' });
    }

    if (trimmedContent && trimmedContent.length > MAX_MESSAGE_CHARS) {
      return res.status(400).json({
        success: false,
        message: 'Message too long',
      });
    }

    if (!trimmedContent && !attachmentId) {
      return res.status(400).json({
        success: false,
        message: 'Message must have content or an attachment',
      });
    }

    client = await pool.connect();
    await client.query('BEGIN');
    transactionStarted = true;

    // check if user is part of the conversation
    const conversationResult = await client.query(
      `SELECT * FROM conversations WHERE id = $1 AND (participant1_id = $2 OR participant2_id = $3)
       AND NOT ${blockedSql('participant1_id','participant2_id')} FOR UPDATE`,
      [conversationId, userId, userId]
    );
    if (conversationResult.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(403).json({
        success: false,
        message: 'Cannot send message',
      });
    }

    // The conversation lock serializes concurrent retries before a one-use upload is consumed.
    if (clientId) {
      const { rows } = await client.query(
        `SELECT m.*, u.name AS sender_name, a.id AS upload_id
         FROM messages m JOIN users u ON u.id=m.sender_id
         LEFT JOIN chat_attachments a ON a.message_id=m.id
         WHERE m.conversation_id=$1 AND m.sender_id=$2 AND m.client_message_id=$3`,
        [conversationId, userId, clientId]
      );
      const saved = rows[0];
      if (saved) {
        await client.query('COMMIT');
        transactionStarted = false;
        if (saved.content !== (trimmedContent || null) || saved.upload_id !== (attachmentId || null)) {
          return res.status(409).json({ message: 'This message ID was already used.' });
        }
        delete saved.upload_id;
        return res.json({ success: true, data: saved });
      }
    }

    const messageId = generateId();
    let attachment;
    if (attachmentId) {
      const { rows } = await client.query(
        `SELECT filename, resource_type FROM chat_attachments
         WHERE id = $1 AND conversation_id = $2 AND sender_id = $3
           AND message_id IS NULL AND created_at > NOW() - INTERVAL '24 hours'
         FOR UPDATE`,
        [attachmentId, conversationId, userId]
      );
      if (!rows.length) {
        await client.query('ROLLBACK');
        transactionStarted = false;
        return res.status(400).json({ success: false, message: 'Attachment unavailable. Upload it again.' });
      }
      attachment = {
        url: attachmentPath(conversationId, messageId),
        type: rows[0].resource_type === 'image' ? 'image' : 'document',
        name: rows[0].filename,
      };
    }
    await client.query(
      `INSERT INTO messages (id, conversation_id, sender_id, content, attachment_url, attachment_type, attachment_name, client_message_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        messageId,
        conversationId,
        userId,
        trimmedContent || null,
        attachment?.url || null,
        attachment?.type || null,
        attachment?.name || null,
        clientId || null,
      ]
    );

    if (attachmentId) {
      await client.query('UPDATE chat_attachments SET message_id = $1 WHERE id = $2', [messageId, attachmentId]);
    }

    // Update conversation's last_message_at
    await client.query(
      `UPDATE conversations SET last_message_at = NOW() WHERE id = $1`,
      [conversationId]
    );

    // Create notification for other participant
    const conversation = conversationResult.rows[0];
    const recipientId =
      conversation.participant1_id === userId
        ? conversation.participant2_id
        : conversation.participant1_id;

    // Get sender's name for notification
    const senderResult = await client.query(
      'SELECT name FROM users WHERE id = $1',
      [userId]
    );
    const senderName = senderResult.rows[0]?.name || 'Unknown User';

    const notificationDescription = trimmedContent
      ? trimmedContent.substring(0, 100)
      : attachment?.type === 'image'
        ? '📷 Image'
        : '📎 Attachment';

    const notificationId = generateId();
    await client.query(
      `INSERT INTO notifications (id, user_id, type, title, description, reference_id)
            VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        notificationId,
        recipientId,
        'message',
        `New message from ${senderName}`,
        notificationDescription,
        conversationId,
      ]
    );

    const newMessageResult = await client.query(
      `SELECT m.*, u.name as sender_name
            FROM messages m
            JOIN users u ON m.sender_id = u.id
            WHERE m.id = $1`,
      [messageId]
    );

    const newMessage = newMessageResult.rows[0];

    await client.query('COMMIT');
    transactionStarted = false;
    client.release();
    client = null;

    // Broadcast via Socket.IO to the room
    if (io) {
      io.to(conversationId).emit('new_message', newMessage);
    }

    // Send Web Push notification if the recipient is not actively viewing this conversation
    const recipientIsPresent = await io?.isConversationVisible?.(conversationId, recipientId);

    if (!recipientIsPresent) {
      const pushBody = trimmedContent
        ? trimmedContent.substring(0, 120)
        : attachment?.type === 'image'
          ? '📷 Sent an image'
          : '📎 Sent an attachment';

      // Fire-and-forget — does not block the HTTP response
      sendPushToUser(recipientId, {
        type: 'message',
        title: `New message from ${senderName}`,
        body: pushBody,
        url: `/homeFeed/chat-conversation/${conversationId}`,
        conversationId,
      });
    }

    res.status(201).json({
      success: true,
      message: 'Message sent successfully',
      data: newMessage,
    });
  } catch (error) {
    if (transactionStarted && client) {
      await client.query('ROLLBACK');
    }
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }
    next(error);
  } finally {
    if (client) {
      client.release();
    }
  }
};

// Only the uploader can attach this record, once, in this conversation.
exports.sendAttachment = async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'No file uploaded' });
  }
  const { buffer, mimetype, originalname } = req.file;
  const image = mimetype.startsWith('image/');
  if (!buffer.length || buffer.length > (image ? 10 : 5) * 1024 * 1024) {
    return res.status(413).json({ success: false, message: 'File is empty or too large' });
  }
  const id = generateId();
  const resource = image ? 'image' : 'raw';
  const options = {
    type: 'authenticated',
    resource_type: resource,
    public_id: image ? id : id + path.extname(originalname).toLowerCase(),
    overwrite: false,
  };
  if (image) {
    options.allowed_formats = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
    options.transformation = [{ width: 1920, height: 1920, crop: 'limit', quality: 'auto' }];
  }
  const result = await uploadToCloudinary(buffer, CHAT_ATTACHMENT_FOLDER, options);
  await pool.query(
    `INSERT INTO chat_attachments (id, conversation_id, sender_id, public_id, resource_type, format, filename)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, req.params.conversationId, req.user.id, result.public_id, resource,
      image ? result.format : null, originalname]
  );
  res.json({
    success: true,
    data: { attachment_id: id, attachment_type: image ? 'image' : 'document', attachment_name: originalname },
  });
};

// Keep the signed delivery URL on the server. Every download checks current membership.
exports.downloadAttachment = async (req, res, next) => {
  const { rows } = await pool.query(
    `SELECT m.attachment_url, m.attachment_name, a.public_id, a.resource_type, a.format
     FROM messages m JOIN conversations c ON c.id = m.conversation_id
     LEFT JOIN chat_attachments a ON a.message_id = m.id AND a.conversation_id = c.id
     WHERE c.id = $1 AND m.id = $2 AND (c.participant1_id = $3 OR c.participant2_id = $3)`,
    [req.params.conversationId, req.params.messageId, req.user.id]
  );
  const asset = rows[0];
  const legacy = legacyAsset(asset?.attachment_url);
  if (!asset?.public_id && !legacy) return res.sendStatus(404);
  const url = asset.public_id ? signedAssetUrl(asset) : asset.attachment_url;
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const upstream = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60000)]),
    });
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel();
      return res.sendStatus(502);
    }
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    const mime = upstream.headers.get('content-type')?.split(';')[0];
    if ((asset.resource_type || legacy?.resource_type) === 'image' &&
        /^image\/(jpeg|png|webp|gif|avif)$/.test(mime)) {
      res.type(mime);
    } else {
      res.attachment(asset.attachment_name || 'document').type('application/octet-stream');
    }
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch {
    if (res.destroyed) return;
    if (res.headersSent) return next(new Error('Attachment stream interrupted'));
    res.sendStatus(502);
  }
};

exports.getConversationById = async (req, res, next) => {
  const { conversationId } = req.params;
  const userId = req.user.id;

  try {
    const { rows } = await pool.query(
      `
      SELECT
        c.id,
        ${blockedSql('c.participant1_id','c.participant2_id')} AS contact_blocked,
        l.id AS listing_id,
        l.user_id AS listing_owner_id,
        l.title AS listing_title,

        CASE
          WHEN c.participant1_id = $1 THEN u2.id
          ELSE u1.id
        END AS partner_id,

        CASE
          WHEN c.participant1_id = $1 THEN u2.name
          ELSE u1.name
        END AS partner_name,

        CASE
          WHEN c.participant1_id = $1 THEN u2.profile_image_url
          ELSE u1.profile_image_url
        END AS partner_image_url

      FROM conversations c
      JOIN listings l ON l.id = c.listing_id
      JOIN users u1 ON u1.id = c.participant1_id
      JOIN users u2 ON u2.id = c.participant2_id
      WHERE c.id = $2
        AND ($1 = c.participant1_id OR $1 = c.participant2_id)
      `,
      [userId, conversationId]
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        message: 'Conversation not found or access denied',
      });
    }

    res.json({
      success: true,
      data: {
        id: rows[0].id,
        contactBlocked: rows[0].contact_blocked,
        partner: {
          id: rows[0].partner_id,
          name: rows[0].partner_name,
          profile_image_url: rows[0].partner_image_url || null,
        },
        listing: {
          id: rows[0].listing_id,
          ownerId: rows[0].listing_owner_id,
          title: rows[0].listing_title,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.deleteConversation = async (req, res, next) => {
  const { conversationId } = req.params;
  const userId = req.user.id;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const membership = await client.query(
      `
      SELECT id
      FROM conversations
      WHERE id = $1
        AND ($2 = participant1_id OR $2 = participant2_id)
      FOR UPDATE
      `,
      [conversationId, userId]
    );

    if (!membership.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        message: 'Conversation not found or access denied',
      });
    }

    await client.query(`DELETE FROM messages WHERE conversation_id = $1`, [
      conversationId,
    ]);

    const deleteConversationResult = await client.query(
      `DELETE FROM conversations WHERE id = $1`,
      [conversationId]
    );

    if (deleteConversationResult.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        message: 'Conversation not found',
      });
    }

    await client.query('COMMIT');

    res.json({
      success: true,
      message: 'Conversation deleted successfully',
    });
  } catch (error) {
    await client.query('ROLLBACK');
    next(error);
  } finally {
    client.release();
  }
};
