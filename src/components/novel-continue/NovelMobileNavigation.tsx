import { Image } from 'expo-image';
import { router, usePathname, type Href } from 'expo-router';
import { useNavigation } from 'expo-router/react-navigation';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { MobileIcon, type MobileIconName } from '@/components/mobile/MobileUI';
import { ThemedText } from '@/components/themed-text';
import { Fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useNovelLibraryStore } from '@/store/novel-library-store';
import { resolveNovelImageUri } from '@/utils/novel-images';
import { useNovelWorkspace } from '@/components/novel-workspace/NovelWorkspaceContext';
import { NOVEL_WORKSPACE_NAV_GROUPS, type NovelWorkspaceNavKey } from '@/constants/novel-navigation';

type Destination = { label: string; path: string; icon: MobileIconName };
export function NovelMobileNavigation({ novelId, title, backToChapters = false }: { novelId: string; title?: string; backToChapters?: boolean }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const navigation = useNavigation();
  const novel = useNovelLibraryStore(state => state.entries.find(item => item.id === novelId));
  const coverUri = resolveNovelImageUri(novel?.coverImageUri);
  const [open, setOpen] = useState(false);
  const { openInspiration } = useNovelWorkspace();
  const icons: Record<NovelWorkspaceNavKey, MobileIconName> = {
    chapters: { ios: 'book', android: 'menu_book', web: 'menu_book' }, outline: { ios: 'map', android: 'map', web: 'map' },
    characters: { ios: 'person.2', android: 'group', web: 'group' }, knowledge: { ios: 'books.vertical', android: 'library_books', web: 'library_books' },
    foreshadows: { ios: 'bookmark', android: 'bookmark_border', web: 'bookmark_border' }, import: { ios: 'square.and.arrow.down', android: 'file_download', web: 'file_download' }, settings: { ios: 'gearshape', android: 'settings', web: 'settings' },
  };
  const groups = NOVEL_WORKSPACE_NAV_GROUPS.map(group => ({ label: group.label, items: group.items.map(item => ({ label: item.label, path: item.path + novelId, icon: icons[item.key] })) }));
  const activeDestination = groups.flatMap(group => group.items).find(item => pathname === item.path);
  const pageTitle = title ?? activeDestination?.label ?? '工作台';
  function navigate(destination: Destination) {
    setOpen(false);
    if (pathname === destination.path) return;
    router.push(destination.path as Href);
  }
  function goBack() {
    if (!backToChapters) {
      router.replace('/(tabs)/novels');
      return;
    }
    const state = navigation.getState?.();
    const previous = state ? state.routes[state.index - 1] : undefined;
    const previousNovelId = previous?.params && typeof previous.params === 'object' && 'novelId' in previous.params
      ? previous.params.novelId
      : undefined;
    if (navigation.canGoBack() && previousNovelId === novelId) {
      navigation.goBack();
      return;
    }
    router.replace(`/novel/chapters/${novelId}` as Href);
  }

  return <>
    <View style={[styles.bar, { borderBottomColor: theme.outlineVariant, backgroundColor: theme.background }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={backToChapters ? '返回上一页或章节目录' : '返回书架'} onPress={goBack} style={({ pressed }) => [styles.back, pressed && styles.pressed]}><MobileIcon name={{ ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }} size={20} /><ThemedText type="small" themeColor="primary">{backToChapters ? '返回' : '书架'}</ThemedText></Pressable>
      <ThemedText numberOfLines={1} accessibilityRole="header" style={styles.title}>{pageTitle}</ThemedText>
      <Pressable accessibilityRole="button" accessibilityLabel="打开灵感对话" onPress={openInspiration} style={({ pressed }) => [styles.inspiration, pressed && styles.pressed]}><ThemedText style={styles.bulb}>💡</ThemedText></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="打开作品导航" accessibilityState={{ expanded: open }} onPress={() => setOpen(true)} style={({ pressed }) => [styles.button, pressed && styles.pressed]}><MobileIcon name={{ ios: 'square.grid.2x2', android: 'grid_view', web: 'grid_view' }} size={21} /><ThemedText type="small" themeColor="primary">导航</ThemedText></Pressable>
    </View>
    <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
      <View style={[styles.backdrop, { backgroundColor: theme.scrim }]}><Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} /><SafeAreaView edges={['top', 'bottom', 'left', 'right']} style={[styles.page, { backgroundColor: theme.background }]}>
        <View style={styles.modalBar}><ThemedText accessibilityRole="header" style={styles.modalTitle}>作品导航</ThemedText><Pressable accessibilityRole="button" accessibilityLabel="关闭作品导航" onPress={() => setOpen(false)} style={({ pressed }) => [styles.close, pressed && styles.pressed]}><MobileIcon name={{ ios: 'xmark', android: 'close', web: 'close' }} size={24} /></Pressable></View>
        <ScrollView contentContainerStyle={[styles.menu, { paddingBottom: Math.max(insets.bottom + 20, 32) }]} showsVerticalScrollIndicator={false}>
          <View style={styles.identity}>
            {coverUri ? <Image source={{ uri: coverUri }} contentFit="cover" style={styles.cover} /> : <View style={[styles.cover, styles.fallback, { backgroundColor: theme.primaryContainer }]}><MobileIcon name={{ ios: 'book', android: 'menu_book', web: 'menu_book' }} size={26} /></View>}
            <View style={styles.identityCopy}><ThemedText style={styles.novelName}>{novel?.name || '作品'}</ThemedText></View>
          </View>
          {groups.map(group => <View key={group.label} style={styles.group}>
            <View style={styles.groupHeading}><ThemedText type="smallBold" themeColor="primary">{group.label}</ThemedText><View style={[styles.rule, { backgroundColor: theme.outlineVariant }]} /></View>
            {group.items.map(item => <Pressable key={item.label} accessibilityRole="button" accessibilityState={{ selected: activeDestination?.label === item.label }} onPress={() => navigate(item)} style={({ pressed }) => [styles.destination, { borderBottomColor: theme.outlineVariant }, (pressed || activeDestination?.label === item.label) && { backgroundColor: theme.surfaceVariant }]}>
              <View style={[styles.icon, { backgroundColor: theme.primaryContainer }]}><MobileIcon name={item.icon} /></View>
              <View style={styles.destinationCopy}><ThemedText style={styles.destinationTitle}>{item.label}</ThemedText></View>
              <MobileIcon name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }} size={19} color={theme.textSecondary} />
            </Pressable>)}
          </View>)}

        </ScrollView>
      </SafeAreaView></View>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  bar: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { flex: 1, textAlign: 'center', fontSize: 17, lineHeight: 24, fontWeight: '700' }, back: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 4 }, button: { minHeight: 48, minWidth: 64, flexDirection: 'row', gap: 6, justifyContent: 'center', alignItems: 'center' }, inspiration: { minHeight: 48, minWidth: 40, alignItems: 'center', justifyContent: 'center' }, bulb: { fontSize: 20 },
  backdrop: { flex: 1, justifyContent: 'flex-end' }, page: { height: '85%', maxHeight: '85%', borderTopLeftRadius: 18, borderTopRightRadius: 18, overflow: 'hidden' }, modalBar: { paddingHorizontal: 16, minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, modalTitle: { fontSize: 21, lineHeight: 30, fontWeight: '700' }, close: { width: 48, height: 48, justifyContent: 'center', alignItems: 'flex-end' },
  menu: { paddingHorizontal: 16, paddingBottom: 20, gap: 14, width: '100%', maxWidth: 720, alignSelf: 'center' }, identity: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingTop: 8, paddingBottom: 8 }, cover: { width: 48, height: 60, borderRadius: 10 }, fallback: { alignItems: 'center', justifyContent: 'center' }, identityCopy: { flex: 1, minWidth: 0, gap: 4 }, novelName: { fontFamily: Fonts.serif, fontSize: 24, lineHeight: 34, fontWeight: '600' },
  group: { gap: 2 }, groupHeading: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 4 }, rule: { height: StyleSheet.hairlineWidth, flex: 1 },
  destination: { minHeight: 64, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 10, paddingHorizontal: 2, flexDirection: 'row', alignItems: 'center', gap: 12 }, icon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }, destinationCopy: { flex: 1, minWidth: 0, gap: 2 }, destinationTitle: { fontSize: 16, lineHeight: 24, fontWeight: '600' }, description: { fontSize: 12, lineHeight: 18 }, pressed: { opacity: 0.7 },
});
