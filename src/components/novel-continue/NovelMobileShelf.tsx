import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { MobileAction, MobileIcon, MobilePageIntro } from '@/components/mobile/MobileUI';
import { KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import { ThemedText } from '@/components/themed-text';
import { Fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { NovelLibraryEntry } from '@/store/novel-library-store';
import { chooseAppAction } from '@/utils/app-alert';
import { resolveNovelImageUri } from '@/utils/novel-images';

type Props = {
  novels: NovelLibraryEntry[];
  onOpen: (novelId: string) => void;
  onDelete: (novelId: string) => void;
  onCreate: () => void;
  onImport: () => void;
  showModelBanner?: boolean;
};

type Filter = 'all' | 'active' | 'draft';
export function NovelMobileShelf({ novels, onOpen, onDelete, onCreate, onImport, showModelBanner = false }: Props) {
  const theme = useTheme();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const books = useMemo(() => [...novels].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).filter((book) => filter === 'all' || (filter === 'draft' ? book.isDraft : !book.isDraft)).filter((book) => !query.trim() || `${book.name} ${book.worldName ?? ''} ${book.shortIntro ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())), [filter, novels, query]);

  async function manage(novel: NovelLibraryEntry) {
    const action = await chooseAppAction(novel.name, '作品管理', [
      { id: 'open', label: '章节创作' },
      { id: 'delete', label: '删除作品', destructive: true },
    ]);
    if (action === 'open') onOpen(novel.id);
    if (action === 'delete') onDelete(novel.id);
  }

  return (
    <FlatList
      data={books}
      keyExtractor={(item) => item.id}
      style={styles.list}
      contentContainerStyle={styles.content}
      ListHeaderComponent={
        <View style={[styles.header, { borderBottomColor: theme.outlineVariant }]}>
          <MobilePageIntro title="我的书架" action={<MobileAction label="导入备份" variant="text" onPress={onImport} />} />
          {novels.length > 0 && <View style={styles.tools}>
            <ThemedText type="small" themeColor="textSecondary">{books.length} 部作品 · 最近更新</ThemedText>
            <MobileAction label="新建作品" icon={{ ios: 'plus', android: 'add', web: 'add' }} onPress={onCreate} />
          </View>}
          {showModelBanner && <Pressable accessibilityRole="button" onPress={() => router.push('/settings' as never)} style={[styles.modelBanner, { backgroundColor: theme.primaryContainer, borderColor: theme.outlineVariant }]}><ThemedText type="smallBold" themeColor="onPrimaryContainer">尚未配置可用模型，前往设置 →</ThemedText></Pressable>}
          {novels.length > 0 && <>
            <TextInput accessibilityLabel="搜索作品" value={query} onChangeText={setQuery} placeholder="搜索书名…" placeholderTextColor={theme.textMuted} style={[styles.search, { color: theme.text, borderColor: theme.outlineVariant, backgroundColor: theme.surface }]} />
            <View style={styles.filters}>{(['all', 'active', 'draft'] as const).map((key) => <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: filter === key }} onPress={() => setFilter(key)} style={[styles.filter, filter === key && { backgroundColor: theme.primaryContainer }]}><ThemedText type="smallBold" themeColor={filter === key ? 'onPrimaryContainer' : 'textSecondary'}>{key === 'all' ? '全部' : key === 'active' ? '创作中' : '草稿'}</ThemedText></Pressable>)}</View>
          </>}
        </View>
      }
      ListEmptyComponent={
        <View style={styles.empty}>
          <View style={[styles.emptyCover, { backgroundColor: theme.primaryContainer, borderColor: theme.outlineVariant }]}>
            <View style={[styles.spine, { borderColor: theme.primary }]} />
            <MobileIcon name={{ ios: 'book', android: 'menu_book', web: 'menu_book' }} size={36} />
          </View>
          <ThemedText style={styles.emptyTitle}>{novels.length ? '没有匹配的作品' : '书架上还没有作品'}</ThemedText>
          <MobileAction label="新建作品" onPress={onCreate} icon={{ ios: 'plus', android: 'add', web: 'add' }} />
        </View>
      }
      renderItem={({ item, index }) => {
        const cover = resolveNovelImageUri(item.coverImageUri);
        const paperColors = [theme.primaryContainer, theme.secondaryContainer, theme.surfaceVariant];
        const initial = item.name.match(/[\p{L}\p{N}]/u)?.[0];
        return (
          <View style={[styles.full, styles.bookRow]}>
            <Pressable accessibilityRole="button" accessibilityLabel={'打开作品 ' + item.name}
              onPress={() => onOpen(item.id)} onLongPress={() => void manage(item)}
              style={({ pressed }) => [styles.bookBody, pressed && styles.pressed]}>
              <View style={[styles.cover, { backgroundColor: paperColors[index % paperColors.length], borderColor: theme.outlineVariant }]}>
                {cover
                  ? <Image source={{ uri: cover }} recyclingKey={cover} contentFit="cover" style={StyleSheet.absoluteFill} />
                  : <>
                    <View style={[styles.spine, { borderColor: theme.outline }]} />
                    <View style={[styles.bookplate, { borderColor: theme.outline }]}>
                      {initial
                        ? <ThemedText allowFontScaling={false} style={styles.initial}>{initial.toLocaleUpperCase()}</ThemedText>
                        : <MobileIcon name={{ ios: 'book', android: 'menu_book', web: 'menu_book' }} />}
                    </View>
                  </>}
              </View>
              <View style={{ flex: 1, gap: 8 }}><ThemedText numberOfLines={2} style={styles.title}>{item.name}</ThemedText><ThemedText type="small" themeColor="textSecondary">{item.isDraft ? '草稿' : item.chapterCount + ' 章'}</ThemedText></View>
            </Pressable>
            <View style={styles.bookFooter}>
              <Pressable accessibilityRole="button" accessibilityLabel={'管理作品 ' + item.name}
                onPress={() => void manage(item)} style={({ pressed }) => [styles.more, pressed && styles.pressed]}>
                <MobileIcon name={{ ios: 'ellipsis', android: 'more_horiz', web: 'more_horiz' }} color={theme.textSecondary} />
              </Pressable>
            </View>
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  list: { flex: 1, width: '100%' },
  content: { flexGrow: 1, width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: 16, paddingBottom: 20 },
  header: { paddingTop: 12, paddingBottom: 12, marginBottom: 18, gap: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  tools: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  bookRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bookBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 16 },
  full: { width: '100%', marginBottom: 10 },
  cover: { width: 86, height: 112, flexShrink: 0, borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, overflow: 'hidden', padding: 8, justifyContent: 'center' },
  spine: { position: 'absolute', top: 0, bottom: 0, left: 7, borderLeftWidth: StyleSheet.hairlineWidth, opacity: 0.45 },
  bookplate: { width: 48, height: 64, alignSelf: 'center', alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: 34, borderTopRightRadius: 34 },
  initial: { fontFamily: Fonts.serif, fontSize: 26, lineHeight: 34 },
  title: { fontWeight: '700', fontSize: 17, lineHeight: 26 },
  bookFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  meta: { flex: 1 },
  more: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  empty: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 20, paddingVertical: 32 },
  emptyCover: { width: 96, height: 128, borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontFamily: Fonts.serif, fontSize: 21, lineHeight: 30 },
  pressed: { opacity: 0.7 },
  search: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12 },
  filters: { flexDirection: 'row', gap: 8 },
  filter: { minHeight: 40, paddingHorizontal: 14, borderRadius: 10, justifyContent: 'center' },
  modelBanner: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, justifyContent: 'center' },
});
