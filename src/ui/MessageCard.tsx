import {
  memo,
  useEffect,
  useRef,
  type MouseEvent,
  type PointerEvent,
  type TouchEvent,
} from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { MessageSummary } from "../rpc-contract.js";
import {
  decodeHtmlEntities,
  formatFullDate,
  formatShortDate,
  type TabKey,
} from "./format.js";
import { StarGlyph } from "./glyphs.js";
import {
  canStartCardSwipe,
  evaluateSwipeRelease,
  getCardSwipeCapabilities,
  resolveSwipeArmedState,
  resolveSwipeAxisLock,
  stepSpring,
  type SwipeAxisLock,
  type SwipeIntent,
} from "./swipe-gesture.js";

const AVATAR_PALETTES = [
  "bg-sky-500/15 text-sky-700 dark:bg-sky-400/20 dark:text-sky-300",
  "bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300",
  "bg-violet-500/15 text-violet-700 dark:bg-violet-400/20 dark:text-violet-300",
  "bg-amber-500/15 text-amber-700 dark:bg-amber-400/20 dark:text-amber-300",
  "bg-rose-500/15 text-rose-700 dark:bg-rose-400/20 dark:text-rose-300",
  "bg-indigo-500/15 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-300",
  "bg-teal-500/15 text-teal-700 dark:bg-teal-400/20 dark:text-teal-300",
  "bg-orange-500/15 text-orange-700 dark:bg-orange-400/20 dark:text-orange-300",
] as const;

const getSenderAvatar = (
  displayName: string,
  email: string,
): { initials: string; palette: string } => {
  const cleaned = displayName
    .replace(/\s+via\s+.+$/i, "")
    .replace(/['"<>()[\]]/g, " ")
    .trim();
  const base = cleaned || email.split("@")[0] || "?";
  const words = base
    .split(/[\s._+-]+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean);

  let initials = "?";
  if (words.length >= 2) {
    initials = `${Array.from(words[0]!)[0] ?? ""}${Array.from(words[1]!)[0] ?? ""}`;
  } else if (words.length === 1) {
    initials = Array.from(words[0]!).slice(0, 2).join("");
  }
  initials = initials.toUpperCase() || "?";

  const hashSeed = (email || displayName || "x").toLowerCase();
  let hash = 0;
  for (let i = 0; i < hashSeed.length; i += 1) {
    hash = (hash * 31 + hashSeed.charCodeAt(i)) >>> 0;
  }
  const palette = AVATAR_PALETTES[hash % AVATAR_PALETTES.length]!;
  return { initials, palette };
};

interface MessageCardProps {
  message: MessageSummary;
  index: number;
  tab: TabKey;
  selected: boolean;
  checked: boolean;
  isDragging: boolean;
  actionBusy: boolean;
  touchMode?: boolean;
  onPointerDown: (e: PointerEvent<HTMLDivElement>, msg: MessageSummary) => void;
  onOpen: (id: string) => void;
  onBulkCheck: (
    idx: number,
    id: string,
    e:
      | MouseEvent<HTMLInputElement>
      | { shiftKey: boolean; stopPropagation: () => void },
  ) => void;
  onToggleStar: (id: string, currentStarred: boolean) => void;
  onRestoreToInbox: (id: string) => void;
  onAction: (
    id: string,
    action: "archive" | "trash" | "unimportant" | "spam",
  ) => void;
}

export const MessageCard = memo(
  ({
    message: m,
    index,
    tab,
    selected,
    checked,
    isDragging,
    actionBusy,
    touchMode = false,
    onPointerDown,
    onOpen,
    onBulkCheck,
    onToggleStar,
    onRestoreToInbox,
    onAction,
  }: MessageCardProps) => {
    const senderLabel =
      tab === "sent"
        ? m.toAddr || m.fromName || m.fromEmail
        : m.fromName || m.fromEmail;
    const avatar = getSenderAvatar(senderLabel, m.fromEmail);
    const isRestoreFolder =
      tab === "trash" || tab === "archive" || tab === "snoozed";
    const swipeCaps = getCardSwipeCapabilities(tab, m.inTrash);

    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const cardInnerRef = useRef<HTMLDivElement | null>(null);
    const leftUnderlayRef = useRef<HTMLDivElement | null>(null);
    const rightUnderlayRef = useRef<HTMLDivElement | null>(null);
    const leftBadgeRef = useRef<HTMLSpanElement | null>(null);
    const rightBadgeRef = useRef<HTMLSpanElement | null>(null);

    // All active gesture + physics state lives in refs (ZERO React re-renders during 60/120fps touchmove!)
    const swipeRef = useRef<{
      touchId: number;
      startX: number;
      startY: number;
      lastX: number;
      lastTime: number;
      velocityX: number;
      rawDx: number;
      lock: SwipeAxisLock;
      armedIntent: SwipeIntent | null;
      cardWidth: number;
    } | null>(null);
    const physicsRef = useRef<{
      x: number;
      vx: number;
      targetX: number;
      rafId: number | null;
      lastFrameTs: number;
      mode: "idle" | "drag" | "spring" | "committing";
      commitIntent: SwipeIntent | null;
    }>({
      x: 0,
      vx: 0,
      targetX: 0,
      rafId: null,
      lastFrameTs: 0,
      mode: "idle",
      commitIntent: null,
    });
    const suppressNextClickRef = useRef(false);
    const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
      null,
    );

    const stopRaf = () => {
      const ph = physicsRef.current;
      if (ph.rafId !== null) {
        cancelAnimationFrame(ph.rafId);
        ph.rafId = null;
      }
    };

    const paintDom = (x: number, armedIntent: SwipeIntent | null) => {
      const inner = cardInnerRef.current;
      const leftBg = leftUnderlayRef.current;
      const rightBg = rightUnderlayRef.current;
      if (inner) {
        if (Math.abs(x) < 0.25 && armedIntent === null) {
          inner.style.transform = "";
          inner.style.willChange = "";
        } else {
          inner.style.willChange = "transform";
          inner.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
        }
      }
      const showLeft = x > 2 && swipeCaps.right !== null;
      const showRight = x < -2 && swipeCaps.left !== null;
      if (leftBg) {
        leftBg.style.display = showLeft ? "flex" : "none";
        if (showLeft) {
          const isArmed = armedIntent === swipeCaps.right;
          leftBg.dataset.swipeArmed = isArmed ? "true" : "false";
          leftBg.style.opacity = isArmed
            ? "1"
            : String(Math.min(0.95, 0.55 + Math.abs(x) / 180));
          leftBg.style.justifyContent = isArmed ? "center" : "flex-start";
        }
      }
      if (rightBg) {
        rightBg.style.display = showRight ? "flex" : "none";
        if (showRight) {
          const isArmed = armedIntent === swipeCaps.left;
          rightBg.dataset.swipeArmed = isArmed ? "true" : "false";
          rightBg.style.opacity = isArmed
            ? "1"
            : String(Math.min(0.95, 0.55 + Math.abs(x) / 180));
          rightBg.style.justifyContent = isArmed ? "center" : "flex-end";
        }
      }
    };

    const triggerBadgePop = (badge: HTMLSpanElement | null) => {
      if (!badge || typeof badge.animate !== "function") return;
      try {
        badge.animate(
          [
            { transform: "scale(0.96)" },
            { transform: "scale(1.1)", offset: 0.45 },
            { transform: "scale(1)" },
          ],
          { duration: 230, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
      } catch {
        // ignore animation errors in environments without WAAPI
      }
    };

    const unmountedRef = useRef(false);

    const runCommitCollapse = (intent: SwipeIntent) => {
      const wrap = wrapperRef.current;
      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      let fired = false;
      const fireAction = () => {
        if (fired || unmountedRef.current) return;
        fired = true;
        physicsRef.current.mode = "idle";
        if (intent === "delete") {
          onAction(m.id, "trash");
        } else if (intent === "archive") {
          onAction(m.id, "archive");
        } else {
          onRestoreToInbox(m.id);
        }
      };
      if (reducedMotion || !wrap || typeof wrap.animate !== "function") {
        fireAction();
        return;
      }
      const h = wrap.getBoundingClientRect().height;
      try {
        const anim = wrap.animate(
          [
            { height: `${h}px`, opacity: 1 },
            { height: "0px", opacity: 0 },
          ],
          {
            duration: 230,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "forwards",
          },
        );
        anim.onfinish = () => fireAction();
        anim.oncancel = () => {
          if (!unmountedRef.current) fireAction();
        };
      } catch {
        fireAction();
      }
    };

    const ensurePhysicsLoop = () => {
      const ph = physicsRef.current;
      if (ph.rafId !== null) return;
      ph.lastFrameTs = performance.now();
      const tick = (now: number) => {
        ph.rafId = null;
        const dtSec = (now - ph.lastFrameTs) / 1000;
        ph.lastFrameTs = now;
        const st = swipeRef.current;

        if (ph.mode === "drag" && st) {
          if (st.armedIntent !== null) {
            // Armed "хлоп!": silky critically-damped glide to full-fill edge while finger stays down
            const sign = st.armedIntent === swipeCaps.left ? -1 : 1;
            const fullTarget = sign * st.cardWidth;
            const res = stepSpring({
              value: ph.x,
              velocity: ph.vx,
              target: fullTarget,
              stiffness: 216,
              damping: 29,
              dtSec,
            });
            ph.x = res.value;
            ph.vx = res.velocity;
            paintDom(ph.x, st.armedIntent);
            if (!res.settled) {
              ph.rafId = requestAnimationFrame(tick);
            }
          } else {
            // Tracking finger: if returning from armed state, glide smoothly back to finger;
            // once within 4px, track 1:1 with gentle smoothness.
            const diff = ph.targetX - ph.x;
            if (Math.abs(diff) > 4) {
              const res = stepSpring({
                value: ph.x,
                velocity: ph.vx,
                target: ph.targetX,
                stiffness: 260,
                damping: 31,
                dtSec,
              });
              ph.x = res.value;
              ph.vx = res.velocity;
              paintDom(ph.x, null);
              if (!res.settled) {
                ph.rafId = requestAnimationFrame(tick);
              }
            } else {
              ph.x = ph.targetX;
              ph.vx = 0;
              paintDom(ph.x, null);
            }
          }
          return;
        }

        if (ph.mode === "spring") {
          const res = stepSpring({
            value: ph.x,
            velocity: ph.vx,
            target: ph.targetX,
            stiffness: 238,
            damping: 30,
            dtSec,
          });
          ph.x = res.value;
          ph.vx = res.velocity;
          paintDom(ph.x, null);
          if (res.settled) {
            ph.mode = "idle";
            paintDom(0, null);
          } else {
            ph.rafId = requestAnimationFrame(tick);
          }
          return;
        }

        if (ph.mode === "committing" && ph.commitIntent) {
          const res = stepSpring({
            value: ph.x,
            velocity: ph.vx,
            target: ph.targetX,
            stiffness: 245,
            damping: 30,
            dtSec,
          });
          ph.x = res.value;
          ph.vx = res.velocity;
          paintDom(ph.x, ph.commitIntent);
          if (res.settled || Math.abs(ph.x - ph.targetX) < 10) {
            const intent = ph.commitIntent;
            ph.commitIntent = null;
            // Keep mode="committing" until collapse finishes so a second swipe/tap cannot double-fire
            paintDom(ph.targetX, intent);
            runCommitCollapse(intent);
          } else {
            ph.rafId = requestAnimationFrame(tick);
          }
        }
      };
      ph.rafId = requestAnimationFrame(tick);
    };

    useEffect(
      () => () => {
        unmountedRef.current = true;
        stopRaf();
        if (suppressClickTimerRef.current) {
          clearTimeout(suppressClickTimerRef.current);
          suppressClickTimerRef.current = null;
        }
      },
      [],
    );

    const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
      if (!touchMode || actionBusy || physicsRef.current.mode === "committing") {
        return;
      }
      if (e.touches.length !== 1) {
        if (swipeRef.current) finishTouchSwipe(true);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, input, a")) return;
      const t = e.touches[0]!;
      if (!canStartCardSwipe(t.clientX)) return;
      // Allow interrupting a return spring mid-flight
      if (physicsRef.current.mode === "spring") {
        stopRaf();
        physicsRef.current.mode = "idle";
      }
      const width = wrapperRef.current?.clientWidth || 360;
      swipeRef.current = {
        touchId: t.identifier,
        startX: t.clientX - physicsRef.current.x,
        startY: t.clientY,
        lastX: t.clientX,
        lastTime: performance.now(),
        velocityX: 0,
        rawDx: physicsRef.current.x,
        lock: "pending",
        armedIntent: null,
        cardWidth: width,
      };
    };

    const handleTouchMove = (e: TouchEvent<HTMLDivElement>) => {
      const st = swipeRef.current;
      if (!st) return;
      if (e.touches.length !== 1) {
        finishTouchSwipe(true);
        return;
      }
      const t = Array.from(e.touches).find(
        (item) => item.identifier === st.touchId,
      );
      if (!t) return;
      const dx = t.clientX - st.startX;
      const dy = t.clientY - st.startY;
      if (st.lock === "pending") {
        st.lock = resolveSwipeAxisLock(dx, dy);
        if (st.lock === "vertical") {
          swipeRef.current = null;
          return;
        }
        if (st.lock === "pending") return;
        physicsRef.current.mode = "drag";
      }
      if (st.lock === "horizontal") {
        const now = performance.now();
        const dt = now - st.lastTime;
        if (dt > 0) {
          const instVel = ((t.clientX - st.lastX) / dt) * 1000;
          st.velocityX = st.velocityX * 0.45 + instVel * 0.55;
          st.lastX = t.clientX;
          st.lastTime = now;
        }
        // Only allow dragging into supported directions
        const allowedDx =
          (dx < 0 && !swipeCaps.left) || (dx > 0 && !swipeCaps.right) ? 0 : dx;
        st.rawDx = allowedDx;

        const prevArmed = st.armedIntent;
        const nextArmed = resolveSwipeArmedState({
          rawDx: allowedDx,
          cardWidth: st.cardWidth,
          caps: swipeCaps,
          prevArmed,
        });
        st.armedIntent = nextArmed;

        if (nextArmed !== prevArmed) {
          if (nextArmed !== null) {
            // Threshold crossed ("хлоп!"): pop icon & fire subtle haptic
            if (typeof navigator !== "undefined" && "vibrate" in navigator) {
              try {
                navigator.vibrate(10);
              } catch {
                // ignore unsupported haptic
              }
            }
            triggerBadgePop(
              nextArmed === swipeCaps.left
                ? rightBadgeRef.current
                : leftBadgeRef.current,
            );
          }
        }

        physicsRef.current.targetX = allowedDx;
        ensurePhysicsLoop();
      }
    };

    const finishTouchSwipe = (
      cancelled: boolean,
      e?: TouchEvent<HTMLDivElement>,
    ) => {
      const st = swipeRef.current;
      if (!st) return;
      if (e && !cancelled) {
        const endedTracked = Array.from(e.changedTouches).some(
          (item) => item.identifier === st.touchId,
        );
        if (!endedTracked) return;
      }
      swipeRef.current = null;
      const wasHorizontal = st.lock === "horizontal";
      if (!wasHorizontal) return;

      if (Math.abs(st.rawDx) > 6 || Math.abs(physicsRef.current.x) > 6) {
        suppressNextClickRef.current = true;
        if (suppressClickTimerRef.current) {
          clearTimeout(suppressClickTimerRef.current);
        }
        suppressClickTimerRef.current = setTimeout(() => {
          suppressNextClickRef.current = false;
          suppressClickTimerRef.current = null;
        }, 420);
      }

      const ph = physicsRef.current;
      if (cancelled || actionBusy) {
        ph.mode = "spring";
        ph.targetX = 0;
        ph.vx = st.velocityX * 0.25;
        ensurePhysicsLoop();
        return;
      }

      const intent = evaluateSwipeRelease({
        rawDx: st.rawDx,
        velocityX: st.velocityX,
        cardWidth: st.cardWidth,
        caps: swipeCaps,
        armedIntent: st.armedIntent,
      });

      if (intent) {
        const sign = intent === swipeCaps.left ? -1 : 1;
        ph.mode = "committing";
        ph.commitIntent = intent;
        ph.targetX = sign * st.cardWidth;
        ph.vx = Math.abs(st.velocityX) > 250 ? st.velocityX * 0.54 : sign * 432;
        ensurePhysicsLoop();
      } else {
        ph.mode = "spring";
        ph.targetX = 0;
        ph.vx = st.velocityX * 0.15;
        ensurePhysicsLoop();
      }
    };

    return (
      <div
        ref={wrapperRef}
        data-no-sidebar-swipe={touchMode ? "" : undefined}
        data-no-secondary-panel-swipe={touchMode ? "" : undefined}
        className={cn("relative overflow-hidden", touchMode && "touch-pan-y")}
        onTouchStart={touchMode ? handleTouchStart : undefined}
        onTouchMove={touchMode ? handleTouchMove : undefined}
        onTouchEnd={touchMode ? (e) => finishTouchSwipe(false, e) : undefined}
        onTouchCancel={touchMode ? (e) => finishTouchSwipe(true, e) : undefined}
      >
        {/* GPU-composited swipe action underlays (toggled directly in rAF; 0 React re-renders) */}
        {touchMode && swipeCaps.right !== null && (
          <div
            ref={leftUnderlayRef}
            data-swipe-underlay="right"
            data-swipe-armed="false"
            aria-hidden="true"
            style={{ display: "none" }}
            className={cn(
              "pointer-events-none absolute inset-0 items-center px-5 text-xs font-semibold text-white transition-colors duration-150",
              swipeCaps.right === "restore" ? "bg-sky-600" : "bg-emerald-600",
            )}
          >
            <span
              ref={leftBadgeRef}
              className="flex items-center gap-1.5 will-change-transform"
            >
              <Icon
                name={swipeCaps.right === "restore" ? "Mail" : "Archive"}
                className="size-4.5"
              />
              <span>{swipeCaps.right === "restore" ? "Inbox" : "Archive"}</span>
            </span>
          </div>
        )}
        {touchMode && swipeCaps.left !== null && (
          <div
            ref={rightUnderlayRef}
            data-swipe-underlay="left"
            data-swipe-armed="false"
            aria-hidden="true"
            style={{ display: "none" }}
            className="pointer-events-none absolute inset-0 items-center justify-end bg-rose-600 px-5 text-xs font-semibold text-white transition-colors duration-150"
          >
            <span
              ref={rightBadgeRef}
              className="flex items-center gap-1.5 will-change-transform"
            >
              <span>Delete</span>
              <Icon name="Trash2" className="size-4.5" />
            </span>
          </div>
        )}

      <div
        ref={cardInnerRef}
        role="listitem"
        tabIndex={0}
        data-email-card={m.id}
        onPointerDown={(e) => onPointerDown(e, m)}
        onClick={() => {
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            if (suppressClickTimerRef.current) {
              clearTimeout(suppressClickTimerRef.current);
              suppressClickTimerRef.current = null;
            }
            return;
          }
          onOpen(m.id);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen(m.id);
          }
        }}
        className={cn(
          "group relative cursor-pointer select-none bg-background transition-opacity duration-150 focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50",
          isDragging && "opacity-45",
        )}
      >
        {/* Opaque base prevents swipe underlay from bleeding through translucent selection/unread tints */}
        <div
          className={cn(
            "relative flex items-start gap-2.5 py-2.5 pl-3.5 pr-3 transition-colors duration-150 hover:bg-muted/50",
            touchMode && "py-3",
            m.isUnread &&
              !selected &&
              !checked &&
              "bg-gradient-to-b from-sky-500/[0.13] via-sky-400/[0.04] to-transparent dark:from-sky-400/[0.15] dark:via-sky-500/[0.05] dark:to-transparent",
            selected &&
              !checked &&
              "bg-amber-400/[0.18] hover:bg-amber-400/[0.22] ring-1 ring-inset ring-amber-500/35 dark:bg-amber-400/[0.16] dark:hover:bg-amber-400/[0.20] dark:ring-amber-400/35",
            checked &&
              "bg-amber-500/[0.22] hover:bg-amber-500/[0.26] ring-1 ring-inset ring-amber-500/45 dark:bg-amber-400/[0.22] dark:hover:bg-amber-400/[0.26] dark:ring-amber-400/45",
          )}
        >
        {/* Left 3px mailbox color rail */}
        <span
          aria-hidden="true"
          title={m.accountEmail}
          className="pointer-events-none absolute inset-y-0 left-0 w-[3px]"
          style={{ backgroundColor: m.accountColor }}
        />

        {/* Gmail-style circular avatar: flips to solid blue ✓ checkmark when selected */}
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={`Select message: ${m.subject}`}
          title={
            checked
              ? "Deselect message"
              : `${senderLabel} (${m.accountEmail}) — click to select`
          }
          onClick={(e) => {
            e.stopPropagation();
            onBulkCheck(index, m.id, {
              shiftKey: e.shiftKey,
              stopPropagation: () => e.stopPropagation(),
            });
          }}
          className={cn(
            "group/avatar relative mt-0.5 flex shrink-0 items-center justify-center rounded-full text-xs font-semibold tracking-tight transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60",
            touchMode ? "size-10" : "size-9",
            checked
              ? "scale-[1.02] bg-amber-500 text-amber-950 shadow-sm dark:bg-amber-400 dark:text-amber-950"
              : avatar.palette,
          )}
        >
          {checked ? (
            <svg
              viewBox="0 0 24 24"
              className="size-4.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : (
            <>
              <span
                aria-hidden="true"
                className="transition-opacity duration-100 group-hover/avatar:opacity-0"
              >
                {avatar.initials}
              </span>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-full bg-muted/90 text-muted-foreground opacity-0 ring-1 ring-inset ring-border transition-opacity duration-100 group-hover/avatar:opacity-100"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </span>
            </>
          )}
        </button>

        {/* Main 3-line content */}
        <div className="min-w-0 flex-1">
          {/* Row 1: Sender + Thread count | [Timestamp OR Hover Action Icons] + Pinned Star */}
          <div className="flex h-5 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {m.isUnread && (
                <span
                  aria-label="Unread"
                  className="size-1.5 shrink-0 rounded-full bg-sky-500"
                />
              )}
              <span
                className={cn(
                  "truncate text-[13px] leading-5",
                  m.isUnread
                    ? "font-semibold text-foreground"
                    : "font-medium text-foreground/80",
                )}
              >
                {tab === "sent" ? `To: ${senderLabel}` : senderLabel}
              </span>
              {m.threadCount > 1 && (
                <span
                  className="inline-flex h-4 shrink-0 items-center rounded-full bg-blue-500/15 px-1.5 text-[10px] font-semibold leading-none text-blue-600 dark:text-blue-400"
                  title={`${m.threadCount} messages in thread`}
                >
                  {m.threadCount}
                </span>
              )}
            </div>

            {/* Right slot: time swaps to action icons directly left of the pinned star */}
            <div
              className="flex shrink-0 items-center gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Idle timestamp + attachment icon (always visible on touchMode; swaps to hover actions on desktop) */}
              <div
                className={cn(
                  "flex items-center gap-1 pr-0.5 text-[11px] leading-5 text-muted-foreground",
                  !touchMode && "group-hover:hidden",
                )}
              >
                {m.hasAttachments && (
                  <Icon name="Paperclip" className="size-3 shrink-0" />
                )}
                <span className="tabular-nums">
                  {formatShortDate(m.dateMs)}
                </span>
              </div>

              {/* Desktop hover action icons — omitted in touchMode (replaced by swipe triage + Reader thumb bar) */}
              {!touchMode && (
              <div className="hidden items-center gap-0.5 group-hover:flex">
                {isRestoreFolder ? (
                  <>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => onRestoreToInbox(m.id)}
                      title="Move to Inbox"
                      aria-label="Move to Inbox"
                      className="inline-flex size-5 items-center justify-center rounded text-sky-600 transition-colors hover:bg-sky-500/15 dark:text-sky-400"
                    >
                      <Icon name="Mail" className="size-3.5" />
                    </button>
                    {!m.inTrash && tab !== "trash" && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => onAction(m.id, "trash")}
                        title="Delete (Del)"
                        aria-label="Delete message"
                        className="inline-flex size-5 items-center justify-center rounded text-rose-600 transition-colors hover:bg-rose-500/15 dark:text-rose-400"
                      >
                        <Icon name="Trash2" className="size-3.5" />
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => onAction(m.id, "archive")}
                      title="Archive (E)"
                      aria-label="Archive message"
                      className="inline-flex size-5 items-center justify-center rounded text-emerald-600 transition-colors hover:bg-emerald-500/15 dark:text-emerald-400"
                    >
                      <Icon name="Archive" className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => onAction(m.id, "trash")}
                      title="Delete (Del)"
                      aria-label="Delete message"
                      className="inline-flex size-5 items-center justify-center rounded text-rose-600 transition-colors hover:bg-rose-500/15 dark:text-rose-400"
                    >
                      <Icon name="Trash2" className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => onAction(m.id, "unimportant")}
                      title="Ignore + auto-filter (U)"
                      aria-label="Ignore message"
                      className="inline-flex size-5 items-center justify-center rounded text-amber-600 transition-colors hover:bg-amber-500/15 dark:text-amber-400"
                    >
                      <Icon name="EyeOff" className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => onAction(m.id, "spam")}
                      title="Spam + unsubscribe + auto-filter (!)"
                      aria-label="Mark as spam"
                      className="inline-flex size-5 items-center justify-center rounded text-destructive transition-colors hover:bg-destructive/15"
                    >
                      <Icon name="AlertTriangle" className="size-3.5" />
                    </button>
                  </>
                )}
              </div>
              )}

              {/* Pinned Star button — larger hit-area on touchMode */}
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => onToggleStar(m.id, m.isStarred)}
                title={m.isStarred ? "Unstar (S)" : "Star (S)"}
                aria-label={m.isStarred ? "Unstar message" : "Star message"}
                className={cn(
                  "inline-flex shrink-0 items-center justify-center rounded transition-transform hover:scale-110",
                  touchMode ? "-my-2 -mr-1.5 size-10" : "size-5",
                  m.isStarred
                    ? "text-amber-500 dark:text-amber-400"
                    : "text-muted-foreground/45 hover:text-amber-500 dark:hover:text-amber-400",
                )}
              >
                <StarGlyph
                  filled={m.isStarred}
                  className={touchMode ? "size-4.5" : "size-3.5"}
                />
              </button>
            </div>
          </div>

          {/* Row 2: Subject */}
          <div
            className={cn(
              "mt-0.5 truncate text-[13px] leading-snug",
              m.isUnread
                ? "font-semibold text-foreground"
                : "font-medium text-foreground/90",
            )}
          >
            {m.subject}
          </div>

          {/* Row 3: Snippet */}
          <div className="mt-0.5 truncate text-xs leading-relaxed text-muted-foreground">
            {m.snoozedUntil
              ? `Snoozed until ${formatFullDate(m.snoozedUntil)}`
              : decodeHtmlEntities(m.snippet)}
          </div>
        </div>
        </div>
      </div>
      </div>
    );
  },
);
MessageCard.displayName = "MessageCard";
