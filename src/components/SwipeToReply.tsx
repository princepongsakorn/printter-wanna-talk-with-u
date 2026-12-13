import { useRef, useState, type ReactNode } from "react";

/**
 * Wraps a chat bubble and turns a horizontal swipe into a "reply" action,
 * mirroring LINE / Messenger / WhatsApp:
 *   - the current user's own bubbles (right side) swipe LEFT
 *   - the other person's bubbles (left side) swipe RIGHT
 *
 * A reply icon is revealed behind the bubble as it moves; crossing the
 * threshold (with a short haptic tick) and releasing fires `onReply`. If the
 * finger doesn't reach the threshold the bubble springs back and nothing
 * happens.
 *
 * Implemented with Pointer Events so one code path covers touch and mouse.
 * `touch-action: pan-y` keeps vertical list scrolling native — the gesture is
 * only captured once it's clearly horizontal AND in the allowed direction,
 * so scrolling the chat and swiping the wrong way both fall through cleanly.
 */
export function SwipeToReply({
  mine,
  enabled,
  onReply,
  className = "",
  children,
}: {
  mine: boolean;
  enabled: boolean;
  onReply: () => void;
  className?: string;
  children: ReactNode;
}) {
  const [tx, setTx] = useState(0);
  const [snapping, setSnapping] = useState(false);
  const [dragging, setDragging] = useState(false);
  const armed = useRef(false);
  const g = useRef({
    startX: 0,
    startY: 0,
    axis: "none" as "none" | "h" | "v",
    tracking: false,
  });

  // Finger travel (px) needed to arm a reply, and the visual clamp.
  const THRESHOLD = 64;
  const MAX = 96;

  const onPointerDown = (e: React.PointerEvent) => {
    if (!enabled) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    g.current = {
      startX: e.clientX,
      startY: e.clientY,
      axis: "none",
      tracking: true,
    };
    setSnapping(false);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const s = g.current;
    if (!s.tracking) return;
    const dx = e.clientX - s.startX;
    const dy = e.clientY - s.startY;

    if (s.axis === "none") {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      const horizontal = Math.abs(dx) > Math.abs(dy);
      const allowedDir = mine ? dx < 0 : dx > 0;
      if (!horizontal || !allowedDir) {
        // Vertical scroll, or a swipe in the disallowed direction — let it go.
        s.axis = "v";
        s.tracking = false;
        return;
      }
      s.axis = "h";
      setDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore — capture is best-effort */
      }
    }
    if (s.axis !== "h") return;

    e.preventDefault();
    const travel = mine ? Math.min(0, dx) : Math.max(0, dx);
    const mag = Math.abs(travel);
    // Linear up to the threshold, then rubber-band resistance to MAX.
    const shown =
      mag <= THRESHOLD
        ? mag
        : Math.min(THRESHOLD + (mag - THRESHOLD) * 0.35, MAX);
    setTx((mine ? -1 : 1) * shown);

    const nowArmed = mag >= THRESHOLD;
    if (nowArmed !== armed.current) {
      armed.current = nowArmed;
      if (nowArmed && typeof navigator !== "undefined" && navigator.vibrate) {
        navigator.vibrate(12);
      }
    }
  };

  const finish = () => {
    const s = g.current;
    const fire = s.tracking && s.axis === "h" && armed.current;
    s.tracking = false;
    s.axis = "none";
    armed.current = false;
    setSnapping(true);
    setDragging(false);
    setTx(0);
    if (fire) onReply();
  };

  const progress = Math.min(1, Math.abs(tx) / THRESHOLD);

  return (
    <div className={`relative ${className}`}>
      <div
        aria-hidden
        className={`pointer-events-none absolute inset-y-0 flex items-center ${
          mine ? "right-1" : "left-1"
        }`}
        style={{
          opacity: progress,
          transition: snapping ? "opacity 0.2s ease-out" : "none",
        }}
      >
        <span
          className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-300 text-slate-600 dark:bg-slate-600 dark:text-slate-100"
          style={{ transform: `scale(${0.6 + progress * 0.4})` }}
        >
          <svg
            viewBox="0 0 24 24"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M9 17l-5-5 5-5" />
            <path d="M4 12h11a5 5 0 0 1 5 5v1" />
          </svg>
        </span>
      </div>
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        className={dragging ? "select-none" : ""}
        style={{
          transform: `translateX(${tx}px)`,
          transition: snapping ? "transform 0.2s ease-out" : "none",
          touchAction: "pan-y",
        }}
      >
        {children}
      </div>
    </div>
  );
}
