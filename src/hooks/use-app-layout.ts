import { useWindowDimensions } from 'react-native';

import { useDesktopLayout } from './use-desktop-layout';

/** Shared responsive layout facts for screens that need the same breakpoints. */
export function useAppLayout({ mobileBreakpoint = 700 } = {}) {
  const { width, height } = useWindowDimensions();
  const desktop = useDesktopLayout();
  const mobile = !desktop || width < mobileBreakpoint;
  return {
    width,
    height,
    desktop,
    mobile,
    compact: width < mobileBreakpoint,
    wide: width >= 900,
  };
}
