import { useEffect, useState, type RefObject } from "react";
import { useIsCompactViewport } from "@/components/ui/hooks/use-compact-viewport";
import { useMediaQuery } from "@/components/ui/hooks/use-media-query";
import { usePointerCoarse } from "@/components/ui/hooks/use-pointer-coarse";
import { resolveLayoutMode, type LayoutMode } from "./mobile-nav.js";

const WIDE_VIEWPORT_QUERY = "(min-width: 1024px)";

export const useLayoutMode = (
  containerRef: RefObject<HTMLElement | null>,
): {
  mode: LayoutMode;
  isCompact: boolean;
  isMedium: boolean;
  isWide: boolean;
  isCoarsePointer: boolean;
} => {
  const isCompactViewport = useIsCompactViewport();
  const isWideViewport = useMediaQuery(WIDE_VIEWPORT_QUERY);
  const isCoarsePointer = usePointerCoarse();
  const [containerWidth, setContainerWidth] = useState<number | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) {
        setContainerWidth((prev) => (prev === w ? prev : w));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef]);

  const mode = resolveLayoutMode(
    isCompactViewport,
    isWideViewport,
    containerWidth,
  );

  return {
    mode,
    isCompact: mode === "compact",
    isMedium: mode === "medium",
    isWide: mode === "wide",
    isCoarsePointer,
  };
};
