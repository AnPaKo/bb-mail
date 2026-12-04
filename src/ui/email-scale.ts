export const EMAIL_SCALE_MIN = 0.45;
const EMAIL_SCALE_OVERFLOW_TOLERANCE_PX = 8;
const EMAIL_SCALE_MAX_CONTAINER_PX = 720;

export interface EmailScaleResult {
  scale: number;
  scaled: boolean;
  scaledHeight: number;
}

/**
 * Computes a fit-to-width scale factor for fixed-width HTML marketing emails
 * (e.g. 600-700px tables) rendered inside narrow mobile or tablet viewports.
 * Leaves fluid/plain emails untouched (scale = 1).
 */
export const computeEmailFitScale = (args: {
  contentWidth: number;
  contentHeight: number;
  containerWidth: number;
  plainOnly: boolean;
  fitToWidth: boolean;
}): EmailScaleResult => {
  const { contentWidth, contentHeight, containerWidth, plainOnly, fitToWidth } =
    args;
  const safeHeight = Math.max(80, Math.ceil(contentHeight));

  if (
    plainOnly ||
    containerWidth <= 0 ||
    contentWidth <= 0 ||
    containerWidth >= EMAIL_SCALE_MAX_CONTAINER_PX
  ) {
    return { scale: 1, scaled: false, scaledHeight: safeHeight };
  }

  const overflows =
    contentWidth > containerWidth + EMAIL_SCALE_OVERFLOW_TOLERANCE_PX;
  if (!overflows) {
    return { scale: 1, scaled: false, scaledHeight: safeHeight };
  }

  if (!fitToWidth) {
    return { scale: 1, scaled: true, scaledHeight: safeHeight };
  }

  const rawScale = containerWidth / contentWidth;
  const scale = Math.max(EMAIL_SCALE_MIN, Math.min(1, rawScale));
  const scaledHeight = Math.max(80, Math.ceil(contentHeight * scale));
  return { scale, scaled: true, scaledHeight };
};
