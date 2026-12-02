import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PORTRAIT_FOCUS_FALLBACK,
  getPortraitContentPosition,
} from './portrait-focus.shared';

describe('portrait-focus framing', () => {
  it('anchors fallback framing at the top so heads are never cropped off', () => {
    expect(DEFAULT_PORTRAIT_FOCUS_FALLBACK).toEqual({ top: '0%', left: '50%' });
    expect(getPortraitContentPosition(undefined, undefined, undefined)).toEqual({
      top: '0%',
      left: '50%',
    });
  });

  it('places detected eyes in the upper third of portrait cards so head and upper body stay visible', () => {
    // Full-body 768x1024 portrait rendered inside a square/landscape card container
    const pos = getPortraitContentPosition(
      { eyeX: 0.5, eyeY: 0.14 },
      { width: 768, height: 1024 },
      { width: 160, height: 160 },
    );
    // Rendered height = 213.33, eyeY = 29.87, targetY = 54.4 => clamped to 0% (top of head visible)
    expect(pos.top).toBe('0%');
    expect(pos.left).toBe('50%');

    // Mid-portrait where eyeY is lower (0.35) should still stay in the upper region
    const midPos = getPortraitContentPosition(
      { eyeX: 0.5, eyeY: 0.35 },
      { width: 768, height: 1024 },
      { width: 160, height: 160 },
    );
    expect(Number.parseFloat(midPos.top)).toBeLessThan(40);
  });
});
