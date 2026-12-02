import { router, useLocalSearchParams, type Href } from 'expo-router';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { NovelMobileNavigation } from '@/components/novel-continue/NovelMobileNavigation';
import { ThemedText } from '@/components/themed-text';
import { StoryImportModal } from '@/features/story-import/StoryImportModal';
import { useTheme } from '@/hooks/use-theme';
import { useTavernStore } from '@/store/tavern-store';

export default function NovelImportScreen() {
  const params = useLocalSearchParams<{ novelId?: string | string[] }>();
  const novelId = Array.isArray(params.novelId) ? params.novelId[0] : params.novelId;
  const theme = useTheme();
  const hasHydrated = useTavernStore((state) => state.hasHydrated);
  const novel = useTavernStore((state) => state.novels.find((item) => item.id === novelId));

  function close() {
    if (router.canGoBack()) router.back();
    else router.replace((novel ? `/novel/world-outline/${novel.id}` : '/novels') as Href);
  }

  return <SafeAreaView style={[styles.page, { backgroundColor: theme.background }]}>
    {Platform.OS !== 'web' && novel ? <NovelMobileNavigation novelId={novel.id} title="导入资料" /> : null}
    {!hasHydrated ? <ThemedText style={styles.message}>正在读取作品…</ThemedText> : !novel ? <View style={styles.message}>
      <ThemedText>作品不存在。</ThemedText>
      <Pressable accessibilityRole="button" onPress={close} style={styles.back}><ThemedText themeColor="primary">返回</ThemedText></Pressable>
    </View> : <StoryImportModal key={novel.id} novelId={novel.id} visible embedded onClose={close} onNavigate={(path) => router.replace(path as Href)} />}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  message: { padding: 24, gap: 16 },
  back: { minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 16 },
});
