import { Redirect, Stack, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { OutlineWorkspace } from '@/features/outline-workspace/OutlineWorkspace';
import { NovelAvailabilityState } from '@/components/novel-continue/NovelAvailabilityState';
import { NovelMobileNavigation } from '@/components/novel-continue/NovelMobileNavigation';
import { useDesktopLayout } from '@/hooks/use-desktop-layout';
import { useTheme } from '@/hooks/use-theme';
import { useTavernStore } from '@/store/tavern-store';

/** The single novel-level outline entry. World-scoped links return here. */
export default function NovelOutlineRoute() {
  const params = useLocalSearchParams<{ novelId?: string; worldId?: string }>();
  const novelId = Array.isArray(params.novelId) ? params.novelId[0] : params.novelId;
  const desktop = useDesktopLayout();
  const theme = useTheme();
  const hasHydrated = useTavernStore((state) => state.hasHydrated);
  const novel = useTavernStore((state) => state.novels.find((item) => item.id === novelId));

  if (!novelId) return <Redirect href="/(tabs)/novels" />;
  if (!novel) return hasHydrated ? <Redirect href="/(tabs)/novels" /> : <NovelAvailabilityState />;
  if (params.worldId) return <Redirect href={`/novel/world-outline/${novelId}`} />;

  return desktop ? (
    <><Stack.Screen options={{ headerShown: false }} /><OutlineWorkspace novelId={novel.id} /></>
  ) : (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ headerShown: false }} />
      <NovelMobileNavigation novelId={novel.id} title="故事大纲" />
      <OutlineWorkspace novelId={novel.id} />
    </SafeAreaView>
  );
}
