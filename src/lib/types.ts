import type { Timestamp } from "firebase/firestore";

export type UserProfile = {
  uid: string;
  email: string | null;
  displayName: string;
  photoURL: string | null;
  emailLower: string | null;
  isAnonymous: boolean;
  createdAt: Timestamp;
  lastActiveAt?: Timestamp;
};

export type FriendshipUserInfo = {
  displayName: string;
  photoURL: string | null;
  email: string | null;
  isAnonymous?: boolean;
};

export type Friendship = {
  id: string; // pairId = [uidA, uidB].sort().join("_")
  users: [string, string];
  userInfo: Record<string, FriendshipUserInfo>;
  /**
   * Map of uid -> when that user added the other as a friend.
   * - Value is a Timestamp if the user has added/accepted.
   * - Value is null (or the entry is missing) if they haven't.
   * - Entire `addedBy` field missing = legacy doc, treated as "both accepted".
   *
   * `canSend(friendship, uid)` = addedBy[uid] is a Timestamp.
   */
  addedBy?: Record<string, Timestamp | null>;
  createdAt: Timestamp;
};

/**
 * Inline snapshot of the message being replied to. Stored on the reply itself
 * so the quote renders even when the original has scrolled out of the loaded
 * window. `text` is capped when written (see sendMessageWithId).
 */
export type ReplyTo = {
  messageId: string;
  senderUid: string;
  text: string;
};

export type Message = {
  id: string;
  senderUid: string;
  text: string;
  /** RTDB server timestamp, resolved to epoch milliseconds. */
  createdAt: number;
  /** uid -> epoch millis the message was read by that user. */
  readBy: Record<string, number>;
  /** Present when this message is a reply to an earlier one. */
  replyTo?: ReplyTo;
};

/**
 * Per-conversation summary stored at `userChats/{uid}/{pairId}` in RTDB.
 * Written for BOTH participants on every send, so the chat list and the
 * global new-message notifications can each work off a single RTDB listener
 * per user instead of one listener per conversation.
 */
export type LastMessage = {
  text: string;
  senderUid: string;
  /** Display name of the sender — denormalized so notifications need no extra lookup. */
  senderName: string;
  createdAt: number;
  /** Id of the source message — stable dedup key for notifications. */
  messageId: string;
};

export function pairIdOf(a: string, b: string): string {
  return [a, b].sort().join("_");
}

/** True if `uid` has added the other user as friend (i.e. is allowed to send messages). */
export function canSend(friendship: Friendship, uid: string): boolean {
  // Legacy doc without addedBy field -> treated as both accepted.
  if (!friendship.addedBy) return true;
  return friendship.addedBy[uid] != null;
}

/** Alias — semantically "has accepted the friendship". */
export function hasAccepted(friendship: Friendship, uid: string): boolean {
  return canSend(friendship, uid);
}
