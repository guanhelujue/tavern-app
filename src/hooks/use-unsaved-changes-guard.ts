import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { useIsFocused, useNavigation, usePreventRemove } from 'expo-router/react-navigation';

import { confirmAppAction } from '@/utils/app-alert';

type Options = {
  title?: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  allowLeaveRef?: { current: boolean };
  blockedRef?: { current: boolean };
  onLeave?: () => void;
};

/** Shared navigation and browser guard for editable screens with unsaved state. */
export function useUnsavedChangesGuard(when: boolean, options: Options = {}) {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const { title = '放弃未保存修改？', message = '离开页面会丢失当前修改。', confirmLabel = '离开', cancelLabel, allowLeaveRef, blockedRef, onLeave } = options;
  const pending = useRef(false);
  const replayingLink = useRef(false);

  usePreventRemove(when && focused, ({ data }) => {
    if (replayingLink.current) { navigation.dispatch(data.action); return; }
    if (allowLeaveRef?.current) {
      allowLeaveRef.current = false;
      navigation.dispatch(data.action);
      return;
    }
    if (blockedRef?.current) return;
    if (pending.current) return;
    pending.current = true;
    void confirmAppAction(title, message, { confirmLabel, cancelLabel }).then(confirmed => {
      if (!confirmed) return;
      onLeave?.();
      navigation.dispatch(data.action);
    }).finally(() => { pending.current = false; });
  });

  useEffect(() => {
    if (!when || !focused || Platform.OS !== 'web') return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    // A web Link can push a screen without removing this route. Intercept it
    // before React Router handles the click, then replay the actual link action.
    const beforeLink = (event: MouseEvent) => {
      if (replayingLink.current || event.defaultPrevented || event.button !== 0
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.download || (link.target && link.target !== '_self')) return;
      const target = new URL(link.href, window.location.href);
      if (target.origin !== window.location.origin
        || (target.pathname === window.location.pathname && target.search === window.location.search)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (blockedRef?.current || pending.current) return;
      pending.current = true;
      void confirmAppAction(title, message, { confirmLabel, cancelLabel }).then(confirmed => {
        if (!confirmed || blockedRef?.current || !link.isConnected) return;
        onLeave?.();
        replayingLink.current = true;
        try { link.click(); } finally { replayingLink.current = false; }
      }).finally(() => { pending.current = false; });
    };
    document.addEventListener('click', beforeLink, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', beforeLink, true);
    };
  }, [when, focused, blockedRef, title, message, confirmLabel, cancelLabel, onLeave]);
}
