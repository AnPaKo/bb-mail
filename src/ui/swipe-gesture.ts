import type { TabKey } from "./format.js";

/**
 * Left-edge deadzone (px) so iOS Safari and Android gesture navigation
 * ("swipe from left edge to go Back") is never hijacked by card swipe-to-action.
 */
export const SWIPE_EDGE_BACK_GUARD_PX = 32;
const SWIPE_LOCK_MIN_DISTANCE_PX = 10;
const SWIPE_HORIZONTAL_RATIO = 1.5;
const SWIPE_COMMIT_RATIO = 0.5;
const SWIPE_COMMIT_MIN_PX = 84;
const SWIPE_ARM_MIN_PX = 150;
const SWIPE_ARM_MAX_PX = 220;
const SWIPE_DISARM_HYSTERESIS_RATIO = 0.84;
const SWIPE_FLICK_MIN_RATIO = 0.38;
const SWIPE_FLICK_VELOCITY_PX_PER_SEC = 950;
export const SWIPE_MAX_OFFSET_PX = 148;

export type SwipeIntent = "delete" | "archive" | "restore";
export type SwipeAxisLock = "pending" | "horizontal" | "vertical";

export interface SwipeDirectionCapabilities {
  left: SwipeIntent | null;
  right: SwipeIntent | null;
}

export interface SwipeThresholds {
  armPx: number;
  disarmPx: number;
  flickMinPx: number;
  flickVelocityPxPerSec: number;
}

export interface SpringStepInput {
  value: number;
  velocity: number;
  target: number;
  stiffness: number;
  damping: number;
  dtSec: number;
}

export interface SpringStepOutput {
  value: number;
  velocity: number;
  settled: boolean;
}

export const getCardSwipeCapabilities = (
  tab: TabKey,
  inTrash: boolean,
): SwipeDirectionCapabilities => {
  const isRestoreFolder =
    tab === "trash" || tab === "archive" || tab === "snoozed" || inTrash;
  return {
    left: tab === "trash" || inTrash ? null : "delete",
    right: isRestoreFolder ? "restore" : "archive",
  };
};

export const canStartCardSwipe = (startX: number): boolean =>
  startX >= SWIPE_EDGE_BACK_GUARD_PX;

export const resolveSwipeAxisLock = (
  dx: number,
  dy: number,
): SwipeAxisLock => {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (Math.hypot(absX, absY) < SWIPE_LOCK_MIN_DISTANCE_PX) {
    return "pending";
  }
  if (absX > absY * SWIPE_HORIZONTAL_RATIO) {
    return "horizontal";
  }
  return "vertical";
};

export const getSwipeThresholds = (cardWidth: number): SwipeThresholds => {
  const safeW = Math.max(240, cardWidth);
  const armPx = Math.max(
    SWIPE_ARM_MIN_PX,
    Math.min(SWIPE_ARM_MAX_PX, Math.round(safeW * SWIPE_COMMIT_RATIO)),
  );
  const disarmPx = Math.round(armPx * SWIPE_DISARM_HYSTERESIS_RATIO);
  const flickMinPx = Math.max(56, Math.round(safeW * SWIPE_FLICK_MIN_RATIO));
  return {
    armPx,
    disarmPx,
    flickMinPx,
    flickVelocityPxPerSec: SWIPE_FLICK_VELOCITY_PX_PER_SEC,
  };
};

/**
 * Evaluates whether the swipe has crossed the full-fill arming threshold (~35% width),
 * with a hysteresis band (~28% width) so users can smoothly pull back to cancel
 * without flickering right on the boundary.
 */
export const resolveSwipeArmedState = (args: {
  rawDx: number;
  cardWidth: number;
  caps: SwipeDirectionCapabilities;
  prevArmed: SwipeIntent | null;
}): SwipeIntent | null => {
  const { rawDx, cardWidth, caps, prevArmed } = args;
  const { armPx, disarmPx } = getSwipeThresholds(cardWidth);

  if (rawDx > 0 && caps.right) {
    if (prevArmed === caps.right) {
      return rawDx >= disarmPx ? caps.right : null;
    }
    return rawDx >= armPx ? caps.right : null;
  }
  if (rawDx < 0 && caps.left) {
    const absDx = -rawDx;
    if (prevArmed === caps.left) {
      return absDx >= disarmPx ? caps.left : null;
    }
    return absDx >= armPx ? caps.left : null;
  }
  return null;
};

/**
 * Evaluates final commit intent on finger release: commits if currently armed
 * OR if released with a decisive horizontal flick past the minimum flick distance.
 */
export const evaluateSwipeRelease = (args: {
  rawDx: number;
  velocityX: number;
  cardWidth: number;
  caps: SwipeDirectionCapabilities;
  armedIntent: SwipeIntent | null;
}): SwipeIntent | null => {
  const { rawDx, velocityX, cardWidth, caps, armedIntent } = args;
  if (armedIntent !== null) return armedIntent;
  const { flickMinPx, flickVelocityPxPerSec } = getSwipeThresholds(cardWidth);
  if (
    rawDx >= flickMinPx &&
    velocityX >= flickVelocityPxPerSec &&
    caps.right
  ) {
    return caps.right;
  }
  if (
    rawDx <= -flickMinPx &&
    velocityX <= -flickVelocityPxPerSec &&
    caps.left
  ) {
    return caps.left;
  }
  return null;
};

/**
 * Semi-implicit Euler spring integrator for 60/120fps rAF animations.
 * Frame-rate independent with dt clamped to 32ms to prevent numerical blow-up.
 */
export const stepSpring = (input: SpringStepInput): SpringStepOutput => {
  const dt = Math.min(0.032, Math.max(0.001, input.dtSec));
  const displacement = input.value - input.target;
  const accel = -input.stiffness * displacement - input.damping * input.velocity;
  const nextVel = input.velocity + accel * dt;
  const nextVal = input.value + nextVel * dt;
  const settled =
    Math.abs(nextVal - input.target) < 0.6 && Math.abs(nextVel) < 8;
  if (settled) {
    return { value: input.target, velocity: 0, settled: true };
  }
  return { value: nextVal, velocity: nextVel, settled: false };
};

export const clampSwipeOffset = (
  rawDx: number,
  caps: SwipeDirectionCapabilities,
): number => {
  if (rawDx < 0 && !caps.left) return 0;
  if (rawDx > 0 && !caps.right) return 0;
  const sign = rawDx < 0 ? -1 : 1;
  const abs = Math.abs(rawDx);
  if (abs <= SWIPE_COMMIT_MIN_PX) return rawDx;
  const extra = (abs - SWIPE_COMMIT_MIN_PX) * 0.35;
  return sign * Math.min(SWIPE_MAX_OFFSET_PX, SWIPE_COMMIT_MIN_PX + extra);
};

export const evaluateSwipeCommit = (args: {
  offsetX: number;
  cardWidth: number;
  caps: SwipeDirectionCapabilities;
}): SwipeIntent | null => {
  const { offsetX, cardWidth, caps } = args;
  const threshold = Math.max(
    SWIPE_COMMIT_MIN_PX,
    Math.min(130, Math.round(cardWidth * 0.3)),
  );
  if (offsetX <= -threshold && caps.left) {
    return caps.left;
  }
  if (offsetX >= threshold && caps.right) {
    return caps.right;
  }
  return null;
};
