import { useLayoutEffect, type RefObject } from "react";

/**
 * Keeps a `<textarea>` height strictly matched to its full content (`scrollHeight`)
 * with zero internal scrollbar — updates synchronously on mount, open, programmatic
 * value changes (quoted reply, AI draft, signature swap), typing, deleting, and
 * container width changes (device rotation / split resize).
 */
export const useAutoGrowTextarea = (
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  enabled: boolean,
  minHeightPx = 96,
): void => {
  useLayoutEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;
    const syncHeight = () => {
      // Preserve parent scroll container position when resetting height to measure
      const scrollParent = el.closest<HTMLElement>(".overflow-y-auto");
      const prevScrollTop = scrollParent?.scrollTop ?? 0;
      el.style.height = "0px";
      const next = Math.max(minHeightPx, el.scrollHeight);
      el.style.height = `${next}px`;
      if (scrollParent && scrollParent.scrollTop !== prevScrollTop) {
        scrollParent.scrollTop = prevScrollTop;
      }
    };
    syncHeight();
    if (typeof ResizeObserver === "undefined") return;
    let lastWidth = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== lastWidth) {
        lastWidth = el.clientWidth;
        syncHeight();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, value, enabled, minHeightPx]);
};
