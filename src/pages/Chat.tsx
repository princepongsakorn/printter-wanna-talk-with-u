import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { doc, onSnapshot } from "firebase/firestore";
import { useAuth } from "../contexts/AuthContext";
import { db } from "../lib/firebase";
import { markRead, newMessageId, sendMessageWithId, subscribeMessages } from "../lib/chat";
import { acceptFriendship, otherUidOf } from "../lib/friends";
import {
  formatLastSeen,
  subscribePresence,
  type PresenceState,
} from "../lib/presence";
import { createTypingController, subscribeTyping } from "../lib/typing";
import {
  canSend,
  hasAccepted,
  type Friendship,
  type Message,
  type ReplyTo,
} from "../lib/types";
import {
  formatDateSeparator,
  formatTime,
  shouldShowDateSeparator,
} from "../lib/time";
import { Avatar } from "../components/Avatar";
import { Spinner } from "../components/Spinner";
import { SwipeToReply } from "../components/SwipeToReply";

const PAGE_SIZE = 30;

/**
 * A pending (optimistic) outgoing message that hasn't yet been confirmed by
 * the snapshot. Carries the same shape as Message but with optional server
 * fields and an extra `status` discriminator.
 */
type PendingMessage = {
  id: string;
  senderUid: string;
  text: string;
  /** Local timestamp used purely for ordering in the UI before the server
   * timestamp resolves. Not persisted. */
  localCreatedAt: number;
  status: "sending" | "failed";
  replyTo?: ReplyTo;
};

/**
 * What the MessagesList renders — either a real (server) Message or a
 * pending one. Status badges branch off the optional `pending` field.
 */
type DisplayMessage = {
  id: string;
  senderUid: string;
  text: string;
  /** Epoch millis (RTDB server timestamp). Absent on pending placeholders. */
  createdAt?: number;
  readBy?: Record<string, number>;
  replyTo?: ReplyTo;
  pending?: { status: "sending" | "failed" };
};

export function ChatPage() {
  const { pairId = "" } = useParams<{ pairId: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [friendship, setFriendship] = useState<Friendship | null>(null);
  const [friendshipLoading, setFriendshipLoading] = useState(true);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(true);
  const [msgLimit, setMsgLimit] = useState(PAGE_SIZE);
  const [reachedTop, setReachedTop] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [otherPresence, setOtherPresence] = useState<PresenceState | null>(null);
  const [otherIsTyping, setOtherIsTyping] = useState(false);
  // The message currently selected to reply to (shown above the composer).
  const [replyTarget, setReplyTarget] = useState<DisplayMessage | null>(null);
  // Briefly flashed after tapping a quote to jump to the original message.
  const [highlightId, setHighlightId] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const typingRef = useRef<ReturnType<typeof createTypingController> | null>(null);
  // When we bump msgLimit to load older, we record the scrollHeight BEFORE the
  // prepend fires so the next render can restore scrollTop such that the user
  // stays on the same visible message. Cleared after the adjustment applies.
  const pendingScrollAnchorRef = useRef<number | null>(null);
  const prevMessagesRef = useRef<DisplayMessage[]>([]);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [input]);

  // Subscribe to friendship doc to get other user info + validate access
  useEffect(() => {
    if (!pairId || !user) return;
    const unsub = onSnapshot(
      doc(db, "friendships", pairId),
      (snap) => {
        if (!snap.exists()) {
          setFriendship(null);
          setFriendshipLoading(false);
          return;
        }
        const data = snap.data() as Omit<Friendship, "id">;
        if (!data.users.includes(user.uid)) {
          setFriendship(null);
        } else {
          setFriendship({ id: snap.id, ...data } as Friendship);
        }
        setFriendshipLoading(false);
      },
      (err) => {
        console.error("friendship subscribe failed", err);
        setFriendship(null);
        setFriendshipLoading(false);
      },
    );
    return unsub;
  }, [pairId, user]);

  // Reset pagination state when the conversation changes.
  useEffect(() => {
    setMsgLimit(PAGE_SIZE);
    setReachedTop(false);
    setLoadingOlder(false);
    setMessages([]);
    setLoadingMessages(true);
    setPending([]);
    setReplyTarget(null);
    setHighlightId(null);
    prevMessagesRef.current = [];
    pendingScrollAnchorRef.current = null;
  }, [pairId]);

  // Whenever a server snapshot arrives, drop any pending entries whose id
  // now exists in the server messages — that means the write succeeded and
  // the real bubble has taken over.
  useEffect(() => {
    if (messages.length === 0) return;
    setPending((prev) => {
      if (prev.length === 0) return prev;
      const serverIds = new Set(messages.map((m) => m.id));
      const next = prev.filter((p) => !serverIds.has(p.id));
      return next.length === prev.length ? prev : next;
    });
  }, [messages]);

  // Merged view: server messages (with timestamps and read receipts) followed
  // by any optimistic placeholders that haven't been confirmed yet. We
  // defensively dedup by id in case a pending entry slipped past the cleanup
  // effect for a render frame. Defined BEFORE the scroll useLayoutEffect so
  // its dependency array can reference it.
  const displayMessages = useMemo<DisplayMessage[]>(() => {
    const serverIds = new Set(messages.map((m) => m.id));
    const pendingNotInServer = pending.filter((p) => !serverIds.has(p.id));
    return [
      ...messages.map((m) => ({
        id: m.id,
        senderUid: m.senderUid,
        text: m.text,
        createdAt: m.createdAt,
        readBy: m.readBy,
        replyTo: m.replyTo,
      })),
      ...pendingNotInServer.map((p) => ({
        id: p.id,
        senderUid: p.senderUid,
        text: p.text,
        replyTo: p.replyTo,
        pending: { status: p.status },
      })),
    ];
  }, [messages, pending]);

  // Subscribe to messages. Re-subscribes whenever msgLimit grows so realtime
  // updates cover every visible message (important for read receipts).
  useEffect(() => {
    if (!pairId || !user || !friendship) return;
    const unsub = subscribeMessages(
      pairId,
      (items, top) => {
        setMessages(items);
        setReachedTop(top);
        setLoadingMessages(false);
        setLoadingOlder(false);
      },
      msgLimit,
    );
    return unsub;
  }, [pairId, user, friendship, msgLimit]);

  // Scroll management:
  //  - First-ever load for this conversation -> jump to bottom.
  //  - New message appended at the bottom -> scroll to bottom (follow). This
  //    fires for both server messages and optimistic pending bubbles, so the
  //    user always sees their just-sent message immediately.
  //  - Older messages prepended (msgLimit bumped) -> restore scroll offset so
  //    the message the user was looking at stays visually anchored.
  useLayoutEffect(() => {
    const prev = prevMessagesRef.current;
    const curr = displayMessages;
    prevMessagesRef.current = curr;
    if (curr.length === 0) return;

    // Older messages prepended for pagination.
    if (pendingScrollAnchorRef.current != null) {
      const el = scrollRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight - pendingScrollAnchorRef.current;
      }
      pendingScrollAnchorRef.current = null;
      return;
    }

    // First paint for this conversation — jump to bottom without animation.
    if (prev.length === 0) {
      endRef.current?.scrollIntoView({ behavior: "auto" });
      return;
    }

    // New message appended at the bottom — follow it.
    const prevLastId = prev[prev.length - 1]?.id;
    const currLastId = curr[curr.length - 1]?.id;
    if (prevLastId !== currLastId) {
      endRef.current?.scrollIntoView({ behavior: "auto" });
    }
  }, [displayMessages]);

  // A failed send adds Retry/Discard under the last bubble — keep them in view.
  useLayoutEffect(() => {
    if (pending.some((p) => p.status === "failed")) {
      endRef.current?.scrollIntoView({ behavior: "auto" });
    }
  }, [pending]);

  // Typing bubble appears -> keep the view pinned to the bottom.
  useLayoutEffect(() => {
    if (otherIsTyping) endRef.current?.scrollIntoView({ behavior: "auto" });
  }, [otherIsTyping]);

  // Clear the highlight timer on unmount.
  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Scroll-up trigger for loading older messages.
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (loadingOlder || reachedTop || loadingMessages) return;
    if (messages.length < msgLimit) return; // nothing more to load
    if (el.scrollTop <= 80) {
      pendingScrollAnchorRef.current = el.scrollHeight - el.scrollTop;
      setLoadingOlder(true);
      setMsgLimit((n) => n + PAGE_SIZE);
    }
  };

  // Mark unread messages as read
  useEffect(() => {
    if (!user || !pairId || messages.length === 0) return;
    const unread = messages
      .filter((m) => m.senderUid !== user.uid && !m.readBy?.[user.uid])
      .map((m) => m.id);
    if (unread.length > 0) {
      markRead(user.uid, pairId, unread).catch(() => {});
    }
  }, [messages, user, pairId]);

  const otherUid = useMemo(
    () => (friendship && user ? otherUidOf(friendship, user.uid) : null),
    [friendship, user],
  );
  const otherInfo = friendship && otherUid ? friendship.userInfo?.[otherUid] : null;
  const otherName = otherInfo?.displayName ?? otherInfo?.email ?? "เพื่อน";
  const otherIsAnon = !!otherInfo?.isAnonymous;
  const iCanSend = friendship && user ? canSend(friendship, user.uid) : false;
  const theyAccepted =
    friendship && otherUid ? hasAccepted(friendship, otherUid) : false;

  // Subscribe to other user's presence
  useEffect(() => {
    if (!otherUid) return;
    const unsub = subscribePresence(otherUid, setOtherPresence);
    return unsub;
  }, [otherUid]);

  // Subscribe to other user's typing state
  useEffect(() => {
    if (!pairId || !otherUid) return;
    const unsub = subscribeTyping(pairId, otherUid, setOtherIsTyping);
    return unsub;
  }, [pairId, otherUid]);

  // Create typing controller for me, clean up on unmount
  useEffect(() => {
    if (!pairId || !user) return;
    typingRef.current = createTypingController(pairId, user.uid);
    return () => {
      typingRef.current?.dispose();
      typingRef.current = null;
    };
  }, [pairId, user]);

  if (!user) return null;

  if (friendshipLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (!friendship || !otherUid) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center">
        <p className="text-slate-500 dark:text-slate-400">ไม่พบห้องแชทนี้</p>
        <Link to="/" className="mt-4 text-brand-700 hover:underline dark:text-sky-400">
          กลับไปหน้าแชท
        </Link>
      </div>
    );
  }

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text) return;
    setError(null);
    setInput("");
    typingRef.current?.stop();

    // Capture and clear the reply target before the async send.
    const reply: ReplyTo | undefined = replyTarget
      ? {
          messageId: replyTarget.id,
          senderUid: replyTarget.senderUid,
          text: replyTarget.text,
        }
      : undefined;
    setReplyTarget(null);

    // Optimistic insert: the bubble appears immediately with status
    // "กำลังส่ง". The send button re-enables instantly because it is gated
    // only by `input` content — never by an in-flight request.
    const id = newMessageId(pairId);
    const placeholder: PendingMessage = {
      id,
      senderUid: user.uid,
      text,
      localCreatedAt: Date.now(),
      status: "sending",
      replyTo: reply,
    };
    setPending((prev) => [...prev, placeholder]);

    sendMessageWithId(user, otherUid, id, text, reply).catch((err) => {
      console.warn("send failed", err);
      setPending((prev) =>
        prev.map((p) => (p.id === id ? { ...p, status: "failed" } : p)),
      );
    });
  };

  const handleRetry = (id: string) => {
    const target = pending.find((p) => p.id === id);
    if (!target) return;
    setPending((prev) =>
      prev.map((p) => (p.id === id ? { ...p, status: "sending" } : p)),
    );
    sendMessageWithId(user, otherUid, id, target.text, target.replyTo).catch(
      (err) => {
        console.warn("retry failed", err);
        setPending((prev) =>
          prev.map((p) => (p.id === id ? { ...p, status: "failed" } : p)),
        );
      },
    );
  };

  const handleDiscardPending = (id: string) => {
    setPending((prev) => prev.filter((p) => p.id !== id));
  };

  // Swiping a bubble selects it as the reply target and focuses the composer.
  const handleStartReply = (m: DisplayMessage) => {
    setReplyTarget(m);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  // Tapping a quote scrolls to the original message and flashes it.
  const handleJumpTo = (messageId: string) => {
    const el = document.getElementById(`msg-${messageId}`);
    if (!el) return; // original is outside the loaded window — ignore
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
    setHighlightId(messageId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightId((cur) => (cur === messageId ? null : cur));
    }, 1600);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    setInput(value);
    if (value.trim()) {
      typingRef.current?.ping();
    } else {
      typingRef.current?.stop();
    }
  };

  const handleAccept = async () => {
    if (!pairId || !user || accepting) return;
    setAccepting(true);
    setError(null);
    try {
      await acceptFriendship(user, pairId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "รับเพื่อนไม่สำเร็จ");
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-slate-50 dark:bg-slate-950">
      <header className="safe-top sticky top-0 z-10 border-b border-slate-100 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-3 px-2 py-2">
          <button
            type="button"
            onClick={() => navigate("/")}
            className="flex h-11 w-11 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            aria-label="ย้อนกลับ"
          >
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
          <div className="relative">
            <Avatar name={otherName} photoURL={otherInfo?.photoURL} size={36} />
            {otherPresence?.state === "online" && (
              <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-emerald-500 dark:border-slate-900" />
            )}
          </div>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="flex items-center gap-1.5">
              <h1 className="truncate font-semibold">{otherName}</h1>
              {otherIsAnon && <StatusChip tone="slate">anonymous</StatusChip>}
              {iCanSend && !theyAccepted && (
                <StatusChip tone="amber">ยังไม่ได้รับเพื่อน</StatusChip>
              )}
            </div>
            <div className="truncate text-xs text-slate-500 dark:text-slate-400">
              {otherPresence?.state === "online"
                ? "ออนไลน์"
                : otherPresence?.lastChanged
                  ? `ออนไลน์ล่าสุด ${formatLastSeen(otherPresence.lastChanged)}`
                  : otherInfo?.email}
            </div>
          </div>
        </div>
      </header>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        aria-label="ข้อความ"
        className="flex-1 overflow-y-auto overscroll-contain px-3 py-4"
      >
        {loadingMessages ? (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        ) : displayMessages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-slate-500 dark:text-slate-400">
            <p className="text-sm">ยังไม่มีข้อความ ทักทายกันได้เลย</p>
          </div>
        ) : (
          <>
            {loadingOlder ? (
              <div className="flex items-center justify-center py-2">
                <Spinner className="h-4 w-4 border-[1.5px]" />
              </div>
            ) : reachedTop ? (
              <div className="py-2 text-center text-xs text-slate-500 dark:text-slate-400">
                จุดเริ่มต้นของการสนทนา
              </div>
            ) : null}
            <MessagesList
              messages={displayMessages}
              myUid={user.uid}
              otherUid={otherUid}
              otherName={otherName}
              canReply={iCanSend}
              highlightId={highlightId}
              onRetry={handleRetry}
              onDiscard={handleDiscardPending}
              onStartReply={handleStartReply}
              onJump={handleJumpTo}
            />
          </>
        )}
        {otherIsTyping && <TypingBubble />}
        <div ref={endRef} />
      </div>

      {error && (
        <div className="px-4 pb-2 text-sm text-rose-600 dark:text-rose-400" role="alert">
          {error}
        </div>
      )}

      {iCanSend ? (
        <form
          onSubmit={handleSend}
          className="sticky bottom-0 border-t border-slate-100 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900"
        >
          {replyTarget && (
            <div className="mb-2 flex items-stretch gap-2 rounded-xl bg-slate-100 px-2 py-1.5 dark:bg-slate-800">
              <span className="w-[3px] shrink-0 rounded-full bg-brand-500" />
              <div className="min-w-0 flex-1 py-0.5">
                <div className="text-xs font-semibold text-brand-700 dark:text-sky-400">
                  ตอบกลับ{" "}
                  {replyTarget.senderUid === user.uid ? "ตัวเอง" : otherName}
                </div>
                <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                  {replyTarget.text}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReplyTarget(null)}
                className="flex h-11 w-11 shrink-0 items-center justify-center self-center rounded-full text-slate-500 hover:bg-slate-200 dark:text-slate-400 dark:hover:bg-slate-700"
                aria-label="ยกเลิกการตอบกลับ"
              >
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea
              ref={inputRef}
              value={input}
              onChange={handleInputChange}
              onBlur={() => typingRef.current?.stop()}
              name="message"
              aria-label="ข้อความ"
              onKeyDown={(e) => {
                // Touch keyboards have no Shift+Enter, so Return adds a line there.
                if (window.matchMedia("(pointer: coarse)").matches) return;
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend(e as unknown as React.FormEvent);
                }
              }}
              rows={1}
              placeholder="พิมพ์ข้อความ…"
              className="max-h-32 min-h-11 flex-1 resize-none rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-base outline-none ring-brand-500 focus:bg-white focus:ring-2 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-800"
            />
            <button
              type="submit"
              // Keep the keyboard open when tapping send.
              onPointerDown={(e) => e.preventDefault()}
              disabled={!input.trim()}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand-700 text-white shadow-sm transition-colors hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-40"
              aria-label="ส่ง"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden>
                <path d="M3.4 20.3L21 12 3.4 3.7 3 10l12 2-12 2 .4 6.3z" />
              </svg>
            </button>
          </div>
        </form>
      ) : (
        <div className="sticky bottom-0 border-t border-slate-100 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
          <p className="mb-2 text-center text-sm text-slate-600 dark:text-slate-400">
            {otherIsAnon
              ? `${otherName} ส่งข้อความมาแบบ anonymous — กดรับเพื่อนเพื่อตอบกลับ`
              : `${otherName} เพิ่มคุณเป็นเพื่อน — กดรับเพื่อนเพื่อตอบกลับ`}
          </p>
          <button
            type="button"
            onClick={handleAccept}
            disabled={accepting}
            className="w-full rounded-xl bg-brand-700 px-4 py-3 font-medium text-white shadow-sm transition hover:bg-brand-800 disabled:opacity-60"
          >
            {accepting ? "กำลังรับ…" : "รับเพื่อน"}
          </button>
        </div>
      )}
    </div>
  );
}

function StatusChip({
  tone,
  children,
}: {
  tone: "slate" | "amber" | "rose";
  children: React.ReactNode;
}) {
  const toneClass =
    tone === "amber"
      ? "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-800"
      : tone === "rose"
        ? "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:ring-rose-800"
        : "bg-slate-100 text-slate-600 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700";
  return (
    <span
      className={`shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium ring-1 ${toneClass}`}
    >
      {children}
    </span>
  );
}

/**
 * The faded quote block rendered inside a bubble that is a reply. Tapping it
 * jumps to (and flashes) the original message.
 */
function ReplyQuote({
  replyTo,
  mine,
  myUid,
  otherName,
  onJump,
}: {
  replyTo: ReplyTo;
  mine: boolean;
  myUid: string;
  otherName: string;
  onJump: (messageId: string) => void;
}) {
  const quotedMine = replyTo.senderUid === myUid;
  const who = quotedMine ? "คุณ" : otherName;
  return (
    <button
      type="button"
      onClick={() => onJump(replyTo.messageId)}
      className={`mb-1 flex w-full items-stretch gap-1.5 overflow-hidden rounded-md py-0.5 pl-1.5 pr-2 text-left ${
        mine ? "bg-black/20" : "bg-slate-100 dark:bg-slate-700/70"
      }`}
    >
      <span
        className={`w-[3px] shrink-0 rounded-full ${
          mine ? "bg-white/80" : "bg-sky-400"
        }`}
      />
      <span className="min-w-0 py-0.5">
        <span
          className={`block text-xs font-semibold leading-tight ${
            mine ? "text-white/90" : "text-brand-700 dark:text-sky-300"
          }`}
        >
          {who}
        </span>
        <span
          className={`block truncate text-[12px] leading-snug ${
            mine ? "text-white/90" : "text-slate-500 dark:text-slate-400"
          }`}
        >
          {replyTo.text}
        </span>
      </span>
    </button>
  );
}

function MessagesList({
  messages,
  myUid,
  otherUid,
  otherName,
  canReply,
  highlightId,
  onRetry,
  onDiscard,
  onStartReply,
  onJump,
}: {
  messages: DisplayMessage[];
  myUid: string;
  otherUid: string;
  otherName: string;
  canReply: boolean;
  highlightId: string | null;
  onRetry: (id: string) => void;
  onDiscard: (id: string) => void;
  onStartReply: (m: DisplayMessage) => void;
  onJump: (messageId: string) => void;
}) {
  return (
    <ul className="space-y-1">
      {messages.map((m, idx) => {
        const prev = idx > 0 ? messages[idx - 1] : undefined;
        const next = idx < messages.length - 1 ? messages[idx + 1] : undefined;
        const isMine = m.senderUid === myUid;
        const showDateSep = shouldShowDateSeparator(prev?.createdAt, m.createdAt);
        const sameAsNext = next?.senderUid === m.senderUid;
        const sameAsPrev = prev?.senderUid === m.senderUid && !showDateSep;
        const isLastFromMe = isMine && !sameAsNext;
        const readByOther = !!m.readBy?.[otherUid];
        const isPending = !!m.pending;
        const isFailed = m.pending?.status === "failed";
        const isHighlighted = highlightId === m.id;
        const showMeta =
          !sameAsNext ||
          isPending ||
          (next?.createdAt ?? 0) - (m.createdAt ?? 0) > 5 * 60_000;

        // Status text for my own bubbles. Priority:
        //   failed  -> ส่งไม่สำเร็จ
        //   sending -> กำลังส่ง
        //   read    -> อ่านแล้ว
        //   sent    -> ส่งแล้ว (only on the last bubble in a streak)
        let statusLabel: string | null = null;
        if (isMine) {
          if (isFailed) statusLabel = "ส่งไม่สำเร็จ";
          else if (isPending) statusLabel = "กำลังส่ง";
          else if (isLastFromMe) statusLabel = readByOther ? "อ่านแล้ว" : "ส่งแล้ว";
        }

        const bubbleTone = isMine
          ? isFailed
            ? "bg-rose-700 text-white"
            : "bg-brand-700 text-white"
          : "bg-white text-slate-900 dark:bg-slate-800 dark:text-slate-100";
        // The highlight ring (jump-to-original flash) replaces the resting ring.
        const ringClass = isHighlighted
          ? "ring-2 ring-sky-400"
          : isMine
            ? ""
            : "ring-1 ring-slate-200 dark:ring-slate-700";

        return (
          <li key={m.id} id={`msg-${m.id}`}>
            {showDateSep && (
              <div className="my-3 flex items-center justify-center">
                <span className="rounded-full bg-slate-200/70 px-3 py-1 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {formatDateSeparator(m.createdAt)}
                </span>
              </div>
            )}
            <div
              className={`group relative flex items-center gap-1 ${isMine ? "flex-row-reverse" : ""}`}
            >
              <SwipeToReply
                mine={isMine}
                enabled={canReply && !isPending}
                onReply={() => onStartReply(m)}
                className="max-w-[80%]"
              >
                <div
                  className={`break-words px-3.5 py-2 text-base leading-relaxed shadow-sm transition-shadow ${bubbleTone} ${ringClass} ${
                    isPending && !isFailed ? "opacity-70" : ""
                  } ${bubbleRadius(isMine, sameAsPrev, sameAsNext)}`}
                >
                  {m.replyTo && (
                    <ReplyQuote
                      replyTo={m.replyTo}
                      mine={isMine}
                      myUid={myUid}
                      otherName={otherName}
                      onJump={onJump}
                    />
                  )}
                  <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</div>
                  {showMeta && (
                  <div
                    className={`mt-0.5 flex items-center gap-1 text-xs ${
                      isMine ? "text-white/90 justify-end" : "text-slate-500 dark:text-slate-400"
                    }`}
                  >
                    <span>{formatTime(m.createdAt)}</span>
                    {statusLabel && <span>{statusLabel}</span>}
                  </div>
                  )}
                </div>
              </SwipeToReply>
              {canReply && !isPending && (
                // Swipe is the touch shortcut; this covers mouse, keyboard
                // and screen readers.
                <button
                  type="button"
                  onClick={() => onStartReply(m)}
                  aria-label={`ตอบกลับ: ${m.text.slice(0, 40)}`}
                  className="sr-only h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200 focus-visible:not-sr-only focus-visible:flex group-hover:[@media(hover:hover)]:not-sr-only group-hover:[@media(hover:hover)]:flex dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <span aria-hidden>↩</span>
                </button>
              )}
            </div>
            {isFailed && (
              <div className="flex justify-end gap-1 text-sm">
                <button
                  type="button"
                  onClick={() => onRetry(m.id)}
                  className="min-h-11 px-3 font-medium text-brand-700 hover:underline dark:text-sky-400"
                >
                  ลองใหม่
                </button>
                <button
                  type="button"
                  onClick={() => onDiscard(m.id)}
                  className="min-h-11 px-3 text-slate-500 hover:underline dark:text-slate-400"
                >
                  ยกเลิก
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function TypingBubble() {
  return (
    <div className="mt-1 flex justify-start" role="status" aria-label="กำลังพิมพ์">
      <div className="flex items-center gap-1 rounded-2xl rounded-bl-md bg-white px-3.5 py-3 shadow-sm ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700">
        <span className="h-2 w-2 animate-typing-dot rounded-full bg-slate-400 [animation-delay:0ms] dark:bg-slate-500" />
        <span className="h-2 w-2 animate-typing-dot rounded-full bg-slate-400 [animation-delay:150ms] dark:bg-slate-500" />
        <span className="h-2 w-2 animate-typing-dot rounded-full bg-slate-400 [animation-delay:300ms] dark:bg-slate-500" />
      </div>
    </div>
  );
}

function bubbleRadius(isMine: boolean, sameAsPrev: boolean, sameAsNext: boolean): string {
  // Group bubbles: tighten corners when previous/next message is from same sender.
  const base = "rounded-2xl";
  if (!sameAsPrev && !sameAsNext) return base;
  if (isMine) {
    if (sameAsPrev && sameAsNext) return "rounded-2xl rounded-r-md";
    if (sameAsPrev) return "rounded-2xl rounded-tr-md";
    return "rounded-2xl rounded-br-md";
  }
  if (sameAsPrev && sameAsNext) return "rounded-2xl rounded-l-md";
  if (sameAsPrev) return "rounded-2xl rounded-tl-md";
  return "rounded-2xl rounded-bl-md";
}
