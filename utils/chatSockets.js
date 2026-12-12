const { blockedSql } = require('./communitySafety');

function registerChat(io, db, distributed) {
  function localPresence(room, visibleOnly) {
    const users = [];
    for (const id of io.of('/').adapter.rooms.get(room) || []) {
      const data = io.of('/').sockets.get(id)?.data;
      if (data?.conversationId === room && (!visibleOnly || data.visible)) users.push(data.userId);
    }
    return users;
  }

  io.on('chat_presence', (room, visibleOnly, reply) => reply(localPresence(room, visibleOnly)));
  async function presence(room, visibleOnly = false) {
    const local = localPresence(room, visibleOnly);
    if (!distributed) return local;
    try {
      const peers = await io.serverSideEmitWithAck('chat_presence', room, visibleOnly);
      return local.concat(...peers);
    } catch {
      console.warn('Chat presence query timed out');
      return local;
    }
  }
  io.isConversationVisible = async (room, userId) =>
    (await presence(room, true)).includes(String(userId));
  io.closeBlockedRoom = room => {
    io.to(room).emit('contact_unavailable', { conversationId: room });
    io.in(room).socketsLeave(room);
  };

  async function canAccessConversation(conversationId, userId) {
    const { rowCount } = await db.query(
      `
      SELECT 1
      FROM conversations
      WHERE id = $1
        AND (participant1_id = $2 OR participant2_id = $2)
        AND NOT ${blockedSql('participant1_id','participant2_id')}
      LIMIT 1
      `,
      [conversationId, userId]
    );

    return rowCount > 0;
  }

  io.on('connection', (socket) => {

    // Accepts { conversationId, userId } (new) or plain conversationId string (legacy)
    socket.on('join-conversation', async (data, ack) => {
      const conversationId =
        typeof data === 'object' ? data?.conversationId : data;
      const userId = String(socket.request.user?.id || '');

      if (typeof conversationId !== 'string' || !conversationId || !userId || socket.data.joining || socket.data.userId) {
        if (typeof ack === 'function') ack(false);
        return;
      }

      socket.data.joining = true;
      try {
        const allowed = await canAccessConversation(conversationId, userId);
        if (!allowed) {
          if (typeof ack === 'function') ack(false);
          socket.emit('conversation_access_denied', { conversationId });
          return;
        }
      } catch (error) {
        console.error('Socket conversation access check failed:', error.message);
        if (typeof ack === 'function') ack(false);
        return;
      } finally {
        socket.data.joining = false;
      }

      if (!socket.connected) return;
      socket.join(conversationId);

      Object.assign(socket.data, { userId, conversationId, visible: data?.visible !== false });
      const onlineNow = await presence(conversationId);
      if (!socket.rooms.has(conversationId)) return;
      socket.emit('presence_snapshot', [...new Set(onlineNow.filter(id => id !== userId))]);

      // Tell everyone else that this user came online
      socket.to(conversationId).emit('partner_online', { userId });

      if (typeof ack === 'function') ack(true);
    });

    socket.on('conversation_visibility', (data) => {
      const meta = socket.data;
      if (meta.userId && meta.conversationId === data?.conversationId && typeof data.visible === 'boolean') {
        meta.visible = data.visible;
      }
    });

    // Handle typing indicator
    socket.on('user_typing', (conversationId, userData) => {
      if (!conversationId || !userData) return;
      const meta = socket.data;
      if (!meta.userId || meta.conversationId !== conversationId || !socket.rooms.has(conversationId)) return;

      // Broadcast to all users in the conversation except the sender
      socket.to(conversationId).emit('user_typing', {
        userId: meta.userId,
        userName: socket.request.user.name,
        timestamp: Date.now(),
      });
    });

    // Handle stopped typing indicator
    socket.on('user_stopped_typing', (conversationId, userId) => {
      if (!conversationId || !userId) return;
      const meta = socket.data;
      if (!meta.userId || meta.conversationId !== conversationId || !socket.rooms.has(conversationId)) return;

      // Broadcast to all users in the conversation except the sender
      socket.to(conversationId).emit('user_stopped_typing', {
        userId: meta.userId,
      });
    });

    socket.on('disconnect', async reason => {
      if (reason === 'server shutting down') return;
      const { userId, conversationId } = socket.data;
      if (userId && io.httpServer.listening && !(await presence(conversationId)).includes(userId)) {
        io.to(conversationId).emit('partner_offline', { userId });
      }
    });
  });
}

module.exports = { registerChat };
