import { KeyboardAwareTextInput as TextInput, KeyboardAwareScrollView as ScrollView } from '@/components/ui/KeyboardAwareScrollView';
import { router, useNavigation } from 'expo-router';
import { type NavigationProp } from 'expo-router/react-navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ChapterToolsPanel, type ChapterTool } from '@/components/novel-continue/ChapterToolsPanel';
import { KeyboardSafeModal } from '@/components/ui/KeyboardSafeModal';
import { NovelTextImportModal } from '@/components/novel-continue/NovelTextImportModal';
import { NovelMobileChapterHome } from '@/components/novel-continue/NovelMobileChapterHome';
import { NovelLoreReferencePanel } from '@/components/novel-continue/NovelLoreReferencePanel';
import { ChapterBookSlips } from '@/components/desktop/ChapterBookSlips';
import { ThemedText } from '@/components/themed-text';
import { useDesktopLayout } from '@/hooks/use-desktop-layout';

import { useTheme } from '@/hooks/use-theme';
import { useUnsavedChangesGuard } from '@/hooks/use-unsaved-changes-guard';
import { useTavernStore } from '@/store/tavern-store';
import { TaskModelSelector } from '@/components/TaskModelSelector';
import { useNovelWorkspace } from '@/components/novel-workspace/NovelWorkspaceContext';
import { getActiveNovelRequestId, isNovelMutationActive } from '@/services/novel-request-lifecycle';
import { abortNovelOperations } from '@/services/novel-coordinator';
import type { NovelChapter } from '@/types/tavern';
import { confirmAppAction, showAppAlert } from '@/utils/app-alert';
import { exportChatSessionBundle } from '@/utils/chat-session-io';
import { generateId } from '@/utils/helpers';
import { buildLegacyNovelChapters } from '@/utils/novel-legacy-chapters';
import { getOutlineChapters } from '@/utils/novel-outline-structure';
import { isChapterContinuationIntent } from '@/features/scene-inspiration/generator';
import { countChapterWords } from '@/utils/novel-chapter-length';

const EMPTY_MESSAGES: never[] = [];
type Draft = Pick<NovelChapter, 'title' | 'goal' | 'content' | 'summary' | 'targetWords'>;

function Action({ children, onPress, primary = false, disabled = false }: {
  children: ReactNode; onPress: () => void; primary?: boolean; disabled?: boolean;
}) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }} onPress={onPress}
    style={({ pressed }) => [styles.button, { backgroundColor: primary ? theme.primary : theme.surface, borderColor: primary ? theme.primary : theme.outlineVariant }, (pressed || disabled) && styles.disabled]}>
    <ThemedText type="smallBold" style={{ color: primary ? theme.onPrimary : theme.text }}>{children}</ThemedText>
  </Pressable>;
}

export function DesktopChapterWorkspace({ novelId, inspirationId, chapterId, outlineIndex }: { novelId: string; inspirationId?: string; chapterId?: string; outlineIndex?: number }) {
  const theme = useTheme();
  const desktop = useDesktopLayout();
  const navigation = useNavigation<NavigationProp<{ chapters: { chapterId?: string; inspirationId?: string } }>>();
  const mounted = useRef(true);
  const novel = useTavernStore((state) => state.novels.find((item) => item.id === novelId));
  const messages = useTavernStore((state) => state.novelConversations[novelId] ?? EMPTY_MESSAGES);
  const inspiration = useTavernStore((state) => state.novelInspirationChats[novelId]?.find((item) => item.id === inspirationId));
  const hydrateChapter = useTavernStore((state) => state.hydrateNovelChapterContent);
  const undoNovelChapterLastRound = useTavernStore((state) => state.undoNovelChapterLastRound);
  const chapters = useMemo(() => [...(novel?.chapters ?? [])].sort((a, b) => a.index - b.index), [novel?.chapters]);
  const [selectedId, setSelectedId] = useState<string | null>(chapterId && chapterId !== 'new' ? chapterId : novel?.chapters?.find((item) => item.index === outlineIndex)?.id ?? null);
  const routeIdentity = `${chapterId ?? ''}:${inspirationId ?? ''}:${outlineIndex ?? ''}`;
  const [lastRouteIdentity, setLastRouteIdentity] = useState(routeIdentity);
  const [editorSession, setEditorSession] = useState(routeIdentity);
  const editorOpen = Boolean(chapterId || inspirationId);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [operation, setOperation] = useState(false);
  const [stream, setStream] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const savingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const selected = chapters.find((chapter) => chapter.id === selectedId);
  const continuationIntent = Boolean(inspiration && isChapterContinuationIntent(inspiration.content));
  const legacy = useMemo(() => buildLegacyNovelChapters(novelId, messages, chapters), [novelId, messages, chapters]);
  const outlineChapters = getOutlineChapters(novel?.outline);
  const activeJob = novel?.novelGenerationJobs?.find((job) => job.kind === 'write' && job.status === 'running');
  const requestedPlan = outlineChapters.find((item) => item.index === outlineIndex);
  const manualIndex = requestedPlan?.index ?? activeJob?.chapterIndex ?? (chapters.at(-1)?.index ?? 0) + 1;
  const plannedCount = Math.max(novel?.projectBrief?.plannedChapters ?? 0, ...outlineChapters.map((chapter) => chapter.index), 0);
  const nextOutline = outlineChapters.find((chapter) => chapter.index === manualIndex);
  const pausedJob = novel?.novelGenerationJobs?.find((job) => job.kind === 'write' && (job.status === 'paused' || job.status === 'failed'));
  const selectedWritingJob = selected ? novel?.novelGenerationJobs?.filter((job) => job.kind === 'write' && job.chapterId === selected.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] : undefined;
  const busy = operation || Boolean(activeJob);
  const locked = busy || Boolean(pausedJob);
  const unloaded = Boolean(selected && selected.contentStatus && selected.contentStatus !== 'loaded');

  if (lastRouteIdentity !== routeIdentity) {
    setLastRouteIdentity(routeIdentity);
    // Assigning the first autosaved id updates the URL without replacing the
    // active text input. An actual chapter switch starts a fresh editor session.
    if (chapterId !== selectedId) {
      setSelectedId(chapterId && chapterId !== 'new' ? chapterId : null);
      setEditorSession(routeIdentity);
      setDirty(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (selectedId) void hydrateChapter(selectedId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '正文加载失败。'));
  }, [selectedId, hydrateChapter]);

  useUnsavedChangesGuard(dirty || isSaving, {
    title: '离开章节',
    message: '当前章节有未保存的修改，确定放弃修改并离开？',
    blockedRef: savingRef,
  });

  function openChapter(id: string) {
    router.push(`/novel/chapters/${novelId}?chapterId=${encodeURIComponent(id)}`);
  }

  function showSavedChapter(id: string) {
    if (!mounted.current) return;
    setDirty(false); setSelectedId(id); setStream('');
    navigation.setParams({ chapterId: id, inspirationId: undefined });
  }

  function acceptAutosavedChapter(id: string) {
    setSelectedId(id);
    navigation.setParams({ chapterId: id, inspirationId: undefined });
  }

  async function save(draft: Draft, navigate = true): Promise<string | undefined> {
    if (savingRef.current) return undefined;
    savingRef.current = true;
    setIsSaving(true);
    const state = useTavernStore.getState();
    const now = new Date().toISOString();
    const chapter = selected
      ? { ...selected, ...draft, title: draft.title.trim() || `第${selected.index}章` }
      : { ...draft, id: generateId('chapter'), index: manualIndex, title: draft.title.trim() || `第${manualIndex}章`, status: 'draft' as const, contentStatus: 'loaded' as const, aiGenerated: false, createdAt: now, updatedAt: now };
    try {
      await state.saveNovelChapter(novelId, chapter);
      if (!mounted.current) return chapter.id;
      if (navigate) showSavedChapter(chapter.id);
      setError('');
      return chapter.id;
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : '章节保存失败，请重试。');
      return undefined;
    } finally {
      savingRef.current = false;
      if (mounted.current) { setIsSaving(false); }
    }
  }

  async function undoRound() {
    if (!selected || dirty || locked) return;
    try {
      await undoNovelChapterLastRound(novelId, selected.id);
      setError('上一轮新增正文已撤回。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '当前草稿已变化，无法安全撤回。');
    }
  }

  async function generate(draft: Draft, roundTargetWords: number, roundInstruction = '', finishChapter = false) {
    if (locked) return;
    setOperation(true);
    let sourceChapter = selected;
    if (dirty) {
      const savedId = await save(draft, false);
      if (!savedId || !mounted.current) { setOperation(false); return; }
      setDirty(false);
      sourceChapter = useTavernStore.getState().novels.find((item) => item.id === novelId)?.chapters?.find((item) => item.id === savedId);
      if (!sourceChapter || sourceChapter.content !== draft.content) {
        setError('章节保存未完成，已停止生成；请确认草稿已保存后再试。');
        setOperation(false);
        return;
      }
    }
    const previousJobs = new Set(novel?.novelGenerationJobs?.map((job) => job.jobId));
    const generationBase = sourceChapter?.content ?? draft.content;
    let receivedDelta = false;
    setOperation(true); setStream(generationBase); setError('');
    try {
      const state = useTavernStore.getState();
      const id = await state.rewriteNovelNextChapter(novelId, {
        planId: novel?.novelContinuationPlans?.find((plan) => plan.status === 'active')?.planId,
        targetChapterIndex: sourceChapter?.index ?? selected?.index ?? manualIndex,
        userInstruction: roundInstruction.trim() || undefined,
        targetWords: roundTargetWords,
        finishChapter,
        onDelta: (delta) => {
          if (!mounted.current) return;
          const separator = !receivedDelta && generationBase ? '\n\n' : '';
          receivedDelta = true;
          setStream((current) => `${current}${separator}${delta}`);
        },
      });
      if (id) {
        if (draft.title.trim() || draft.summary.trim()) {
          const generated = useTavernStore.getState().novels.find((item) => item.id === novelId)?.chapters?.find((item) => item.id === id);
          if (generated) await state.saveNovelChapter(novelId, {
            ...generated,
            ...(draft.title.trim() ? { title: draft.title.trim() } : {}),
            ...(draft.summary.trim() ? { summary: draft.summary } : {}),
          });
        }
        showSavedChapter(id);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : '章节生成失败，请检查模型设置后重试。'); }
    finally {
      // A failed request still checkpoints a real chapter. Display that saved draft.
      const latest = useTavernStore.getState().novels.find((item) => item.id === novelId);
      const job = latest?.novelGenerationJobs?.find((item) => item.kind === 'write' && !previousJobs.has(item.jobId));
      if (mounted.current) {
        const savedId = job?.chapterId ?? sourceChapter?.id;
        if (savedId && latest?.chapters?.some((chapter) => chapter.id === savedId)) showSavedChapter(savedId);
        setStream(''); setOperation(false);
      }
    }
  }

  async function importLegacy() {
    if (busy || savingRef.current || !legacy.length) return;
    if (dirty && !await confirmAppAction('整理旧正文', '当前章节有未保存的修改，继续将放弃这些修改。')) return;
    if (!await confirmAppAction('将旧正文整理为章节', `将 ${legacy.length} 条完整的正文回复各整理为一章，上一条输入作为本章提示词。章节先保存为草稿；原对话记录保留。可在整理后调整标题与分章。`)) return;
    const state = useTavernStore.getState();
    const current = state.novels.find((item) => item.id === novelId);
    const pending = buildLegacyNovelChapters(novelId, state.novelConversations[novelId] ?? [], current?.chapters ?? []);
    savingRef.current = true;
    setIsSaving(true);
    setOperation(true);
    try {
      await state.appendNovelChapters(novelId, pending);
      if (mounted.current) { setDirty(false); setError(''); }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : '整理旧正文失败，请重试。');
    } finally {
      savingRef.current = false;
      if (mounted.current) { setOperation(false); setIsSaving(false); }
    }
  }

  async function exportBackup() {
    try {
      const state = useTavernStore.getState();
      const bundle = await state.buildNovelBackup(novelId);
      const result = await exportChatSessionBundle(bundle, state.exportSettings.directoryUri);
      showAppAlert('备份已导出', `已保存 ${result.fileName}，可在另一浏览器的作品库导入。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '备份导出失败。'); }
  }

  async function deleteChapter() {
    if (!selected || locked) return;
    if (!await confirmAppAction('删除章节', `确定删除第 ${selected.index} 章「${selected.title}」吗？${dirty ? '未保存的修改也会丢失。' : ''}大纲会保留，相关摘要与审查需要重新生成。`, { confirmLabel: '删除章节' })) return;
    try {
      const state = useTavernStore.getState();
      const latest = state.novels.find((item) => item.id === novelId);
      if (isNovelMutationActive(novelId) || getActiveNovelRequestId(novelId) || latest?.novelGenerationJobs?.some((job) => job.status === 'running')) throw new Error('正在生成或保存，请完成后再删除章节。');
      state.deleteNovelChapter(novelId, selected.id);
      setDirty(false); setSelectedId(null); setError('');
      navigation.setParams({ chapterId: undefined, inspirationId: undefined });
    } catch (cause) { setError(cause instanceof Error ? cause.message : '删除章节失败。'); }
  }

  async function recover(retry: boolean) {
    if (!pausedJob || busy) return;
    if (dirty && !await confirmAppAction('恢复生成', '当前编辑尚未保存，继续将放弃这些修改。')) return;
    if (retry && !await confirmAppAction('重新生成', '重新尝试生成空白章节；已有正文会保留，需要先处理草稿。')) return;
    setOperation(true); setError(''); setStream('');
    try {
      const state = useTavernStore.getState();
      const id = await (retry ? state.retryNovelGenerationJob : state.resumeNovelGenerationJob)(novelId, pausedJob.jobId);
      if (id) showSavedChapter(id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '恢复失败。'); }
    finally { if (mounted.current) { setOperation(false); setStream(''); } }
  }

  if (!novel) return <View style={styles.empty}><ThemedText>小说不存在。</ThemedText></View>;
  const notices = <>
        {!editorOpen && legacy.length > 0 && <View style={[styles.notice, { backgroundColor: theme.primaryContainer }]}><View style={styles.noticeText}><ThemedText type="smallBold">有 {legacy.length} 段旧正文可以整理</ThemedText><ThemedText type="small" themeColor="textSecondary">按完整回复分章，并保留原记录。</ThemedText></View><Action disabled={busy} onPress={() => void importLegacy()}>整理为章节</Action></View>}
        {activeJob && <View style={[styles.notice, { backgroundColor: theme.surface }]}><ThemedText type="small" style={styles.noticeText}>{activeJob.currentStep || '正在生成章节'} · {Math.round(activeJob.progress * 100)}%</ThemedText><Action onPress={() => abortNovelOperations(novelId, 'writing-round')}>停止生成</Action></View>}
        {pausedJob && !busy && <View style={[styles.notice, { backgroundColor: theme.surface }]}><View style={styles.noticeText}><ThemedText type="smallBold">第 {pausedJob.chapterIndex ?? '?'} 章生成待恢复</ThemedText><ThemedText type="small" themeColor="textSecondary">{pausedJob.lastError || '已有内容已保存在草稿中。'} 继续任务或放弃任务后可编辑。</ThemedText></View><Action onPress={() => void recover(false)}>继续生成</Action><Action onPress={() => void recover(true)}>重新生成</Action><Action onPress={() => { void confirmAppAction('放弃生成任务', '停止恢复该任务，已生成的草稿会保留。').then((confirmed) => { if (confirmed) useTavernStore.getState().abandonNovelGenerationJob(novelId, pausedJob.jobId); }); }}>放弃任务</Action></View>}
        {error ? <ThemedText accessibilityRole="alert" style={{ color: theme.error }}>{error}</ThemedText> : null}
  </>;
  return <View style={[styles.root, { backgroundColor: theme.background }]}>
    {desktop && !editorOpen && <View style={[styles.header, { borderBottomColor: theme.outlineVariant }]}>
      <View style={styles.heading}><ThemedText type="subtitle">章节创作</ThemedText><ThemedText type="small" themeColor="textSecondary">{novel.name} · 共 {chapters.length} 章</ThemedText></View>
      <View style={styles.actions}><Action disabled={locked} onPress={() => setImportOpen(true)}>导入正文</Action><Action onPress={() => router.push(`/novel/edit/${novelId}`)}>任务与导出</Action></View>
    </View>}
    {editorOpen ? <View style={styles.editorScroll}>
      {notices}
      {continuationIntent && selected && <ThemedText type="small" themeColor="textSecondary">第 {selected.index} 章已有草稿，已为你打开；先定稿，再继续下一章。</ThemedText>}
      {selectedId && !selected ? <View style={styles.empty}><ThemedText>该章节已不存在，请返回目录选择其他章节。</ThemedText></View> : unloaded ? <View style={styles.empty}><ThemedText>{selected?.contentStatus === 'error' ? '正文加载失败' : '正在加载正文…'}</ThemedText><Action onPress={() => { if (selectedId) void hydrateChapter(selectedId).catch(() => setError('正文加载失败，请重试。')); }}>重新加载</Action></View> : <ChapterForm
        key={editorSession}
        novelId={novelId}
        chapter={selected} nextIndex={manualIndex} initialPrompt={!continuationIntent && inspiration ? inspiration.content : !selected ? [nextOutline?.goal, nextOutline?.characterChange && `人物变化：${nextOutline.characterChange}`, nextOutline?.foreshadowing && `伏笔与线索：${nextOutline.foreshadowing}`, nextOutline?.endingHook && `章末衔接：${nextOutline.endingHook}`].filter(Boolean).join('\n\n') : ''}
        initialTitle={nextOutline?.title ?? ''}
        defaultTargetWords={(selectedWritingJob?.targetWords && selectedWritingJob.targetWords > 0 ? selectedWritingJob.targetWords : undefined) ?? novel.continuationSettings?.targetWords ?? 1800}
        chapterTargetWords={selected?.targetWords ?? nextOutline?.targetWords}
        canUndoRound={Boolean(selectedWritingJob?.roundStartContent !== undefined && selectedWritingJob.accumulatedContent === (selected?.content ?? '') && selectedWritingJob.roundStartContent !== selectedWritingJob.accumulatedContent)}
        busy={locked} saving={isSaving} generating={busy} stream={stream} onDirty={setDirty} onSave={(draft) => save(draft, false)} onGenerate={(draft, roundTargetWords, roundInstruction, finishChapter) => void generate(draft, roundTargetWords, roundInstruction, finishChapter)}
        onUndoRound={() => void undoRound()} onDelete={() => void deleteChapter()} onSaved={acceptAutosavedChapter} onStop={() => abortNovelOperations(novelId, 'writing-round')} />}
    </View> : desktop ? <ScrollView style={styles.overview} contentContainerStyle={styles.overviewContent} keyboardShouldPersistTaps="handled">
      {Boolean(legacy.length > 0 || activeJob || pausedJob || error) && <View style={styles.overviewNotices}>{notices}</View>}
      <ChapterBookSlips chapters={chapters} locked={busy} onCreate={() => openChapter('new')} onOpen={openChapter} />
    </ScrollView> : <NovelMobileChapterHome name={novel.name} worldName={novel.worldName} coverUri={novel.coverImageUri} chapters={chapters} plannedCount={plannedCount}
      nextIndex={manualIndex} nextTitle={nextOutline?.title} busy={busy} locked={locked}
      notices={legacy.length > 0 || activeJob || pausedJob || error ? notices : undefined}
      onOpen={openChapter} onCreate={() => openChapter('new')} onImport={() => setImportOpen(true)}
      onTools={() => router.push(`/novel/edit/${novelId}`)} onExport={() => void exportBackup()} />}
    {importOpen && <NovelTextImportModal novelId={novelId} visible onClose={() => setImportOpen(false)} />}
  </View>;
}

function ChapterForm({ novelId, chapter, nextIndex, initialPrompt, initialTitle, defaultTargetWords, chapterTargetWords, canUndoRound = false, busy, saving, generating, stream, onDirty, onSave, onGenerate, onUndoRound, onDelete, onSaved, onStop }: {
  novelId: string;
  chapter?: NovelChapter; nextIndex: number; initialPrompt: string; initialTitle: string; busy: boolean; saving: boolean; generating: boolean; stream: string;
  defaultTargetWords: number; chapterTargetWords?: number; canUndoRound?: boolean;
  onDirty: (dirty: boolean) => void; onSave: (draft: Draft) => Promise<string | undefined>;
  onGenerate: (draft: Draft, roundTargetWords: number, roundInstruction?: string, finishChapter?: boolean) => void;
  onUndoRound: () => void; onDelete: () => void; onSaved: (id: string) => void; onStop: () => void;
}) {
  const theme = useTheme();
  const desktop = useDesktopLayout();
  const initial: Draft = { title: chapter?.title ?? initialTitle, goal: chapter?.goal ?? initialPrompt, summary: chapter?.summary ?? '', content: chapter?.content ?? '', targetWords: chapter?.targetWords ?? chapterTargetWords };
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const drawerLayout = desktop && width >= 1000;
  const compact = !desktop || width < 700;
  const { inspirationOpen, closeInspiration, pendingInstruction, consumeInspirationInstruction } = useNovelWorkspace();
  const [draft, setDraft] = useState<Draft>(initial);
  const [savedDraft, setSavedDraft] = useState<Draft>(initial);
  const draftRef = useRef(draft);
  const savedRef = useRef(savedDraft);
  const [chapterVersion, setChapterVersion] = useState(chapter?.updatedAt);
  const [saveError, setSaveError] = useState('');
  const [roundTargetWords, setRoundTargetWords] = useState(String(defaultTargetWords));
  const [finishChapter, setFinishChapter] = useState(false);
  const [selectedText, setSelectedText] = useState('');
  const [tool, setTool] = useState<ChapterTool>();
  const [prevInspirationOpen, setPrevInspirationOpen] = useState(inspirationOpen);
  const [toolsBusy, setToolsBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const toolBusyChange = useMemo(() => (value: boolean) => setToolsBusy(value), []);
  const dirty = JSON.stringify(draft) !== JSON.stringify(savedDraft);
  const blocked = busy || toolsBusy || Boolean(tool);
  const wordsValid = Number.isSafeInteger(Number(roundTargetWords)) && Number(roundTargetWords) >= 400 && Number(roundTargetWords) <= 20000;
  const inputTheme = { color: theme.text, borderColor: theme.outlineVariant, backgroundColor: theme.background };

  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  if (chapter && chapterVersion !== chapter.updatedAt) {
    const incoming: Draft = { title: chapter.title, goal: chapter.goal, content: chapter.content, summary: chapter.summary, targetWords: chapter.targetWords };
    setChapterVersion(chapter.updatedAt);
    setSavedDraft(incoming);
    if (JSON.stringify(draft) === JSON.stringify(savedDraft)) setDraft(incoming);
  }
  useEffect(() => { draftRef.current = draft; savedRef.current = savedDraft; }, [draft, savedDraft]);

  function update(field: 'title' | 'goal' | 'content', value: string) {
    const next = { ...draftRef.current, [field]: value, ...(field === 'content' ? { summary: '' } : {}) };
    draftRef.current = next; setDraft(next); setSaveError('');
    onDirty(JSON.stringify(next) !== JSON.stringify(savedRef.current));
  }

  useEffect(() => {
    if (!pendingInstruction) return;
    update('goal', [draftRef.current.goal.trim(), pendingInstruction].filter(Boolean).join('\n\n'));
    consumeInspirationInstruction();
    // Consume a selected reply once, even when the editor has unsaved text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingInstruction, consumeInspirationInstruction]);

  async function persist() {
    const snapshot = draftRef.current;
    const id = await onSave(snapshot);
    if (!id) { setSaveError('自动保存失败，修改仍在当前页面。'); return undefined; }
    savedRef.current = snapshot; setSavedDraft(snapshot); setSaveError('');
    // Keep keystrokes entered while an existing chapter was being persisted.
    onDirty(JSON.stringify(draftRef.current) !== JSON.stringify(snapshot));
    if (!chapter) onSaved(id);
    return id;
  }

  useEffect(() => {
    if (!dirty || blocked || saving || saveError) return;
    const timer = setTimeout(() => { void persist(); }, 700);
    return () => clearTimeout(timer);
    // persist reads the latest draft; changing callback identities must not delay a save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, draft, blocked, saving, saveError]);

  if (prevInspirationOpen !== inspirationOpen) {
    setPrevInspirationOpen(inspirationOpen);
    if (inspirationOpen && tool && !toolsBusy) setTool(undefined);
  }

  async function openTool(next: ChapterTool) {
    if (blocked || saving) return;
    if (dirty && !await persist()) return;
    closeInspiration();
    setMenuOpen(false); setTool(next);
  }

  async function startGenerate() {
    if (blocked || saving || !wordsValid) return;
    if (dirty && !(await persist())) return;
    onGenerate(draftRef.current, Number(roundTargetWords), draftRef.current.goal, finishChapter);
  }

  const tools = chapter && tool ? <ChapterToolsPanel key={`${chapter.id}:${tool}`} novelId={novelId} chapterId={chapter.id} tool={tool}
    onClose={() => setTool(undefined)} onBusyChange={toolBusyChange} onContinue={index => {
      setTool(undefined);
      const next = useTavernStore.getState().novels.find(item => item.id === novelId)?.chapters?.find(item => item.index === index);
      router.push(`/novel/chapters/${novelId}?chapterId=${next?.id ?? 'new'}&outlineIndex=${index}`);
    }} /> : null;

  return <View style={styles.formRoot}>
    <View style={[styles.toolHeader, { borderBottomColor: theme.outlineVariant }]}>
      {!compact && <Action onPress={() => router.replace(`/novel/chapters/${novelId}`)}>← 目录</Action>}
      <ThemedText type="smallBold" numberOfLines={1} style={{ flex: 1 }}>第 {chapter?.index ?? nextIndex} 章 · {chapter?.status === 'final' ? '已定稿' : '草稿'}</ThemedText>
      {!compact && <NovelLoreReferencePanel novelId={novelId} chapterId={chapter?.id} selectedText={selectedText} layout="sheet" />}
      {!compact ? <><Action disabled={blocked || saving || !chapter} onPress={() => void openTool('revise')}>AI 改稿</Action><Action disabled={blocked || saving || !chapter} onPress={() => void openTool('review')}>审查</Action><Action disabled={blocked || saving || !chapter} onPress={() => void openTool('history')}>历史版本</Action>{chapter && <Action disabled={blocked || saving} onPress={onDelete}>删除章节</Action>}</> : <Action disabled={blocked} onPress={() => setMenuOpen(!menuOpen)}>···</Action>}
      <Action primary disabled={blocked || saving || !chapter || !draft.content.trim() || (chapter?.status === 'final' && !dirty)} onPress={() => void openTool('finalize')}>{chapter?.status === 'final' && !dirty ? '已定稿' : '定稿'}</Action>
    </View>
    {compact && menuOpen && <View style={styles.menu}><NovelLoreReferencePanel novelId={novelId} chapterId={chapter?.id} selectedText={selectedText} layout="sheet" />{(['revise', 'review', 'history'] as const).map((value, index) => <Action key={value} disabled={blocked || saving || !chapter} onPress={() => void openTool(value)}>{['AI 改稿', '审查', '历史版本'][index]}</Action>)}{chapter && <Action disabled={blocked || saving} onPress={() => { setMenuOpen(false); onDelete(); }}>删除章节</Action>}</View>}
    <View style={[styles.writerLayout, compact && styles.compactWriterLayout]}>
      <View style={styles.editorColumn}>
      <ScrollView style={styles.editorScroll} contentContainerStyle={[styles.editorContent, compact && styles.compactEditorContent]} keyboardShouldPersistTaps="handled">
        <View style={[styles.paper, { backgroundColor: theme.surface }]}>
          <View style={styles.paperHeader}><ThemedText type="small" themeColor="textSecondary" accessibilityLiveRegion="polite">{saveError ? '自动保存失败' : saving ? '正在保存…' : dirty ? '等待自动保存…' : chapter ? '已自动保存' : '新草稿'} · {countChapterWords(stream || draft.content).toLocaleString()} 字</ThemedText></View>
          {saveError ? <View style={styles.notice}><ThemedText accessibilityRole="alert" style={{ color: theme.error }}>{saveError}</ThemedText><Action onPress={() => void persist()}>重试保存</Action></View> : null}
          <TextInput accessibilityLabel="章节标题" value={draft.title} onChangeText={value => update('title', value)} editable={!blocked} placeholder={`第${chapter?.index ?? nextIndex}章`} placeholderTextColor={theme.textMuted} style={[styles.titleInput, { color: theme.text }]} />
          <TextInput accessibilityLabel="章节正文" value={stream || draft.content} onChangeText={value => update('content', value)} onSelectionChange={event => { const { start, end } = event.nativeEvent.selection; setSelectedText((stream || draft.content).slice(start, end)); }} editable={!blocked} multiline textAlignVertical="top" placeholder="正文从这里开始。" placeholderTextColor={theme.textMuted} style={[styles.proseInput, compact && styles.mobileProse, { color: theme.text }]} />
        </View>
      </ScrollView>
      <View style={[styles.composer, styles.composerDock, { backgroundColor: theme.surface, borderColor: theme.outlineVariant }]}>
          <TextInput accessibilityLabel="写作指令" value={draft.goal} onChangeText={value => update('goal', value)} editable={!blocked} multiline textAlignVertical="top" placeholder="写下接下来怎么推进（留空顺着上文自然续写）…" placeholderTextColor={theme.textMuted} style={[styles.promptInput, inputTheme]} />
          <View style={styles.actions}>
            <TaskModelSelector task="writing" disabled={blocked} />
            <Pressable accessibilityRole="checkbox" accessibilityLabel="本轮收尾本章" accessibilityState={{ checked: finishChapter, disabled: blocked }} disabled={blocked} onPress={() => setFinishChapter(!finishChapter)} style={styles.checkbox}>
              <ThemedText type="small">{finishChapter ? '☑' : '□'} 本轮收尾本章</ThemedText>
            </Pressable>
            <View style={styles.wordCount}><ThemedText type="small">约</ThemedText><TextInput accessibilityLabel="本轮目标字数" value={roundTargetWords} keyboardType="number-pad" editable={!blocked} onChangeText={value => setRoundTargetWords(value.replace(/\D/g, ''))} style={[styles.numberInput, inputTheme]} /><ThemedText type="small">字</ThemedText></View>
          </View>
          {!wordsValid && <ThemedText type="small" themeColor="error">本轮目标字数须为 400 至 20000 的整数。</ThemedText>}
          <View style={[styles.actions, { justifyContent: 'flex-end' }]}>
            {chapter && !generating && <Action disabled={blocked || saving || dirty || !canUndoRound} onPress={onUndoRound}>撤回上轮</Action>}
            {generating ? <Action onPress={onStop}>停止生成</Action> : null}
            <Action primary disabled={blocked || saving || !wordsValid} onPress={() => void startGenerate()}>{generating ? '正在生成…' : finishChapter ? '写到章末' : draft.content.trim() ? '继续续写' : '开始写作'}</Action>
          </View>
        </View>
      </View>
      {drawerLayout && tools && <View style={styles.drawer}>{tools}</View>}
    </View>
    {!drawerLayout && tools && <KeyboardSafeModal visible onRequestClose={() => { if (!toolsBusy) setTool(undefined); }}><View style={[styles.sheetOverlay, { backgroundColor: theme.scrim }]}><View style={[styles.sheet, { backgroundColor: theme.surface, paddingBottom: Math.max(insets.bottom, 16) }]}>{tools}</View></View></KeyboardSafeModal>}
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden' }, formRoot: { flex: 1, minHeight: 0 },
  header: { paddingHorizontal: 24, paddingVertical: 16, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth }, heading: { flex: 1, minWidth: 160, gap: 4 },
  toolHeader: { paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }, menu: { padding: 12, flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: Platform.OS === 'web' ? 44 : 48, paddingHorizontal: 12, paddingVertical: 9, borderWidth: 1, borderRadius: 7, justifyContent: 'center', alignItems: 'center' }, disabled: { opacity: 0.45 },
  writerLayout: { flex: 1, flexDirection: 'row', minHeight: 0, minWidth: 0 }, compactWriterLayout: { flexDirection: 'column' }, editorColumn: { flex: 1, minHeight: 0, minWidth: 0 }, drawer: { width: 400, maxWidth: '45%', minHeight: 0 },
  overview: { flex: 1, minWidth: 0, width: '100%' }, overviewContent: { paddingBottom: 20, minWidth: 0 }, overviewNotices: { paddingHorizontal: 24, paddingBottom: 16, gap: 12 },
  editorScroll: { flex: 1, minHeight: 0, minWidth: 0 }, editorContent: { padding: 24, gap: 24, maxWidth: 940, width: '100%', alignSelf: 'center', paddingBottom: 48 }, compactEditorContent: { padding: 16, paddingBottom: 32 },
  notice: { padding: 16, borderRadius: 8, flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' }, noticeText: { flex: 1, minWidth: 180, gap: 5 }, empty: { flex: 1, padding: 32, alignItems: 'center', justifyContent: 'center', gap: 16 },
  paper: { paddingHorizontal: 16, paddingVertical: 16, borderRadius: 8 }, paperHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, alignItems: 'center' },
  titleInput: { minWidth: 0, width: '100%', fontSize: 26, lineHeight: 36, fontWeight: '600', paddingVertical: 20, paddingHorizontal: 0 },
  mobileProse: { minHeight: 300, fontSize: 17, lineHeight: 29, paddingVertical: 12 }, proseInput: { minWidth: 0, width: '100%', minHeight: 460, fontSize: 18, lineHeight: 32, paddingVertical: 22, paddingHorizontal: 0 },
  composer: { padding: 16, borderWidth: 1, borderRadius: 12, gap: 12 }, composerDock: { flexShrink: 0, margin: 12, marginTop: 0 }, promptInput: { minWidth: 0, width: '100%', minHeight: 92, maxHeight: 140, padding: 12, fontSize: 16, lineHeight: 26, borderWidth: 1, borderRadius: 8 },
  checkbox: { minHeight: 48, paddingHorizontal: 8, justifyContent: 'center' }, wordCount: { flexDirection: 'row', gap: 8, alignItems: 'center' }, numberInput: { width: 88, minHeight: 48, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, fontSize: 16 },
  sheetOverlay: { flex: 1, justifyContent: 'flex-end' }, sheet: { height: '78%', borderTopLeftRadius: 16, borderTopRightRadius: 16, overflow: 'hidden', paddingBottom: 24 },
});
