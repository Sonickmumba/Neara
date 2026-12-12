const { isBlocked } = require('../utils/communitySafety');
const pool = require('../config/database');
const { generateId } = require('../utils/helpers');

// - Create trade proposal
exports.createTrade = async (req, res, next) => {
  const requesterId = req.user.id;
  const { listingId, requesterOffer, tradeDate, tradeTime, location, notes } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize proposals and acceptance on the listing, including concurrent requests.
    const { rows } = await client.query(
      "SELECT user_id FROM listings WHERE id = $1 AND status = 'active' AND expires_at > NOW() AND moderation_hidden_at IS NULL FOR UPDATE",
      [listingId]
    );
    const ownerId = rows[0]?.user_id;
    if (!ownerId || await isBlocked(client, requesterId, ownerId)) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Listing unavailable' });
    }
    if (requesterId === ownerId || (req.body.ownerId && req.body.ownerId !== ownerId)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Invalid trade partner' });
    }

    const existing = await client.query(
      `SELECT 1 FROM trades WHERE listing_id = $1 AND owner_id = $2
       AND (status = 'accepted' OR (requester_id = $3 AND status = 'pending')) LIMIT 1`,
      [listingId, ownerId, requesterId]
    );
    if (existing.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'A trade is already in progress' });
    }

    const tradeId = generateId();
    const result = await client.query(
      `INSERT INTO trades (id, listing_id, requester_id, owner_id, requester_offer,
        trade_date, trade_time, location, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [tradeId, listingId, requesterId, ownerId, requesterOffer, tradeDate, tradeTime, location, notes]
    );
    await client.query(
      `INSERT INTO notifications (id, user_id, type, title, description, reference_id)
       VALUES ($1, $2, 'trade', 'Trade proposal received', 'Someone wants to trade with you', $3)`,
      [generateId(), ownerId, tradeId]
    );
    await client.query('COMMIT');
    res.status(201).json({
      success: true,
      message: 'Trade created successfully',
      trade: result.rows[0],
    });
  } catch (error) {
    await client.query('ROLLBACK');
    next(error);
  } finally {
    client.release();
  }
};

exports.getTradeById = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const id = req.params.id;
    const tradeResult = await pool.query(
      `SELECT t.*, l.title AS listing_title, l.type AS listing_type, u1.name AS requester_name, u1.rating as requester_rating, u2.name AS owner_name, u2.rating as owner_rating FROM trades t JOIN listings l ON t.listing_id = l.id AND l.user_id = t.owner_id JOIN users u1 ON t.requester_id = u1.id JOIN users u2 ON t.owner_id = u2.id WHERE t.id = $1 AND (t.requester_id = $2 OR t.owner_id = $2)`,
      [id, userId]
    );

    if (tradeResult.rows.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: 'Trade not found' });
    }

    res.status(200).json({
      success: true,
      trade: tradeResult.rows[0],
    });
  } catch (error) {
    next(error);
  }
};

// Get user's trades
exports.getUserTrades = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const { status } = req.query;

    let query = `
      SELECT t.*, 
             l.title as listing_title,
             CASE 
               WHEN t.requester_id = $1 THEN u2.name
               ELSE u1.name
             END as partner_name,
             CASE 
               WHEN t.requester_id = $1 THEN t.owner_id
               ELSE t.requester_id
             END as partner_id
      FROM trades t
      JOIN listings l ON t.listing_id = l.id AND l.user_id = t.owner_id
      JOIN users u1 ON t.requester_id = u1.id
      JOIN users u2 ON t.owner_id = u2.id
      WHERE (t.requester_id = $1 OR t.owner_id = $1)
    `;
    const params = [userId];

    if (status) {
      query += ' AND t.status = $2';
      params.push(status);
    }

    query += ' ORDER BY t.created_at DESC';

    const trades = await pool.query(query, params);

    res.json({
      success: true,
      count: trades.rows.length,
      data: trades.rows,
    });
  } catch (error) {
    next(error);
  }
};

exports.updateTradeStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const userId = req.user.id;

    // Validate status
    const allowedStatuses = ['pending', 'accepted', 'cancelled', 'completed'];
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status value',
      });
    }

    // Get trade with transaction for consistency
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const tradeResult = await client.query(
        `SELECT t.*, l.moderation_hidden_at, l.expires_at <= NOW() AS expired, l.status AS listing_status FROM trades t
         JOIN listings l ON l.id = t.listing_id AND l.user_id = t.owner_id
         WHERE t.id = $1 AND (t.requester_id = $2 OR t.owner_id = $2)
         FOR UPDATE OF l, t`,
        [id, userId]
      );

      if (tradeResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({
          success: false,
          message: 'Trade not found or access denied',
        });
      }

      const trade = tradeResult.rows[0];

      const isOwner = trade.owner_id === userId;
      if (status === 'accepted' && !isOwner) {
        await client.query('ROLLBACK');
        return res.status(403).json({ success: false, message: 'Only the listing owner can accept' });
      }

      // Validate status transition
      if (!isValidStatusTransition(trade.status, status)) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: `Cannot change status from ${trade.status} to ${status}`,
        });
      }

      if ((status === 'accepted' && (trade.expired || trade.moderation_hidden_at ||
          await isBlocked(client, trade.requester_id, trade.owner_id))) ||
          (status !== 'cancelled' && trade.listing_status !== 'active')) {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, message: 'Listing unavailable' });
      }
      if (status === 'accepted') {
        const other = await client.query(
          "SELECT 1 FROM trades WHERE listing_id = $1 AND owner_id = $2 AND status = 'accepted'",
          [trade.listing_id, userId]
        );
        if (other.rowCount) {
          await client.query('ROLLBACK');
          return res.status(409).json({ success: false, message: 'This listing already has an accepted trade' });
        }
      }

      const confirming = status === 'completed';
      const ownField = isOwner ? 'owner_confirmed_at' : 'requester_confirmed_at';
      const partnerConfirmed = isOwner ? trade.requester_confirmed_at : trade.owner_confirmed_at;
      if (confirming && trade[ownField]) {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, message: 'Already confirmed' });
      }
      const nextStatus = confirming && !partnerConfirmed ? 'accepted' : status;
      const updatedTrade = await client.query(
        `UPDATE trades SET status = $1, updated_at = NOW()
           ${confirming ? `, ${ownField} = NOW()` : ''}
           ${nextStatus === 'completed' ? ', completed_at = NOW()' : ''}
         WHERE id = $2 RETURNING *`,
        [nextStatus, id]
      );

      if (nextStatus === 'completed') {
        // Update users' completed trades count
        await client.query(
          `UPDATE users 
           SET completed_trades = completed_trades + 1 
           WHERE id IN ($1, $2)`,
          [trade.requester_id, trade.owner_id]
        );

        // Update listing status
        await client.query(
          `UPDATE listings 
           SET status = 'completed' 
           WHERE id = $1`,
          [trade.listing_id]
        );
      }

      // Create notification
      const partnerId =
        trade.requester_id === userId ? trade.owner_id : trade.requester_id;

      const notificationTitles = {
        accepted: 'Trade accepted',
        completed: partnerConfirmed ? 'Trade completed' : 'Please confirm trade completion',
        cancelled: 'Trade cancelled',
      };

      if (notificationTitles[status]) {
        const notificationId = generateId();
        await client.query(
          `INSERT INTO notifications 
           (id, user_id, type, title, description, reference_id, created_at)
           VALUES ($1, $2, 'trade', $3, '', $4, NOW())`,
          [notificationId, partnerId, notificationTitles[status], id]
        );
      }

      await client.query('COMMIT');

      res.json({
        success: true,
        message: 'Trade status updated successfully',
        data: updatedTrade.rows[0],
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    next(error);
  }
};

// Helper function for status validation
function isValidStatusTransition(currentStatus, newStatus) {
  const allowedTransitions = {
    pending: ['accepted', 'cancelled'],
    accepted: ['completed', 'cancelled'],
    completed: [],
    cancelled: [],
  };

  return allowedTransitions[currentStatus]?.includes(newStatus) || false;
}
