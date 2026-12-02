import { NotoSansSC_400Regular } from '@expo-google-fonts/noto-sans-sc/400Regular';
import { NotoSerifSC_400Regular } from '@expo-google-fonts/noto-serif-sc/400Regular';
import { Stack, ThemeProvider, type ErrorBoundaryProps, type Theme } from 'expo-router';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Button, Platform, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { AppFeedbackHost } from '@/components/AppFeedbackHost';
import { ImageTasksHost } from '@/components/ImageTasksHost';
import { GenerationTasksHost } from '@/components/GenerationTasksHost';
import { useGenerationTasks } from '@/features/novel-knowledge/generation-task-registry';
import { useImageTaskSummaries } from '@/hooks/use-image-tasks';
import { DesktopAppShell } from '@/components/desktop/DesktopAppShell';
import { CHAT_BUNDLED_FONT_NAMES } from '@/constants/reading';
import { Fonts } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { useTavernStore } from '@/store/tavern-store';

SplashScreen.preventAutoHideAsync();

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, gap: 14, backgroundColor: theme.background }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '700' }}>页面加载遇到问题</Text>
      <Text selectable style={{ color: theme.textSecondary, textAlign: 'center' }}>{error.message || '发生了未知错误，请重试。'}</Text>
      <Button title="重试" onPress={() => void retry()} />
    </View>
  );
}

function FloatingTasks() {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const { tasks, visibleId } = useGenerationTasks();
  const imageTasks = useImageTaskSummaries();
  const [side, setSide] = useState<'right' | 'left'>('right');
  const onRight = side === 'right';
  if (!tasks.length && !imageTasks.length) return null;
  return <View pointerEvents="box-none" style={{ position: 'absolute', ...(onRight ? { right: insets.right + 12 } : { left: insets.left + 12 }), bottom: insets.bottom + 68, maxWidth: '90%', alignItems: onRight ? 'flex-end' : 'flex-start', gap: 6, zIndex: 5 }}>
    {!visibleId && <Pressable accessibilityRole="button" accessibilityLabel={onRight ? '将任务胶囊移到左侧' : '将任务胶囊移到右侧'} onPress={() => setSide(onRight ? 'left' : 'right')} style={{ minHeight: 44, paddingHorizontal: 12, borderRadius: 16, justifyContent: 'center', backgroundColor: theme.surfaceElevated }}><Text style={{ fontSize: 13, color: theme.text }}>{onRight ? '移到左侧' : '移到右侧'}</Text></Pressable>}
    <GenerationTasksHost />
    <ImageTasksHost />
  </View>;
}

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const theme = useTheme();
  const hasHydrated = useTavernStore((state) => state.hasHydrated);
  const databaseMode = useTavernStore((state) => state.databaseMode);
  const migrationError = useTavernStore((state) => state.migrationError);
  const awaitingArchive = Platform.OS !== 'web' && databaseMode !== 'sqlite' && databaseMode !== 'web-fallback';
  const motionEnabled = useTavernStore((state) => state.appearanceSettings.motionEnabled);
  const navigationTheme: Theme = {
    dark: colorScheme === 'dark',
    colors: {
      primary: theme.primary,
      background: theme.background,
      card: theme.surfaceElevated,
      text: theme.text,
      border: theme.outlineVariant,
      notification: theme.error,
    },
    fonts: {
      regular: { fontFamily: Fonts.sans, fontWeight: '400' },
      medium: { fontFamily: Fonts.sans, fontWeight: '500' },
      bold: { fontFamily: Fonts.sans, fontWeight: '700' },
      heavy: { fontFamily: Fonts.sans, fontWeight: '800' },
    },
  };
  const [fontsLoaded, fontError] = useFonts({
    [CHAT_BUNDLED_FONT_NAMES.song]: NotoSerifSC_400Regular,
    [CHAT_BUNDLED_FONT_NAMES.kai]: require('../../assets/fonts/LXGWWenKai-Regular.ttf'),
    [CHAT_BUNDLED_FONT_NAMES.deng]: NotoSansSC_400Regular,
  });

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(theme.background);
  }, [theme.background]);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <ThemeProvider value={navigationTheme}>
      <StatusBar style={colorScheme === 'dark' ? 'light' : 'dark'} />
      {hasHydrated ? <AnimatedSplashOverlay enabled={motionEnabled} /> : null}
      {awaitingArchive ? (
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, gap: 16, backgroundColor: theme.background }}>
          {databaseMode === 'migration-failed' ? <>
            <Text accessibilityRole="header" style={{ color: theme.text }}>作品资料读取失败</Text>
            <Text selectable style={{ color: theme.textSecondary }}>{migrationError}</Text>
            <Button title="重新读取" onPress={() => {
              void useTavernStore.getState().retryDatabaseMigration().catch((error) => console.error('[migration-coordinator]', error));
            }} />
          </> : <ActivityIndicator accessibilityLabel="正在读取作品资料" color={theme.accent} />}
        </View>
      ) : <DesktopAppShell>
        <Stack
          screenOptions={{
            headerShown: false,
            headerStyle: { backgroundColor: theme.surfaceElevated },
            headerTintColor: theme.text,
            headerTitleStyle: { fontFamily: Fonts.sans, fontWeight: '700' },
            headerShadowVisible: false,
            contentStyle: { backgroundColor: theme.background },
            animation: motionEnabled ? 'fade_from_bottom' : 'none',
          }}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="novel/create" options={{ headerShown: false }} />
          <Stack.Screen name="novel/world-outline/[novelId]" options={{ headerShown: false, animation: motionEnabled ? 'slide_from_right' : 'none' }} />
          <Stack.Screen name="novel/edit/[novelId]" options={{ headerShown: false }} />
          <Stack.Screen name="debug" options={{ headerShown: false }} />
        </Stack>
      </DesktopAppShell>}
      {!awaitingArchive && <FloatingTasks />}
      <AppFeedbackHost />
    </ThemeProvider>
  );
}
