import { SafetyActions } from '../../components/SafetyActions';
import { useChatViewport } from './useChatViewport';
import { Fragment, lazy, Suspense, useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import {
  ArrowLeft,
  ArrowDown,
  Handshake,
  Send,
  Paperclip,
  Smile,
  FileText,
  X,
  Loader2,
} from 'lucide-react';
import { io } from 'socket.io-client';
import { toast } from 'sonner';

import apiClient from '../../services/api';
import { ReputationBadge } from '../../components/ReputableBadge';

const EmojiPicker = lazy(() => import('emoji-picker-react'));

const SOCKET_URL = import.meta.env.VITE_BASE_URL || window.location.origin;
const PAGE_SIZE = 40;

function formatMessageTime(dateLike) {
  if (!dateLike) return '';
  const d = new Date(dateLike);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function dedupeById(messages) {
  const map = new Map();
  for (const message of messages) {
    if (!message?.id) continue;
    map.set(message.id, message);
  }
  return [...map.values()];
}

function toUiMessage(message, currentUserId) {
  return {
    id: message.id,
    clientId: message.client_message_id,
    sender: message.sender_id === currentUserId ? 'me' : 'them',
    text: message.content,
    time: formatMessageTime(message.created_at),
    read: !!message.is_read,
    createdAt: message.created_at,
    senderId: message.sender_id,
    senderName: message.sender_name,
    conversationId: message.conversation_id,
    isOptimistic: !!message.isOptimistic,
    attachmentUrl: message.attachment_url
      ? new URL(message.attachment_url, SOCKET_URL).href
      : null,
    attachmentType: message.attachment_type || null,
    attachmentName: message.attachment_name || null,
  };
}

function sendId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // randomUUID requires HTTPS. LAN testing on a phone can still use getRandomValues.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte, i) =>
    ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}

function mergeConfirmed(previous, rows, userId) {
  const confirmed = rows.map(row => toUiMessage(row, userId));
  const ids = new Set(confirmed.filter(m => m.sender === 'me' && m.clientId).map(m => m.clientId));
  return dedupeById([...previous.filter(m => !m.isOptimistic || !ids.has(m.clientId)), ...confirmed]);
}

function dayLabel(date) {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function ChatConversationScreen() {
  const { conversationId } = useParams();
  const userId = useSelector(state => state.auth.user?.id);
  return <Conversation key={userId + ':' + conversationId} />;
}

function Conversation() {
  const navigate = useNavigate();
  const location = useLocation();
  const { conversationId } = useParams();
  const currentUser = useSelector((state) => state.auth.user);

  const [messageText, setMessageText] = useState('');
  const [typingUsers, setTypingUsers] = useState(new Map()); // Track multiple typing users
  const [isLoading, setIsLoading] = useState(true);
  const [isSending, setIsSending] = useState(false);
  const [connection, setConnection] = useState('');
  const [failedSend, setFailedSend] = useState(null);
  const pendingSend = useRef(null);
  const latestSaved = useRef(null);
  const retrySync = useRef(null);
  const syncing = useRef(false);
  const previewRef = useRef(null);
  // Set of userIds currently online in this conversation (populated by socket presence events)
  const [onlineUserIds, setOnlineUserIds] = useState(new Set());
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(true);
  const [error, setError] = useState(null);
  const [conversationMeta, setConversationMeta] = useState(null);
  const [unavailableRoom, setUnavailableRoom] = useState(null);
  const readOnly = conversationMeta?.contactBlocked || unavailableRoom === conversationId;
  const followLatest = useRef(true);
  const [away, setAway] = useState(false);
  const [newCount, setNewCount] = useState(0);
  const [retryLoad, setRetryLoad] = useState(0);
  const olderCursor = useRef(null);
  const [historyError, setHistoryError] = useState(false);
  const messagesListRef = useRef(null);
  const restoreScrollRef = useRef(null);
  const viewportRef = useChatViewport(messagesListRef, followLatest, !isLoading && !error);
  const socketRef = useRef(null); // Socket reference for emit operations
  const typingTimeoutsRef = useRef(new Map()); // Track timeouts for each user
  const typingDebounceRef = useRef(null); // Debounce typing emit

  const [messages, setMessages] = useState([]);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const textareaRef = useRef(null);
  const emojiPickerRef = useRef(null);

  // Attachment state
  const [pendingAttachment, setPendingAttachment] = useState(null);
  // { id, type, name, previewUrl }
  const [attachmentUploading, setAttachmentUploading] = useState(false);
  const attachmentInputRef = useRef(null);
  const uploadRef = useRef(null);
  const [uploadPercent, setUploadPercent] = useState(null);

  const partnerName =
    conversationMeta?.partner?.name || location.state?.partnerName || 'User';
  const partnerId = conversationMeta?.partner?.id || null;
  // Derived: true when the partner's userId appears in the presence set.
  // Uses String() so numeric and string IDs always compare correctly.
  const isPartnerOnline = partnerId
    ? onlineUserIds.has(String(partnerId))
    : false;
  const listingTitle =
    conversationMeta?.listing?.title ||
    location.state?.listingTitle ||
    'Listing';

  const contact = {
    name: partnerName,
    avatar: (partnerName || 'U')
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((x) => x[0])
      .join('')
      .toUpperCase(),
    avatarUrl: conversationMeta?.partner?.profile_image_url || null,
    listing: listingTitle,
    rating: null,
    isVerified: false,
    totalRatings: null,
    isOnline: isPartnerOnline,
    hasActiveTrade: false,
  };

  const quickReplies = [
    'Yes, sounds good!',
    'When works for you?',
    'Let me check my schedule',
    'Can we reschedule?',
  ];

  const normalizedMessages = useMemo(
    () =>
      [...messages]
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
        .map((m) => ({ ...m, time: m.time || formatMessageTime(m.createdAt) })),
    [messages]
  );

  useLayoutEffect(() => {
    const list = messagesListRef.current;
    if (!list) return;
    const anchor = restoreScrollRef.current;
    if (anchor) {
      list.scrollTop = anchor.previousTop + list.scrollHeight - anchor.previousHeight;
      restoreScrollRef.current = null;
    } else if (followLatest.current) {
      list.scrollTop = list.scrollHeight;
    }
  }, [normalizedMessages.length, typingUsers, isLoading]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 104) + 'px';
  }, [messageText, isLoading]);

  // Cleanup typing debounce on unmount
  useEffect(() => {
    return () => {
      uploadRef.current?.abort();
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      if (typingDebounceRef.current) {
        clearTimeout(typingDebounceRef.current);
      }
    };
  }, []);

  // Emoji picker: insert emoji at cursor position
  const handleEmojiClick = useCallback(
    (emojiData) => {
      const emoji = emojiData.emoji;
      const textarea = textareaRef.current;
      const start = textarea?.selectionStart ?? messageText.length;
      const end = textarea?.selectionEnd ?? messageText.length;
      const next =
        messageText.slice(0, start) + emoji + messageText.slice(end);
      setFailedSend(prev => prev?.restored ? null : prev);
      setMessageText(next);
      setShowEmojiPicker(false);
      requestAnimationFrame(() => {
        textarea?.focus();
        textarea?.setSelectionRange(
          start + emoji.length,
          start + emoji.length
        );
      });
    },
    [messageText]
  );

  // Emoji picker: close on outside click
  useEffect(() => {
    if (!showEmojiPicker) return;
    const handleClickOutside = (e) => {
      if (
        emojiPickerRef.current &&
        !emojiPickerRef.current.contains(e.target)
      ) {
        setShowEmojiPicker(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showEmojiPicker]);

  // Attachment: handle file selection
  const handleAttachmentChange = useCallback(
    async (e) => {
      const file = e.target.files?.[0];
      if (!file || uploadRef.current) return;

      // Reset input so the same file can be re-selected after removal
      e.target.value = '';

      if (pendingAttachment) {
        toast.error('Remove the current attachment before adding another.');
        return;
      }

      const isImage = file.type.startsWith('image/');
      const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
      const MAX_DOC_BYTES = 5 * 1024 * 1024;
      const allowedImageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
      const allowedDocTypes = [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain',
      ];

      if (isImage && !allowedImageTypes.includes(file.type)) {
        toast.error('Only JPEG, PNG, WebP, and GIF images are supported.');
        return;
      }
      if (!isImage && !allowedDocTypes.includes(file.type)) {
        toast.error('Only PDF, DOC, DOCX, and TXT documents are supported.');
        return;
      }
      const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_DOC_BYTES;
      if (file.size > maxBytes) {
        toast.error(
          `File too large. ${isImage ? 'Images' : 'Documents'} must be under ${isImage ? '10' : '5'} MB.`
        );
        return;
      }

      const upload = new AbortController();
      uploadRef.current = upload;
      setUploadPercent(null);

      try {
        setAttachmentUploading(true);
        const formData = new FormData();
        formData.append('file', file);

        const response = await apiClient.post(
          `/api/conversations/${conversationId}/attachments`,
          formData,
          {
            signal: upload.signal,
            onUploadProgress: ({ loaded, total }) => {
              if (total && !upload.signal.aborted) setUploadPercent(Math.round(100 * loaded / total));
            },
          }
        );
        if (upload.signal.aborted) return;

        const { attachment_id, attachment_type, attachment_name } =
          response.data.data;
        if (!attachment_id) throw new Error('Missing attachment ID');
        const previewUrl = isImage ? URL.createObjectURL(file) : null;
        previewRef.current = previewUrl;
        setPendingAttachment({
          id: attachment_id,
          type: attachment_type,
          name: attachment_name,
          previewUrl,
        });
      } catch (err) {
        if (upload.signal.aborted) return;
        toast.error(
          err.response?.data?.message || 'Failed to upload attachment.'
        );
      } finally {
        if (uploadRef.current === upload) {
          uploadRef.current = null;
          setAttachmentUploading(false);
        }
      }
    },
    [conversationId, pendingAttachment]
  );

  const fetchMessagesPage = useCallback(
    async (cursor = {}) => {
      const response = await apiClient.get(
        `/api/conversations/${conversationId}/messages`,
        {
          params: {
            limit: PAGE_SIZE,
            markRead: false,
            ...cursor,
          },
        }
      );

      const rows = Array.isArray(response.data?.data) ? response.data.data : [];
      const hasMore = !!response.data?.hasMore;
      const nextCursor = response.data?.cursor || (rows.length
        ? { before: response.data?.nextCursor || rows[0].created_at } : null);

      return {
        rows,
        hasMore,
        nextCursor,
      };
    },
    [conversationId]
  );

  const markConversationRead = useCallback(async () => {
    if (!conversationId || syncing.current || document.hidden || !followLatest.current) return;

    try {
      await apiClient.patch(`/api/conversations/${conversationId}/read`);
    } catch (err) {
      console.error('Failed to mark conversation as read:', err);
    }
  }, [conversationId]);

  useEffect(() => {
    let mounted = true;

    async function loadConversation() {
      if (!conversationId) {
        setError('Missing conversation ID');
        setIsLoading(false);
        return;
      }

      try {
        setIsLoading(true);
        setError(null);

        const [metaRes, firstPage] = await Promise.all([
          apiClient.get(`/api/conversations/${conversationId}`),
          fetchMessagesPage(),
        ]);

        if (!mounted) return;

        setConversationMeta(metaRes.data?.data || null);

        const rows = dedupeById(firstPage.rows);

        olderCursor.current = firstPage.nextCursor;
        setHasMoreMessages(firstPage.hasMore);

        latestSaved.current ??= rows.at(-1)?.id;
        setMessages(prev => mergeConfirmed(prev, rows, currentUser?.id));
        void markConversationRead();
      } catch (err) {
        if (!mounted) return;
        console.error('Failed loading conversation:', err);
        setError(err.response?.data?.message || 'Failed to load conversation');
      } finally {
        if (mounted) setIsLoading(false);
      }
    }

    loadConversation();

    return () => {
      mounted = false;
    };
  }, [conversationId, currentUser?.id, fetchMessagesPage, markConversationRead, retryLoad]);

  const loadOlderMessages = async () => {
    if (
      !conversationId ||
      isLoadingOlder ||
      !hasMoreMessages ||
      !messages.length
    ) {
      return;
    }

    if (!olderCursor.current) return;
    try {
      setIsLoadingOlder(true);
      setHistoryError(false);
      const page = await fetchMessagesPage(olderCursor.current);
      olderCursor.current = page.nextCursor;
      const container = messagesListRef.current;
      if (container && page.rows.length) {
        restoreScrollRef.current = {
          previousHeight: container.scrollHeight, previousTop: container.scrollTop,
        };
      }
      const olderUi = dedupeById(page.rows).map((m) =>
        toUiMessage(m, currentUser?.id)
      );

      setMessages((prev) => {
        const merged = [...olderUi, ...prev];
        return dedupeById(merged);
      });
      setHasMoreMessages(page.hasMore);
    } catch (err) {
      setHistoryError(true);
      console.error('Failed loading older messages:', err);
    } finally {
      setIsLoadingOlder(false);
    }
  };

  const handleMessagesScroll = () => {
    const container = messagesListRef.current;
    if (!container) return;
    const atBottom = container.scrollHeight - container.clientHeight - container.scrollTop < 72;
    const wasAway = !followLatest.current;
    followLatest.current = atBottom;
    if (atBottom && wasAway) {
      setNewCount(0);
      void markConversationRead();
    }
    setAway(!atBottom);
    if (!isLoadingOlder && hasMoreMessages && !historyError && container.scrollTop <= 60) {
      loadOlderMessages();
    }
  };

  useEffect(() => {
    if (!conversationId) return;

    const socket = io(SOCKET_URL, {
      withCredentials: true,
      transports: ['polling', 'websocket'],
      tryAllTransports: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      timeout: 10000,
    });

    socketRef.current = socket;

    let interrupted = false;
    let generation = 0;
    let anchor;
    const catchUp = async () => {
      const version = ++generation;
      syncing.current = true;
      setConnection('Syncing messages...');
      let cursor;
      let missing = [];
      let pages = 0;
      try {
        do {
          const page = await fetchMessagesPage(cursor);
          if (version !== generation) return;
          const known = page.rows.findIndex(row => row.id === anchor);
          pages++;
          // Bound recovery after a long outage. Older history remains available by paging.
          if (known < 0 && (!anchor || pages === 5 || !page.hasMore)) {
            olderCursor.current = page.nextCursor;
            setHasMoreMessages(page.hasMore);
            if (page.hasMore && anchor) {
              setMessages(prev => {
                const index = prev.findIndex(m => m.id === anchor);
                return prev.filter((m, i) => m.isOptimistic || i > index);
              });
            }
          }
          missing = [...page.rows, ...missing];
          cursor = anchor && known < 0 && page.hasMore && pages < 5 ? page.nextCursor : null;
        } while (cursor);
        if (missing.length) {
          if (latestSaved.current === anchor) latestSaved.current = missing.at(-1).id;
          setMessages(prev => mergeConfirmed(prev, missing, currentUser?.id));
        }
        interrupted = false;
        syncing.current = false;
        setConnection('');
        void markConversationRead();
      } catch {
        if (version === generation) setConnection('Sync failed');
      }
    };
    retrySync.current = catchUp;
    const onDisconnect = () => {
      syncing.current = true;
      if (!interrupted) anchor = latestSaved.current;
      interrupted = true;
      generation++;
      setConnection('Reconnecting...');
      setTypingUsers(new Map());
      setOnlineUserIds(new Set());
    };
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onDisconnect);
    const updateVisibility = () => {
      socket.emit('conversation_visibility', { conversationId, visible: !document.hidden });
    };
    socket.on('connect', () => {
      const visible = !document.hidden;
      socket.emit('join-conversation', { conversationId, userId: currentUser?.id, visible }, joined => {
        if (!joined || socketRef.current !== socket) return;
        if (visible !== !document.hidden) updateVisibility();
        // The first history request can finish before the room is joined.
        if (!interrupted) anchor = latestSaved.current;
        void catchUp();
      });
    });
    const onVisibility = () => {
      if (socket.connected) updateVisibility();
      if (document.hidden) return;
      if (!socket.connected) socket.connect?.();
      else if (!interrupted) void markConversationRead();
    };
    document.addEventListener('visibilitychange', onVisibility);
    socket.on('messages_read', ({ conversationId: room, readerId, ids }) => {
      if (room !== conversationId || readerId === currentUser?.id || !Array.isArray(ids)) return;
      const read = new Set(ids);
      setMessages(prev => prev.map(m => read.has(m.id) ? { ...m, read: true } : m));
    });

    const disableContact = data => {
      if (data.conversationId !== conversationId) return;
      generation++;
      syncing.current = false;
      setConnection('');
      setUnavailableRoom(conversationId);
      setOnlineUserIds(new Set());
      setTypingUsers(new Map());
    };
    socket.on('contact_unavailable', disableContact);
    socket.on('conversation_access_denied', disableContact);

    socket.on('new_message', (incomingMessage) => {
      if (
        !incomingMessage ||
        incomingMessage.conversation_id !== conversationId
      ) {
        return;
      }

      latestSaved.current = incomingMessage.id;
      if (incomingMessage.sender_id === currentUser?.id && incomingMessage.client_message_id) {
        if (pendingSend.current?.id === incomingMessage.client_message_id) {
          pendingSend.current.confirmed = true;
        }
      }
      setMessages((prev) => {
        if (prev.some((m) => m.id === incomingMessage.id)) {
          return prev;
        }

        const optimisticIndex = prev.findIndex(
          (m) =>
            String(m.id).startsWith('temp-') &&
            m.senderId === incomingMessage.sender_id &&
            (incomingMessage.client_message_id ? m.clientId === incomingMessage.client_message_id : m.text === incomingMessage.content)
        );

        const normalizedIncoming = toUiMessage(
          incomingMessage,
          currentUser?.id
        );

        if (optimisticIndex >= 0) {
          const next = [...prev];
          next[optimisticIndex] = normalizedIncoming;
          return next;
        }

        return [...prev, normalizedIncoming];
      });

      if (String(incomingMessage.sender_id) !== String(currentUser?.id)) {
        if (!followLatest.current) setNewCount(n => n + 1);
        void markConversationRead();
      }
    });

    // Handle user typing
    socket.on('user_typing', (data) => {
      const { userId, userName } = data;

      // Clear existing timeout for this user
      if (typingTimeoutsRef.current.has(userId)) {
        clearTimeout(typingTimeoutsRef.current.get(userId));
      }

      // Set typing user
      setTypingUsers((prev) => {
        const next = new Map(prev);
        next.set(userId, userName);
        return next;
      });

      // Set timeout to remove typing indicator after 3 seconds of inactivity
      const timeout = setTimeout(() => {
        setTypingUsers((prev) => {
          const next = new Map(prev);
          next.delete(userId);
          return next;
        });
        typingTimeoutsRef.current.delete(userId);
      }, 3000);

      typingTimeoutsRef.current.set(userId, timeout);
    });

    // Handle user stopped typing
    socket.on('user_stopped_typing', (data) => {
      const { userId } = data;

      // Clear timeout
      if (typingTimeoutsRef.current.has(userId)) {
        clearTimeout(typingTimeoutsRef.current.get(userId));
        typingTimeoutsRef.current.delete(userId);
      }

      // Remove typing user
      setTypingUsers((prev) => {
        const next = new Map(prev);
        next.delete(userId);
        return next;
      });
    });

    // Presence: server sends which userIds are already online when we join
    socket.on('presence_snapshot', (onlineUserIdsList) => {
      setOnlineUserIds(new Set(onlineUserIdsList.map(String)));
    });

    // Presence: a user came online in this conversation
    socket.on('partner_online', ({ userId }) => {
      setOnlineUserIds((prev) => {
        const next = new Set(prev);
        next.add(String(userId));
        return next;
      });
    });

    // Presence: a user's last socket left this conversation
    socket.on('partner_offline', ({ userId }) => {
      setOnlineUserIds((prev) => {
        const next = new Set(prev);
        next.delete(String(userId));
        return next;
      });
    });

    const typingTimeouts = typingTimeoutsRef.current;

    return () => {
      // Cleanup: clear all typing timeouts
      typingTimeouts.forEach((timeout) => clearTimeout(timeout));
      typingTimeouts.clear();

      generation++;
      retrySync.current = null;
      syncing.current = false;
      document.removeEventListener('visibilitychange', onVisibility);
      socket.off('messages_read');
      socket.off('connect_error');
      socket.off('disconnect');
      socket.off('connect');
      socket.off('new_message');
      socket.off('user_typing');
      socket.off('user_stopped_typing');
      socket.off('presence_snapshot');
      socket.off('contact_unavailable');
      socket.off('conversation_access_denied');
      socket.off('partner_online');
      socket.off('partner_offline');
      socket.disconnect();
      socketRef.current = null;
    };
  }, [conversationId, currentUser?.id, markConversationRead, fetchMessagesPage, retryLoad]);

  // A late socket echo or reconnect may confirm a send whose HTTP response was lost.
  useEffect(() => {
    if (!failedSend || !messages.some(m => m.sender === 'me' && !m.isOptimistic && m.clientId === failedSend.id)) return;
    if (failedSend.restored) {
      setMessageText('');
      setPendingAttachment(null);
    }
    if (failedSend.attachment?.previewUrl) {
      URL.revokeObjectURL(failedSend.attachment.previewUrl);
      previewRef.current = null;
    }
    setFailedSend(null);
  }, [failedSend, messages]);

  const handleSend = async (retry = null) => {
    const trimmed = retry ? retry.text : messageText.trim();
    const attachmentToSend = retry ? retry.attachment : pendingAttachment;
    if (!trimmed && !attachmentToSend) return;
    if (!retry && failedSend) return;
    if (!conversationId || isSending || pendingSend.current || readOnly || attachmentUploading) return;
    const id = retry?.id ?? sendId();
    const attempt = { id, text: trimmed, attachment: attachmentToSend };
    pendingSend.current = attempt;

    // Emit stopped typing when sending
    if (socketRef.current && socketRef.current.connected) {
      socketRef.current.emit(
        'user_stopped_typing',
        conversationId,
        currentUser?.id
      );
    }

    // Clear typing debounce
    if (typingDebounceRef.current) {
      clearTimeout(typingDebounceRef.current);
      typingDebounceRef.current = null;
    }

    const optimisticId = 'temp-' + id;
    const optimistic = {
      id: optimisticId,
      clientId: id,
      sender: 'me',
      text: trimmed || null,
      time: formatMessageTime(new Date().toISOString()),
      read: false,
      createdAt: new Date().toISOString(),
      senderId: currentUser?.id,
      senderName: currentUser?.name || 'You',
      conversationId,
      isOptimistic: true,
      attachmentUrl: attachmentToSend?.previewUrl || null,
      attachmentType: attachmentToSend?.type || null,
      attachmentName: attachmentToSend?.name || null,
    };

    setIsSending(true);
    if (!retry || retry.restored) {
      setMessageText('');
      setPendingAttachment(null);
    }
    setFailedSend(null);
    const wasAway = !followLatest.current;
    followLatest.current = true;
    if (wasAway) void markConversationRead();
    setAway(false);
    setNewCount(0);
    setMessages(prev => [...prev, optimistic]);

    try {
      const payload = { client_message_id: id };
      if (trimmed) payload.content = trimmed;
      if (attachmentToSend) {
        payload.attachment_id = attachmentToSend.id;
      }

      const response = await apiClient.post(
        `/api/conversations/${conversationId}/messages`,
        payload
      );

      const saved = response.data?.data;
      if (!saved?.id) throw new Error('No message confirmation');
      if (!attempt.confirmed) latestSaved.current = saved.id;
      attempt.confirmed = true;
      const savedUi = toUiMessage(saved, currentUser?.id);
      setMessages(prev => dedupeById(prev.map(m => m.id === optimisticId ? savedUi : m)));
    } catch (err) {
      if (!attempt.confirmed) {
        setMessages(prev => prev.filter(m => m.id !== optimisticId));
        const restored = !textareaRef.current?.value;
        if (restored) {
          setMessageText(trimmed);
          setPendingAttachment(attachmentToSend);
        }
        setFailedSend({ ...attempt, restored });
        toast.error(err.response?.data?.message || 'Failed to send message');
      }
    } finally {
      if (attempt.confirmed && attachmentToSend?.previewUrl) {
        URL.revokeObjectURL(attachmentToSend.previewUrl);
        previewRef.current = null;
      }
      pendingSend.current = null;
      setIsSending(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-gray-600">Loading conversation...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gray-50 p-6">
        <button
          onClick={() => navigate('/homeFeed/chat-list')}
          className="mb-4 inline-flex items-center gap-2 text-gray-700 hover:text-gray-900"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
        <div className="bg-white border border-gray-200 rounded-xl p-4 text-gray-700">
          {error}
          <button className="block mt-3 text-blue-700" onClick={() => setRetryLoad(n => n + 1)}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <div ref={viewportRef} className="group fixed inset-x-0 top-0 h-dvh bg-gray-50 flex flex-col overflow-hidden">
      {/* Header */}
      <header className="bg-white border-b border-gray-200 sticky top-0 z-10">
        <div className="px-3 py-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3 flex-1 min-w-0">
              <button
                onClick={() => navigate('/homeFeed/chat-list')}
                className="p-2 hover:bg-gray-100 rounded-lg transition-colors flex-shrink-0"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>

              {/* User Info - Clickable to view profile */}
              <button
                onClick={() =>
                  partnerId &&
                  navigate('/homeFeed/user-profile', {
                    state: { selectedUserId: partnerId },
                  })
                }
                className="flex items-center gap-3 flex-1 min-w-0 hover:bg-gray-50 rounded-lg p-2 -ml-2 transition-colors"
              >
                <div className="relative flex-shrink-0">

                  {contact.avatarUrl ? (
                    <img
                      src={contact.avatarUrl}
                      alt={contact.name}
                      loading="lazy"
                      className="w-10 h-10 rounded-full object-cover"
                    />
                  ) : (
                    <div className="w-10 h-10 bg-gradient-to-br from-blue-400 to-purple-500 rounded-full flex items-center justify-center text-white font-medium">
                      {contact.avatar}
                    </div>
                  )}
                  
                  {contact.isOnline && (
                    <div className="absolute bottom-0 right-0 w-3 h-3 bg-green-500 border-2 border-white rounded-full"></div>
                  )}
                </div>
                <div className="flex-1 min-w-0 text-left">
                  <div className="flex items-center gap-2">
                    <span className="font-medium truncate">{contact.name}</span>
                    <ReputationBadge
                      rating={contact.rating}
                      isVerified={contact.isVerified}
                      totalRatings={contact.totalRatings}
                      size="sm"
                    />
                  </div>
                  <div className="text-sm text-gray-600 truncate">
                    {contact.isOnline ? 'Online' : 'Offline'}
                  </div>
                </div>
              </button>
            </div>

            {partnerId && <SafetyActions type="user" id={partnerId} label={partnerName}
              userId={readOnly ? null : partnerId} name={partnerName} />}
          </div>

          {/* Listing Reference with Active Trade Badge */}
          <div className="mt-1 flex items-center gap-2 group-data-[compact]:hidden">
            <span className="text-xs text-gray-500 truncate">Re: {contact.listing}</span>
            {contact.hasActiveTrade && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-green-100 text-green-700 text-xs rounded-full">
                <div className="w-1.5 h-1.5 bg-green-600 rounded-full"></div>
                Active Trade
              </span>
            )}
          </div>
        </div>
      </header>

      {connection && !readOnly && (
        <div role="status" className="py-1 text-center text-sm bg-amber-50 text-amber-900">
          {connection}
          {connection === 'Sync failed' && <button className="ml-3 underline"
            onClick={() => retrySync.current?.()}>Retry</button>}
        </div>
      )}

      {/* Messages */}
      <div
        ref={messagesListRef}
        onScroll={handleMessagesScroll}
        className="flex-1 min-h-0 overflow-y-auto [overflow-anchor:none] overscroll-contain px-3 py-4 space-y-3"
      >
        {isLoadingOlder && (
          <div className="text-center text-xs text-gray-500">
            Loading older messages...
          </div>
        )}
        {!isLoadingOlder && hasMoreMessages && (
          <button className="block mx-auto text-sm text-blue-700 py-2" onClick={loadOlderMessages}>
            {historyError ? 'Retry loading messages' : 'Load earlier messages'}
          </button>
        )}
        {normalizedMessages.map((message, index) => {
          const showAvatar =
            message.sender === 'them' &&
            (index === normalizedMessages.length - 1 ||
              normalizedMessages[index + 1]?.sender !== 'them');

          return (
            <Fragment key={message.id}>
            {(index === 0 || new Date(normalizedMessages[index - 1].createdAt).toDateString() !== new Date(message.createdAt).toDateString()) && (
              <div className="text-center text-xs text-gray-500 py-2">{dayLabel(new Date(message.createdAt))}</div>
            )}
            <div
              className={`flex ${message.sender === 'me' ? 'justify-end' : 'justify-start'}`}
            >
              {message.sender === 'them' && (
                <div className="w-8 mr-2 flex-shrink-0">
                  {showAvatar && (
                      contact.avatarUrl ? (
                        <img
                          src={contact.avatarUrl}
                          alt={contact.name}
                          loading="lazy"
                          className="w-8 h-8 rounded-full object-cover"
                        />
                      ) : (
                        <div className="w-8 h-8 bg-gradient-to-br from-blue-400 to-purple-500 rounded-full flex items-center justify-center text-white text-xs font-medium">
                          {contact.avatar}
                        </div>
                      )
                    )}
                </div>
              )}

              <div
                className={`flex flex-col w-full min-w-0 ${message.sender === 'me' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[75%] rounded-2xl px-4 py-3 ${
                    message.sender === 'me'
                      ? 'bg-blue-600 text-white rounded-br-sm'
                      : 'bg-white border border-gray-200 rounded-bl-sm'
                  }`}
                >
                  {message.text && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.text}</p>}
                  {message.attachmentUrl && message.attachmentType === 'image' && (
                    <img
                      src={message.attachmentUrl}
                      alt={message.attachmentName || 'Image'}
                      loading="lazy"
                      onLoad={() => {
                        const list = messagesListRef.current;
                        if (list && followLatest.current) list.scrollTop = list.scrollHeight;
                      }}
                      className={`${message.text ? 'mt-2' : ''} max-w-full max-h-72 object-contain rounded-lg`}
                    />
                  )}
                  {message.attachmentUrl && message.attachmentType === 'document' && (
                    <a
                      href={message.attachmentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`${message.text ? 'mt-2' : ''} flex items-center gap-2 text-sm underline`}
                    >
                      <FileText className="w-4 h-4 flex-shrink-0" />
                      <span className="truncate">{message.attachmentName || 'Document'}</span>
                    </a>
                  )}
                </div>
                <div className="flex items-center gap-1 mt-1 text-xs text-gray-500">
                  <span>{message.time}</span>
                  {message.sender === 'them' && <SafetyActions type="message" id={message.id}
                    label={message.text || message.attachmentName} />}
                  {message.sender === 'me' && (
                    <span className="text-blue-600" aria-label={message.isOptimistic ? 'Sending' : message.read ? 'Read' : 'Sent'}>
                      {message.isOptimistic ? 'Sending...' : message.read ? '✓✓' : '✓'}
                    </span>
                  )}
                </div>
              </div>
            </div>
            </Fragment>
          );
        })}

        {/* Typing Indicator */}
        {typingUsers.size > 0 && (
          <div className="flex flex-col gap-2">
            {Array.from(typingUsers.entries()).map(([userId, userName]) => (
              <div key={userId} className="flex justify-start">
                <div className="w-8 mr-2 flex-shrink-0"></div>
                <div className="flex flex-col gap-1">
                  <div className="bg-white border border-gray-200 rounded-2xl px-4 py-3 rounded-bl-sm">
                    <div className="flex gap-1">
                      <div
                        className="w-2 h-2 bg-gray-400 rounded-full animate-bounce"
                        style={{ animationDelay: '0ms' }}
                      ></div>
                      <div
                        className="w-2 h-2 bg-gray-400 rounded-full animate-bounce"
                        style={{ animationDelay: '150ms' }}
                      ></div>
                      <div
                        className="w-2 h-2 bg-gray-400 rounded-full animate-bounce"
                        style={{ animationDelay: '300ms' }}
                      ></div>
                    </div>
                  </div>
                  <span className="text-xs text-gray-500 ml-4">
                    {userName} is typing...
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

      </div>
      {away && (
        <div className="relative">
          <button type="button" title="Jump to latest" onClick={() => {
            followLatest.current = true;
            setNewCount(0);
            setAway(false);
            messagesListRef.current.scrollTop = messagesListRef.current.scrollHeight;
            void markConversationRead();
          }} className="absolute right-4 bottom-3 bg-white shadow-md rounded-full flex items-center gap-2 text-blue-700 p-3 border">
            <ArrowDown size={18} />{newCount > 0 && <span>{newCount} new</span>}
          </button>
        </div>
      )}

      {readOnly ? (
        <p className="bg-white border-t text-center text-sm text-gray-600 p-5">Messaging unavailable. This chat is read-only.</p>
      ) : <>
      <div className="bg-white border-t flex gap-2 overflow-x-auto px-3 py-2 shrink-0 group-data-[compact]:hidden">
        {conversationMeta?.listing?.ownerId === partnerId && partnerId && (
          <button
          onClick={() =>
            navigate('/homeFeed/trade-negotiation', {
              state: {
                chatId: conversationId,
                listingId: conversationMeta?.listing?.id,
                listingTitle: conversationMeta?.listing?.title || listingTitle,
                listingDescription:
                  conversationMeta?.listing?.description || '',
                partnerId,
                partnerName,
              },
            })
          }
            className="flex items-center gap-1.5 bg-blue-50 text-blue-700 font-medium text-sm px-3 py-2 rounded-full whitespace-nowrap">
            <Handshake size={16} /> Propose a Trade
          </button>
        )}
        {quickReplies.map(reply => (
          <button key={reply} onClick={() => { setFailedSend(prev => prev?.restored ? null : prev); setMessageText(reply); textareaRef.current?.focus(); }}
            className="px-3 py-2 bg-gray-100 text-gray-700 text-sm rounded-full whitespace-nowrap">
            {reply}
          </button>
        ))}
      </div>

      {/* Input */}

      <div className="shrink-0 bg-white border-t border-gray-200 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {failedSend && (
          <div role="alert" className="flex gap-2 items-center justify-between p-2 text-sm text-red-700">
            <span className="truncate">Not sent: {failedSend.text || failedSend.attachment?.name}</span>
            <button className="font-medium p-1" onClick={() => handleSend(failedSend)}>Retry</button>
            <button title="Dismiss" onClick={() => {
              if (!failedSend.restored && failedSend.attachment?.previewUrl) URL.revokeObjectURL(failedSend.attachment.previewUrl);
              setFailedSend(null);
            }}><X size={18} /></button>
          </div>
        )}
        {attachmentUploading && (
          <div className="flex items-center gap-3 px-2 text-sm text-gray-600">
            <span role="status">{uploadPercent === 100 ? 'Processing file...' : 'Uploading...'}</span>
            <progress aria-label="Upload progress" className="min-w-0 flex-1 accent-blue-600" max="100" value={uploadPercent ?? undefined} />
            <button type="button" aria-label="Cancel upload" className="p-3" onClick={() => {
              uploadRef.current?.abort();
              uploadRef.current = null;
              setAttachmentUploading(false);
            }}><X size={18} /></button>
          </div>
        )}
        {/* Attachment Preview Chip */}
        {pendingAttachment && (
          <div className="flex items-center gap-2 mb-2 px-2 py-1.5 bg-gray-50 border border-gray-200 rounded-xl">
            {pendingAttachment.type === 'image' ? (
              <img
                src={pendingAttachment.previewUrl}
                alt={pendingAttachment.name}
                className="w-10 h-10 rounded object-cover flex-shrink-0"
              />
            ) : (
              <FileText className="w-8 h-8 text-blue-500 flex-shrink-0" />
            )}
            <span className="text-sm text-gray-700 truncate flex-1">
              {pendingAttachment.name}
            </span>
            <button
              type="button"
              aria-label="Remove attachment"
              onClick={() => {
                if (pendingAttachment.previewUrl) {
                  URL.revokeObjectURL(pendingAttachment.previewUrl);
                }
                setFailedSend(null);
                setPendingAttachment(null);
              }}
              className="p-1 hover:bg-gray-200 rounded-full transition-colors flex-shrink-0"
            >
              <X className="w-4 h-4 text-gray-500" />
            </button>
          </div>
        )}

        <div className="flex gap-2 items-end">
          {/* Hidden file input */}
          <input
            ref={attachmentInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,.doc,.docx,.txt"
            className="hidden"
            aria-label="Attach file"
            onChange={handleAttachmentChange}
          />

          {/* Attachment Button */}
          <button
            type="button"
            onClick={() => attachmentInputRef.current?.click()}
            disabled={isSending || attachmentUploading || !!pendingAttachment || !!failedSend}
            aria-label="Open file picker"
            className="p-2.5 hover:bg-gray-100 rounded-full transition-colors flex-shrink-0 mb-1 disabled:opacity-50"
          >
            {attachmentUploading ? (
              <Loader2 className="w-5 h-5 text-gray-600 animate-spin" />
            ) : (
              <Paperclip className="w-5 h-5 text-gray-600" />
            )}
          </button>

          {/* Input Field + Emoji Button */}
          <div className="relative min-w-0 flex-1 bg-gray-100 rounded-3xl px-3 py-2 flex items-end gap-2">
            <textarea
              ref={textareaRef}
              value={messageText}
              onChange={(e) => {
                if (failedSend?.restored) setFailedSend(null);
                setMessageText(e.target.value);

                // Emit typing indicator with debouncing
                if (typingDebounceRef.current) {
                  clearTimeout(typingDebounceRef.current);
                }

                if (
                  e.target.value.trim() &&
                  socketRef.current &&
                  socketRef.current.connected
                ) {
                  // Emit typing event
                  socketRef.current.emit('user_typing', conversationId, {
                    userId: currentUser?.id,
                    userName: currentUser?.name || 'User',
                  });

                  // Debounce stop typing emission (emit stop typing after 2 seconds of inactivity)
                  typingDebounceRef.current = setTimeout(() => {
                    if (socketRef.current && socketRef.current.connected) {
                      socketRef.current.emit(
                        'user_stopped_typing',
                        conversationId,
                        currentUser?.id
                      );
                    }
                    typingDebounceRef.current = null;
                  }, 2000);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia?.('(pointer: coarse)').matches) {
                  e.preventDefault();
                  handleSend(failedSend?.restored ? failedSend : null);
                }
              }}
              placeholder="Type a message..."
              rows={1}
              maxLength={5000}
              className="min-w-0 flex-1 text-base bg-transparent resize-none focus:outline-none max-h-28"
              style={{ minHeight: '24px' }}
            />

            {/* Emoji Toggle Button */}
            <div className="relative flex-shrink-0 self-end mb-0.5">
              <button
                type="button"
                onClick={() => setShowEmojiPicker((v) => !v)}
                aria-label="Open emoji picker"
                className="p-1 hover:bg-gray-200 rounded-full transition-colors"
              >
                <Smile className="w-5 h-5 text-gray-500" />
              </button>

              {/* Emoji Picker Popup */}
              {showEmojiPicker && (
                <div
                  ref={emojiPickerRef}
                  className="absolute bottom-full right-0 mb-2 z-50 w-[min(340px,calc(100vw-6rem))]"
                >
                  <Suspense
                    fallback={
                      <div className="w-64 h-80 bg-white rounded-xl border border-gray-200 shadow-lg animate-pulse" />
                    }
                  >
                    <EmojiPicker
                      width="100%"
                      height="min(350px, 45dvh)"
                      onEmojiClick={handleEmojiClick}
                      lazyLoadEmojis
                    />
                  </Suspense>
                </div>
              )}
            </div>
          </div>

          {/* Send Button */}
          {(messageText.trim() || pendingAttachment) && (
            <button
              onClick={() => handleSend(failedSend?.restored ? failedSend : null)}
              disabled={isSending || attachmentUploading || !!(failedSend && !failedSend.restored)}
              aria-label="Send message"
              className="w-10 h-10 bg-blue-600 rounded-full flex items-center justify-center hover:bg-blue-700 transition-colors flex-shrink-0 mb-1 disabled:opacity-50"
            >
              <Send className="w-5 h-5 text-white" />
            </button>
          )}
        </div>
      </div>
      </>}
    </div>
  );
}
