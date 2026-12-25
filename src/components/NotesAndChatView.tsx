import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Camera,
  Check,
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  Pin,
  Reply,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, formatDateTime, formatTimeOnly, getAuthToken } from '../api.ts';
import { UserAvatar, type AvatarModalTarget } from './UserAvatar.tsx';
import { matchesSearch } from '../utils/search.ts';
import {
  getUserRoleDisplay,
  type ChatAvatarSettings,
  type ChatMessage,
  type ChatThreadParticipant,
  type ChatThreadSummary,
  type ChatUnreadSummary,
  type NoteItem,
  type PublicUser,
} from '../types.ts';

type ActiveThread =
  | { kind: 'group' }
  | { kind: 'direct'; peerId: number }
  | { kind: 'monitor'; userA: ChatThreadParticipant; userB: ChatThreadParticipant };

interface SwipeableMessageRowProps {
  enabled: boolean;
  isMine: boolean;
  onSwipeReply: () => void;
  setRowRef: (el: HTMLDivElement | null) => void;
  children: React.ReactNode;
}

const SWIPE_TRIGGER_PX = 48;
const SWIPE_MAX_PX = 76;

const SwipeableMessageRow: React.FC<SwipeableMessageRowProps> = ({
  enabled,
  isMine,
  onSwipeReply,
  setRowRef,
  children,
}) => {
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const gestureRef = useRef<{
    pointerId: number | null;
    startX: number;
    startY: number;
    mode: 'idle' | 'horizontal' | 'vertical';
    currentOffset: number;
    vibrated: boolean;
  }>({
    pointerId: null,
    startX: 0,
    startY: 0,
    mode: 'idle',
    currentOffset: 0,
    vibrated: false,
  });

  const resetGesture = () => {
    gestureRef.current.pointerId = null;
    gestureRef.current.mode = 'idle';
    gestureRef.current.currentOffset = 0;
    gestureRef.current.vibrated = false;
    setIsDragging(false);
    setOffsetX(0);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea, select')) return;

    gestureRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      mode: 'idle',
      currentOffset: 0,
      vibrated: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!enabled || g.pointerId !== e.pointerId || g.mode === 'vertical') return;

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;

    if (g.mode === 'idle') {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        g.mode = 'vertical';
        return;
      }
      g.mode = 'horizontal';
      setIsDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore pointer capture issues on older mobile browsers
      }
    }

    const absDx = Math.abs(dx);
    const damped = absDx <= SWIPE_TRIGGER_PX ? absDx : SWIPE_TRIGGER_PX + (absDx - SWIPE_TRIGGER_PX) * 0.35;
    const clamped = Math.sign(dx) * Math.min(SWIPE_MAX_PX, damped);
    g.currentOffset = clamped;
    setOffsetX(clamped);

    if (Math.abs(clamped) >= SWIPE_TRIGGER_PX && !g.vibrated) {
      g.vibrated = true;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(12);
      }
    } else if (Math.abs(clamped) < SWIPE_TRIGGER_PX - 6) {
      g.vibrated = false;
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (g.pointerId !== e.pointerId) return;
    const shouldReply = enabled && g.mode === 'horizontal' && Math.abs(g.currentOffset) >= SWIPE_TRIGGER_PX;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    resetGesture();
    if (shouldReply) {
      onSwipeReply();
    }
  };

  const progress = Math.min(1, Math.abs(offsetX) / SWIPE_TRIGGER_PX);
  const ready = Math.abs(offsetX) >= SWIPE_TRIGGER_PX;
  const showOnLeft = offsetX > 0;

  return (
    <div
      ref={setRowRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={resetGesture}
      onDoubleClick={() => {
        if (enabled) onSwipeReply();
      }}
      style={{ touchAction: 'pan-y' }}
      className={`relative overflow-hidden rounded-xl ${isDragging ? 'select-none' : ''}`}
    >
      {enabled && Math.abs(offsetX) > 4 && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${
            showOnLeft ? 'left-2' : 'right-2'
          } flex items-center justify-center w-8 h-8 rounded-full border transition-colors duration-150 ${
            ready
              ? 'bg-[#C89B3C] border-[#C89B3C] text-[#132238] shadow-sm'
              : 'bg-white/95 border-[#D8D3C8] text-[#132238]'
          }`}
          style={{
            opacity: progress,
            transform: `translateY(-50%) scale(${0.75 + progress * 0.3})`,
          }}
        >
          <Reply className="w-4 h-4" />
        </div>
      )}

      <div
        className={`flex flex-col ${isMine ? 'items-start' : 'items-end'}`}
        style={{
          transform: `translate3d(${offsetX}px, 0, 0)`,
          transition: isDragging ? 'none' : 'transform 200ms cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        {children}
      </div>
    </div>
  );
};

interface NotesAndChatViewProps {
  user: PublicUser;
  users: PublicUser[];
  notes: NoteItem[];
  onRefreshNotes: () => Promise<void>;
  chatSignal: number;
  chatUnread?: ChatUnreadSummary;
  unreadNotesCount?: number;
  targetPeerRequest?: { peer: number | 'group'; seq: number } | null;
  onMessagesRead?: () => Promise<void>;
  chatSettings?: ChatAvatarSettings;
  onOpenAvatarSettings?: (target?: AvatarModalTarget) => void;
}

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildAttachmentUrl(rawUrl: string | null | undefined, download = false): string {
  if (!rawUrl) return '';
  const token = getAuthToken();
  const params = new URLSearchParams();
  if (token) params.set('token', token);
  if (download) params.set('download', '1');
  const qs = params.toString();
  return qs ? `${rawUrl}?${qs}` : rawUrl;
}

export const NotesAndChatView: React.FC<NotesAndChatViewProps> = ({
  user,
  users,
  notes,
  onRefreshNotes,
  chatSignal,
  chatUnread,
  unreadNotesCount = 0,
  targetPeerRequest,
  onMessagesRead,
  chatSettings,
  onOpenAvatarSettings,
}) => {
  const isAdmin = user.role === 'SUPER_ADMIN' || user.role === 'ADMIN';
  const [noteContent, setNoteContent] = useState('');
  const [noteTargetId, setNoteTargetId] = useState<string>('');
  const [sendingNote, setSendingNote] = useState(false);

  // Mobile/Tablet responsive view toggles
  const [mobileSection, setMobileSection] = useState<'chat' | 'notes'>('chat');
  const [mobileChatPane, setMobileChatPane] = useState<'contacts' | 'thread'>('contacts');

  // Admin archive tab: "محادثاتي" vs "كل المحادثات"
  const [chatTab, setChatTab] = useState<'mine' | 'all'>('mine');
  const [allThreads, setAllThreads] = useState<ChatThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);

  // null = browsing "طاقم البازار" (no chat selected yet)
  const [selectedThread, setSelectedThread] = useState<ActiveThread | null>(null);
  const [contactSearch, setContactSearch] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatText, setChatText] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  // Admin moderation state (inline confirm — never window.confirm)
  const [confirmDeleteThread, setConfirmDeleteThread] = useState(false);
  const [deletingThread, setDeletingThread] = useState(false);
  const [confirmDeleteMsgId, setConfirmDeleteMsgId] = useState<number | null>(null);
  const [deletingMsgId, setDeletingMsgId] = useState<number | null>(null);

  // WhatsApp-style reply & attachment state
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<number | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; downloadUrl: string; name: string } | null>(null);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const chatSectionRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);
  const messageRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const selectedPeer: number | 'group' | null =
    selectedThread?.kind === 'group'
      ? 'group'
      : selectedThread?.kind === 'direct'
        ? selectedThread.peerId
        : null;

  useEffect(() => {
    if (!targetPeerRequest) return;
    setChatTab('mine');
    setSelectedThread(
      targetPeerRequest.peer === 'group'
        ? { kind: 'group' }
        : { kind: 'direct', peerId: targetPeerRequest.peer }
    );
    setMobileSection('chat');
    setMobileChatPane('thread');
    setTimeout(() => {
      chatSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  }, [targetPeerRequest]);

  useEffect(() => {
    if (!pendingFile || !pendingFile.type.startsWith('image/')) {
      setPendingPreviewUrl(null);
      return;
    }
    const objUrl = URL.createObjectURL(pendingFile);
    setPendingPreviewUrl(objUrl);
    return () => {
      URL.revokeObjectURL(objUrl);
    };
  }, [pendingFile]);

  useEffect(() => {
    if (!attachMenuOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [attachMenuOpen]);

  const sellers = useMemo(() => users.filter((u) => u.role === 'SELLER' && u.is_active), [users]);
  const chatContacts = useMemo(() => {
    return users
      .filter((u) => u.id !== user.id && u.is_active)
      .filter((u) => matchesSearch(contactSearch, u.name, u.username, getUserRoleDisplay(u)));
  }, [users, user.id, contactSearch]);

  const filteredThreads = useMemo(() => {
    if (!contactSearch.trim()) return allThreads;
    const usernameById = new Map<number, string>();
    for (const u of users) usernameById.set(u.id, u.username);
    return allThreads.filter((t) =>
      matchesSearch(
        contactSearch,
        t.is_group ? 'المجموعة العامة طاقم البازار' : '',
        t.user_a?.name,
        t.user_a ? usernameById.get(t.user_a.id) : '',
        t.user_a ? getUserRoleDisplay(t.user_a) : '',
        t.user_b?.name,
        t.user_b ? usernameById.get(t.user_b.id) : '',
        t.user_b ? getUserRoleDisplay(t.user_b) : '',
        t.last_message,
        t.last_sender_name
      )
    );
  }, [allThreads, contactSearch, users]);

  const userAvatarMap = useMemo(() => {
    const m = new Map<number, string | null>();
    for (const u of users) {
      m.set(u.id, u.avatar_url ?? null);
    }
    m.set(user.id, user.avatar_url ?? null);
    return m;
  }, [users, user.id, user.avatar_url]);

  // Map unread operational notes per author_id for WhatsApp-style status rings & previews on avatars
  const unreadNotesByAuthor = useMemo(() => {
    const map = new Map<number, { count: number; latestContent: string }>();
    for (const n of notes) {
      if (n.author_id === user.id || n.read_by_current_user) continue;
      if (!isAdmin) {
        const isAdminNoteForMe =
          (n.author_role === 'SUPER_ADMIN' || n.author_role === 'ADMIN') &&
          (n.target_user_id === null || n.target_user_id === user.id);
        if (!isAdminNoteForMe) continue;
      }
      const existing = map.get(n.author_id);
      if (!existing) {
        map.set(n.author_id, { count: 1, latestContent: n.content });
      } else {
        existing.count += 1;
      }
    }
    return map;
  }, [notes, user.id, isAdmin]);

  const activeContact = useMemo(
    () => (typeof selectedPeer === 'number' ? users.find((u) => u.id === selectedPeer) ?? null : null),
    [selectedPeer, users]
  );

  const loadAllThreads = async () => {
    if (!isAdmin) return;
    setLoadingThreads(true);
    try {
      const res = await apiFetch<{ threads: ChatThreadSummary[] }>('/api/chat/threads');
      setAllThreads(res.threads);
    } catch {
      // ignore
    } finally {
      setLoadingThreads(false);
    }
  };

  const loadMessages = async (thread: ActiveThread | null) => {
    if (thread === null) {
      setMessages([]);
      return;
    }
    try {
      let qs = '';
      if (thread.kind === 'group') {
        qs = 'peerId=group';
      } else if (thread.kind === 'direct') {
        qs = `peerId=${thread.peerId}`;
      } else {
        qs = `userA=${thread.userA.id}&userB=${thread.userB.id}`;
      }
      const res = await apiFetch<{ messages: ChatMessage[] }>(`/api/chat?${qs}`);
      setMessages(res.messages);
      if (thread.kind !== 'monitor' && onMessagesRead) {
        await onMessagesRead();
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setReplyingTo(null);
    setPendingFile(null);
    setChatError(null);
    setConfirmDeleteThread(false);
    setConfirmDeleteMsgId(null);
    void loadMessages(selectedThread);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedThread]);

  useEffect(() => {
    void loadMessages(selectedThread);
    if (isAdmin) {
      void loadAllThreads();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatSignal, isAdmin]);

  useEffect(() => {
    if (isAdmin && chatTab === 'all') {
      void loadAllThreads();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatTab, isAdmin]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleSelectThread = (peer: number | 'group') => {
    setSelectedThread(peer === 'group' ? { kind: 'group' } : { kind: 'direct', peerId: peer });
    setMobileChatPane('thread');
  };

  const handleSelectAdminThread = (t: ChatThreadSummary) => {
    if (t.is_group) {
      setSelectedThread({ kind: 'group' });
    } else if (t.user_a && t.user_b) {
      if (t.user_a.id === user.id) {
        setSelectedThread({ kind: 'direct', peerId: t.user_b.id });
      } else if (t.user_b.id === user.id) {
        setSelectedThread({ kind: 'direct', peerId: t.user_a.id });
      } else {
        setSelectedThread({ kind: 'monitor', userA: t.user_a, userB: t.user_b });
      }
    }
    setMobileChatPane('thread');
  };

  const handleBackToContacts = () => {
    setMobileChatPane('contacts');
    setSelectedThread(null);
    setConfirmDeleteThread(false);
    setConfirmDeleteMsgId(null);
  };

  const handleSendNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteContent.trim()) return;
    setSendingNote(true);
    try {
      await apiFetch('/api/notes', {
        method: 'POST',
        body: JSON.stringify({
          content: noteContent.trim(),
          target_user_id: isAdmin && noteTargetId ? Number(noteTargetId) : null,
        }),
      });
      setNoteContent('');
      await onRefreshNotes();
    } catch {
      // handled gracefully
    } finally {
      setSendingNote(false);
    }
  };

  const handleMarkRead = async (noteId: number) => {
    try {
      await apiFetch(`/api/notes/${noteId}/read`, { method: 'POST' });
      await onRefreshNotes();
    } catch {
      // handled gracefully
    }
  };

  const handlePickFile = (file: File | undefined) => {
    setAttachMenuOpen(false);
    setChatError(null);
    if (!file) return;
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setChatError('حجم الملف يتجاوز الحد الأقصى المسموح به (15 ميجابايت).');
      return;
    }
    setPendingFile(file);
    chatInputRef.current?.focus();
  };

  const handleReplyClick = (msg: ChatMessage) => {
    if (!selectedThread || selectedThread.kind === 'monitor') return;
    setReplyingTo(msg);
    setAttachMenuOpen(false);
    requestAnimationFrame(() => {
      chatInputRef.current?.focus();
    });
  };

  const handleDeleteMessage = async (messageId: number) => {
    if (!isAdmin || deletingMsgId !== null) return;
    setDeletingMsgId(messageId);
    setChatError(null);
    try {
      await apiFetch(`/api/chat/messages/${messageId}`, { method: 'DELETE' });
      setConfirmDeleteMsgId(null);
      if (replyingTo?.id === messageId) {
        setReplyingTo(null);
      }
      await loadMessages(selectedThread);
      await loadAllThreads();
      if (onMessagesRead) {
        await onMessagesRead();
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'تعذر حذف الرسالة');
    } finally {
      setDeletingMsgId(null);
    }
  };

  const handleDeleteCurrentThread = async () => {
    if (!isAdmin || !selectedThread || deletingThread) return;
    setDeletingThread(true);
    setChatError(null);
    try {
      let qs = '';
      if (selectedThread.kind === 'group') {
        qs = 'threadType=group';
      } else if (selectedThread.kind === 'direct') {
        qs = `userA=${user.id}&userB=${selectedThread.peerId}`;
      } else {
        qs = `userA=${selectedThread.userA.id}&userB=${selectedThread.userB.id}`;
      }
      await apiFetch(`/api/chat/threads?${qs}`, { method: 'DELETE' });
      setConfirmDeleteThread(false);
      setReplyingTo(null);
      setMessages([]);
      await loadAllThreads();
      if (onMessagesRead) {
        await onMessagesRead();
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'تعذر حذف المحادثة');
    } finally {
      setDeletingThread(false);
    }
  };

  const handleJumpToMessage = (messageId: number) => {
    const el = messageRefs.current.get(messageId);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMsgId(messageId);
    setTimeout(() => {
      setHighlightedMsgId((cur) => (cur === messageId ? null : cur));
    }, 1800);
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedThread || selectedThread.kind === 'monitor') return;
    const trimmed = chatText.trim();
    if (!trimmed && !pendingFile) return;

    const receiverId = selectedThread.kind === 'group' ? null : selectedThread.peerId;
    setSendingChat(true);
    setChatError(null);
    try {
      if (pendingFile) {
        const fd = new FormData();
        if (receiverId !== null) fd.append('receiver_id', String(receiverId));
        if (trimmed) fd.append('message', trimmed);
        if (replyingTo) fd.append('reply_to_id', String(replyingTo.id));
        fd.append('file', pendingFile);
        await apiFetch('/api/chat', {
          method: 'POST',
          body: fd,
        });
      } else {
        await apiFetch('/api/chat', {
          method: 'POST',
          body: JSON.stringify({
            receiver_id: receiverId,
            message: trimmed,
            reply_to_id: replyingTo ? replyingTo.id : null,
          }),
        });
      }

      setChatText('');
      setPendingFile(null);
      setReplyingTo(null);
      await loadMessages(selectedThread);
      if (isAdmin) {
        void loadAllThreads();
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'تعذر إرسال الرسالة، يرجى المحاولة مرة أخرى');
    } finally {
      setSendingChat(false);
    }
  };

  const adminNotes = useMemo(
    () => notes.filter((n) => n.author_role === 'SUPER_ADMIN' || n.author_role === 'ADMIN'),
    [notes]
  );
  const sellerNotes = useMemo(() => notes.filter((n) => n.author_role === 'SELLER'), [notes]);

  const formatReplySummary = (
    text: string,
    attName?: string | null,
    attType?: string | null
  ): string => {
    if (text && text.trim()) return text;
    if (attType?.startsWith('image/')) return '📷 صورة';
    if (attName) return `📎 ${attName}`;
    return 'رسالة';
  };

  const activeContactUnreadChat =
    typeof selectedPeer === 'number'
      ? chatUnread?.by_peer?.[selectedPeer] ?? 0
      : selectedPeer === 'group'
        ? chatUnread?.group_unread ?? 0
        : 0;
  const activeContactUnreadNote =
    typeof selectedPeer === 'number' ? unreadNotesByAuthor.get(selectedPeer) : undefined;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg sm:text-xl font-bold text-[#132238]">الملاحظات التشغيلية والمحادثة الفورية</h2>
        <p className="text-xs sm:text-sm text-slate-600">
          فصل كامل بين الملاحظات والتوجيهات اليومية المسجلة (Notes) وقناة الدردشة المباشرة (Live Chat).
        </p>
      </div>

      {/* Mobile & Tablet Switcher between Chat & Notes (< xl) */}
      <div className="xl:hidden grid grid-cols-2 gap-2 bg-white p-1.5 rounded-xl border border-[#E5E1D8]">
        <button
          type="button"
          onClick={() => setMobileSection('chat')}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
            mobileSection === 'chat' ? 'bg-[#132238] text-white' : 'text-[#132238] hover:bg-[#FAF8F3]'
          }`}
        >
          <MessageSquare className="w-4 h-4 shrink-0" />
          <span>المحادثة الفورية</span>
          {(chatUnread?.total_unread ?? 0) > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold font-mono-num">
              {chatUnread?.total_unread}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setMobileSection('notes')}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
            mobileSection === 'notes' ? 'bg-[#132238] text-white' : 'text-[#132238] hover:bg-[#FAF8F3]'
          }`}
        >
          <Pin className="w-4 h-4 shrink-0" />
          <span>الملاحظات</span>
          {unreadNotesCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold font-mono-num">
              {unreadNotesCount}
            </span>
          )}
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        {/* Operational Notes Panel */}
        <div
          className={`xl:col-span-5 bg-white border border-[#E5E1D8] rounded-xl flex-col overflow-hidden ${
            mobileSection === 'notes' ? 'flex' : 'hidden xl:flex'
          }`}
        >
          <div className="px-4 sm:px-5 py-4 border-b border-[#E5E1D8] bg-[#FAF8F3] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Pin className="w-4 h-4 text-[#C89B3C] shrink-0" />
              <h3 className="text-sm sm:text-base font-bold text-[#132238] truncate">الملاحظات التشغيلية والتنبيهات</h3>
              {unreadNotesCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-red-600 text-white text-[11px] font-bold font-mono-num shrink-0">
                  {unreadNotesCount} جديد
                </span>
              )}
            </div>
            <span className="text-xs text-slate-500 shrink-0">سجل اليوم</span>
          </div>

          <div className="p-4 flex-1 space-y-4 max-h-[58dvh] xl:max-h-[480px] overflow-y-auto overscroll-contain">
            {adminNotes.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-xs font-bold text-slate-500">توجيهات الإدارة</div>
                {adminNotes.map((n) => {
                  const isUnreadForMe = n.author_id !== user.id && !n.read_by_current_user;
                  const avatarUrl = n.author_avatar_url ?? userAvatarMap.get(n.author_id) ?? null;
                  return (
                    <div
                      key={n.id}
                      className={`p-3.5 rounded-xl border space-y-2 ${
                        isUnreadForMe ? 'bg-amber-50 border-amber-400' : 'bg-amber-50/70 border-amber-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                        <span className="font-bold text-[#132238] flex items-center gap-2">
                          <UserAvatar
                            name={n.author_name}
                            avatarUrl={avatarUrl}
                            size="xs"
                            hasNoteAlert={isUnreadForMe}
                          />
                          <span>
                            {n.author_name} · {n.target_user_name ? `إلى: ${n.target_user_name}` : 'عام لكل البائعين'}
                          </span>
                          {isUnreadForMe && (
                            <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold">
                              جديد
                            </span>
                          )}
                        </span>
                        <span className="font-mono-num">{formatDateTime(n.created_at)}</span>
                      </div>
                      <p className="text-sm text-[#132238] leading-relaxed">{n.content}</p>
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-xs text-slate-500 font-mono-num">
                          {isAdmin && n.read_by_names.length > 0
                            ? `تم الاطلاع: ${n.read_by_names.join('، ')}`
                            : n.read_count > 0
                              ? `تم الاطلاع (${n.read_count})`
                              : 'بانتظار الاطلاع'}
                        </span>
                        {isUnreadForMe && (
                          <button
                            type="button"
                            onClick={() => handleMarkRead(n.id)}
                            className="inline-flex items-center gap-1 px-3 py-1 bg-[#132238] text-white rounded-md text-xs font-semibold cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            تم الاطلاع
                          </button>
                        )}
                        {!isAdmin && n.read_by_current_user && (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                            <Check className="w-3.5 h-3.5" />
                            تم الاطلاع
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {sellerNotes.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-xs font-bold text-slate-500">ملاحظات وتحديثات البائعين</div>
                {sellerNotes.map((n) => {
                  const isUnreadForAdmin = isAdmin && n.author_id !== user.id && !n.read_by_current_user;
                  const avatarUrl = n.author_avatar_url ?? userAvatarMap.get(n.author_id) ?? null;
                  return (
                    <div
                      key={n.id}
                      className={`p-3.5 rounded-xl border space-y-2 ${
                        isUnreadForAdmin ? 'bg-amber-50/70 border-amber-400' : 'bg-[#FAF8F3] border-[#E5E1D8]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                        <span className="font-bold text-[#132238] flex items-center gap-2">
                          <UserAvatar
                            name={n.author_name}
                            avatarUrl={avatarUrl}
                            size="xs"
                            hasNoteAlert={isUnreadForAdmin}
                          />
                          <span>{n.author_name}</span>
                          {isUnreadForAdmin && (
                            <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold">
                              جديد
                            </span>
                          )}
                        </span>
                        <span className="font-mono-num">{formatDateTime(n.created_at)}</span>
                      </div>
                      <p className="text-sm text-[#132238] leading-relaxed">{n.content}</p>
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-xs text-slate-500">
                          {n.is_read ? 'حالة: تم الاطلاع من الإدارة' : 'مرسلة للإدارة'}
                        </span>
                        {isUnreadForAdmin && (
                          <button
                            type="button"
                            onClick={() => handleMarkRead(n.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#132238] text-white rounded-md text-xs font-semibold cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            تم الاطلاع
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {notes.length === 0 && (
              <div className="py-10 text-center text-sm text-slate-500">لا توجد ملاحظات تشغيلية اليوم.</div>
            )}
          </div>

          <form onSubmit={handleSendNote} className="p-4 border-t border-[#E5E1D8] bg-[#FAF8F3] space-y-2.5">
            {isAdmin && (
              <select
                value={noteTargetId}
                onChange={(e) => setNoteTargetId(e.target.value)}
                className="w-full px-3 py-2 border border-[#D8D3C8] rounded-lg text-xs bg-white focus:outline-none focus:border-[#132238]"
              >
                <option value="">توجيه عام (لكل البائعين)</option>
                {sellers.map((s) => (
                  <option key={s.id} value={s.id}>
                    توجيه خاص إلى: {s.name}
                  </option>
                ))}
              </select>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder={isAdmin ? 'اكتب توجيهاً أو ملاحظة للفريق...' : 'اكتب ملاحظة تشغيلية للإدارة...'}
                className="flex-1 min-w-0 px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm bg-white focus:outline-none focus:border-[#132238]"
              />
              <button
                type="submit"
                disabled={sendingNote}
                className="px-4 py-2 bg-[#132238] text-white rounded-lg text-xs font-bold hover:bg-[#1C3150] disabled:opacity-50 cursor-pointer shrink-0"
              >
                إرسال
              </button>
            </div>
          </form>
        </div>

        {/* Live Chat Panel (WhatsApp Style) */}
        <div
          ref={chatSectionRef}
          className={`xl:col-span-7 bg-white border border-[#E5E1D8] rounded-xl flex-col overflow-hidden min-h-[420px] sm:min-h-[540px] ${
            mobileSection === 'chat' ? 'flex' : 'hidden xl:flex'
          }`}
        >
          {/* Stacked Header: "المحادثة الفورية" strictly ABOVE "طاقم البازار" (which transforms to selected chat name/avatar on click) */}
          <div className="border-b border-[#E5E1D8] bg-[#FAF8F3]">
            {/* Row 1: المحادثة الفورية */}
            <div className="px-4 sm:px-5 pt-3.5 pb-2 flex items-center justify-between gap-2 border-b border-[#EFECE4]">
              <div className="flex items-center gap-2 min-w-0">
                <MessageSquare className="w-4 h-4 text-[#132238] shrink-0" />
                <h3 className="text-sm sm:text-base font-bold text-[#132238]">المحادثة الفورية</h3>
                {chatUnread && chatUnread.total_unread > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-red-600 text-white text-[11px] font-bold font-mono-num shrink-0">
                    {chatUnread.total_unread}
                  </span>
                )}
              </div>

              {onOpenAvatarSettings && (
                <button
                  type="button"
                  onClick={() => onOpenAvatarSettings('me')}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white border border-[#E5E1D8] hover:border-[#C89B3C] text-[11px] font-semibold text-[#132238] cursor-pointer shrink-0"
                  title="إعداد صورة الحساب"
                >
                  <UserAvatar name={user.name} avatarUrl={user.avatar_url} size="xs" />
                  <Camera className="w-3 h-3 text-[#9A7222]" />
                  <span className="hidden sm:inline">صورتي</span>
                </button>
              )}
            </div>

            {/* Row 2: طاقم البازار (default) -> becomes Active Chat Owner Name + Avatar upon clicking any chat */}
            <div className="px-4 sm:px-5 py-2.5 bg-white/70 space-y-2">
              <div className="flex items-center justify-between gap-2">
                {selectedThread === null ? (
                  <div className="flex items-center justify-between gap-2.5 min-w-0 flex-1">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <UserAvatar
                        name="طاقم البازار"
                        avatarUrl={chatSettings?.group_avatar_url || chatSettings?.team_avatar_url}
                        isGroup
                        size="sm"
                        onClick={isAdmin && onOpenAvatarSettings ? () => onOpenAvatarSettings('group') : undefined}
                        title={isAdmin ? 'تغيير صورة المجموعة العامة وطاقم البازار' : undefined}
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-[#132238] truncate">طاقم البازار</div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {chatTab === 'all' && isAdmin
                            ? 'سجل كافة المحادثات المباشرة والعامة'
                            : 'اضغط على أي محادثة لبدء الدردشة'}
                        </div>
                      </div>
                    </div>
                    {isAdmin && onOpenAvatarSettings && (
                      <button
                        type="button"
                        onClick={() => onOpenAvatarSettings('group')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#E5E1D8] hover:border-[#C89B3C] text-[11px] font-semibold text-[#132238] cursor-pointer shrink-0"
                        title="تغيير صورة المجموعة العامة وطاقم البازار"
                      >
                        <Camera className="w-3.5 h-3.5 text-[#9A7222]" />
                        <span className="hidden sm:inline">صورة المجموعة والطاقم</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={handleBackToContacts}
                      className="md:hidden inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[#E5E1D8] text-xs font-bold text-[#132238] shrink-0 cursor-pointer"
                      aria-label="العودة إلى طاقم البازار"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                      <span>رجوع</span>
                    </button>

                    {selectedThread.kind === 'monitor' ? (
                      <div className="flex items-center -space-x-2 space-x-reverse shrink-0">
                        <UserAvatar
                          name={selectedThread.userA.name}
                          avatarUrl={selectedThread.userA.avatar_url}
                          size="sm"
                        />
                        <UserAvatar
                          name={selectedThread.userB.name}
                          avatarUrl={selectedThread.userB.avatar_url}
                          size="sm"
                        />
                      </div>
                    ) : (
                      <UserAvatar
                        name={selectedThread.kind === 'group' ? 'المجموعة العامة' : activeContact?.name ?? 'محادثة'}
                        avatarUrl={
                          selectedThread.kind === 'group' ? chatSettings?.group_avatar_url : activeContact?.avatar_url
                        }
                        isGroup={selectedThread.kind === 'group'}
                        size="sm"
                        hasChatAlert={activeContactUnreadChat > 0}
                        hasNoteAlert={Boolean(activeContactUnreadNote)}
                        onClick={
                          selectedThread.kind === 'group' && isAdmin && onOpenAvatarSettings
                            ? () => onOpenAvatarSettings('group')
                            : undefined
                        }
                        title={selectedThread.kind === 'group' && isAdmin ? 'تغيير صورة المجموعة العامة وطاقم البازار' : undefined}
                      />
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-[#132238] truncate">
                        {selectedThread.kind === 'group'
                          ? 'المجموعة العامة'
                          : selectedThread.kind === 'monitor'
                            ? `${selectedThread.userA.name} ↔ ${selectedThread.userB.name}`
                            : activeContact?.name ?? 'محادثة'}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate flex items-center gap-1.5">
                        {selectedThread.kind === 'group' ? (
                          <span>جميع حسابات البازار</span>
                        ) : selectedThread.kind === 'monitor' ? (
                          <span className="inline-flex items-center gap-1 text-[#9A7222] font-semibold">
                            <Eye className="w-3 h-3" />
                            <span>متابعة إدارية · {messages.length} رسالة</span>
                          </span>
                        ) : activeContact ? (
                          <span>{getUserRoleDisplay(activeContact)}</span>
                        ) : null}
                      </div>
                    </div>

                    {selectedThread.kind === 'group' && isAdmin && onOpenAvatarSettings && (
                      <button
                        type="button"
                        onClick={() => onOpenAvatarSettings('group')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#E5E1D8] hover:border-[#C89B3C] text-[11px] font-semibold text-[#132238] cursor-pointer shrink-0"
                        title="تغيير صورة المجموعة العامة وطاقم البازار"
                      >
                        <Camera className="w-3.5 h-3.5 text-[#9A7222]" />
                        <span className="hidden sm:inline">صورة المجموعة والطاقم</span>
                      </button>
                    )}

                    {isAdmin && messages.length > 0 && !confirmDeleteThread && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteThread(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-red-200 hover:bg-red-50 text-[11px] font-semibold text-red-700 cursor-pointer shrink-0"
                        title="حذف هذه المحادثة بالكامل"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">حذف المحادثة</span>
                      </button>
                    )}

                    {activeContactUnreadNote && (
                      <button
                        type="button"
                        onClick={() => setMobileSection('notes')}
                        className="px-2 py-1 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-[10px] font-bold shrink-0 cursor-pointer"
                      >
                        📌 {activeContactUnreadNote.count} ملحوظة جديدة
                      </button>
                    )}
                  </div>
                )}
              </div>

              {isAdmin && selectedThread !== null && confirmDeleteThread && (
                <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-red-800">هل تريد حذف جميع رسائل ومرفقات هذه المحادثة نهائياً؟</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={deletingThread}
                      onClick={handleDeleteCurrentThread}
                      className="px-3 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                    >
                      {deletingThread ? 'جاري الحذف...' : 'تأكيد الحذف'}
                    </button>
                    <button
                      type="button"
                      disabled={deletingThread}
                      onClick={() => setConfirmDeleteThread(false)}
                      className="px-2.5 py-1 rounded-md bg-white border border-[#D8D3C8] text-[#132238] font-semibold cursor-pointer"
                    >
                      إلغاء
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex-1 grid grid-cols-1 md:grid-cols-12 min-h-0">
            {/* Contacts & Admin Archive Column */}
            <div
              className={`md:col-span-4 border-b md:border-b-0 md:border-l border-[#E5E1D8] bg-[#FAF8F3]/60 flex-col max-h-[520px] ${
                mobileChatPane === 'contacts' ? 'flex' : 'hidden md:flex'
              }`}
            >
              <div className="p-2.5 border-b border-[#E5E1D8] space-y-2">
                {isAdmin && (
                  <div className="grid grid-cols-2 gap-1 bg-white p-1 rounded-lg border border-[#E5E1D8]">
                    <button
                      type="button"
                      onClick={() => setChatTab('mine')}
                      className={`py-1.5 px-2 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                        chatTab === 'mine' ? 'bg-[#132238] text-white' : 'text-[#132238] hover:bg-[#FAF8F3]'
                      }`}
                    >
                      محادثاتي
                    </button>
                    <button
                      type="button"
                      onClick={() => setChatTab('all')}
                      className={`py-1.5 px-2 rounded-md text-[11px] font-bold transition-colors flex items-center justify-center gap-1 cursor-pointer ${
                        chatTab === 'all' ? 'bg-[#132238] text-white' : 'text-[#132238] hover:bg-[#FAF8F3]'
                      }`}
                    >
                      <ShieldCheck className="w-3 h-3 shrink-0" />
                      <span>كل المحادثات</span>
                      {allThreads.length > 0 && (
                        <span
                          className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono-num ${
                            chatTab === 'all' ? 'bg-white/20 text-white' : 'bg-[#FAF8F3] text-[#9A7222]'
                          }`}
                        >
                          {allThreads.length}
                        </span>
                      )}
                    </button>
                  </div>
                )}

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={contactSearch}
                    onChange={(e) => setContactSearch(e.target.value)}
                    placeholder={chatTab === 'all' && isAdmin ? 'بحث في كل المحادثات...' : 'بحث عن جهة اتصال...'}
                    className="w-full pr-8 pl-7 py-1.5 bg-white border border-[#D8D3C8] rounded-lg text-xs focus:outline-none focus:border-[#132238]"
                  />
                  {contactSearch && (
                    <button
                      type="button"
                      onClick={() => setContactSearch('')}
                      className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                      aria-label="مسح البحث"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {chatTab === 'all' && isAdmin ? (
                <div className="divide-y divide-[#F0EDE6] overflow-y-auto flex-1">
                  {loadingThreads && allThreads.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">جاري تحميل جميع المحادثات...</div>
                  ) : filteredThreads.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">لا توجد محادثات مسجلة حتى الآن</div>
                  ) : (
                    filteredThreads.map((t) => {
                      const isActive =
                        (t.is_group && selectedThread?.kind === 'group') ||
                        (!t.is_group &&
                          t.user_a &&
                          t.user_b &&
                          ((selectedThread?.kind === 'monitor' &&
                            ((selectedThread.userA.id === t.user_a.id && selectedThread.userB.id === t.user_b.id) ||
                              (selectedThread.userA.id === t.user_b.id && selectedThread.userB.id === t.user_a.id))) ||
                            (selectedThread?.kind === 'direct' &&
                              ((t.user_a.id === user.id && selectedThread.peerId === t.user_b.id) ||
                                (t.user_b.id === user.id && selectedThread.peerId === t.user_a.id)))));

                      const title = t.is_group
                        ? 'المجموعة العامة'
                        : `${t.user_a?.name ?? 'مستخدم'} ↔ ${t.user_b?.name ?? 'مستخدم'}`;
                      const previewBody = formatReplySummary(
                        t.last_message,
                        t.last_attachment_name,
                        t.last_attachment_type
                      );

                      return (
                        <button
                          key={t.thread_id}
                          type="button"
                          onClick={() => handleSelectAdminThread(t)}
                          className={`w-full text-right px-3.5 py-3 flex items-start gap-2.5 transition-colors cursor-pointer ${
                            isActive ? 'bg-[#132238] text-white' : 'hover:bg-white text-[#132238]'
                          }`}
                        >
                          {t.is_group ? (
                            <UserAvatar
                              name="المجموعة العامة"
                              avatarUrl={chatSettings?.group_avatar_url}
                              isGroup
                              size="md"
                            />
                          ) : (
                            <div className="flex items-center -space-x-2 space-x-reverse shrink-0 mt-0.5">
                              <UserAvatar name={t.user_a?.name ?? 'A'} avatarUrl={t.user_a?.avatar_url} size="sm" />
                              <UserAvatar name={t.user_b?.name ?? 'B'} avatarUrl={t.user_b?.avatar_url} size="sm" />
                            </div>
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-xs font-bold truncate">{title}</span>
                              <span
                                className={`text-[10px] font-mono-num shrink-0 ${
                                  isActive ? 'text-slate-300' : 'text-slate-400'
                                }`}
                              >
                                {formatTimeOnly(t.last_message_at)}
                              </span>
                            </div>
                            <div
                              className={`text-[11px] truncate mt-0.5 ${
                                isActive ? 'text-slate-300' : 'text-slate-600'
                              }`}
                            >
                              {t.last_sender_name ? `${t.last_sender_name}: ` : ''}
                              {previewBody}
                            </div>
                            <div
                              className={`text-[10px] font-mono-num mt-0.5 ${
                                isActive ? 'text-[#E5BD67]' : 'text-[#9A7222]'
                              }`}
                            >
                              {t.messages_count} رسالة
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              ) : (
                <div className="divide-y divide-[#F0EDE6] overflow-y-auto flex-1">
                  <div
                    className={`w-full flex items-center justify-between gap-2 px-3.5 py-3 transition-colors ${
                      selectedPeer === 'group' ? 'bg-[#132238] text-white' : 'hover:bg-white text-[#132238]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectThread('group')}
                      className="flex items-center gap-2.5 min-w-0 flex-1 text-right cursor-pointer"
                    >
                      <UserAvatar
                        name="المجموعة العامة"
                        avatarUrl={chatSettings?.group_avatar_url}
                        isGroup
                        size="md"
                        hasChatAlert={(chatUnread?.group_unread ?? 0) > 0}
                        badgeCount={selectedPeer !== 'group' ? chatUnread?.group_unread ?? 0 : 0}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-bold truncate">المجموعة العامة</div>
                        <div className={`text-[11px] truncate ${selectedPeer === 'group' ? 'text-slate-300' : 'text-slate-500'}`}>
                          {(chatUnread?.group_unread ?? 0) > 0 && selectedPeer !== 'group'
                            ? `${chatUnread?.group_unread} رسالة جديدة`
                            : 'جميع الحسابات'}
                        </div>
                      </div>
                    </button>
                    {isAdmin && onOpenAvatarSettings && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenAvatarSettings('group');
                        }}
                        className={`p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                          selectedPeer === 'group'
                            ? 'border-white/20 text-[#E5BD67] hover:bg-white/10'
                            : 'border-[#E5E1D8] bg-white text-[#9A7222] hover:border-[#C89B3C]'
                        }`}
                        title="تغيير صورة المجموعة العامة وطاقم البازار"
                        aria-label="تغيير صورة المجموعة العامة وطاقم البازار"
                      >
                        <Camera className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {chatContacts.map((c) => {
                    const peerUnread = chatUnread?.by_peer?.[c.id] ?? 0;
                    const noteInfo = unreadNotesByAuthor.get(c.id);
                    const avatarBadge = (selectedPeer !== c.id ? peerUnread : 0) + (noteInfo?.count ?? 0);
                    const isActive = selectedPeer === c.id;

                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => handleSelectThread(c.id)}
                        className={`w-full text-right px-3.5 py-3 flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                          isActive ? 'bg-[#132238] text-white' : 'hover:bg-white text-[#132238]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <UserAvatar
                            name={c.name}
                            avatarUrl={c.avatar_url}
                            size="md"
                            hasChatAlert={peerUnread > 0}
                            hasNoteAlert={Boolean(noteInfo)}
                            badgeCount={avatarBadge}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold truncate">{c.name}</div>
                            {noteInfo ? (
                              <div
                                className={`text-[11px] truncate font-medium ${
                                  isActive ? 'text-[#E5BD67]' : 'text-[#9A7222]'
                                }`}
                              >
                                📌 ملحوظة: {noteInfo.latestContent}
                              </div>
                            ) : peerUnread > 0 && !isActive ? (
                              <div className="text-[11px] text-emerald-700 font-semibold truncate">
                                💬 {peerUnread} رسالة جديدة
                              </div>
                            ) : (
                              <div className={`text-[11px] truncate ${isActive ? 'text-slate-300' : 'text-slate-500'}`}>
                                {getUserRoleDisplay(c)}
                              </div>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Messages Thread */}
            <div
              className={`md:col-span-8 flex-col justify-between min-h-[420px] ${
                mobileChatPane === 'thread' ? 'flex' : 'hidden md:flex'
              }`}
            >
              {selectedThread === null ? (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center bg-[#F6F5F0]/50 space-y-3">
                  <UserAvatar
                    name="طاقم البازار"
                    avatarUrl={chatSettings?.group_avatar_url || chatSettings?.team_avatar_url}
                    isGroup
                    size="xl"
                    onClick={isAdmin && onOpenAvatarSettings ? () => onOpenAvatarSettings('group') : undefined}
                    title={isAdmin ? 'تغيير صورة المجموعة العامة وطاقم البازار' : undefined}
                  />
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-[#132238]">
                      {chatTab === 'all' && isAdmin ? 'اختر محادثة للمراجعة أو الحذف' : 'اختر محادثة من طاقم البازار'}
                    </div>
                    <p className="text-xs text-slate-500 max-w-xs">
                      {chatTab === 'all' && isAdmin
                        ? 'اضغط على أي محادثة من القائمة لاستعراض جميع رسائلها أو حذف رسائل محددة أو حذف المحادثة بالكامل.'
                        : 'اضغط على اسم أي بائع أو أدمن أو اختر المجموعة العامة لبدء الدردشة، واسحب أي رسالة جانبياً للرد عليها.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectThread('group')}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold cursor-pointer"
                  >
                    <Users className="w-4 h-4 text-[#E5BD67]" />
                    <span>فتح المجموعة العامة</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex-1 p-3 sm:p-4 space-y-3 overflow-y-auto overscroll-contain max-h-[50dvh] sm:max-h-[440px] bg-[#F6F5F0]/50">
                    {messages.length === 0 ? (
                      <div className="h-full flex items-center justify-center text-sm text-slate-500 py-12">
                        {selectedThread.kind === 'monitor' ? 'لا توجد رسائل في هذه المحادثة.' : 'ابدأ المحادثة الآن...'}
                      </div>
                    ) : (
                      messages.map((m) => {
                        const isMine =
                          selectedThread.kind === 'monitor'
                            ? m.sender_id === selectedThread.userA.id
                            : m.sender_id === user.id;
                        const canReplyHere = selectedThread.kind !== 'monitor';
                        const isImageAttachment = Boolean(m.attachment_url && m.attachment_type?.startsWith('image/'));
                        const viewUrl = buildAttachmentUrl(m.attachment_url, false);
                        const downloadUrl = buildAttachmentUrl(m.attachment_url, true);
                        const isHighlighted = highlightedMsgId === m.id;
                        const senderAvatar = m.sender_avatar_url ?? userAvatarMap.get(m.sender_id) ?? null;
                        const isConfirmingDelete = confirmDeleteMsgId === m.id;

                        return (
                          <SwipeableMessageRow
                            key={m.id}
                            enabled={canReplyHere}
                            isMine={isMine}
                            onSwipeReply={() => handleReplyClick(m)}
                            setRowRef={(el) => {
                              if (el) messageRefs.current.set(m.id, el);
                              else messageRefs.current.delete(m.id);
                            }}
                          >
                            <div className="flex items-end gap-2 max-w-[90%] sm:max-w-[82%]">
                              {!isMine && (
                                <UserAvatar
                                  name={m.sender_name}
                                  avatarUrl={senderAvatar}
                                  size="xs"
                                  className="mb-1 hidden sm:inline-flex"
                                />
                              )}
                              <div
                                className={`rounded-xl px-3 py-2.5 text-sm border transition-all ${
                                  isMine
                                    ? 'bg-[#132238] text-white border-[#132238]'
                                    : 'bg-white text-[#132238] border-[#E5E1D8]'
                                } ${isHighlighted ? 'ring-2 ring-[#C89B3C] ring-offset-2' : ''}`}
                              >
                                <div className="flex items-center justify-between gap-2.5 mb-1">
                                  <span
                                    className={`text-[11px] font-bold flex items-center gap-1.5 ${
                                      isMine ? 'text-[#E5BD67]' : 'text-[#9A7222]'
                                    }`}
                                  >
                                    {!isMine && (
                                      <UserAvatar
                                        name={m.sender_name}
                                        avatarUrl={senderAvatar}
                                        size="xs"
                                        className="sm:hidden"
                                      />
                                    )}
                                    <span>{m.sender_id === user.id ? 'أنت' : m.sender_name}</span>
                                  </span>

                                  <div className="flex items-center gap-1 shrink-0">
                                    {canReplyHere && (
                                      <button
                                        type="button"
                                        onClick={() => handleReplyClick(m)}
                                        className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded transition-colors cursor-pointer ${
                                          isMine
                                            ? 'text-slate-300 hover:bg-white/10 hover:text-white'
                                            : 'text-slate-500 hover:bg-[#FAF8F3] hover:text-[#132238]'
                                        }`}
                                        title="اسحب الرسالة أو اضغط للرد"
                                      >
                                        <Reply className="w-3 h-3" />
                                        <span>رد</span>
                                      </button>
                                    )}

                                    {isAdmin &&
                                      (isConfirmingDelete ? (
                                        <div className="inline-flex items-center gap-1">
                                          <button
                                            type="button"
                                            disabled={deletingMsgId === m.id}
                                            onClick={() => handleDeleteMessage(m.id)}
                                            className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50"
                                          >
                                            {deletingMsgId === m.id ? '...' : 'حذف'}
                                          </button>
                                          <button
                                            type="button"
                                            disabled={deletingMsgId === m.id}
                                            onClick={() => setConfirmDeleteMsgId(null)}
                                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                                              isMine ? 'bg-white/15 text-slate-200' : 'bg-[#FAF8F3] text-slate-600'
                                            }`}
                                          >
                                            إلغاء
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteMsgId(m.id)}
                                          className={`p-1 rounded transition-colors cursor-pointer ${
                                            isMine
                                              ? 'text-slate-300 hover:bg-red-500/20 hover:text-red-200'
                                              : 'text-slate-400 hover:bg-red-50 hover:text-red-600'
                                          }`}
                                          title="حذف هذه الرسالة"
                                          aria-label="حذف الرسالة"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                        </button>
                                      ))}
                                  </div>
                                </div>

                                {/* Quoted Reply Preview Card inside bubble */}
                                {m.reply_to && (
                                  <button
                                    type="button"
                                    onClick={() => handleJumpToMessage(m.reply_to!.id)}
                                    className={`w-full text-right mb-2 px-2.5 py-1.5 rounded-lg border-r-4 border-[#C89B3C] text-xs cursor-pointer block ${
                                      isMine ? 'bg-white/10 text-slate-200' : 'bg-[#F6F5F0] text-[#132238]'
                                    }`}
                                  >
                                    <div className="font-bold text-[11px] text-[#E5BD67] truncate">
                                      {m.reply_to.sender_id === user.id ? 'أنت' : m.reply_to.sender_name}
                                    </div>
                                    <div className="truncate opacity-90">
                                      {formatReplySummary(
                                        m.reply_to.message,
                                        m.reply_to.attachment_name,
                                        m.reply_to.attachment_type
                                      )}
                                    </div>
                                  </button>
                                )}

                                {/* Image Attachment */}
                                {isImageAttachment && viewUrl && (
                                  <div className="mb-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setLightboxImage({
                                          url: viewUrl,
                                          downloadUrl,
                                          name: m.attachment_name || 'صورة',
                                        })
                                      }
                                      className="block rounded-lg overflow-hidden border border-white/15 cursor-pointer"
                                    >
                                      <img
                                        src={viewUrl}
                                        alt={m.attachment_name || 'صورة مرفقة'}
                                        className="max-h-56 w-auto max-w-full object-cover"
                                        loading="lazy"
                                      />
                                    </button>
                                  </div>
                                )}

                                {/* File / Document Attachment */}
                                {!isImageAttachment && m.attachment_url && (
                                  <a
                                    href={downloadUrl}
                                    download={m.attachment_name || 'attachment'}
                                    className={`mb-2 flex items-center justify-between gap-2.5 p-2.5 rounded-lg border text-xs transition-colors ${
                                      isMine
                                        ? 'bg-white/10 border-white/15 hover:bg-white/15 text-white'
                                        : 'bg-[#FAF8F3] border-[#E5E1D8] hover:bg-[#F2EFE8] text-[#132238]'
                                    }`}
                                  >
                                    <div className="flex items-center gap-2 min-w-0">
                                      <FileText className="w-4 h-4 text-[#C89B3C] shrink-0" />
                                      <div className="min-w-0">
                                        <div className="font-semibold truncate">{m.attachment_name || 'ملف مرفق'}</div>
                                        {m.attachment_size ? (
                                          <div
                                            className={`text-[10px] font-mono-num ${
                                              isMine ? 'text-slate-300' : 'text-slate-500'
                                            }`}
                                          >
                                            {formatBytes(m.attachment_size)}
                                          </div>
                                        ) : null}
                                      </div>
                                    </div>
                                    <Download className="w-4 h-4 shrink-0" />
                                  </a>
                                )}

                                {m.message && (
                                  <p className="leading-relaxed whitespace-pre-wrap break-words">{m.message}</p>
                                )}

                                <div
                                  className={`text-[10px] font-mono-num mt-1 ${
                                    isMine ? 'text-slate-300' : 'text-slate-400'
                                  }`}
                                >
                                  {formatTimeOnly(m.created_at)}
                                </div>
                              </div>
                            </div>
                          </SwipeableMessageRow>
                        );
                      })
                    )}
                    <div ref={chatEndRef} />
                  </div>

                  {/* Composer Area with Quoted Reply + Attachment Preview + Paperclip */}
                  {selectedThread.kind === 'monitor' ? (
                    <div className="border-t border-[#E5E1D8] bg-[#FAF8F3] px-4 py-3 text-xs text-slate-600 flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Eye className="w-4 h-4 text-[#9A7222] shrink-0" />
                        <span>وضع المتابعة الإدارية: محادثة خاصة بين {selectedThread.userA.name} و {selectedThread.userB.name}</span>
                      </span>
                    </div>
                  ) : (
                    <div className="border-t border-[#E5E1D8] bg-white">
                      {chatError && (
                        <div className="px-3 py-2 bg-red-50 border-b border-red-200 text-xs text-red-700 flex items-center justify-between gap-2">
                          <span>{chatError}</span>
                          <button type="button" onClick={() => setChatError(null)} className="cursor-pointer">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}

                      {replyingTo && (
                        <div className="px-3 py-2 bg-[#FAF8F3] border-b border-[#E5E1D8] flex items-center justify-between gap-2">
                          <div className="border-r-4 border-[#C89B3C] pr-2.5 min-w-0 flex-1">
                            <div className="text-[11px] font-bold text-[#9A7222] truncate">
                              الرد على: {replyingTo.sender_id === user.id ? 'نفسك' : replyingTo.sender_name}
                            </div>
                            <div className="text-xs text-slate-600 truncate">
                              {formatReplySummary(
                                replyingTo.message,
                                replyingTo.attachment_name,
                                replyingTo.attachment_type
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setReplyingTo(null)}
                            className="p-1 text-slate-400 hover:text-[#132238] cursor-pointer shrink-0"
                            aria-label="إلغاء الرد"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      )}

                      {pendingFile && (
                        <div className="px-3 py-2 bg-[#FAF8F3] border-b border-[#E5E1D8] flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {pendingPreviewUrl ? (
                              <img
                                src={pendingPreviewUrl}
                                alt={pendingFile.name}
                                className="w-11 h-11 rounded-lg object-cover border border-[#D8D3C8] shrink-0"
                              />
                            ) : (
                              <div className="w-10 h-10 rounded-lg bg-[#132238]/10 flex items-center justify-center text-[#132238] shrink-0">
                                <FileText className="w-5 h-5" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-[#132238] truncate">{pendingFile.name}</div>
                              <div className="text-[11px] text-slate-500 font-mono-num">{formatBytes(pendingFile.size)}</div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setPendingFile(null)}
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer shrink-0"
                            aria-label="إزالة المرفق"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      )}

                      <form onSubmit={handleSendChat} className="p-2.5 sm:p-3 flex items-center gap-2">
                        {/* Hidden file inputs for Paperclip menu */}
                        <input
                          ref={imageInputRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            handlePickFile(e.target.files?.[0]);
                            e.target.value = '';
                          }}
                        />
                        <input
                          ref={fileInputRef}
                          type="file"
                          className="hidden"
                          onChange={(e) => {
                            handlePickFile(e.target.files?.[0]);
                            e.target.value = '';
                          }}
                        />

                        {/* WhatsApp-style Paperclip Attachment Button */}
                        <div ref={attachMenuRef} className="relative shrink-0">
                          <button
                            type="button"
                            onClick={() => setAttachMenuOpen((o) => !o)}
                            className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                              attachMenuOpen || pendingFile
                                ? 'bg-[#FAF8F3] border-[#C89B3C] text-[#132238]'
                                : 'border-[#D8D3C8] text-slate-600 hover:text-[#132238] hover:bg-[#FAF8F3]'
                            }`}
                            title="إرفاق صورة أو ملف"
                            aria-label="إرفاق صورة أو ملف"
                          >
                            <Paperclip className="w-4 h-4" />
                          </button>

                          {attachMenuOpen && (
                            <div className="absolute bottom-full right-0 mb-2 w-48 bg-white border border-[#E5E1D8] rounded-xl shadow-lg z-30 overflow-hidden divide-y divide-[#F0EDE6]">
                              <button
                                type="button"
                                onClick={() => imageInputRef.current?.click()}
                                className="w-full text-right px-3.5 py-2.5 text-xs font-semibold text-[#132238] hover:bg-[#FAF8F3] flex items-center gap-2.5 cursor-pointer"
                              >
                                <ImageIcon className="w-4 h-4 text-[#C89B3C]" />
                                <span>صورة (معرض / كاميرا)</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => fileInputRef.current?.click()}
                                className="w-full text-right px-3.5 py-2.5 text-xs font-semibold text-[#132238] hover:bg-[#FAF8F3] flex items-center gap-2.5 cursor-pointer"
                              >
                                <FileText className="w-4 h-4 text-[#132238]" />
                                <span>ملف أو مستند</span>
                              </button>
                            </div>
                          )}
                        </div>

                        <input
                          ref={chatInputRef}
                          type="text"
                          value={chatText}
                          onChange={(e) => setChatText(e.target.value)}
                          placeholder={pendingFile ? 'أضف تعليقاً مع المرفق (اختياري)...' : 'اكتب رسالتك هنا...'}
                          className="flex-1 min-w-0 px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm focus:outline-none focus:border-[#132238]"
                        />

                        <button
                          type="submit"
                          disabled={sendingChat || (!chatText.trim() && !pendingFile)}
                          className="inline-flex items-center gap-1.5 px-3.5 sm:px-4 py-2 bg-[#132238] hover:bg-[#1C3150] text-white rounded-lg text-xs font-bold disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">{sendingChat ? 'جاري الإرسال...' : 'إرسال'}</span>
                        </button>
                      </form>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Image Lightbox Modal */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-[70] bg-black/80 flex flex-col items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="max-w-3xl w-full flex items-center justify-between gap-3 text-white mb-3"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="text-xs sm:text-sm font-bold truncate">{lightboxImage.name}</span>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={lightboxImage.downloadUrl}
                download={lightboxImage.name}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#C89B3C] text-[#132238] text-xs font-bold"
              >
                <Download className="w-3.5 h-3.5" />
                تحميل
              </a>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <img
            src={lightboxImage.url}
            alt={lightboxImage.name}
            className="max-h-[80vh] max-w-full rounded-xl object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
};
