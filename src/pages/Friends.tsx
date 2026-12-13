import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import { Avatar } from "../components/Avatar";
import { Spinner } from "../components/Spinner";
import { ThemeToggle } from "../components/ThemeToggle";
import {
  FriendError,
  addFriend,
  otherUidOf,
  subscribeFriendships,
} from "../lib/friends";
import { subscribeUserChats } from "../lib/chat";
import { subscribePresence, type PresenceState } from "../lib/presence";
import { canSend, hasAccepted, type Friendship, type LastMessage } from "../lib/types";
import { formatChatListTimestamp } from "../lib/time";
import { isSyntheticEmail, usernameFromSyntheticEmail } from "../lib/username";
import {
  getNotificationPermission,
  requestNotificationPermission,
  type NotificationPermissionState,
} from "../lib/notifications";

type Tab = "chats" | "add";

export function FriendsPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  // Tab lives in the URL so Back and reload keep the user's place.
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "add" ? "add" : "chats";
  const setTab = (next: Tab) =>
    setParams(next === "add" ? { tab: "add" } : {}, { replace: true });
  const [friendships, setFriendships] = useState<Friendship[]>([]);
  const [chatMetas, setChatMetas] = useState<Record<string, LastMessage>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) return;
    const unsub = subscribeFriendships(user.uid, (items) => {
      setFriendships(items);
      setLoading(false);
    });
    return unsub;
  }, [user]);

  // A SINGLE RTDB listener over `userChats/{uid}` covers every conversation's
  // last-message summary — chat-list previews and the most-recent sort order.
  // This replaces what used to be one listener per row, so the list stays
  // fast no matter how many people the user chats with.
  useEffect(() => {
    if (!user) return;
    const unsub = subscribeUserChats(user.uid, setChatMetas);
    return unsub;
  }, [user]);

  if (!user) return null;

  return (
    <div className="flex h-full flex-col bg-white dark:bg-slate-900">
      <header className="safe-top sticky top-0 z-10 border-b border-slate-100 bg-white/80 backdrop-blur dark:border-slate-800 dark:bg-slate-900/80">
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <Avatar name={user.displayName ?? user.email ?? "me"} photoURL={user.photoURL} size={36} />
            <div className="min-w-0 leading-tight">
              <h1 className="truncate text-sm font-semibold">{user.displayName ?? "คุณ"}</h1>
              <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                {isSyntheticEmail(user.email)
                  ? `@${usernameFromSyntheticEmail(user.email)}`
                  : (user.email ?? "anonymous")}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <button
              type="button"
              onClick={async () => {
                const warning = user.isAnonymous
                  ? "ออกจากระบบ? บัญชีชั่วคราวนี้จะกลับเข้ามาอีกไม่ได้"
                  : "ออกจากระบบ?";
                if (!window.confirm(warning)) return;
                await logout();
                navigate("/login", { replace: true });
              }}
              className="min-h-11 rounded-lg px-3 text-sm text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              ออกจากระบบ
            </button>
          </div>
        </div>
        <nav className="flex gap-1 px-2">
          <TabButton active={tab === "chats"} onClick={() => setTab("chats")}>
            แชท
          </TabButton>
          <TabButton active={tab === "add"} onClick={() => setTab("add")}>
            เพิ่มเพื่อน
          </TabButton>
        </nav>
      </header>

      <main className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        ) : tab === "chats" ? (
          <>
            <NotificationBanner />
            <ChatList friendships={friendships} chatMetas={chatMetas} myUid={user.uid} />
          </>
        ) : (
          <AddFriendForm
            onAdded={(pairId) => {
              setTab("chats");
              navigate(`/chat/${pairId}`);
            }}
          />
        )}
      </main>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`relative min-h-11 flex-1 rounded-lg px-3 py-2 text-sm font-medium transition ${
        active
          ? "font-semibold text-brand-700 dark:text-sky-400"
          : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
      }`}
    >
      <span>{children}</span>
      {active && (
        <span className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-brand-500" />
      )}
    </button>
  );
}

function ChatList({
  friendships,
  chatMetas,
  myUid,
}: {
  friendships: Friendship[];
  chatMetas: Record<string, LastMessage>;
  myUid: string;
}) {
  if (friendships.length === 0) {
    return (
      <EmptyState
        title="ยังไม่มีแชท"
        description="เพิ่มเพื่อนด้วยอีเมลแล้วเริ่มคุยกันได้เลย"
      />
    );
  }

  // Most-recently-active conversation first. Falls back to friendship age
  // for chats that have no messages yet.
  const sorted = [...friendships].sort((a, b) => {
    const ta = chatMetas[a.id]?.createdAt ?? a.createdAt?.toMillis?.() ?? 0;
    const tb = chatMetas[b.id]?.createdAt ?? b.createdAt?.toMillis?.() ?? 0;
    return tb - ta;
  });

  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {sorted.map((f) => (
        <ChatListRow key={f.id} friendship={f} meta={chatMetas[f.id]} myUid={myUid} />
      ))}
    </ul>
  );
}

function ChatListRow({
  friendship,
  meta,
  myUid,
}: {
  friendship: Friendship;
  meta: LastMessage | undefined;
  myUid: string;
}) {
  const otherUid = otherUidOf(friendship, myUid);
  const other = friendship.userInfo?.[otherUid];
  const name = other?.displayName ?? other?.email ?? "เพื่อน";
  const isMine = meta?.senderUid === myUid;
  const preview = meta?.text
    ? (isMine ? "คุณ: " : "") + meta.text
    : "เริ่มคุยกันเลย";

  const [presence, setPresence] = useState<PresenceState | null>(null);
  useEffect(() => {
    const unsub = subscribePresence(otherUid, setPresence);
    return unsub;
  }, [otherUid]);

  // Friendship status badges (Phase 3 will polish; minimal hints here).
  const iCanSend = canSend(friendship, myUid);
  const theyAccepted = hasAccepted(friendship, otherUid);
  const isAnon = !!other?.isAnonymous;

  return (
    <li>
      <Link
        to={`/chat/${friendship.id}`}
        className="flex items-center gap-3 px-4 py-3 transition hover:bg-slate-50 active:bg-slate-100 dark:hover:bg-slate-800/60 dark:active:bg-slate-800"
      >
        <div className="relative">
          <Avatar name={name} photoURL={other?.photoURL} size={48} />
          {presence?.state === "online" && (
            <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-emerald-500 dark:border-slate-900" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate font-medium">{name}</span>
            <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">
              {formatChatListTimestamp(
                meta?.createdAt ?? friendship.createdAt?.toMillis?.(),
              )}
            </span>
          </div>
          <div className="flex min-w-0 items-center gap-1.5">
            <div className="truncate text-sm text-slate-500 dark:text-slate-400">{preview}</div>
            {isAnon && <StatusChip tone="slate">anonymous</StatusChip>}
            {iCanSend && !theyAccepted && (
              <StatusChip tone="amber">ยังไม่ได้รับเพื่อน</StatusChip>
            )}
            {!iCanSend && theyAccepted && (
              <StatusChip tone="rose">ไม่ได้เป็นเพื่อน</StatusChip>
            )}
          </div>
        </div>
      </Link>
    </li>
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

function AddFriendForm({ onAdded }: { onAdded: (pairId: string) => void }) {
  const { user } = useAuth();
  const [identifier, setIdentifier] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const pairId = await addFriend(user, identifier);
      setIdentifier("");
      setMessage({ kind: "ok", text: "เพิ่มเพื่อนแล้ว เริ่มคุยได้เลย" });
      onAdded(pairId);
    } catch (err) {
      const text =
        err instanceof FriendError
          ? err.message
          : err instanceof Error
            ? err.message
            : "เกิดข้อผิดพลาด";
      setMessage({ kind: "err", text });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="p-4">
      <form onSubmit={handleSubmit} className="rounded-2xl bg-slate-50 p-4 dark:bg-slate-800/50">
        <label htmlFor="friend-identifier" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
          อีเมล หรือ username ของเพื่อน
        </label>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          อีกฝ่ายต้องลงทะเบียนในระบบแล้ว (Google / อีเมล / username / anonymous)
          กดเพิ่มแล้วคุณส่งข้อความได้ทันทีโดยไม่ต้องรออีกฝ่ายตอบรับ
        </p>
        <input
          id="friend-identifier"
          type="text"
          name="friend"
          autoComplete="off"
          spellCheck={false}
          inputMode="email"
          autoCapitalize="none"
          autoCorrect="off"
          required
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          placeholder="someone@gmail.com หรือ username…"
          className="mt-3 w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-base outline-none ring-brand-500 focus:ring-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500"
        />
        <button
          type="submit"
          disabled={submitting}
          className="mt-3 w-full rounded-xl bg-brand-700 px-4 py-3 font-medium text-white shadow-sm transition hover:bg-brand-800 disabled:opacity-60"
        >
          {submitting ? "กำลังเพิ่ม…" : "เพิ่มเพื่อน"}
        </button>
        {message && (
          <p
            className={`mt-3 rounded-lg px-3 py-2 text-sm ${
              message.kind === "ok"
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                : "bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300"
            }`}
            role="status"
          >
            {message.text}
          </p>
        )}
      </form>
    </div>
  );
}

const NOTIF_DISMISSED_KEY = "chat:notif-dismissed";

function NotificationBanner() {
  const [perm, setPerm] = useState<NotificationPermissionState>(() =>
    getNotificationPermission(),
  );
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(NOTIF_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [busy, setBusy] = useState(false);

  // iOS Safari flips 'Notification' into existence once the PWA is
  // installed, so re-check on visibility change.
  useEffect(() => {
    const onVis = () => setPerm(getNotificationPermission());
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  if (perm !== "default") return null;
  if (dismissed) return null;

  const handleEnable = async () => {
    setBusy(true);
    try {
      const next = await requestNotificationPermission();
      setPerm(next);
    } finally {
      setBusy(false);
    }
  };

  const handleDismiss = () => {
    try {
      window.localStorage.setItem(NOTIF_DISMISSED_KEY, "1");
    } catch {
      /* storage disabled — session-only dismissal is fine */
    }
    setDismissed(true);
  };

  return (
    <div className="mx-3 mt-3 rounded-xl bg-brand-50 p-3 ring-1 ring-brand-100 dark:bg-brand-500/10 dark:ring-brand-500/20">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-500/10 text-brand-700 dark:text-sky-400">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden>
            <path d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6V11a6 6 0 1 0-12 0v5l-2 2v1h16v-1l-2-2z" />
          </svg>
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
            เปิดแจ้งเตือนข้อความใหม่
          </div>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
            เพื่อรู้ทันทีเมื่อมีข้อความใหม่ — ใช้งานบนเครื่องนี้และ browser นี้เท่านั้น
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={handleEnable}
              disabled={busy}
              className="min-h-11 rounded-lg bg-brand-700 px-4 text-sm font-medium text-white hover:bg-brand-800 disabled:opacity-60"
            >
              {busy ? "กำลังขอ…" : "เปิดแจ้งเตือน"}
            </button>
            <button
              type="button"
              onClick={handleDismiss}
              className="min-h-11 rounded-lg px-4 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              ไม่ใช่ตอนนี้
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center p-8 text-center">
      <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
        <svg viewBox="0 0 24 24" className="h-8 w-8" fill="currentColor" aria-hidden>
          <path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4v-4H6a2 2 0 0 1-2-2V6z" />
        </svg>
      </div>
      <h2 className="text-balance text-base font-semibold">{title}</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{description}</p>
    </div>
  );
}
