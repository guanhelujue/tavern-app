import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { router, useGlobalSearchParams, usePathname } from 'expo-router';
import * as Clipboard from 'expo-clipboard';

import { NovelSceneInspirationPanel, NovelSceneInspirationModal } from '@/features/scene-inspiration/NovelSceneInspirationModal';
import type { Novel } from '@/types/tavern';
import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import { showAppAlert } from '@/utils/app-alert';

type NovelWorkspaceContextValue = {
  inspirationOpen: boolean;
  openInspiration: () => void;
  closeInspiration: () => void;
  pendingInstruction: string;
  pendingMessageId?: string;
  consumeInspirationInstruction: () => string;
};

const NovelWorkspaceContext = createContext<NovelWorkspaceContextValue | null>(null);

export function useNovelWorkspace() {
  const value = useContext(NovelWorkspaceContext);
  if (!value) throw new Error('useNovelWorkspace must be used within NovelWorkspaceProvider');
  return value;
}

export function NovelWorkspaceProvider({ novel, desktop, children }: { novel?: Novel; desktop: boolean; children: ReactNode }) {
  const theme = useTheme();
  const pathname = usePathname();
  const params = useGlobalSearchParams<{ chapterId?: string; inspirationId?: string }>();
  const { width } = useWindowDimensions();
  const sideDrawer = desktop && width >= 1100;
  const [inspirationOpen, setInspirationOpen] = useState(false);
  const [pending, setPending] = useState<{ content: string; messageId?: string }>({ content: '' });
  const context = useMemo<NovelWorkspaceContextValue>(() => ({
    inspirationOpen,
    openInspiration: () => setInspirationOpen(true),
    closeInspiration: () => setInspirationOpen(false),
    pendingInstruction: pending.content,
    pendingMessageId: pending.messageId,
    consumeInspirationInstruction: () => {
      const content = pending.content;
      setPending({ content: '' });
      return content;
    },
  }), [inspirationOpen, pending]);
  function handleUse(content: string, messageId?: string) {
    if (pathname.startsWith('/novel/chapters/')) {
      setPending({ content, messageId });
      if (novel && !params.chapterId && !params.inspirationId) router.push(`/novel/chapters/${novel.id}?chapterId=new`);
    } else {
      void Clipboard.setStringAsync(content).then(() => showAppAlert('已复制', '灵感回复已复制到剪贴板。')).catch(cause => showAppAlert('复制失败', cause instanceof Error ? cause.message : '请重试。'));
    }
    if (!sideDrawer) setInspirationOpen(false);
  }

  const panel = novel && inspirationOpen ? sideDrawer ? (
    <View style={[styles.desktopDrawer, { backgroundColor: theme.background, borderLeftColor: theme.outlineVariant }]}>
      <View style={styles.drawerHeader}>
        <ThemedText type="subtitle">灵感对话</ThemedText>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭灵感对话" onPress={() => setInspirationOpen(false)} style={styles.closeButton}>
          <ThemedText type="smallBold" themeColor="textSecondary">关闭</ThemedText>
        </Pressable>
      </View>
      <NovelSceneInspirationPanel
        novel={novel}
        embedded
        useLabel={pathname.startsWith('/novel/chapters/') ? '填入写作指令' : '复制'}
        onClose={() => setInspirationOpen(false)}
        onUse={handleUse}
      />
    </View>
  ) : (
    <NovelSceneInspirationModal
      visible
      novel={novel}
      onClose={() => setInspirationOpen(false)}
      onUse={handleUse}
      useLabel={pathname.startsWith('/novel/chapters/') ? '填入写作指令' : '复制'}
    />
  ) : null;

  return <NovelWorkspaceContext.Provider value={context}>
    <View style={[styles.frame, sideDrawer && inspirationOpen && styles.frameWithDrawer]}>{children}{panel}</View>
  </NovelWorkspaceContext.Provider>;
}

const styles = StyleSheet.create({
  frame: { flex: 1, minHeight: 0, minWidth: 0 },
  frameWithDrawer: { paddingRight: 400 },
  desktopDrawer: { position: 'absolute', top: 0, right: 0, bottom: 0, width: 400, borderLeftWidth: 1, zIndex: 20, elevation: 8 },
  drawerHeader: { minHeight: 56, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth },
  closeButton: { minHeight: 44, minWidth: 56, justifyContent: 'center', alignItems: 'flex-end' },
});
