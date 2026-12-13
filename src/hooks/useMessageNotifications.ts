import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import type { User } from "firebase/auth";
import { subscribeUserChats } from "../lib/chat";
import { canShowNotification, showNotification } from "../lib/notifications";

/**
 * Global listener: watches the current user's `userChats` node in RTDB and
 * pops a browser notification whenever a new incoming message (from the other
 * person) arrives while the app is hidden, unfocused, or viewing a different
 * conversation.
 *
 * `userChats/{uid}` is a single RTDB node holding one summary per
 * conversation, so this is ONE listener regardless of how many chats the
 * user has — and each summary already carries `senderName`, so no extra
 * lookup is needed to title the notification.
 *
 * The first snapshot is treated as "initial state": we seed the seen-map
 * without firing notifications so the user isn't flooded on page load.
 */
export function useMessageNotifications(user: User | null): void {
  const location = useLocation();
  const currentPathRef = useRef(location.pathname);
  const lastSeenRef = useRef<Map<string, string>>(new Map());
  const initializedRef = useRef(false);

  // Keep the path available to the subscription callback without
  // re-subscribing on every route change.
  useEffect(() => {
    currentPathRef.current = location.pathname;
  }, [location.pathname]);

  useEffect(() => {
    // Reset state across login/logout so a re-login doesn't replay old ids.
    lastSeenRef.current = new Map();
    initializedRef.current = false;
    if (!user) return;

    const unsub = subscribeUserChats(user.uid, (metas) => {
      const firstPass = !initializedRef.current;
      for (const [pairId, meta] of Object.entries(metas)) {
        if (!meta) continue;
        const key = meta.messageId;
        const prev = lastSeenRef.current.get(pairId);
        if (prev === key) continue;
        lastSeenRef.current.set(pairId, key);

        if (firstPass) continue;
        if (meta.senderUid === user.uid) continue;

        const pairUrl = `/chat/${pairId}`;
        const viewingThis = currentPathRef.current === pairUrl;
        const focused = typeof document !== "undefined" && !document.hidden;
        if (viewingThis && focused) continue;

        if (!canShowNotification()) continue;

        showNotification({
          title: meta.senderName || "เพื่อน",
          body: meta.text,
          tag: pairId,
          url: pairUrl,
        });
      }
      initializedRef.current = true;
    });
    return () => {
      unsub();
      lastSeenRef.current = new Map();
      initializedRef.current = false;
    };
  }, [user]);
}
