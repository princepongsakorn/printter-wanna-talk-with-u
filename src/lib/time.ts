/**
 * Timestamp formatting helpers.
 *
 * All inputs are epoch milliseconds (`number`) — messages and chat summaries
 * now come from RTDB, whose server timestamps resolve to plain numbers. For
 * Firestore `Timestamp` values (e.g. `friendship.createdAt`) callers convert
 * with `.toMillis()` before passing in.
 */

function sameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatTime(ms: number | undefined): string {
  if (ms == null) return "";
  return new Date(ms).toLocaleTimeString("th-TH", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatChatListTimestamp(ms: number | undefined): string {
  if (ms == null) return "";
  const d = new Date(ms);
  const now = new Date();
  if (sameCalendarDay(d, now)) {
    return d.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
  }
  const diffMs = now.getTime() - d.getTime();
  const oneWeek = 7 * 24 * 60 * 60 * 1000;
  if (diffMs < oneWeek) {
    return d.toLocaleDateString("th-TH", { weekday: "short" });
  }
  return d.toLocaleDateString("th-TH", { day: "2-digit", month: "2-digit" });
}

export function shouldShowDateSeparator(
  prev: number | undefined,
  curr: number | undefined,
): boolean {
  if (curr == null) return false;
  if (prev == null) return true;
  return !sameCalendarDay(new Date(prev), new Date(curr));
}

export function formatDateSeparator(ms: number | undefined): string {
  if (ms == null) return "";
  const d = new Date(ms);
  const now = new Date();
  if (sameCalendarDay(d, now)) return "วันนี้";
  const yest = new Date(now);
  yest.setDate(yest.getDate() - 1);
  if (sameCalendarDay(d, yest)) return "เมื่อวาน";
  return d.toLocaleDateString("th-TH", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
