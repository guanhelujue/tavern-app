import { KeyboardAwareScrollView as ScrollView, KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import { router, useNavigation, type Href } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { resolveApiSettings, useTavernStore } from '@/store/tavern-store';
import { TaskModelSelector } from '@/components/TaskModelSelector';
import type { NovelOutline, NovelOutlineProposal, NovelVolumeChapter, NovelVolumePlan } from '@/types/tavern';
import { confirmAppAction } from '@/utils/app-alert';
import { generateId } from '@/utils/helpers';
import { applyNovelOutlinePatch, cloneNovelOutline, hashNovelOutline } from '@/utils/novel-outline-proposals';
import { generateNovelOutlineChapterRevision } from '@/services/novel-continuation-pipeline';
import { getChapterPlans, getOutlineChapters, getVolumeSynopsis } from '@/utils/novel-outline-structure';
import { addChapterPlan, emptyOutline, moveChapterPlan, outlineDifferences, removeVolumeGroup, reorderChapterPlans, scopedOutline, setChapterPlans, simplifyVolume, updateChapterPlan, updateVolumePlan, volumeOrdinal } from './model';
import { ChapterPlanner, type ChapterSchemeSelection } from './ChapterPlanner';
import { applyChapterScheme, protectedChapterIndexes } from './chapter-scheme';

type Selection = { kind: 'book' } | { kind: 'volume'; volumeId: string } | { kind: 'chapter'; volumeId?: string; index: number };
type Edit = { base: NovelOutline; draft: NovelOutline; kind: 'book' | 'volume' | 'chapter' | 'reorder'; volumeId?: string; isNew?: boolean; parentVolumeId?: string };

function Action({ children, onPress, primary, disabled, label, quiet }: { children: ReactNode; onPress: () => void; primary?: boolean; disabled?: boolean; label?: string; quiet?: boolean }) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed, hovered }) => [styles.button, { borderColor: quiet ? 'transparent' : primary ? theme.primary : theme.outlineVariant, backgroundColor: primary ? theme.primary : hovered ? theme.surfaceVariant : 'transparent' }, (pressed || disabled) && styles.dim]}>
    <ThemedText type="smallBold" style={{ color: primary ? theme.onPrimary : theme.textSecondary }}>{children}</ThemedText>
  </Pressable>;
}

function Field({ label, value, onChange, multiline, optional, narrow, disabled, placeholder }: { label: string; value: string; onChange: (value: string) => void; multiline?: boolean; optional?: boolean; narrow?: boolean; disabled?: boolean; placeholder?: string }) {
  const theme = useTheme();
  return <View style={[styles.field, narrow && styles.narrowField]}>
    <ThemedText type="smallBold">{label}{optional && <ThemedText type="small" themeColor="textMuted">（选填）</ThemedText>}</ThemedText>
    <TextInput accessibilityLabel={label} value={value} editable={!disabled} onChangeText={onChange} multiline={multiline} textAlignVertical={multiline ? 'top' : 'center'} placeholder={placeholder ?? (optional ? '选填' : '')} placeholderTextColor={theme.textMuted}
      style={[styles.input, multiline && styles.textarea, { color: theme.text, borderColor: theme.outlineVariant, backgroundColor: theme.surface }]} />
  </View>;
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  const theme = useTheme();
  return <View style={[styles.section, { borderTopColor: theme.outlineVariant }]}><View style={styles.sectionHeading}><ThemedText type="subtitle" style={styles.sectionTitle}>{title}</ThemedText>{action}</View>{children}</View>;
}

export function OutlineWorkspace({ novelId }: { novelId: string }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { width } = useWindowDimensions();
  const compact = width < 1100;
  // Keep the same collapsed directory and stacked editor on narrow browser
  // previews as on the native phone layout. This also makes responsive QA
  // reflect the actual handset experience.
  const mobile = Platform.OS !== 'web' || width < 760;
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const novel = useTavernStore((state) => state.novels.find((item) => item.id === novelId));
  const [selection, setSelection] = useState<Selection>({ kind: 'book' });
  const [expandedDirectoryVolumes, setExpandedDirectoryVolumes] = useState<Set<string>>(new Set());
  const [expandedSynopses, setExpandedSynopses] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [panel, setPanel] = useState<'content' | 'ai' | 'plan' | 'review' | 'history'>('content');
  const [planner, setPlanner] = useState<{ id: string; base: NovelOutline; volumeId?: string; chapterIndex?: number } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [instruction, setInstruction] = useState('');
  const mounted = useRef(true);
  const scroll = useRef<ScrollView>(null);
  const scopeId = 'novel';
  const current = scopedOutline(novel) ?? emptyOutline();
  const outline = edit?.draft ?? current;
  const volumeId = selection.kind === 'book' ? undefined : selection.volumeId;
  const volume = outline.volumes.find((item) => item.id === volumeId);
  const chapter = selection.kind === 'chapter' ? getChapterPlans(outline, volumeId).find((item) => item.index === selection.index) : undefined;
  const dirty = Boolean(edit && hashNovelOutline(edit.base) !== hashNovelOutline(edit.draft));
  const allChapters = getOutlineChapters(outline);
  const pending = novel?.outlineProposals?.find((item) => item.scopeId === scopeId && item.status === 'pending');
  const conflicted = novel?.outlineProposals?.find((item) => item.scopeId === scopeId && item.status === 'conflicted');
  const review = pending ?? conflicted;
  const candidate = review ? applyNovelOutlinePatch(current, review.patch) : undefined;
  const differences = candidate ? outlineDifferences(current, candidate) : [];
  const stale = Boolean(review && (review.status !== 'pending' || hashNovelOutline(current) !== review.baseHash));
  const versions = [...(novel?.outlineVersions ?? [])].filter((item) => item.scopeId === scopeId).reverse();
  const history = [...(novel?.outlineProposals ?? [])].filter((item) => item.scopeId === scopeId && item.status !== 'pending').reverse();

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  usePreventRemove(dirty || busy, ({ data }) => {
    void confirmAppAction('离开大纲', busy ? planner ? '章节方案正在生成，离开将停止生成并丢弃尚未采用的候选。确定离开？' : 'AI 正在生成。离开后结果将保留为提案，可稍后审阅。确定离开？' : '当前有未保存的修改，确定放弃修改并离开？').then((confirmed) => { if (confirmed) navigation.dispatch(data.action); });
  });
  useEffect(() => {
    if (Platform.OS !== 'web' || !dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    // Sidebar Links push a route rather than removing this screen, so guard them too.
    const followLink = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      const href = anchor?.getAttribute('href');
      if (!href || !href.startsWith('/') || href === window.location.pathname + window.location.search) return;
      event.preventDefault(); event.stopPropagation();
      void confirmAppAction('离开大纲', '当前修改尚未保存。放弃修改并离开？', { confirmLabel: '放弃并离开' }).then((confirmed) => {
        if (confirmed) { setEdit(null); router.push(href as Href); }
      });
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', followLink, true);
    return () => { window.removeEventListener('beforeunload', warn); document.removeEventListener('click', followLink, true); };
  }, [dirty]);

  if (!novel) return <ThemedText>正在读取作品…</ThemedText>;

  function liveOutline() { return scopedOutline(useTavernStore.getState().novels.find((item) => item.id === novelId)) ?? emptyOutline(); }
  function resetScroll() { scroll.current?.scrollTo({ y: 0, animated: false }); }
  async function beginEditing(kind: Edit['kind'], target = current, isNew = false, targetVolumeId?: string) {
    if (busy) return;
    if (!await mayLeave()) return;
    const draft = cloneNovelOutline(target);
    setEdit({ base: cloneNovelOutline(current), draft, kind, isNew, volumeId: targetVolumeId });
    setError(''); setNotice('');
  }
  async function mayLeave() {
    if (busy) return false;
    return !dirty || await confirmAppAction('切换大纲内容', '当前修改尚未保存。放弃修改并切换？', { confirmLabel: '放弃并切换' });
  }
  async function choose(next: Selection) {
    if (!await mayLeave()) return;
    setSelection(next); setDirectoryOpen(false); setPanel('content'); setError(''); setNotice(''); setInstruction('');
    if (next.kind === 'chapter' && next.volumeId) setExpandedDirectoryVolumes((old) => new Set([...old, next.volumeId!]));
    if (next.kind === 'volume') setExpandedSynopses((old) => new Set([...old, next.volumeId]));
    setEdit(next.kind === 'chapter' ? { base: cloneNovelOutline(liveOutline()), draft: cloneNovelOutline(liveOutline()), kind: 'chapter' } : null);
    resetScroll();
  }
  async function showPanel(next: typeof panel) {
    if (!await mayLeave()) return;
    setEdit(null); setPanel(next); setError(''); setNotice(''); resetScroll();
  }
  function persist(next: NovelOutline, base: NovelOutline, reason: string) {
    if (hashNovelOutline(liveOutline()) !== hashNovelOutline(base)) throw new Error('大纲已在其他操作中更新。请先取消编辑，重新载入最新内容。');
    const updated = { ...next, updatedAt: new Date().toISOString() };
    useTavernStore.getState().saveNovelOutlineAtScope(novelId, scopeId, updated, reason);
    if (hashNovelOutline(liveOutline()) !== hashNovelOutline(updated)) throw new Error('保存未成功，请重试。');
    return updated;
  }
  function save(): boolean {
    if (!edit || busy) return false;
    try {
      let next = edit.draft;
      if (edit.kind === 'volume') {
        const target = next.volumes.find((item) => item.id === edit.volumeId);
        if (!target) throw new Error('当前卷已不存在。');
        next = updateVolumePlan(next, target.id, { ...simplifyVolume(target), title: target.title.trim() });
      }
      persist(next, edit.base, edit.kind === 'volume' ? '保存卷纲' : edit.kind === 'chapter' ? '保存章纲' : edit.kind === 'reorder' ? '调整章节顺序' : '保存全书总纲');
      setEdit(null);
      setError(''); setNotice('已保存');
      return true;
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败。'); return false; }
  }
  async function cancel() {
    if (busy || (edit?.kind !== 'book' && edit?.kind !== 'volume' && !await mayLeave())) return;
    if (edit?.isNew) {
      setSelection(edit.kind === 'chapter' && edit.parentVolumeId ? { kind: 'volume', volumeId: edit.parentVolumeId } : { kind: 'book' });
      setEdit(null); setError(''); setNotice(''); return;
    }
    if (selection.kind === 'chapter') {
      const savedVolume = liveOutline().volumes.find((item) => item.chapters.some((entry) => entry.index === selection.index));
      setSelection({ kind: 'chapter', index: selection.index, volumeId: savedVolume?.id });
    }
    setEdit(null); setError(''); setNotice('');
  }
  function patchVolume(targetVolumeId: string, patch: Pick<Partial<NovelVolumePlan>, 'title' | 'summary'>) {
    setEdit((old) => {
      const editing = old?.kind === 'volume' && old.volumeId === targetVolumeId;
      const draft = editing ? old.draft : current;
      const target = draft.volumes.find((item) => item.id === targetVolumeId)!;
      return {
        kind: 'volume', volumeId: targetVolumeId,
        base: editing ? old.base : cloneNovelOutline(current),
        draft: updateVolumePlan(draft, targetVolumeId, { ...(editing ? target : simplifyVolume(target)), ...patch }),
      };
    });
    setError(''); setNotice('');
  }
  function patchChapter(patch: Partial<NovelVolumeChapter>) {
    if (!chapter) return;
    setEdit((old) => old ? { ...old, draft: updateChapterPlan(old.draft, volumeId, { ...chapter, ...patch }) } : old);
  }
  async function newVolume() {
    if (!await mayLeave()) return;
    const id = generateId('volume');
    const next = cloneNovelOutline(current);
    next.volumes.push({ id, title: '', summary: '', chapters: [] });
    try {
      persist(next, current, '新建分卷');
      setSelection({ kind: 'book' }); setPanel('content'); setEdit(null);
      setError(''); setNotice('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '新建分卷失败。'); }
  }
  async function newChapter(targetVolumeId?: string) {
    if (!await mayLeave()) return;
    try {
      const next = addChapterPlan(current, targetVolumeId, novel?.chapters?.map((item) => item.index));
      setSelection({ kind: 'chapter', volumeId: targetVolumeId, index: next.chapter.index }); setPanel('content');
      setEdit({ kind: 'chapter', base: cloneNovelOutline(current), draft: next.outline, isNew: true, parentVolumeId: targetVolumeId });
      setError(''); setNotice(''); resetScroll();
    } catch (cause) { setError(String(cause)); }
  }
  async function removeVolume(targetVolumeId: string) {
    if (!await mayLeave()) return;
    if (!await confirmAppAction('删除分卷', '卷纲将删除，章节改为未分卷，正文保留。可通过大纲历史恢复。', { confirmLabel: '删除分卷' })) return;
    try { persist(removeVolumeGroup(current, targetVolumeId), current, '删除分卷'); setSelection({ kind: 'book' }); setEdit(null); setNotice('分卷已删除，章节已保留'); }
    catch (cause) { setError(String(cause)); }
  }
  async function removeChapter() {
    if (!chapter || busy) return;
    if (!await confirmAppAction('删除章纲', `删除第${chapter.index}章的计划，正文和其他章号保留。可通过大纲历史恢复。`, { confirmLabel: '删除章纲' })) return;
    try {
      const next = cloneNovelOutline(current);
      persist(setChapterPlans(next, volumeId, getChapterPlans(next, volumeId).filter((item) => item.index !== chapter.index)), current, '删除章纲'); setEdit(null); setSelection({ kind: 'book' }); setNotice('章纲已删除');
    } catch (cause) { setError(String(cause)); }
  }
  async function goToProse(saved = false) {
    if (!chapter || (!saved && !await mayLeave())) return;
    const existing = novel?.chapters?.find((item) => item.index === chapter.index);
    router.push(`/novel/chapters/${novelId}?${existing ? `chapterId=${encodeURIComponent(existing.id)}` : `chapterId=new&outlineIndex=${chapter.index}`}` as Href);
  }
  async function openAi() {
    if (busy || selection.kind !== 'chapter') return;
    if (dirty) {
      if (!await confirmAppAction('保存后使用 AI', 'AI 将基于保存后的设定生成候选。先保存当前修改？', { confirmLabel: '保存并继续' })) return;
      if (!save()) return;
    }
    setEdit(null); setPanel('ai'); setError(''); setNotice('');
    resetScroll();
  }

  function openPlanner(targetVolumeId?: string, chapterIndex?: number) {
    if (busy || (dirty && !save())) return;
    setPlanner({ id: generateId('chapter-plan'), base: cloneNovelOutline(liveOutline()), volumeId: targetVolumeId, chapterIndex });
    setSelection(chapterIndex !== undefined ? { kind: 'chapter', volumeId: targetVolumeId, index: chapterIndex } : targetVolumeId ? { kind: 'volume', volumeId: targetVolumeId } : { kind: 'book' });
    setEdit(null); setPanel('plan'); setError(''); setNotice(''); resetScroll();
  }
  function previewScheme(result: ChapterSchemeSelection) {
    if (!planner) return;
    try {
      if (hashNovelOutline(liveOutline()) !== hashNovelOutline(planner.base)) throw new Error('生成期间大纲已变化，请重新打开规划章节。');
      const proseIndexes = protectedChapterIndexes(useTavernStore.getState().novels.find((item) => item.id === novelId));
      const next = applyChapterScheme({ outline: planner.base, volumeId: planner.volumeId, chapters: result.scheme.chapters.map((item) => ({ ...item, ...(result.wordsPerChapter ? { targetWords: result.wordsPerChapter } : {}) })), targetIndexes: result.targetIndexes, proseIndexes, insertAfterIndex: result.insertAfterIndex });
      const id = useTavernStore.getState().saveNovelOutlineProposal(novelId, { scopeId, operation: 'reshape', targetVolumeId: planner.volumeId,
        prompt: `${result.scheme.title}\n生成时的构思：${result.scheme.summary}\n生成时的补充建议：${result.scheme.additions}${result.instruction ? `\n作者要求：${result.instruction}` : ''}`,
        candidateOutline: next, tokens: result.tokens });
      if (!id) throw new Error('方案预览保存失败，请重试。');
      setPanel('review'); setError(''); resetScroll();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法采用章节方案。'); resetScroll(); }
  }

  async function generate() {
    if (busy || !novel || selection.kind !== 'chapter') return;
    if (!instruction.trim()) { setError('请先写下希望修改的内容。'); return; }
    if (pending && !await confirmAppAction('替换待审阅提案', '已有一份待审阅提案。新提案生成成功后会替代它，旧提案保留在历史记录中。', { confirmLabel: '生成新提案' })) return;
    const base = cloneNovelOutline(liveOutline());
    const targetVolume = base.volumes.find((item) => item.id === volumeId);
    const selected = selection;
    const state = useTavernStore.getState();
    const scopedNovel = novel;
    setBusy(true); setError('');
    try {
      if (volumeId && !targetVolume) throw new Error('当前卷已不在作品大纲中。');
      const settings = resolveApiSettings(state.providers, state.generationSettings, { task: 'outline', purpose: 'utility' });
      const result = await generateNovelOutlineChapterRevision({ novel: scopedNovel, outline: base, apiSettings: settings, contentBans: state.contentStyleSettings.bans, volume: targetVolume, chapterIndex: selected.index, instruction });
      const next = updateChapterPlan(base, volumeId, result.chapter);
      if (hashNovelOutline(liveOutline()) !== hashNovelOutline(base)) throw new Error('生成期间大纲发生变化，本次结果未覆盖当前内容，请基于最新版本重试。');
      const proposalId = useTavernStore.getState().saveNovelOutlineProposal(novelId, { scopeId, operation: 'revise', prompt: `第${selected.index}章 · 文字修改：${instruction}`, candidateOutline: next, targetVolumeId: volumeId, targetChapterIndexes: [selected.index], tokens: result.tokens, modelId: settings.model });
      if (!proposalId) throw new Error('提案保存失败，请重试。');
      if (mounted.current) { setPanel('review'); setInstruction(''); resetScroll(); }
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : '生成失败，当前大纲已保留。'); }
    finally { if (mounted.current) setBusy(false); }
  }
  function accept() {
    if (!pending || stale) return;
    if (pending.operation === 'reshape' && candidate) {
      const written = protectedChapterIndexes(useTavernStore.getState().novels.find((item) => item.id === novelId));
      if (written.some((index) => JSON.stringify(getOutlineChapters(current).find((item) => item.index === index)) !== JSON.stringify(getOutlineChapters(candidate).find((item) => item.index === index)))) {
        setError('这些章节已建立正文，不能采用会改变其章纲或章号的方案。请重新规划未写部分。'); return;
      }
    }
    const result = useTavernStore.getState().acceptNovelOutlineProposal(novelId, pending.id);
    if (!result.ok) { setError('提案已过期或失效，请基于当前大纲重新生成。'); return; }
    setPanel('content'); setEdit(null); setPlanner(null); setNotice('提案已采纳，正文未被改写');
    if (selection.kind !== 'book') {
      const selectedVolume = liveOutline().volumes.find((item) => item.id === selection.volumeId);
      if (selection.kind === 'chapter' && !getChapterPlans(liveOutline(), selection.volumeId).some((item) => item.index === selection.index)) setSelection({ kind: 'book' });
      else if (selection.kind === 'volume' && !selectedVolume) setSelection({ kind: 'book' });
    }
    resetScroll();
  }
  async function restore(versionId: string) {
    const version = versions.find((item) => item.id === versionId);
    if (!version) return;
    if (pending && !await confirmAppAction('替换待审阅提案', '恢复预览会替代当前待审阅提案，旧提案保留在历史记录中。', { confirmLabel: '预览恢复' })) return;
    const id = useTavernStore.getState().saveNovelOutlineProposal(novelId, { scopeId, operation: 'create', prompt: `恢复大纲版本：${new Date(version.createdAt).toLocaleString()}`, candidateOutline: version.outline });
    if (id) { setPanel('review'); resetScroll(); } else setError('无法创建恢复提案。');
  }
  const title = panel === 'review' ? '审阅修改提案' : panel === 'history' ? '大纲历史' : panel === 'plan' ? '规划章节' : panel === 'ai' ? `AI 修改第${chapter?.index ?? ''}章` : chapter?.title || '章节细纲';
  function chapterRows(chapters: NovelVolumeChapter[], groupId?: string) {
    return chapters.map((item, index) => <View key={item.index} style={[styles.chapterRow, { borderBottomColor: theme.outlineVariant }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`编辑章纲 第${item.index}章 ${item.title}`} onPress={() => void choose({ kind: 'chapter', volumeId: groupId, index: item.index })} style={styles.chapterLink}>
        <ThemedText type="code" themeColor="primary" style={styles.chapterIndex}>{String(item.index).padStart(2, '0')}</ThemedText>
        <View style={styles.flex}><ThemedText type="smallBold">{item.title}</ThemedText><ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>{item.goal || '待完善本章情节'}</ThemedText></View><ThemedText themeColor="textMuted">›</ThemedText>
      </Pressable>
      {edit?.kind === 'reorder' && edit.volumeId === groupId && <View style={styles.actions}>
        <Action label={`上移第${item.index}章`} disabled={index === 0} onPress={() => setEdit((old) => old ? { ...old, draft: reorderChapterPlans(old.draft, groupId, index, -1) } : old)}>↑</Action>
        <Action label={`下移第${item.index}章`} disabled={index === chapters.length - 1} onPress={() => setEdit((old) => old ? { ...old, draft: reorderChapterPlans(old.draft, groupId, index, 1) } : old)}>↓</Action>
      </View>}
    </View>);
  }

  return <View style={[styles.root, mobile && styles.rootMobile, { backgroundColor: theme.background }]}>
    {mobile ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: directoryOpen }} onPress={() => setDirectoryOpen(!directoryOpen)} style={{ minHeight: 48, paddingHorizontal: 20, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.outlineVariant }}><ThemedText type="smallBold" themeColor="primary">大纲目录</ThemedText><ThemedText themeColor="primary">{directoryOpen ? '收起 −' : '展开 ＋'}</ThemedText></Pressable> : null}
    {!mobile || directoryOpen ? <View style={[styles.directory, mobile && styles.directoryMobile, mobile && { minHeight: 220, maxHeight: '55%' }, { width: mobile ? '100%' : compact ? 230 : 270, borderRightColor: theme.outlineVariant, backgroundColor: theme.surface }]}>
      <View style={[styles.directoryHeader, mobile && { padding: 12 }]}>{!mobile ? <><Action quiet onPress={() => void mayLeave().then((ok) => { if (ok) router.push('/novels'); })}>‹ 返回作品</Action><ThemedText type="subtitle" style={styles.projectTitle} numberOfLines={2}>{novel.name}</ThemedText><ThemedText type="small" themeColor="textMuted">故事大纲</ThemedText></> : null}<TextInput accessibilityLabel="搜索大纲目录" placeholder="搜索目录…" value={search} onChangeText={setSearch} placeholderTextColor={theme.textMuted} style={[styles.search, { color: theme.text, borderColor: theme.outlineVariant }]} /></View>
      <ScrollView style={[styles.tree, mobile && { minHeight: 140 }]} contentContainerStyle={styles.treeContent} keyboardShouldPersistTaps="handled">
        <TreeRow label="全书总纲" active={selection.kind === 'book'} onPress={() => void choose({ kind: 'book' })} disabled={busy} />
        {(outline.chapters ?? []).filter((entry) => !search || entry.title.includes(search)).map((entry) => <TreeRow key={entry.index} label={`${entry.index}  ${entry.title || '未命名章'}`} active={selection.kind === 'chapter' && !selection.volumeId && selection.index === entry.index} onPress={() => void choose({ kind: 'chapter', index: entry.index })} disabled={busy} />)}
        {outline.volumes.filter((item) => !search || [item.title, ...item.chapters.map((entry) => entry.title)].some((text) => text.toLowerCase().includes(search.toLowerCase()))).map((item) => {
          const open = expandedDirectoryVolumes.has(item.id) || Boolean(search);
          const label = [volumeOrdinal(outline.volumes.indexOf(item) + 1), item.title].filter(Boolean).join('　');
          return <View key={item.id}>
            <View style={styles.treeVolume}><Pressable accessibilityRole="button" accessibilityLabel={`${open ? '收起' : '展开'}${label}`} accessibilityState={{ expanded: open }} onPress={() => setExpandedDirectoryVolumes((old) => { const next = new Set(old); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next; })} style={styles.chevron}><ThemedText themeColor="textSecondary">{open ? '⌄' : '›'}</ThemedText></Pressable><View style={styles.flex}><TreeRow label={label} detail={item.chapters.length ? `${item.chapters.length}章` : undefined} active={selection.kind === 'volume' && selection.volumeId === item.id} onPress={() => void choose({ kind: 'volume', volumeId: item.id })} disabled={busy} /></View></View>
            {open && <View style={[styles.chapterTree, { borderLeftColor: theme.outlineVariant }]}>{item.chapters.filter((entry) => !search || item.title.includes(search) || entry.title.includes(search)).map((entry) => <TreeRow key={entry.index} label={`${entry.index}  ${entry.title || '未命名章'}`} active={selection.kind === 'chapter' && selection.volumeId === item.id && selection.index === entry.index} onPress={() => void choose({ kind: 'chapter', volumeId: item.id, index: entry.index })} disabled={busy} />)}{item.chapters.length === 0 && <ThemedText type="small" themeColor="textMuted" style={styles.emptyTree}>暂无章节计划</ThemedText>}</View>}
          </View>;
        })}
      </ScrollView>
      <View style={[styles.directoryFooter, mobile && { padding: 12, gap: 8, flexDirection: 'row', flexWrap: 'wrap' }, { borderTopColor: theme.outlineVariant }]}><Action onPress={() => void newChapter()} disabled={busy}>＋ 新建章节</Action><Action quiet onPress={() => void newVolume()} disabled={busy}>添加分卷</Action>{!mobile && <ThemedText type="small" themeColor="textMuted">{busy ? '正在生成提案…' : dirty ? '有未保存的修改' : '修改已保存'}</ThemedText>}</View>
    </View> : null}
    <View style={[styles.main, mobile && styles.mainMobile]}>
      <View style={[styles.topbar, { borderBottomColor: theme.outlineVariant }]}>
        {mobile ? <View style={{ flexDirection: 'row', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}><ThemedText type="small" themeColor="textSecondary">{novel.name}</ThemedText><Action quiet onPress={() => setToolsOpen(!toolsOpen)}>{toolsOpen ? '收起工具 −' : '规划工具 ＋'}</Action></View> : <View style={styles.breadcrumb}>
          {(selection.kind !== 'book' || panel !== 'content') && <Action quiet onPress={() => void choose({ kind: 'book' })}>全书总纲</Action>}
          {volume && <><ThemedText themeColor="textMuted">/</ThemedText><Action quiet onPress={() => void choose({ kind: 'volume', volumeId: volume.id })}>{volume.title || volumeOrdinal(outline.volumes.indexOf(volume) + 1)}</Action></>}
          {chapter && <ThemedText type="small" themeColor="textSecondary">/ 第{chapter.index}章</ThemedText>}
        </View>}
        {!mobile || toolsOpen ? <View style={styles.actions}>
          <TaskModelSelector task="outline" disabled={busy} />
          {review && panel !== 'review' && <Action onPress={() => void showPanel('review')}>待审阅提案</Action>}
          <Action quiet onPress={() => void showPanel('history')}>大纲历史</Action>
        </View> : null}
      </View>
      <ScrollView ref={scroll} style={styles.contentScroll} contentContainerStyle={[styles.content, compact && styles.contentCompact, mobile && styles.contentMobile]} keyboardShouldPersistTaps="handled">
        {(panel !== 'content' || selection.kind === 'chapter') && <View style={styles.heading}>
          <View style={styles.headingText}>{chapter && panel === 'content' && <ThemedText type="small" themeColor="textMuted">第{chapter.index}章 · 章节细纲</ThemedText>}<ThemedText type="title" style={[styles.title, mobile && { fontSize: 26, lineHeight: 36 }]}>{title}</ThemedText></View>
          <View style={styles.actions}>{panel === 'content' ? edit ? <><Action onPress={() => void cancel()} disabled={busy}>取消</Action><Action primary onPress={save} disabled={busy || !dirty}>保存章纲</Action></> : <Action onPress={() => void beginEditing('chapter')} disabled={busy}>编辑章纲</Action> : <Action onPress={() => { if (!busy) { setPanel(panel === 'review' && planner ? 'plan' : 'content'); setError(''); } }} disabled={busy}>{panel === 'review' && planner ? '返回候选方案' : `返回${selection.kind === 'chapter' ? '章纲' : '大纲'}`}</Action>}</View>
        </View>}
        {Boolean(error) && <View accessibilityRole="alert" style={[styles.feedback, { backgroundColor: theme.surfaceVariant }]}><ThemedText themeColor="error">{error}</ThemedText></View>}
        {Boolean(notice) && <ThemedText accessibilityLiveRegion="polite" type="small" themeColor="primary">{notice}</ThemedText>}
        {panel === 'content' && selection.kind === 'chapter' && volume && <View style={[styles.context, { backgroundColor: theme.surfaceVariant }]}><ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>{volume.title}：{getVolumeSynopsis(volume) || '尚未填写卷纲'}</ThemedText></View>}

        {panel === 'content' && selection.kind !== 'chapter' && <>
          <Section title="故事主线">
            {edit?.kind === 'book' ? <TextInput accessibilityLabel="故事主线" value={outline.summary} onChangeText={(summary) => setEdit((old) => old ? { ...old, draft: { ...old.draft, summary } } : old)} multiline autoFocus editable={!busy} textAlignVertical="top" placeholder="写下故事主线。" placeholderTextColor={theme.textMuted} style={[styles.input, styles.prose, { minHeight: 160, color: theme.text, borderColor: theme.outlineVariant, backgroundColor: theme.surface }]} /> : <ThemedText style={styles.prose}>{outline.summary || '尚未填写主线。'}</ThemedText>}
            <View style={styles.actions}>{edit?.kind === 'book' ? <><Action onPress={() => void cancel()} disabled={busy}>取消</Action><Action primary onPress={save} disabled={busy || !dirty}>保存总纲</Action></> : <Action onPress={() => void beginEditing('book')} disabled={busy}>编辑总纲</Action>}</View>
          </Section>
          <View style={[styles.outlineStructure, { borderTopColor: theme.outlineVariant }]}>
            {Boolean(outline.chapters?.length) && <View style={styles.ungroupedChapters}>
              <ThemedText type="smallBold" themeColor="textSecondary">未分卷章节</ThemedText>
              {chapterRows(outline.chapters ?? [])}
              {!edit && (outline.chapters?.length ?? 0) > 1 && <View style={styles.actions}><Action quiet onPress={() => void beginEditing('reorder', current, false, undefined)}>调整章节顺序</Action></View>}
              {edit?.kind === 'reorder' && <><ThemedText type="small" themeColor="textSecondary">调整章纲内容的顺序，已有正文保持不变。</ThemedText><View style={styles.actions}><Action onPress={() => void cancel()}>取消</Action><Action primary onPress={save} disabled={!dirty}>保存顺序</Action></View></>}
            </View>}
            {outline.volumes.map((item, position) => {
              const editing = edit?.kind === 'volume' && edit.volumeId === item.id;
              const open = expandedSynopses.has(item.id);
              const ordinal = volumeOrdinal(position + 1);
              return <View key={item.id} style={[styles.volumeGroup, { borderColor: theme.outlineVariant }, position === 0 && !outline.chapters?.length && styles.firstVolume]}>
                <View style={styles.groupTitle}>
                  <ThemedText type="subtitle" style={styles.volumeOrdinal} themeColor="primary">{ordinal}</ThemedText>
                  <View style={[styles.volumeTitleSeparator, { backgroundColor: theme.outlineVariant }]} />
                  <TextInput accessibilityLabel={`${ordinal}卷名`} value={item.title} onChangeText={(title) => patchVolume(item.id, { title })} editable={!busy && (!dirty || editing)} placeholder="卷名" placeholderTextColor={theme.textSecondary} style={[styles.volumeName, { color: theme.text }]} />
                  <Pressable accessibilityRole="button" accessibilityLabel={`${open ? '收起卷纲' : '展开卷纲'} ${ordinal} ${item.title}`.trim()} accessibilityState={{ expanded: open }} onPress={() => setExpandedSynopses((old) => { const next = new Set(old); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next; })} style={({ pressed, hovered }) => [styles.volumeToggle, { backgroundColor: hovered ? theme.surfaceVariant : 'transparent' }, pressed && styles.dim]}>
                    <ThemedText themeColor="textSecondary" style={{ fontSize: 12 }}>{open ? '▲' : '▼'}</ThemedText>
                  </Pressable>
                </View>
                {open && <TextInput accessibilityLabel={`${ordinal}卷纲`} value={editing ? item.summary : getVolumeSynopsis(item)} onChangeText={(summary) => patchVolume(item.id, { summary })} editable={!busy && (!dirty || editing)} multiline textAlignVertical="top" placeholder="卷纲：这一卷大致发生什么？" placeholderTextColor={theme.textMuted} style={[styles.volumeSynopsis, { color: theme.text, borderColor: theme.outlineVariant }]} />}
                {(open || (editing && dirty)) && <View style={styles.volumeFooter}>
                  <View style={styles.actions}>{editing && dirty ? <><Action onPress={() => void cancel()} disabled={busy}>取消</Action><Action primary onPress={save} disabled={busy}>保存</Action></> : open && <Action onPress={() => openPlanner(item.id)} disabled={busy}>规划章节</Action>}</View>
                  {open && <Action quiet label={`删除分卷 ${item.title || ordinal}`} onPress={() => void removeVolume(item.id)} disabled={busy}>删除分卷</Action>}
                </View>}
                {open && Boolean(item.chapters.length) && chapterRows(item.chapters, item.id)}
              </View>;
            })}
            <View style={[styles.addVolumeRow, styles.actions]}><Action quiet onPress={() => void newVolume()} disabled={busy}>＋ 添加分卷</Action>{(!outline.volumes.length || Boolean(outline.chapters?.length)) && <Action quiet onPress={() => openPlanner()} disabled={busy}>{outline.volumes.length ? '规划未分卷章节' : '规划章节'}</Action>}</View>
          </View>
        </>}

        {panel === 'content' && selection.kind === 'chapter' && chapter && <>
          {outline.volumes.length > 0 && <View style={styles.actions}><ThemedText type="small" themeColor="textSecondary">所属分卷</ThemedText>{[{ id: undefined, title: '未分卷' }, ...outline.volumes].map((item) => <Action key={item.id ?? 'ungrouped'} primary={volumeId === item.id} disabled={!edit || busy} onPress={() => { setEdit((old) => old ? { ...old, draft: moveChapterPlan(old.draft, chapter.index, item.id) } : old); setSelection({ kind: 'chapter', volumeId: item.id, index: chapter.index }); }}>{item.title}</Action>)}</View>}
          <Field label="章节标题" value={chapter.title} onChange={(title) => patchChapter({ title })} disabled={!edit || busy} />
          <View style={styles.synopsisHeading}><ThemedText type="smallBold">本章发生什么</ThemedText><View style={styles.actions}>{edit && <Action onPress={() => void openAi()} disabled={busy}>按意见修改</Action>}{!novel.chapters?.some((item) => item.index === chapter.index) && !edit?.isNew && <Action onPress={() => openPlanner(volumeId, chapter.index)} disabled={busy}>构思替代方案</Action>}</View></View>
          <TextInput accessibilityLabel="本章发生什么" editable={Boolean(edit) && !busy} multiline textAlignVertical="top" value={chapter.goal} onChangeText={(goal) => patchChapter({ goal })} style={[styles.input, styles.synopsis, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.outlineVariant }]} placeholder="这一章发生什么，带来什么变化？" placeholderTextColor={theme.textMuted} />
          <View style={styles.formRow}><Field label="人物变化" value={chapter.characterChange ?? ''} onChange={(characterChange) => patchChapter({ characterChange })} optional multiline disabled={!edit || busy} /><Field label="伏笔与线索" value={chapter.foreshadowing ?? ''} onChange={(foreshadowing) => patchChapter({ foreshadowing })} optional multiline disabled={!edit || busy} /></View>
          <Field label="章末衔接" value={chapter.endingHook ?? ''} onChange={(endingHook) => patchChapter({ endingHook })} optional disabled={!edit || busy} />
          <Pressable accessibilityRole="checkbox" accessibilityLabel="在本章收束当前场景" accessibilityState={{ checked: Boolean(chapter.sceneEnd), disabled: !edit }} disabled={!edit} onPress={() => patchChapter({ sceneEnd: !chapter.sceneEnd })} style={styles.check}><ThemedText themeColor="textSecondary">{chapter.sceneEnd ? '☑' : '□'} 在本章收束当前场景（选填）</ThemedText></Pressable>
          <View style={[styles.chapterNavigation, { borderTopColor: theme.outlineVariant }]}>{[-1, 1].map((direction) => { const sibling = allChapters[allChapters.findIndex((item) => item.index === chapter.index) + direction]; return sibling ? <Action key={direction} quiet onPress={() => void choose({ kind: 'chapter', volumeId: outline.volumes.find((item) => item.chapters.some((entry) => entry.index === sibling.index))?.id, index: sibling.index })}>{direction < 0 ? '← 上一章：' : '下一章：'}{sibling.title}{direction > 0 ? ' →' : ''}</Action> : <View key={direction} />; })}</View>
          <View style={styles.chapterNavigation}>{!edit?.isNew && <Action quiet onPress={() => void removeChapter()} disabled={busy}>删除章纲</Action>}<Action onPress={() => { if (dirty && !save()) return; void goToProse(true); }} disabled={busy}>去写本章正文 →</Action></View>
        </>}

        {panel === 'ai' && <>
          <ThemedText themeColor="textSecondary">只修改当前章纲，章节结构保持不变。</ThemedText>
          <Field label="希望如何调整" value={instruction} onChange={setInstruction} multiline disabled={busy} placeholder="写下希望保留、替换或补充的内容。" />
          <View style={styles.actions}><Action primary onPress={() => void generate()} disabled={busy}>{busy ? '正在生成，请稍候…' : '生成修改提案'}</Action></View>
        </>}

        {planner && (() => {
          let plannerApiSettings: ReturnType<typeof resolveApiSettings> | null = null;
          let plannerApiError = '';
          try {
            const storeState = useTavernStore.getState();
            plannerApiSettings = resolveApiSettings(storeState.providers, storeState.generationSettings, { task: 'outline', purpose: 'utility' });
          } catch (cause) {
            plannerApiError = cause instanceof Error ? cause.message : '请先在设置中配置可用大纲模型。';
          }
          return (
            <View style={panel === 'plan' ? undefined : { display: 'none' }}>
              {plannerApiSettings ? (
                <ChapterPlanner key={planner.id} novel={novel}
                  outline={planner.base} volumeId={planner.volumeId} initialChapterIndex={planner.chapterIndex}
                  apiSettings={plannerApiSettings}
                  contentBans={useTavernStore.getState().contentStyleSettings.bans}
                  proseIndexes={protectedChapterIndexes(novel)}
                  onBusyChange={setBusy} onPreview={previewScheme}
                  onResultsReady={(resultsView) => {
                    if (scroll.current) {
                      resultsView.measureLayout(scroll.current as never, (_x, y) => scroll.current?.scrollTo({ y: Math.max(0, y - 16), animated: true }), () => undefined);
                    }
                  }} />
              ) : (
                <ThemedText accessibilityRole="alert" themeColor="error">{plannerApiError}</ThemedText>
              )}
            </View>
          );
        })()}

        {panel === 'review' && <>
          {review ? <><ThemedText style={styles.prose}>{review.prompt || '大纲修改提案'}</ThemedText>{stale && <ThemedText accessibilityRole="alert" themeColor="error">当前大纲已变化，这份提案不能采纳。请保留当前内容并重新生成。</ThemedText>}
            <ThemedText type="small" themeColor="textSecondary">共{differences.length}项变化 · 采纳前请核对下面的原文与候选内容。</ThemedText>
            {differences.map((item) => <Section key={item.key} title={item.label}><View style={styles.diffRow}><View style={[styles.diffCell, { backgroundColor: theme.surfaceVariant }]}><ThemedText type="smallBold" themeColor="textMuted">当前内容</ThemedText><ThemedText style={styles.prose}>{item.before || '（空）'}</ThemedText></View><View style={[styles.diffCell, { backgroundColor: theme.primaryContainer }]}><ThemedText type="smallBold" themeColor="primary">候选内容</ThemedText><ThemedText style={styles.prose}>{item.after || '（删除）'}</ThemedText></View></View></Section>)}
            {differences.length === 0 && <ThemedText themeColor="textSecondary">没有文字变化。可丢弃提案返回。</ThemedText>}
          </> : <ThemedText themeColor="textSecondary">暂无待审阅提案。</ThemedText>}
        </>}
        {panel === 'history' && <>
          <ThemedText themeColor="textSecondary">仅恢复主线、分卷和章纲，不包含人物、知识库、伏笔、写作要求及正文。先预览差异，采纳后生效。</ThemedText>
          {versions.map((version) => <View key={version.id} style={[styles.historyRow, { borderBottomColor: theme.outlineVariant }]}><View style={styles.flex}><ThemedText type="smallBold">{new Date(version.createdAt).toLocaleString()}</ThemedText><ThemedText type="small" themeColor="textSecondary">{version.reason || '大纲快照'} · {version.outline.volumes.length}卷</ThemedText></View><Action onPress={() => void restore(version.id)}>预览恢复</Action></View>)}
          {!versions.length && <ThemedText themeColor="textSecondary">尚无大纲历史。保存大纲后会自动保留记录。</ThemedText>}
          {history.length > 0 && <Section title="提案记录">{history.map((item: NovelOutlineProposal) => <View key={item.id} style={[styles.historyRow, { borderBottomColor: theme.outlineVariant }]}><View style={styles.flex}><ThemedText type="small" numberOfLines={2}>{item.prompt}</ThemedText><ThemedText type="small" themeColor="textMuted">{new Date(item.createdAt).toLocaleString()}</ThemedText></View><ThemedText type="small" themeColor="textSecondary">{{ pending: '待审阅', accepted: '已采纳', rejected: '已丢弃', conflicted: '已过期', failed: '失败' }[item.status]}</ThemedText></View>)}</Section>}
        </>}
      </ScrollView>
      {panel === 'review' && review && <View style={[styles.reviewActions, { backgroundColor: theme.background, borderTopColor: theme.outlineVariant, paddingBottom: Math.max(insets.bottom, 12) }]}>
        <Action primary onPress={accept} disabled={stale || !pending}>采纳提案</Action>
        <Action onPress={() => { useTavernStore.getState().rejectNovelOutlineProposal(novelId, review.id); setPanel('content'); setNotice('提案已丢弃，原大纲保留'); }}>丢弃提案</Action>
      </View>}
    </View>
  </View>;
}

function TreeRow({ label, detail, active, onPress, disabled }: { label: string; detail?: string; active?: boolean; onPress: () => void; disabled?: boolean }) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active, disabled }} disabled={disabled} onPress={onPress} style={({ hovered, pressed }) => [styles.treeRow, { backgroundColor: active ? theme.primaryContainer : hovered ? theme.surfaceVariant : 'transparent', borderLeftColor: active ? theme.primary : 'transparent' }, (disabled || pressed) && styles.dim]}><ThemedText type={active ? 'smallBold' : 'small'} numberOfLines={2} style={styles.flex}>{label}</ThemedText>{Boolean(detail) && <ThemedText type="code" themeColor="textMuted">{detail}</ThemedText>}</Pressable>;
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', minHeight: 0 }, rootMobile: { flexDirection: 'column' }, directory: { borderRightWidth: 1, flexShrink: 0, minHeight: 0 }, directoryMobile: { height: 300, borderRightWidth: 0, borderBottomWidth: 1 }, directoryHeader: { padding: 20, gap: 8 }, projectTitle: { fontSize: 23, lineHeight: 32 }, search: { borderWidth: 1, borderRadius: 5, padding: 12, marginTop: 10, fontFamily: Fonts.sans, fontSize: 14 }, tree: { flex: 1 }, treeContent: { paddingHorizontal: 10, paddingBottom: 24, gap: 8 }, treeVolume: { flexDirection: 'row', alignItems: 'center' }, chevron: { width: 28, minHeight: 44, alignItems: 'center', justifyContent: 'center' }, treeRow: { minHeight: 44, padding: 10, gap: 5, flexDirection: 'row', alignItems: 'center', borderLeftWidth: 3, borderRadius: 4 }, chapterTree: { marginLeft: 27, paddingLeft: 8, borderLeftWidth: 1 }, emptyTree: { padding: 10 }, directoryFooter: { padding: 20, gap: 12, borderTopWidth: 1 }, main: { flex: 1, minWidth: 0, minHeight: 0 }, mainMobile: { width: '100%' }, topbar: { minHeight: 64, borderBottomWidth: 1, paddingHorizontal: 24, paddingVertical: 10, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }, breadcrumb: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', flexGrow: 1, flexBasis: 240, minWidth: 0 }, contentScroll: { flex: 1 }, content: { padding: 40, paddingBottom: 80, gap: 24, maxWidth: 1300, width: '100%', alignSelf: 'center' }, contentCompact: { padding: 24 }, contentMobile: { padding: 20, paddingBottom: 64, gap: 20 }, heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 }, headingText: { flexGrow: 1, flexBasis: 280, gap: 8 }, title: { fontSize: 34, lineHeight: 45 }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' }, button: { minHeight: Platform.OS === 'web' ? 42 : 48, borderWidth: 1, borderRadius: Platform.OS === 'web' ? 5 : 12, paddingHorizontal: 16, paddingVertical: 10, alignItems: 'center', justifyContent: 'center' }, dim: { opacity: 0.5 }, flex: { flex: 1, minWidth: 0, gap: 5 }, section: { borderTopWidth: 1, paddingTop: 24, gap: 18 }, sectionHeading: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12 }, sectionTitle: { fontSize: 23, lineHeight: 32 }, prose: { fontSize: 16, lineHeight: 29 }, volumeRow: { minHeight: 90, flexDirection: 'row', alignItems: 'center', paddingVertical: 16, gap: 22, borderBottomWidth: 1 }, range: { width: 64 }, empty: { gap: 16, paddingVertical: 24, alignItems: 'flex-start' }, context: { padding: 16, borderRadius: 5 }, formRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 24 }, field: { flexGrow: 1, flexBasis: 240, gap: 10 }, narrowField: { flexGrow: 0, flexBasis: 140 }, input: { borderWidth: 1, borderRadius: 5, padding: 14, minHeight: 48, fontSize: 16, lineHeight: 26, fontFamily: Fonts.sans }, textarea: { minHeight: 120 }, synopsis: { minHeight: 220 }, synopsisHeading: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: -12 }, feedback: { padding: 14, borderRadius: 5 }, chapterRow: { borderBottomWidth: 1, gap: 10, paddingVertical: 12 }, chapterLink: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 18 }, chapterIndex: { width: 30 }, check: { minHeight: 44, justifyContent: 'center' }, chapterNavigation: { paddingTop: 20, borderTopWidth: 0, flexDirection: 'row', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }, diffRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 }, diffCell: { flex: 1, flexBasis: 260, padding: 20, gap: 12, borderRadius: 5 }, volumeGroup: { borderTopWidth: 1, paddingVertical: 16, gap: 16 },
  groupTitle: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 20 }, reviewActions: { flexShrink: 0, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1, flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
  volumeOrdinal: { fontSize: 24, lineHeight: 34, letterSpacing: 0, flexShrink: 0 },
  volumeTitleSeparator: { width: 1, height: 24 },
  volumeName: { flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: 4, paddingVertical: 5, fontFamily: Fonts.serif, fontWeight: '600', fontSize: 24, lineHeight: 34, letterSpacing: 0, borderWidth: 0, backgroundColor: 'transparent' },
  volumeSynopsis: { minHeight: 144, paddingHorizontal: 4, paddingVertical: 12, fontFamily: Fonts.sans, fontSize: 16, lineHeight: 29, borderWidth: 0, borderBottomWidth: StyleSheet.hairlineWidth, backgroundColor: 'transparent' },
  volumeFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  volumeToggle: { width: 44, height: 44, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  outlineStructure: { borderTopWidth: 1, paddingTop: 8 },
  ungroupedChapters: { paddingVertical: 20, gap: 12 },
  firstVolume: { borderTopWidth: 0 },
  addVolumeRow: { alignItems: 'flex-start', paddingVertical: 8 },
  historyRow: { minHeight: 84, paddingVertical: 18, borderBottomWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 16 } });
