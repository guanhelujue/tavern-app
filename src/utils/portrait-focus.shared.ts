export type PortraitFocus = {
  eyeX: number;
  eyeY: number;
  confidence?: number;
  detector?: 'mlkit' | 'opencv';
};

export type PortraitImageSize = {
  width: number;
  height: number;
};

export type PortraitContainerSize = {
  width: number;
  height: number;
};

// Default to top-anchored framing (0%) before face detection resolves so
// character cards always show the head and upper body rather than clipping the
// head into a torso-only crop.
const FALLBACK_EYE_POSITION = 0;

function finiteUnit(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : null;
}

export function normalizePortraitFocus(value: unknown): PortraitFocus | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const raw = value as Partial<PortraitFocus>;
  const eyeX = finiteUnit(raw.eyeX);
  const eyeY = finiteUnit(raw.eyeY);
  if (eyeX === null || eyeY === null) {
    return undefined;
  }
  const confidence = finiteUnit(raw.confidence);
  return {
    eyeX,
    eyeY,
    ...(confidence === null ? {} : { confidence }),
    ...(raw.detector === 'mlkit' || raw.detector === 'opencv'
      ? { detector: raw.detector }
      : {}),
  };
}

function clampPercent(value: number) {
  return Math.min(100, Math.max(0, value));
}

/**
 * Convert the normalized eye anchor into expo-image's object-position. The
 * calculation accounts for `contentFit="cover"`, so a full-body portrait and
 * a close-up can use the same card without a per-character offset.
 */
export function getPortraitContentPosition(
  focus: PortraitFocus | undefined,
  image: PortraitImageSize | undefined,
  container: PortraitContainerSize | undefined,
) {
  if (
    !focus ||
    !image ||
    !container ||
    image.width <= 0 ||
    image.height <= 0 ||
    container.width <= 0 ||
    container.height <= 0
  ) {
    return { top: `${FALLBACK_EYE_POSITION * 100}%`, left: '50%' };
  }

  const scale = Math.max(container.width / image.width, container.height / image.height);
  const renderedWidth = image.width * scale;
  const renderedHeight = image.height * scale;
  const overflowX = Math.max(0, renderedWidth - container.width);
  const overflowY = Math.max(0, renderedHeight - container.height);
  const targetX = container.width * 0.5;
  // Place eyes in the upper third of the frame so the top of the head and
  // upper body stay cleanly visible inside character cards.
  const targetY = container.height * 0.34;
  const renderedEyeX = focus.eyeX * renderedWidth;
  const renderedEyeY = focus.eyeY * renderedHeight;
  const positionX = overflowX > 0 ? (renderedEyeX - targetX) / overflowX : 0.5;
  const positionY = overflowY > 0 ? (renderedEyeY - targetY) / overflowY : 0.5;

  return {
    top: `${clampPercent(positionY * 100)}%`,
    left: `${clampPercent(positionX * 100)}%`,
  };
}

export const DEFAULT_PORTRAIT_FOCUS_FALLBACK = {
  top: `${FALLBACK_EYE_POSITION * 100}%`,
  left: '50%',
};
