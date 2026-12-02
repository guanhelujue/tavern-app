import { KeyboardAwareTextInput as TextInput, KeyboardAwareScrollView as ScrollView } from '@/components/ui/KeyboardAwareScrollView';
import { Stack, useFocusEffect, useLocalSearchParams, router, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import Markdown from 'react-native-markdown-display';
import { FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Switch, Text, View, useWindowDimensions } from 'react-native';
import { NovelMobileNavigation } from '@/components/novel-continue/NovelMobileNavigation';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { NovelLoreBatchGeneratorModal } from './NovelLoreBatchGeneratorModal';
import { openGenerationTask } from './generation-task-registry';
import { LoreEntryEditorModal } from './LoreEntryEditorModal';
import { LoreSummaryRepairAction } from './LoreSummaryRepairAction';
import {
  SYSTEM_NOVEL_LORE_COLLECTIONS,
  WORLD_MECHANICS_COLLECTION_ID,
  type NovelLoreCollection,
} from '@/constants/novel-lore';
import { Fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useDesktopLayout } from '@/hooks/use-desktop-layout';
import { useUnsavedChangesGuard } from '@/hooks/use-unsaved-changes-guard';
import { useNovelRenderSlice } from '@/hooks/use-novel-render-slice';
import { useTavernStore } from '@/store/tavern-store';
import { formatKnowledgeSyncReport } from '@/services/novel-knowledge-sync';
import type { NovelLoreEntry } from '@/types/tavern';
import { confirmAppAction, showAppAlert } from '@/utils/app-alert';
import { generateId } from '@/utils/helpers';
import {
  createEmptyLoreEntry,
  ensureNovelLoreCollections,
  ensureNovelLoreEntries,
  getNovelLoreCollections,
  getLoreActivationMode,
  getLoreSummaryStatus,
  prepareLoreCollectionRemoval,
  resolveLoreCollectionId,
} from '@/utils/novel-lore';

function aliasesToText(aliases: string[]) {
  return aliases.join('，');
}

const WORLD_SECTION = 'world-overview';
export const ATLAS_COLLECTION_ID = 'atlas-location';

export default function WorldAtlasScreen() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const desktop = useDesktopLayout();
  const mobile = !desktop || width < 700;
  const [workspaceWidth, setWorkspaceWidth] = useState(width);
  const wide = workspaceWidth >= 900;
  const compact = workspaceWidth < 700;
  const params = useLocalSearchParams();
  const novelId = Array.isArray(params.novelId) ? params.novelId[0] : params.novelId;
  const hasHydrated = useTavernStore((state) => state.hasHydrated);
  const updateNovel = useTavernStore((state) => state.updateNovel);
  const updateNovelLoreEntries = useTavernStore((state) => state.updateNovelLoreEntries);
  const updateNovelLoreCollections = useTavernStore((state) => state.updateNovelLoreCollections);
  const novel = useNovelRenderSlice(novelId);

  const entries = useMemo(() => (novel ? ensureNovelLoreEntries(novel) : []), [novel]);
  const customCollections = useMemo(
    () => ensureNovelLoreCollections(novel?.loreCollections),
    [novel?.loreCollections],
  );
  const collections = useMemo(
    () => getNovelLoreCollections(customCollections, novel?.hiddenLoreCollectionIds),
    [customCollections, novel?.hiddenLoreCollectionIds],
  );

  const requestedSection = Array.isArray(params.section) ? params.section[0] : params.section;
  const [selectedSection, setSelectedSection] = useState<string | undefined>(requestedSection || undefined);
  const [isEntryModalOpen, setIsEntryModalOpen] = useState(false);
  const [showPlaceActions, setShowPlaceActions] = useState(false);
  const [isCollectionModalOpen, setIsCollectionModalOpen] = useState(false);
  const [collectionToDelete, setCollectionToDelete] = useState<NovelLoreCollection | null>(null);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [renameCollectionId, setRenameCollectionId] = useState<string>();
  const [categoryPicker, setCategoryPicker] = useState(false);
  const [collectionDeleteError, setCollectionDeleteError] = useState('');
  const [isEditingWorld, setIsEditingWorld] = useState(false);
  const [search, setSearch] = useState('');
  const [worldEditBaseline, setWorldEditBaseline] = useState<{ novelId: string; worldName: string; worldEra: string; gameRules: string } | null>(null);
  const [choosingRewrite, setChoosingRewrite] = useState(false);
  const [editing, setEditing] = useState<NovelLoreEntry | null>(null);
  const [draft, setDraft] = useState<NovelLoreEntry>(createEmptyLoreEntry());
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
  const [locationExtractionKey, setLocationExtractionKey] = useState(0);
  const [collectionName, setCollectionName] = useState('');
  const [collectionDescription, setCollectionDescription] = useState('');
  const [overviewName, setOverviewName] = useState('');
  const [overviewEra, setOverviewEra] = useState('');
  const [overviewRules, setOverviewRules] = useState('');
  const worldEditDirty = isEditingWorld && (overviewName !== worldEditBaseline?.worldName
    || overviewEra !== worldEditBaseline?.worldEra || overviewRules !== worldEditBaseline?.gameRules);
  useUnsavedChangesGuard(worldEditDirty, {
    message: '离开页面会丢失当前世界观编辑内容。',
    onLeave: () => setIsEditingWorld(false),
  });
  const collectionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const collectionId = resolveLoreCollectionId(entry, collections);
      if (collectionId) counts.set(collectionId, (counts.get(collectionId) ?? 0) + 1);
    }
    return counts;
  }, [collections, entries]);

  const mechanics = collections.find(collection => collection.id === WORLD_MECHANICS_COLLECTION_ID);
  const mechanicsCount = collectionCounts.get(WORLD_MECHANICS_COLLECTION_ID) ?? 0;
  const hasWorldText = Boolean(novel?.worldEra.trim() || novel?.gameRules.trim());
  const defaultWorldSection = !hasWorldText && mechanics && mechanicsCount > 0 ? mechanics.id : WORLD_SECTION;
  const activeCollectionId = selectedSection ?? defaultWorldSection;
  const activeCollection = collections.find((collection) => collection.id === activeCollectionId)
    ?? collections[0];
  const showingWorld = activeCollectionId === WORLD_SECTION || !collections.some(collection => collection.id === activeCollectionId);
  const showingMechanics = !showingWorld && activeCollectionId === WORLD_MECHANICS_COLLECTION_ID;
  const inWorldSection = showingWorld || showingMechanics;
  const collectionEntries = useMemo(() => entries.filter(entry => resolveLoreCollectionId(entry, collections) === activeCollection?.id),
    [entries, collections, activeCollection?.id]);
  const visibleEntries = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return collectionEntries.filter(entry => !query || [entry.name, entry.content, ...entry.aliases].some(value => value.toLocaleLowerCase().includes(query)));
  }, [collectionEntries, search]);

  function selectSection(id: string) {
    if (id === activeCollectionId) return;
    if (worldEditDirty) {
      void confirmAppAction('放弃未保存修改？', '切换分类会丢失当前世界观编辑内容。', { confirmLabel: '放弃修改' }).then(confirmed => {
        if (confirmed) switchSection(id);
      });
      return;
    }
    switchSection(id);
  }

  function switchSection(id: string) {
    setIsEditingWorld(false);
    setSelectedSection(id);
    setChoosingRewrite(false);
    setSearch('');
    setShowPlaceActions(false);
  }

  // A draft may be saved from another screen after its original route has lost focus.
  const origin = useRef<object | null>(null);
  useFocusEffect(useCallback(() => {
    origin.current = { novelId, activeCollectionId };
    return () => { origin.current = null; };
  }, [novelId, activeCollectionId]));

  function openExpansionTask(collectionId: string, existingTargets?: NovelLoreEntry[]) {
    if (!novel) return;
    const startedHere = origin.current;
    const label = collections.find(item => item.id === collectionId)?.name ?? '分类';
    openGenerationTask({
      kind: 'expansion', novelId: novel.id, collectionId, existingTargets,
      label: novel.name + ' · ' + label,
      onApplied() {
        if (!startedHere || origin.current !== startedHere) return;
        selectSection(collectionId);
      },
    });
  }

  function openWorldTask(mode: 'world' | 'organize') {
    if (!novel) return;
    const startedHere = origin.current;
    openGenerationTask({
      kind: 'world', novelId: novel.id, mode,
      label: novel.name + (mode === 'world' ? ' · 世界观' : ' · 分类档案'),
      onApplied() {
        if (!startedHere || origin.current !== startedHere) return;
        setIsEditingWorld(false);
        selectSection(WORLD_SECTION);
        showAppAlert('设定已保存', '世界观与选中的分类档案已更新。');
      },
    });
  }
  const removedCollections = SYSTEM_NOVEL_LORE_COLLECTIONS.filter((collection) => novel?.hiddenLoreCollectionIds?.includes(collection.id));

  function openCreate() {
    if (!activeCollection) return;
    setEditing(null);
    setDraft(createEmptyLoreEntry(activeCollection.defaultType, activeCollection.id));
    setIsEntryModalOpen(true);
  }

  function openLocationExtraction() {
    setLocationExtractionKey((value) => value + 1);
    setIsBatchModalOpen(true);
  }

  function handleAcceptBatch(additions: NovelLoreEntry[]) {
    if (!novelId || !activeCollection || additions.length === 0) return;
    const filed = additions.map((entry) => ({
      ...entry,
      collectionId: resolveLoreCollectionId({ ...entry, collectionId: activeCollection.id }, collections),
    }));
    updateNovelLoreEntries(novelId, current => [...current, ...filed]);
    selectSection(filed[0].collectionId ?? WORLD_SECTION);
  }

  function openEdit(entry: NovelLoreEntry) {
    setEditing(entry);
    setDraft({ ...entry, collectionId: resolveLoreCollectionId(entry, collections) });
    setIsEntryModalOpen(true);
  }

  function closeEntryModal() {
    setIsEntryModalOpen(false);
    setEditing(null);
  }

  function handleSave(nextEntry: NovelLoreEntry) {
    const currentNovel = useTavernStore.getState().novels.find((item) => item.id === novelId);
    if (!currentNovel) throw new Error('这部作品已不存在，无法保存。');
    const currentEntries = ensureNovelLoreEntries(currentNovel);
    const saved = currentEntries.find(item => item.id === nextEntry.id);
    if (editing && JSON.stringify(saved) !== JSON.stringify(editing)) {
      throw new Error('这份档案已被修改或删除，请保留编辑文字，重新打开后再保存。');
    }
    const currentCollections = getNovelLoreCollections(currentNovel.loreCollections, currentNovel.hiddenLoreCollectionIds);
    if (!currentCollections.some((collection) => collection.id === nextEntry.collectionId)) {
      throw new Error('所选分类已不存在，请先新建或选择其他分类。');
    }
    const next = editing
      ? currentEntries.map((item) => item.id === nextEntry.id ? nextEntry : item)
      : [...currentEntries, nextEntry];
    updateNovel(currentNovel.id, { loreEntries: next });
    if (nextEntry.collectionId !== activeCollectionId) {
      selectSection(nextEntry.collectionId ?? activeCollectionId);
    }
    closeEntryModal();
  }

  function handleToggle(entry: NovelLoreEntry, enabled: boolean) {
    if (!novelId) return;
    updateNovelLoreEntries(
      novelId,
      current => current.map((item) => item.id === entry.id
        ? { ...item, enabled, updatedAt: new Date().toISOString() }
        : item),
    );
  }

  async function handleDelete(entry: NovelLoreEntry) {
    if (!novelId) return;
    const confirmed = await confirmAppAction('删除设定', `确定删除「${entry.name || '未命名'}」吗？`, { confirmLabel: '删除' });
    if (confirmed) {
      const latest = useTavernStore.getState().novels.find(item => item.id === novelId);
      if (latest) updateNovelLoreEntries(novelId, ensureNovelLoreEntries(latest).filter(item => item.id !== entry.id));
    }
  }

  function editWorld() {
    if (!novel) return;
    setSelectedSection(WORLD_SECTION);
    setWorldEditBaseline({ novelId: novel.id, worldName: novel.worldName, worldEra: novel.worldEra, gameRules: novel.gameRules });
    setOverviewName(novel.worldName);
    setOverviewEra(novel.worldEra);
    setOverviewRules(novel.gameRules);
    setIsEditingWorld(true);
  }

  function saveWorld() {
    if (!novelId) return;
    const current = useTavernStore.getState().novels.find((item) => item.id === novelId);
    const baseline = worldEditBaseline;
    if (!current || baseline?.novelId !== novelId || current.worldName !== baseline.worldName
      || current.worldEra !== baseline.worldEra || current.gameRules !== baseline.gameRules) {
      showAppAlert('无法保存', '世界观已在其他位置更新。请保留需要的文字，取消编辑后重新打开。');
      return;
    }
    updateNovel(novelId, { worldName: overviewName, worldEra: overviewEra, gameRules: overviewRules });
    setIsEditingWorld(false);
    showAppAlert('已保存', '世界观已更新。');
  }

  function openCollectionForm(collection?: NovelLoreCollection) {
    setCategoryPicker(false);
    setShowPlaceActions(false);
    setRenameCollectionId(collection?.id);
    setCollectionName(collection?.name ?? '');
    setCollectionDescription(collection?.description ?? '');
    setIsCollectionModalOpen(true);
  }

  async function closeCollectionForm() {
    const original = collections.find(item => item.id === renameCollectionId);
    const changed = collectionName !== (original?.name ?? '') || collectionDescription !== (original?.description ?? '');
    if (changed && !(await confirmAppAction('放弃分类修改？', '当前分类的修改尚未保存。', { confirmLabel: '放弃' }))) return;
    setIsCollectionModalOpen(false);
  }

  function saveCollection() {
    if (!novelId) return;
    const name = collectionName.trim().slice(0, 28);
    if (!name) {
      showAppAlert('缺少名称', '请填写分类名称。');
      return;
    }
    const latest = useTavernStore.getState().novels.find(item => item.id === novelId);
    if (!latest) { showAppAlert('无法保存', '作品已不存在。'); return; }
    const currentCollections = ensureNovelLoreCollections(latest.loreCollections);
    const original = currentCollections.find(item => item.id === renameCollectionId);
    if (renameCollectionId && !original) { showAppAlert('无法保存', '此分类已被移除。'); return; }
    if ([...SYSTEM_NOVEL_LORE_COLLECTIONS, ...currentCollections].some((collection) => collection.id !== renameCollectionId && collection.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      showAppAlert('名称重复', SYSTEM_NOVEL_LORE_COLLECTIONS.some(collection => latest.hiddenLoreCollectionIds?.includes(collection.id) && collection.name.toLocaleLowerCase() === name.toLocaleLowerCase())
        ? '此分类已被删除，可在下方恢复。' : '已经存在同名分类。');
      return;
    }
    const next: NovelLoreCollection = {
      id: renameCollectionId ?? generateId('atlas'),
      name,
      description: collectionDescription.trim().slice(0, 80),
      defaultType: original?.defaultType ?? 'custom',
    };
    updateNovelLoreCollections(novelId, original ? currentCollections.map(item => item.id === original.id ? next : item) : [...currentCollections, next]);
    selectSection(next.id);
    setCollectionName('');
    setCollectionDescription('');
    setIsCollectionModalOpen(false);
  }

  function openDeleteCollection() {
    if (!activeCollection) return;
    setShowPlaceActions(false);
    setConfirmPurge(activeCollection.id === 'atlas-custom');
    setCollectionToDelete(activeCollection);
    setCollectionDeleteError('');
  }

  function deleteCollection(mode: 'move' | 'delete') {
    if (!collectionToDelete) return;
    try {
      const latest = useTavernStore.getState().novels.find((item) => item.id === novelId);
      if (!latest) throw new Error('这部作品已不存在。');
      updateNovel(latest.id, prepareLoreCollectionRemoval(latest, collectionToDelete.id, mode));
      setCollectionToDelete(null);
      selectSection(mode === 'move' ? 'atlas-custom' : WORLD_SECTION);
    } catch (cause) {
      setCollectionDeleteError(cause instanceof Error ? cause.message : '删除分类失败。');
    }
  }

  function restoreCollection(id: string) {
    const latest = useTavernStore.getState().novels.find((item) => item.id === novelId);
    if (!latest) return;
    updateNovel(latest.id, { hiddenLoreCollectionIds: (latest.hiddenLoreCollectionIds ?? []).filter((value) => value !== id) });
    setIsCollectionModalOpen(false);
    selectSection(id);
  }

  if (!novelId || !novel) {
    return (
      <ThemedView style={styles.centered}>
        <Stack.Screen options={{ title: '知识库', headerShown: false }} />
        <ThemedText themeColor="textSecondary">{hasHydrated ? '未找到小说。' : '正在读取本地作品…'}</ThemedText>
        <Pressable onPress={() => router.replace('/(tabs)/novels' as Href)}><ThemedText type="linkPrimary">返回书架</ThemedText></Pressable>
      </ThemedView>
    );
  }

  function renderSectionTabs(horizontal: boolean) {
    function openSection(id: string) {
      setCategoryPicker(false);
      selectSection(id);
    }
    return <>
      <SectionTab label="世界观" active={inWorldSection} horizontal={horizontal}
        onPress={() => openSection(inWorldSection ? activeCollectionId : defaultWorldSection)} />
      {collections.filter(item => item.id !== WORLD_MECHANICS_COLLECTION_ID).map(item =>
        <SectionTab key={item.id} label={item.name} horizontal={horizontal} active={activeCollectionId === item.id}
          count={collectionCounts.get(item.id) ?? 0}
          onPress={() => openSection(item.id)} />)}
    </>;
  }

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: '知识库', headerShown: false }} />
      <SafeAreaView style={styles.safeArea} edges={mobile ? ['top', 'left', 'right', 'bottom'] : ['left', 'right', 'bottom']}>
        {!desktop ? <NovelMobileNavigation novelId={novel.id} title="知识库" backToChapters /> : null}
        <View onLayout={event => setWorkspaceWidth(event.nativeEvent.layout.width)} style={[styles.workspace, !wide && styles.workspaceNarrow]}>
          <View style={[styles.navigation, wide ? [styles.navigationWide, { borderRightColor: theme.border }] : [styles.navigationNarrow, { borderBottomColor: theme.border }]]}>
            {!compact && <View style={styles.navigationHeading}>
              {!mobile && <Text accessibilityRole="header" style={[styles.pageTitle, { color: theme.text }]}>知识库</Text>}
              <Text style={[styles.meta, { color: theme.textMuted }]}>{entries.length} 条设定</Text>
            </View>}
            {compact ? <View style={styles.toolbarTitle}><Action label="切换分类 ▾" onPress={() => setCategoryPicker(true)} />
              <Text style={[styles.meta, { color: theme.textMuted }]}>{entries.length} 条设定</Text></View> :
            <ScrollView horizontal={!wide} showsHorizontalScrollIndicator={!wide} style={wide ? styles.navigationScroll : styles.mobileNavigationScroll}
              contentContainerStyle={[styles.navigationItems, !wide && styles.navigationItemsHorizontal]}>
              {renderSectionTabs(!wide)}
              {!wide ? <Action label="分类管理" onPress={() => openCollectionForm()} /> : null}
            </ScrollView>}
            {wide ? <View style={[styles.navigationFooter, { borderTopColor: theme.border }]}>
              <Action label="分类管理" onPress={() => openCollectionForm()} />
            </View> : null}
          </View>

          <View style={styles.main}>
            <View style={[styles.toolbar, compact && styles.toolbarCompact, { borderBottomColor: theme.border }]}>
              <View style={styles.toolbarTitle}>
                <Text accessibilityRole="header" style={[styles.sectionTitle, { color: theme.text }]}>{inWorldSection ? '世界观' : activeCollection.name}</Text>
                {inWorldSection && mechanics && <>
                  <SectionTab label="背景" active={showingWorld} horizontal onPress={() => selectSection(WORLD_SECTION)} />
                  <SectionTab label={mechanics.name} active={showingMechanics} count={mechanicsCount} horizontal onPress={() => selectSection(mechanics.id)} />
                </>}
              </View>
              <View style={[styles.toolbarActions, compact && styles.toolbarActionsCompact]}>
                <LoreSummaryRepairAction key={novel.id} novelId={novel.id} entries={showingWorld ? [] : collectionEntries} />
                {showingWorld ? isEditingWorld ? <>
                  <Action label="取消" onPress={() => setIsEditingWorld(false)} />
                  <Action label="保存修改" primary onPress={saveWorld} />
                </> : <>
                  <Action label={hasWorldText || novel.worldName.trim() ? '编辑' : '手动填写'} onPress={editWorld} />
                  {novel.novelStoryAnalysis?.worldFacts.some(fact => !fact.stale) && <Action label="从剧情归档" onPress={() => {
                    try {
                      const report = useTavernStore.getState().syncNovelKnowledgeBase(novel.id);
                      showAppAlert('归档完成', formatKnowledgeSyncReport(report));
                    } catch (cause) { showAppAlert('归档失败', cause instanceof Error ? cause.message : '无法同步剧情资料。'); }
                  }} />}
                  {novel.worldEra.trim() ? <Action label="生成分类档案" onPress={() => openWorldTask('organize')} /> : null}
                  <Action label={novel.worldEra.trim() ? '扩展世界观' : '生成世界观'} primary onPress={() => openWorldTask('world')} />
                </> : choosingRewrite ? <Action label="取消重做" onPress={() => setChoosingRewrite(false)} /> : <>
                  <Action label={showingMechanics ? '新增机制' : '新增条目'} primary onPress={openCreate} />
                  <Action label={showingMechanics ? '整理机制' : '整理分类'} onPress={() => setShowPlaceActions(true)} />
                </>}
              </View>
            </View>

            {!showingWorld && !choosingRewrite ? <FlatList key={activeCollectionId}
                style={styles.mainScroll} contentContainerStyle={[styles.mainContent, compact && styles.mainContentCompact]}
                keyboardShouldPersistTaps="handled" data={visibleEntries} keyExtractor={entry => entry.id}
                ListHeaderComponent={<View style={styles.collectionIntro}>
                  <Text style={[styles.bodyText, { color: theme.textSecondary }]}>{activeCollection.description}</Text>
                  <TextInput accessibilityLabel="搜索当前分类" value={search} onChangeText={setSearch}
                    placeholder="搜索名称、内容或别名" placeholderTextColor={theme.textMuted}
                    style={[styles.input, styles.searchInput, { borderColor: theme.border, color: theme.text, backgroundColor: theme.surface }]} />
                </View>} ListEmptyComponent={<View style={styles.collectionEmpty}>
                  <Text style={[styles.emptyTitle, { color: theme.text }]}>{search.trim() ? '没有找到匹配的设定' : showingMechanics ? '尚未记录运行机制' : '还没有记录'}</Text>
                  {(search.trim() || !showingMechanics) && <Text style={[styles.emptyDescription, { color: theme.textSecondary }]}>{search.trim() ? '换一个名称或关键词试试。' : '将重要的地点、势力或规则单独记下来，方便后续查找与补充。'}</Text>}
                </View>}
                renderItem={({ item: entry }) => (
                  <View key={entry.id} style={[styles.entryRow, { borderBottomColor: theme.border }]}>
                    <Pressable onPress={() => openEdit(entry)} accessibilityRole="button" accessibilityLabel={`编辑设定 ${entry.name}`}
                      style={({ pressed }) => [styles.entryMain, pressed && styles.pressed]}>
                      <Text style={[styles.entryTitle, { color: theme.text }]}>{entry.name || '未命名'}</Text>
                      {entry.content.trim() ? <View pointerEvents="none" style={styles.entryPreview}><Text numberOfLines={4} style={[styles.bodyText, { color: theme.textSecondary }]}>{entry.content.trim().slice(0, 260).replace(/\s+/g, ' ')}</Text></View>
                        : <Text style={[styles.bodyText, { color: theme.textSecondary }]}>尚未填写内容</Text>}
                      {entry.aliases.length ? <Text numberOfLines={1} style={[styles.meta, { color: theme.textMuted }]}>别名 · {aliasesToText(entry.aliases)}</Text> : null}
                    </Pressable>
                    <View style={styles.entryActions}>
                      {entry.stale && <Text style={[styles.meta, { color: theme.accent }]}>来源待核实</Text>}
                      {getLoreActivationMode(entry) !== 'reference' && entry.enabled && !entry.stale && getLoreSummaryStatus(entry) !== 'ready' ? <Text style={[styles.meta, { color: theme.accent }]}>摘要待更新</Text> : null}
                      <Action label="编辑" onPress={() => openEdit(entry)} />
                      <Action label="删除" onPress={() => void handleDelete(entry)} />
                      {getLoreActivationMode(entry) !== 'reference' ? <Switch accessibilityLabel={`将${entry.name}用于正文匹配`} value={entry.enabled !== false}
                        onValueChange={(value) => handleToggle(entry, value)} trackColor={{ false: theme.backgroundSelected, true: theme.accentMuted }}
                        thumbColor={entry.enabled !== false ? theme.accent : theme.textMuted} /> : null}
                    </View>
                  </View>
                )} />
            : <ScrollView key={activeCollectionId} style={styles.mainScroll} contentContainerStyle={[styles.mainContent, compact && styles.mainContentCompact]}
              keyboardShouldPersistTaps="handled">
              {choosingRewrite && !showingWorld ? <RewriteSelection entries={collectionEntries}
                onConfirm={existingTargets => openExpansionTask(activeCollection.id, existingTargets)} /> : isEditingWorld ? <View style={styles.document}>
                <LabeledInput label="世界名称" value={overviewName} onChangeText={setOverviewName} placeholder="为这个世界命名" />
                <LabeledInput label="世界背景" value={overviewEra} onChangeText={setOverviewEra} placeholder="故事发生在什么时代？开篇时，人们正面对什么？" multiline large />
                <LabeledInput label="写作约束（可选）" value={overviewRules} onChangeText={setOverviewRules} placeholder="后续写作需要始终遵守的要求" multiline />
              </View> : hasWorldText || novel.worldName.trim() ? <View style={styles.document}>
                <View style={[styles.documentHeading, { borderBottomColor: theme.border }]}>
                  <Text accessibilityRole="header" style={[styles.worldTitle, { color: theme.text }]}>{novel.worldName.trim() || '未命名的世界'}</Text>
                </View>
                {novel.worldEra.trim() ? <WorldText text={novel.worldEra} /> : <Text style={[styles.bodyText, { color: theme.textSecondary }]}>尚未填写世界背景。</Text>}
                {novel.gameRules.trim() ? <View style={[styles.rules, { borderTopColor: theme.border }]}>
                  <Text accessibilityRole="header" style={[styles.rulesTitle, { color: theme.text }]}>写作约束</Text>
                  <WorldText text={novel.gameRules} />
                </View> : null}
              </View> : <View style={styles.worldEmpty}>
                <Text style={[styles.emptyTitle, { color: theme.text }]}>尚未填写世界背景</Text>
                <Text style={[styles.emptyDescription, { color: theme.textSecondary }]}>可以手动填写，或从一个构思生成世界观。</Text>
              </View>}
            </ScrollView>}
          </View>
        </View>
      </SafeAreaView>

      {!showingWorld && showPlaceActions && <Modal visible transparent animationType="fade" onRequestClose={() => setShowPlaceActions(false)}>
        <View style={styles.modalRoot}>
          <Pressable accessible={false} style={styles.modalBackdrop} onPress={() => setShowPlaceActions(false)} />
          <View accessibilityViewIsModal style={[styles.modalSheet, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <View style={styles.modalHeader}>
              <Text accessibilityRole="header" style={[styles.modalTitle, { color: theme.text }]}>{showingMechanics ? '整理机制' : '整理分类'}</Text>
              <Action label="关闭" onPress={() => setShowPlaceActions(false)} />
            </View>
            <ScrollView contentContainerStyle={styles.modalContent}>
              <View style={styles.placeMenuGroup}>
                {activeCollection.defaultType === 'location' && <Action label="从背景提取地点" onPress={() => { setShowPlaceActions(false); openLocationExtraction(); }} />}
                <Action label={showingMechanics ? '扩展机制' : '扩展当前分类'} onPress={() => { setShowPlaceActions(false); openExpansionTask(activeCollection.id); }} />
              </View>
              <View style={[styles.placeMenuGroup, styles.placeMenuDivider, { borderTopColor: theme.border }]}>
                {collectionEntries.some(entry => !entry.locked) && <Action label="重做词条" onPress={() => { setShowPlaceActions(false); setChoosingRewrite(true); }} />}
                {customCollections.some(item => item.id === activeCollection.id) && <Action label="编辑分类名称与说明" onPress={() => openCollectionForm(activeCollection)} />}
                <Action label="移除分类…" onPress={openDeleteCollection} />
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>}

      {categoryPicker && <Modal visible transparent animationType="fade" onRequestClose={() => setCategoryPicker(false)}>
        <View style={styles.modalRoot}>
          <Pressable accessible={false} style={styles.modalBackdrop} onPress={() => setCategoryPicker(false)} />
          <View accessibilityViewIsModal style={[styles.modalSheet, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <View style={styles.modalHeader}><Text accessibilityRole="header" style={[styles.modalTitle, { color: theme.text }]}>切换分类</Text><Action label="关闭" onPress={() => setCategoryPicker(false)} /></View>
            <ScrollView contentContainerStyle={styles.modalContent}>
              {renderSectionTabs(false)}
              <Action label="分类管理" onPress={() => openCollectionForm()} />
            </ScrollView>
          </View>
        </View>
      </Modal>}

      <Modal visible={isCollectionModalOpen} animationType="slide" transparent onRequestClose={closeCollectionForm}>
        <KeyboardAvoidingView style={styles.modalRoot} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <Pressable style={styles.modalBackdrop} onPress={closeCollectionForm} />
          <View accessibilityViewIsModal style={[styles.modalSheet, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <View style={styles.modalHeader}>
              <Text accessibilityRole="header" style={[styles.modalTitle, { color: theme.text }]}>{renameCollectionId ? '编辑分类' : '分类管理'}</Text>
              <Action label="关闭" onPress={closeCollectionForm} />
            </View>
            <ScrollView contentContainerStyle={styles.modalContent} keyboardShouldPersistTaps="handled">
              <LabeledInput label="分类名称" value={collectionName} onChangeText={setCollectionName} placeholder="输入名称" maxLength={28} />
              <LabeledInput label="说明（可选）" value={collectionDescription} onChangeText={setCollectionDescription} placeholder="收录哪些设定" maxLength={80} />
              <Pressable accessibilityRole="button" onPress={saveCollection} style={({ pressed }) => [styles.primaryButton, { backgroundColor: theme.accent }, pressed && styles.pressed]}>
                <Text style={[styles.primaryButtonText, { color: theme.onPrimary }]}>{renameCollectionId ? '保存修改' : '创建分类'}</Text>
              </Pressable>
              {!renameCollectionId && removedCollections.length ? <View style={[styles.restoreCollections, { borderTopColor: theme.border }]}>
                <Text style={[styles.fieldLabel, { color: theme.text }]}>恢复内置分类</Text>
                <Text style={[styles.fieldHelp, { color: theme.textMuted }]}>恢复分类入口。已移走的设定仍在「未分类」。</Text>
                <View style={styles.toolbarActions}>{removedCollections.map((collection) => <Action key={collection.id} label={collection.name} onPress={() => restoreCollection(collection.id)} />)}</View>
              </View> : null}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={!!collectionToDelete} transparent animationType="fade" onRequestClose={() => setCollectionToDelete(null)}>
        <View style={styles.modalRoot}>
          <View style={styles.modalBackdrop} />
          <View accessibilityViewIsModal style={[styles.deleteSheet, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <Text accessibilityRole="header" style={[styles.modalTitle, { color: theme.text }]}>{confirmPurge ? '永久删除' : '移除'}「{collectionToDelete?.name}」</Text>
            <Text style={[styles.bodyText, { color: confirmPurge ? theme.error : theme.textSecondary }]}>{confirmPurge
              ? `将永久删除此分类及其中 ${collectionCounts.get(collectionToDelete?.id ?? '') ?? 0} 条设定。此操作无法撤销。`
              : '移除分类后，设定会转入「未分类」，档案内容会保留。'}</Text>
            {collectionDeleteError ? <Text accessibilityRole="alert" style={{ color: theme.error }}>{collectionDeleteError}</Text> : null}
            <View style={styles.deleteActions}>
              <Action label="取消" onPress={() => setCollectionToDelete(null)} />
              {confirmPurge ? <Pressable accessibilityRole="button" onPress={() => deleteCollection('delete')} style={[styles.action, { backgroundColor: theme.error }]}>
                <Text style={[styles.actionText, { color: theme.onPrimary }]}>永久删除分类及内容</Text>
              </Pressable> : <>
                <Action label="连同内容永久删除…" onPress={() => setConfirmPurge(true)} />
                <Action label="移至未分类并移除" primary onPress={() => deleteCollection('move')} />
              </>}
            </View>
          </View>
        </View>
      </Modal>

      {isEntryModalOpen ? <LoreEntryEditorModal key={`${novel.id}:${draft.id}`} novel={novel} entry={draft}
        collections={collections} isNew={!editing} startEditing onSave={handleSave} onClose={closeEntryModal} /> : null}

      <NovelLoreBatchGeneratorModal key={locationExtractionKey} visible={isBatchModalOpen} novel={novel} existingEntries={entries} onAccept={handleAcceptBatch} onClose={() => setIsBatchModalOpen(false)} />
    </ThemedView>
  );
}

type LabeledInputProps = { label: string; value: string; onChangeText: (value: string) => void; placeholder?: string; multiline?: boolean; compact?: boolean; large?: boolean; maxLength?: number; keyboardType?: 'default' | 'decimal-pad' };

function LabeledInput({ label, value, onChangeText, placeholder = '', multiline = false, compact = false, large = false, maxLength, keyboardType = 'default' }: LabeledInputProps) {
  const theme = useTheme();
  return <View style={styles.field}><Text style={[styles.fieldLabel, { color: theme.text }]}>{label}</Text><TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={theme.textMuted} multiline={multiline} maxLength={maxLength} keyboardType={keyboardType} style={[styles.input, multiline && (compact ? styles.compactMultiline : styles.multiline), large && styles.worldInput, { backgroundColor: theme.backgroundElement, borderColor: theme.border, color: theme.text }]} /></View>;
}

function RewriteSelection({ entries, onConfirm }: { entries: NovelLoreEntry[]; onConfirm: (entries: NovelLoreEntry[]) => void }) {
  const theme = useTheme();
  const [selection, setSelection] = useState<string[]>([]);
  const groups = new Map<string, NovelLoreEntry[]>();
  for (const entry of entries) {
    const group = entry.expansionOrigin?.batchId ?? '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(entry);
  }
  const checked = entries.filter(entry => !entry.locked && selection.includes(entry.id));
  function toggle(rows: NovelLoreEntry[]) {
    const ids = rows.filter(entry => !entry.locked).map(entry => entry.id);
    setSelection(previous => ids.every(id => previous.includes(id))
      ? previous.filter(id => !ids.includes(id)) : [...new Set([...previous, ...ids])]);
  }
  return <View style={styles.collectionIntro}>
    <Text accessibilityRole="header" style={[styles.rulesTitle, { color: theme.text }]}>选择要重做的词条</Text>
    <View style={styles.toolbarActions}>
      <Action label={checked.length === entries.filter(entry => !entry.locked).length ? '清除选择' : '全选当前分类'} onPress={() => toggle(entries)} />
      <Action label={`重做所选（${checked.length}）`} disabled={!checked.length} primary onPress={() => onConfirm(checked)} />
    </View>
    {Array.from(groups, ([group, rows]) => <View key={group} style={styles.entryList}>
      {group && <View style={styles.toolbarActions}>
        <Text numberOfLines={2} style={[styles.rewriteBrief, { color: theme.textSecondary }]}>{rows[0].expansionOrigin?.brief}</Text>
        <Action label={rows.filter(entry => !entry.locked).every(entry => selection.includes(entry.id)) ? '取消这批' : '选择这批'} onPress={() => toggle(rows)} />
      </View>}
      {rows.map(entry => <Pressable key={entry.id} accessibilityRole="checkbox" accessibilityLabel={entry.name}
        accessibilityState={{ checked: selection.includes(entry.id), disabled: !!entry.locked }} disabled={entry.locked} onPress={() => toggle([entry])}
        style={[styles.rewriteRow, { borderBottomColor: theme.border }]}>
        <Text style={[styles.entryTitle, { color: theme.text, flex: 1 }]}>{entry.name}</Text>
        <Text style={{ color: selection.includes(entry.id) ? theme.accent : theme.textMuted }}>{entry.locked ? '已锁定' : selection.includes(entry.id) ? '已选 ✓' : '未选'}</Text>
      </Pressable>)}
    </View>)}
  </View>;
}

function Action({ label, onPress, primary = false, disabled = false }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean }) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.action, primary && { backgroundColor: theme.accent }, (pressed || disabled) && styles.pressed]}>
    <Text style={[styles.actionText, { color: primary ? theme.onPrimary : theme.accent }]}>{label}</Text>
  </Pressable>;
}

function SectionTab({ label, active, onPress, count, horizontal }: {
  label: string; active: boolean; onPress: () => void; count?: number; horizontal: boolean;
}) {
  const theme = useTheme();
  return <Pressable accessibilityRole="tab" accessibilityLabel={label} aria-selected={active} onPress={onPress}
    style={({ pressed }) => [styles.sectionTab, horizontal && styles.sectionTabHorizontal,
      { backgroundColor: active ? theme.accentMuted : 'transparent', borderColor: active ? theme.accent : 'transparent' }, pressed && styles.pressed]}>
    <Text style={[styles.sectionTabText, { color: active ? theme.accent : theme.textSecondary, fontWeight: active ? '600' : '400' }]}>{label}</Text>
    {count !== undefined ? <Text style={[styles.meta, { color: active ? theme.accent : theme.textMuted }]}>{count}</Text> : null}
  </Pressable>;
}

function WorldText({ text, compact = false }: { text: string; compact?: boolean }) {
  const theme = useTheme();
  return <Markdown onLinkPress={() => false} style={{
    body: { color: compact ? theme.textSecondary : theme.text, fontFamily: Fonts.sans, fontSize: compact ? 15 : 16, lineHeight: compact ? 26 : 30 },
    paragraph: { marginTop: 0, marginBottom: compact ? 8 : 18 },
    heading1: { color: theme.text, fontFamily: Fonts.serif, fontSize: compact ? 17 : 26, lineHeight: compact ? 26 : 38, marginTop: compact ? 0 : 24, marginBottom: compact ? 6 : 14 },
    heading2: { color: theme.text, fontFamily: Fonts.serif, fontSize: compact ? 16 : 22, lineHeight: compact ? 26 : 34, marginTop: compact ? 0 : 24, marginBottom: compact ? 6 : 12 },
    heading3: { color: theme.text, fontSize: compact ? 16 : 18, lineHeight: compact ? 26 : 28, marginTop: compact ? 0 : 18, marginBottom: compact ? 6 : 10 },
    hr: { backgroundColor: theme.border, height: 1 },
    blockquote: { backgroundColor: theme.surface, borderColor: theme.border },
    code_inline: { backgroundColor: theme.surface, color: theme.text },
    fence: { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
  }}>{text}</Markdown>;
}

const styles = StyleSheet.create({
  rewriteRow: { minHeight: 48, flexDirection: 'row', gap: 12, alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 8 },
  rewriteBrief: { flexGrow: 1, flexBasis: 180, fontSize: 14, lineHeight: 21 },
  container: { flex: 1 },
  safeArea: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24 },
  workspace: { flex: 1, flexDirection: 'row', width: '100%' },
  workspaceNarrow: { flexDirection: 'column' },
  navigation: { minHeight: 0 },
  navigationWide: { width: 232, borderRightWidth: StyleSheet.hairlineWidth, paddingHorizontal: 20, paddingTop: 28 },
  navigationNarrow: { borderBottomWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  navigationHeading: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, paddingHorizontal: 12, paddingBottom: 24 },
  pageTitle: { fontFamily: Fonts.serif, fontSize: 24, lineHeight: 34, fontWeight: '600' },
  navigationScroll: { flex: 1 },
  mobileNavigationScroll: { flexGrow: 0 },
  navigationItems: { gap: 6, paddingBottom: 16 },
  navigationItemsHorizontal: { flexDirection: 'row', paddingHorizontal: 12, paddingBottom: 12 },
  navigationFooter: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 16, alignItems: 'flex-start' },
  sectionTab: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 6, borderLeftWidth: 2, gap: 16 },
  sectionTabHorizontal: { borderLeftWidth: 0, borderBottomWidth: 2, flexShrink: 0 },
  sectionTabText: { fontSize: 15, lineHeight: 24 },
  main: { flex: 1, minWidth: 0, minHeight: 0 },
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 16, paddingHorizontal: 32, paddingVertical: 20, borderBottomWidth: StyleSheet.hairlineWidth },
  toolbarCompact: { paddingHorizontal: 20, paddingVertical: 12, gap: 8 },
  toolbarTitle: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 12 },
  sectionTitle: { fontFamily: Fonts.serif, fontSize: 22, lineHeight: 32, fontWeight: '600' },
  toolbarActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  toolbarActionsCompact: { width: '100%', justifyContent: 'flex-start' },
  action: { minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 6 },
  actionText: { fontSize: 14, lineHeight: 22, fontWeight: '600' },
  mainScroll: { flex: 1 },
  mainContent: { paddingHorizontal: 40, paddingTop: 32, paddingBottom: 48, flexGrow: 1 },
  mainContentCompact: { paddingHorizontal: 20, paddingTop: 24, paddingBottom: 32 },
  document: { width: '100%', maxWidth: 860, alignSelf: 'center', gap: 24 },
  documentHeading: { paddingBottom: 24, borderBottomWidth: StyleSheet.hairlineWidth },
  worldTitle: { fontFamily: Fonts.serif, fontSize: 32, lineHeight: 48, fontWeight: '600' },
  rules: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 24, gap: 16 },
  rulesTitle: { fontFamily: Fonts.serif, fontSize: 22, lineHeight: 32, fontWeight: '600' },
  bodyText: { fontSize: 15, lineHeight: 26 },
  entryPreview: { maxHeight: 112, overflow: 'hidden' },
  deleteSheet: { width: '100%', maxWidth: 480, alignSelf: 'center', padding: 24, gap: 20, borderWidth: 1, borderRadius: 12 },
  deleteActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 12 },
  meta: { fontSize: 12, lineHeight: 20 },
  worldEmpty: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingTop: 32, gap: 24 },
  emptyDescription: { fontSize: 15, lineHeight: 28, maxWidth: 560 },
  collectionIntro: { gap: 20, paddingBottom: 24 },
  placeMenuGroup: { alignItems: 'flex-start', gap: 4 },
  placeMenuDivider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  searchInput: { maxWidth: 440 },
  collectionEmpty: { paddingVertical: 48, gap: 12 },
  emptyTitle: { fontFamily: Fonts.serif, fontSize: 24, lineHeight: 36, fontWeight: '600' },
  entryList: { width: '100%' },
  entryRow: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 20, gap: 12 },
  entryMain: { gap: 10, minHeight: 48 },
  entryTitle: { fontFamily: Fonts.serif, fontSize: 22, lineHeight: 32, fontWeight: '600' },
  entryActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' },
  modalRoot: { flex: 1, justifyContent: 'center' },
  modalBackdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(18, 12, 9, 0.58)' },
  modalSheet: { width: '100%', maxWidth: 480, maxHeight: '92%', alignSelf: 'center', borderRadius: 12, borderWidth: 1, paddingTop: 20, overflow: 'hidden' },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24, paddingBottom: 20 },
  modalTitle: { fontFamily: Fonts.serif, fontSize: 24, lineHeight: 34, fontWeight: '600' },
  modalContent: { paddingHorizontal: 24, paddingBottom: 32, gap: 20 },
  field: { gap: 8 },
  fieldLabel: { fontSize: 14, lineHeight: 22, fontWeight: '600' },
  fieldHelp: { fontSize: 13, lineHeight: 22 },
  input: { borderWidth: 1, borderRadius: 6, minHeight: 48, paddingHorizontal: 14, fontSize: 16, lineHeight: 26 },
  multiline: { minHeight: 160, paddingVertical: 12, textAlignVertical: 'top' },
  compactMultiline: { minHeight: 96, paddingVertical: 12, textAlignVertical: 'top' },
  worldInput: { minHeight: 420 },
  restoreCollections: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 20, gap: 8 },
  primaryButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 6 },
  primaryButtonText: { fontSize: 15, lineHeight: 24, fontWeight: '600' },
  pressed: { opacity: 0.7 },
});
