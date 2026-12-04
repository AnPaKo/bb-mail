import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { stepSpring } from "./swipe-gesture.js";

interface SwipeToDismissSheetContentProps {
  onDismiss: () => void;
  className?: string;
  children: ReactNode;
}

const DISMISS_DISTANCE_PX = 88;
const DISMISS_HEIGHT_RATIO = 0.28;
const FLICK_MIN_DISTANCE_PX = 36;
const FLICK_VELOCITY_PX_PER_SEC = 520;
const VELOCITY_WINDOW_MS = 80;

interface TouchSample {
  y: number;
  t: number;
}

interface SavedDrawerStyles {
  drawerEl: HTMLElement | null;
  backdropEl: HTMLElement | null;
  prevTransition: string;
  prevWillChange: string;
  prevPointerEvents: string;
  prevBackdropTransition: string;
  prevBackdropWillChange: string;
}

interface ActiveDragState {
  touchId: number;
  startX: number;
  startY: number;
  baseY: number;
  dy: number;
  samples: TouchSample[];
  locked: "pending" | "dismiss" | "scroll";
  styles: SavedDrawerStyles;
  sheetHeight: number;
}

/**
 * Enables silky 60/120fps swipe-down-to-dismiss from anywhere inside a BB `ResponsiveDrawerShell`
 * (whose built-in drag gesture only listens on the small top handle bar).
 *
 * Uses a native `{ passive: false }` touchmove listener + direct GPU `translate3d` updates
 * + pure `requestAnimationFrame` spring physics (`stepSpring`) for both snap-back and full
 * slide-off dismissal (zero CSS transitions during gesture or release).
 */
export const SwipeToDismissSheetContent = ({
  onDismiss,
  className,
  children,
}: SwipeToDismissSheetContentProps) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const dragRef = useRef<ActiveDragState | null>(null);
  const springRafRef = useRef<number | null>(null);
  const currentYRef = useRef(0);
  const activeStylesRef = useRef<SavedDrawerStyles | null>(null);
  const dismissingRef = useRef(false);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const findScrollableAtTouch = (target: EventTarget | null): HTMLElement | null => {
      let cur = target instanceof HTMLElement ? target : null;
      while (cur && cur !== root.parentElement) {
        if (cur.scrollHeight > cur.clientHeight + 1) {
          const oy = getComputedStyle(cur).overflowY;
          if (oy === "auto" || oy === "scroll" || oy === "overlay") {
            return cur;
          }
        }
        cur = cur.parentElement;
      }
      return root;
    };

    const getSheetElements = (): {
      drawerEl: HTMLElement | null;
      backdropEl: HTMLElement | null;
    } => {
      const drawerEl =
        root.closest<HTMLElement>("[data-persistent-drawer-content]") ?? null;
      const backdropEl =
        drawerEl?.previousElementSibling instanceof HTMLElement &&
        drawerEl.previousElementSibling.hasAttribute(
          "data-persistent-drawer-backdrop",
        )
          ? drawerEl.previousElementSibling
          : null;
      return { drawerEl, backdropEl };
    };

    const captureStyles = (): SavedDrawerStyles => {
      if (activeStylesRef.current) return activeStylesRef.current;
      const { drawerEl, backdropEl } = getSheetElements();
      const saved: SavedDrawerStyles = {
        drawerEl,
        backdropEl,
        prevTransition: drawerEl?.style.transition ?? "",
        prevWillChange: drawerEl?.style.willChange ?? "",
        prevPointerEvents: drawerEl?.style.pointerEvents ?? "",
        prevBackdropTransition: backdropEl?.style.transition ?? "",
        prevBackdropWillChange: backdropEl?.style.willChange ?? "",
      };
      activeStylesRef.current = saved;
      return saved;
    };

    const applyVisualOffset = (
      styles: SavedDrawerStyles,
      y: number,
      sheetHeight: number,
    ) => {
      const clampedY = Math.max(0, y);
      currentYRef.current = clampedY;
      if (styles.drawerEl) {
        styles.drawerEl.style.transform = `translate3d(0, ${clampedY.toFixed(2)}px, 0)`;
      }
      if (styles.backdropEl) {
        const ratio = Math.max(0, Math.min(1, 1 - clampedY / sheetHeight));
        styles.backdropEl.style.opacity = ratio.toFixed(3);
      }
    };

    const restoreOpenStyles = (styles: SavedDrawerStyles) => {
      if (styles.drawerEl && styles.drawerEl.isConnected) {
        styles.drawerEl.style.transition = styles.prevTransition;
        styles.drawerEl.style.willChange = styles.prevWillChange;
        styles.drawerEl.style.pointerEvents = styles.prevPointerEvents;
        styles.drawerEl.style.transform = "translate3d(0, 0, 0)";
      }
      if (styles.backdropEl && styles.backdropEl.isConnected) {
        styles.backdropEl.style.transition = styles.prevBackdropTransition;
        styles.backdropEl.style.willChange = styles.prevBackdropWillChange;
        styles.backdropEl.style.opacity = "1";
      }
      currentYRef.current = 0;
      activeStylesRef.current = null;
    };

    const cancelSpring = () => {
      if (springRafRef.current !== null) {
        cancelAnimationFrame(springRafRef.current);
        springRafRef.current = null;
      }
    };

    const computeReleaseVelocity = (samples: TouchSample[]): number => {
      if (samples.length < 2) return 0;
      const latest = samples[samples.length - 1]!;
      let earliest = samples[0]!;
      for (let i = samples.length - 2; i >= 0; i -= 1) {
        const s = samples[i]!;
        earliest = s;
        if (latest.t - s.t >= VELOCITY_WINDOW_MS) break;
      }
      const dtMs = latest.t - earliest.t;
      if (dtMs <= 1) return 0;
      return ((latest.y - earliest.y) / dtMs) * 1000;
    };

    const runSpringAnimation = (params: {
      styles: SavedDrawerStyles;
      sheetHeight: number;
      fromY: number;
      initialVy: number;
      targetY: number;
      stiffness: number;
      damping: number;
      stopAtY?: number;
      onComplete: () => void;
    }) => {
      cancelSpring();
      const {
        styles,
        sheetHeight,
        targetY,
        stiffness,
        damping,
        stopAtY,
        onComplete,
      } = params;
      let y = params.fromY;
      let vy = params.initialVy;
      let lastTime = performance.now();

      if (styles.drawerEl) {
        styles.drawerEl.style.transition = "none";
        styles.drawerEl.style.willChange = "transform";
      }
      if (styles.backdropEl) {
        styles.backdropEl.style.transition = "none";
        styles.backdropEl.style.willChange = "opacity";
      }

      const tick = (now: number) => {
        const dtSec = Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        const step = stepSpring({
          value: y,
          velocity: vy,
          target: targetY,
          stiffness,
          damping,
          dtSec,
        });
        y = step.value;
        vy = step.velocity;

        const reachedStop = stopAtY !== undefined && y >= stopAtY;
        applyVisualOffset(
          styles,
          reachedStop ? stopAtY : Math.max(0, y),
          sheetHeight,
        );

        if (reachedStop || step.settled) {
          springRafRef.current = null;
          onComplete();
          return;
        }
        springRafRef.current = requestAnimationFrame(tick);
      };

      springRafRef.current = requestAnimationFrame(tick);
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (dismissingRef.current) return;
      if (e.touches.length !== 1) return;
      const t = e.touches[0]!;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select")) return;

      const caughtMidSpring =
        springRafRef.current !== null && currentYRef.current > 0.5;
      if (caughtMidSpring) {
        cancelSpring();
      } else {
        const scrollable = findScrollableAtTouch(target);
        if (scrollable && scrollable.scrollTop > 1) return;
      }

      const styles = captureStyles();
      const rectH = styles.drawerEl?.getBoundingClientRect().height ?? 0;
      const sheetHeight = Math.max(
        260,
        Math.round(rectH || styles.drawerEl?.clientHeight || 400),
      );
      const baseY = caughtMidSpring ? currentYRef.current : 0;

      if (caughtMidSpring) {
        if (styles.drawerEl) {
          styles.drawerEl.style.transition = "none";
          styles.drawerEl.style.willChange = "transform";
        }
        if (styles.backdropEl) {
          styles.backdropEl.style.transition = "none";
          styles.backdropEl.style.willChange = "opacity";
        }
      }

      dragRef.current = {
        touchId: t.identifier,
        startX: t.clientX,
        startY: t.clientY,
        baseY,
        dy: baseY,
        samples: [{ y: t.clientY, t: performance.now() }],
        locked: caughtMidSpring ? "dismiss" : "pending",
        styles,
        sheetHeight,
      };
    };

    const handleTouchMove = (e: TouchEvent) => {
      const st = dragRef.current;
      if (!st) return;
      const t = Array.from(e.touches).find(
        (item) => item.identifier === st.touchId,
      );
      if (!t) return;

      const dx = t.clientX - st.startX;
      const rawDy = t.clientY - st.startY;

      if (st.locked === "pending") {
        if (Math.hypot(dx, rawDy) < 7) return;
        if (rawDy > 0 && rawDy > Math.abs(dx) * 1.15) {
          const scrollable = findScrollableAtTouch(e.target);
          if (scrollable && scrollable.scrollTop > 1) {
            st.locked = "scroll";
            activeStylesRef.current = null;
            return;
          }
          st.locked = "dismiss";
          // Recenter startY slightly so the drawer tracks smoothly from 0 without a 7px jump
          st.startY = t.clientY;
          if (st.styles.drawerEl) {
            st.styles.drawerEl.style.transition = "none";
            st.styles.drawerEl.style.willChange = "transform";
          }
          if (st.styles.backdropEl) {
            st.styles.backdropEl.style.transition = "none";
            st.styles.backdropEl.style.willChange = "opacity";
          }
        } else {
          st.locked = "scroll";
          activeStylesRef.current = null;
          return;
        }
      }

      if (st.locked !== "dismiss") return;

      // Prevent iOS Safari scroll rubber-banding while dragging the sheet
      if (e.cancelable) {
        e.preventDefault();
      }

      const now = performance.now();
      st.samples.push({ y: t.clientY, t: now });
      while (
        st.samples.length > 8 &&
        now - st.samples[0]!.t > VELOCITY_WINDOW_MS * 1.5
      ) {
        st.samples.shift();
      }

      st.dy = Math.max(0, st.baseY + (t.clientY - st.startY));
      // Zero layout reads here (sheetHeight cached on touchstart); direct GPU write gives 0-frame finger tracking
      applyVisualOffset(st.styles, st.dy, st.sheetHeight);
    };

    const finishDrag = (cancelled: boolean) => {
      const st = dragRef.current;
      if (!st) return;
      dragRef.current = null;

      if (st.locked !== "dismiss") {
        activeStylesRef.current = null;
        return;
      }

      const vy = computeReleaseVelocity(st.samples);
      const distanceThreshold = Math.min(
        DISMISS_DISTANCE_PX,
        Math.round(st.sheetHeight * DISMISS_HEIGHT_RATIO),
      );
      const shouldDismiss =
        !cancelled &&
        (st.dy >= distanceThreshold ||
          (st.dy >= FLICK_MIN_DISTANCE_PX && vy >= FLICK_VELOCITY_PX_PER_SEC));

      if (shouldDismiss) {
        dismissingRef.current = true;
        const { styles, sheetHeight } = st;
        if (styles.drawerEl) {
          styles.drawerEl.style.pointerEvents = "none";
        }
        if (styles.backdropEl) {
          styles.backdropEl.style.pointerEvents = "none";
        }

        // Pure rAF spring glide all the way off the bottom edge, preserving downward momentum
        runSpringAnimation({
          styles,
          sheetHeight,
          fromY: st.dy,
          initialVy: Math.max(vy, 520),
          targetY: Math.round(sheetHeight * 1.18) + 48,
          stopAtY: sheetHeight,
          stiffness: 240,
          damping: 30,
          onComplete: () => {
            // Pin closed geometry with transition: none so React's open={false} commits silently
            if (styles.drawerEl && styles.drawerEl.isConnected) {
              styles.drawerEl.style.transition = "none";
              styles.drawerEl.style.transform = "translate3d(0, 100%, 0)";
            }
            if (styles.backdropEl && styles.backdropEl.isConnected) {
              styles.backdropEl.style.transition = "none";
              styles.backdropEl.style.opacity = "0";
            }
            currentYRef.current = 0;
            activeStylesRef.current = null;
            dismissingRef.current = false;

            onDismissRef.current();

            // Restore BB's transition styles after React commits open={false} so next open animates normally
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                if (styles.drawerEl && styles.drawerEl.isConnected) {
                  styles.drawerEl.style.transition = styles.prevTransition;
                  styles.drawerEl.style.willChange = styles.prevWillChange;
                  styles.drawerEl.style.pointerEvents = styles.prevPointerEvents;
                }
                if (styles.backdropEl && styles.backdropEl.isConnected) {
                  styles.backdropEl.style.transition =
                    styles.prevBackdropTransition;
                  styles.backdropEl.style.willChange =
                    styles.prevBackdropWillChange;
                }
              });
            });
          },
        });
      } else {
        // Pure rAF spring return to resting position (0)
        runSpringAnimation({
          styles: st.styles,
          sheetHeight: st.sheetHeight,
          fromY: st.dy,
          initialVy: vy,
          targetY: 0,
          stiffness: 300,
          damping: 32,
          onComplete: () => {
            restoreOpenStyles(st.styles);
          },
        });
      }
    };

    const onTouchEnd = () => finishDrag(false);
    const onTouchCancel = () => finishDrag(true);

    root.addEventListener("touchstart", handleTouchStart, { passive: true });
    root.addEventListener("touchmove", handleTouchMove, { passive: false });
    root.addEventListener("touchend", onTouchEnd, { passive: true });
    root.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      root.removeEventListener("touchstart", handleTouchStart);
      root.removeEventListener("touchmove", handleTouchMove);
      root.removeEventListener("touchend", onTouchEnd);
      root.removeEventListener("touchcancel", onTouchCancel);
      cancelSpring();
      dragRef.current = null;
      dismissingRef.current = false;
      if (activeStylesRef.current) {
        const saved = activeStylesRef.current;
        activeStylesRef.current = null;
        if (saved.drawerEl && saved.drawerEl.isConnected) {
          saved.drawerEl.style.transition = saved.prevTransition;
          saved.drawerEl.style.willChange = saved.prevWillChange;
          saved.drawerEl.style.pointerEvents = saved.prevPointerEvents;
        }
        if (saved.backdropEl && saved.backdropEl.isConnected) {
          saved.backdropEl.style.transition = saved.prevBackdropTransition;
          saved.backdropEl.style.willChange = saved.prevBackdropWillChange;
        }
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      data-swipe-dismiss-sheet="true"
      data-no-sidebar-swipe="true"
      data-no-secondary-panel-swipe="true"
      className={cn(
        "min-h-0 flex-1 overflow-y-auto overscroll-contain",
        className,
      )}
    >
      {children}
    </div>
  );
};
