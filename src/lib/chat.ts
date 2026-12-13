import {
  limitToLast,
  onValue,
  orderByKey,
  push,
  query,
  ref,
  serverTimestamp,
  update,
} from "firebase/database";
import type { User } from "firebase/auth";
import { rtdb } from "./firebase";
import { pairIdOf, type LastMessage, type Message, type ReplyTo } from "./types";

/**
 * Chat data lives entirely in the Realtime Database:
 *
 *   messages/{pairId}/{messageId}   the message ({senderUid,text,createdAt,readBy})
 *   userChats/{uid}/{pairId}        per-user conversation summary (LastMessage)
 *
 * RTDB was chosen over Firestore because its WebSocket transport + aggressive
 * reconnection survive the restrictive/proxied networks this app targets,
 * whereas Firestore's WebChannel transport silently wedged on them. Presence
 * and typing already used RTDB and never had the problem.
 */

/**
 * Generate a message id up-front, with no network round-trip. RTDB `push`
 * keys are chronologically sortable, so ordering by key === ordering by
 * creation time. The caller needs the id *before* the write so the
 * optimistic-send UI can render a pending bubble and later dedup it against
 * the live snapshot.
 */
export function newMessageId(pairId: string): string {
  return push(ref(rtdb, `messages/${pairId}`)).key as string;
}

/**
 * Send a message with a pre-generated id.
 *
 * A single atomic root `update` writes three locations at once:
 *   - messages/{pairId}/{id}        the message itself
 *   - userChats/{me}/{pairId}       my chat-list summary
 *   - userChats/{other}/{pairId}    their chat-list summary + notification source
 *
 * One round-trip, all-or-nothing. RTDB queues the write while offline and
 * replays it on reconnect, so the message still lands on flaky networks.
 *
 * Rejects on permission-denied so the caller can surface "ส่งไม่สำเร็จ".
 */
export async function sendMessageWithId(
  me: User,
  otherUid: string,
  messageId: string,
  text: string,
  replyTo?: ReplyTo,
): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;
  const pairId = pairIdOf(me.uid, otherUid);
  const senderName = me.displayName ?? me.email?.split("@")[0] ?? "เพื่อน";
  const ts = serverTimestamp();

  const message: Record<string, unknown> = {
    senderUid: me.uid,
    text: trimmed,
    createdAt: ts,
    readBy: { [me.uid]: ts },
  };
  if (replyTo) {
    // Store a trimmed snapshot — enough for the quote preview, small payload.
    message.replyTo = {
      messageId: replyTo.messageId,
      senderUid: replyTo.senderUid,
      text: replyTo.text.slice(0, 280),
    };
  }
  const meta = {
    text: trimmed,
    senderUid: me.uid,
    senderName,
    createdAt: ts,
    messageId,
  };

  await update(ref(rtdb), {
    [`messages/${pairId}/${messageId}`]: message,
    [`userChats/${me.uid}/${pairId}`]: meta,
    [`userChats/${otherUid}/${pairId}`]: meta,
  });
}

/**
 * Subscribe to the most recent `msgLimit` messages in a chat. The callback
 * receives messages in ASCENDING order (oldest first), plus `reachedTop` —
 * true when fewer than `msgLimit` messages exist (whole history loaded).
 *
 * Pagination: to load older messages the caller bumps `msgLimit` and
 * re-subscribes; `limitToLast` simply serves a larger trailing window.
 */
export function subscribeMessages(
  pairId: string,
  cb: (items: Message[], reachedTop: boolean) => void,
  msgLimit = 30,
): () => void {
  const q = query(
    ref(rtdb, `messages/${pairId}`),
    orderByKey(),
    limitToLast(msgLimit),
  );
  return onValue(q, (snap) => {
    const items: Message[] = [];
    snap.forEach((child) => {
      const v = (child.val() ?? {}) as Partial<Message>;
      const msg: Message = {
        id: child.key as string,
        senderUid: typeof v.senderUid === "string" ? v.senderUid : "",
        text: typeof v.text === "string" ? v.text : "",
        createdAt: typeof v.createdAt === "number" ? v.createdAt : 0,
        readBy: (v.readBy as Record<string, number>) ?? {},
      };
      if (v.replyTo && typeof v.replyTo === "object") {
        msg.replyTo = v.replyTo as ReplyTo;
      }
      items.push(msg);
    });
    // snap.forEach iterates in query order (orderByKey asc) — already chronological.
    cb(items, items.length < msgLimit);
  });
}

/**
 * Subscribe to the current user's conversation summaries — ONE RTDB listener
 * covering every chat, keyed by pairId. Powers both the chat list and the
 * global new-message notifications, so neither needs a per-conversation
 * listener.
 */
export function subscribeUserChats(
  uid: string,
  cb: (metas: Record<string, LastMessage>) => void,
): () => void {
  return onValue(ref(rtdb, `userChats/${uid}`), (snap) => {
    const out: Record<string, LastMessage> = {};
    snap.forEach((child) => {
      out[child.key as string] = child.val() as LastMessage;
    });
    cb(out);
  });
}

/**
 * Mark the given messages as read by `myUid` (best-effort). One multi-path
 * update stamps `readBy/{myUid}` on every id at once.
 */
export async function markRead(
  myUid: string,
  pairId: string,
  messageIds: string[],
): Promise<void> {
  if (messageIds.length === 0) return;
  const updates: Record<string, unknown> = {};
  for (const id of messageIds) {
    updates[`messages/${pairId}/${id}/readBy/${myUid}`] = serverTimestamp();
  }
  await update(ref(rtdb), updates).catch(() => {
    /* best-effort — read receipts are non-critical */
  });
}
