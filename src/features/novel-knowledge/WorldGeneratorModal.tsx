import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView,  Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { confirmAppAction } from '@/utils/app-alert';
import { TaskModelSelector } from '@/components/TaskModelSelector';
import { KeyboardAwareScrollView as ScrollView, KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import { useTheme } from '@/hooks/use-theme';
import { NOVEL_LORE_TYPES, NOVEL_LORE_TYPE_LABELS } from '@/constants/novel-lore';
import type { NovelLoreEntry } from '@/types/tavern';
import { getNovelLoreCollections, getLorePromptContent, getLoreSummaryStatus } from '@/utils/novel-lore';
import { resolveApiSettings, useTavernStore } from '@/store/tavern-store';
import { generateNovelWorld, prepareWorldGenerationPatch, WORLD_GENERATION_PURPOSE, type WorldDraft } from './world-generation';
import { LoreEntryEditorModal } from './LoreEntryEditorModal';
import { ModelPickerHost } from '@/components/ModelPickerHost';

type GeneratedWorld = Awaited<ReturnType<typeof generateNovelWorld>>;

export function WorldGeneratorModal({ novelId, visible, mode = 'world', onClose, onApplied, onBackground, onTaskStatus }: {
  novelId: string;
  visible: boolean;
  mode?: 'world' | 'organize';
  onClose: () => void;
  onApplied: (draft: WorldDraft) => void;
  onBackground: () => void;
  onTaskStatus: (status: 'running' | 'ready' | 'failed', progress: string) => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const motionEnabled = useTavernStore((state) => state.appearanceSettings.motionEnabled);
  const [brief, setBrief] = useState('');
  const [adding, setAdding] = useState(false);
  const [supplement, setSupplement] = useState('');
  const [showExtraInstructions, setShowExtraInstructions] = useState(false);
  const [generated, setGenerated] = useState<GeneratedWorld | null>(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editingEntry, setEditingEntry] = useState<NovelLoreEntry | null>(null);
  const novel = useTavernStore((state) => state.novels.find((item) => item.id === novelId));
  const request = useRef<AbortController | null>(null);
  const taskStatus = busy ? 'running' : error ? 'failed' : 'ready';
  const detail = busy ? progress : error || (generated ? '草稿待审阅' : '填写要求');
  useEffect(() => {
    onTaskStatus(taskStatus, [detail, brief.trim().slice(0, 36)].filter(Boolean).join(' · '));
  }, [onTaskStatus, taskStatus, detail, brief]);

  // Keep generation alive while the sheet is hidden. Only an explicit close cancels it.
  useEffect(() => {
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [novelId, mode]);

  async function close() {
    if ((busy || generated || brief.trim() || supplement.trim()) &&
        !(await confirmAppAction('放弃世界观草稿？', '关闭后会丢失未采纳的内容。', { confirmLabel: '放弃', cancelLabel: '继续编辑' }))) return;
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setEditingEntry(null);
    onClose();
  }
  function background() {
    setEditingEntry(null);
    onBackground();
  }

  async function generate() {
    if (request.current || (adding ? !generated || !supplement.trim() : mode === 'world' && !brief.trim())) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setProgress(mode === 'organize' ? '正在整理已有世界设定…' : '正在构建世界格局…');
    try {
      const state = useTavernStore.getState();
      const novel = state.novels.find((item) => item.id === novelId);
      if (!novel) throw new Error('找不到这部作品，请返回作品列表重新打开。');
      const apiSettings = resolveApiSettings(state.providers, state.generationSettings, { task: 'world', purpose: 'utility' });
      if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) throw new Error('请先为世界观模型配置 API Key。');
      const result = await generateNovelWorld({ novel, brief: adding ? supplement : brief, mode, apiSettings, maxTokens: state.generationSettings.novelCreateMaxTokens, signal: controller.signal,
        continuation: adding && generated ? { draft: generated.draft, entries: generated.entries, sourceContext: generated.sourceContext, originalBrief: generated.brief } : undefined,
        onProgress: (message) => { if (request.current === controller) setProgress(message); } });
      if (request.current !== controller || controller.signal.aborted) return;
      if (result.usage.completionTokens > 0) state.recordNovelContinuationUsage(novelId, WORLD_GENERATION_PURPOSE, result.usage.completionTokens);
      setGenerated(result);
      if (result.warning) setError(result.warning);
      if (adding && generated) {
        const oldIds = new Set(generated.entries.map(entry => entry.id));
        const added = result.entries.filter(entry => !oldIds.has(entry.id));
        setSelectedIds(current => new Set([...current, ...added.map(entry => entry.id)]));
        setSupplement('');
      } else {
        setSelectedIds(new Set(result.entries.map(entry => entry.id)));
      }
      setAdding(false);
      setPreview(true);
    } catch (cause) {
      if (request.current === controller && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '世界观生成失败，请重试。');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  function apply() {
    if (!generated || request.current) return;
    setError('');
    try {
      const state = useTavernStore.getState();
      const novel = state.novels.find((item) => item.id === novelId);
      if (!novel) throw new Error('这部作品已不存在，无法保存。');
      const patch = prepareWorldGenerationPatch({ novel, ...generated, entries: generated.entries.filter((entry) => selectedIds.has(entry.id)) });
      state.updateNovel(novelId, patch);
      setGenerated(null);
      setPreview(false);
      onApplied(patch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试。');
    }
  }

  function editDraft(field: keyof WorldDraft, value: string) {
    setGenerated((current) => current ? { ...current, draft: { ...current.draft, [field]: value } } : current);
  }

  const canApply = Boolean(generated?.draft.worldEra.trim()) && (mode === 'organize' ? selectedIds.size > 0 : Boolean(generated?.draft.worldName.trim()));
  const canGenerate = !busy && (adding ? Boolean(supplement.trim()) : mode === 'organize' || Boolean(brief.trim()));
  return (
    <>
    <ModelPickerHost visible={visible && !editingEntry} transparent animationType={motionEnabled ? 'fade' : 'none'} onRequestClose={busy || generated ? background : close}>
      <KeyboardAvoidingView style={[styles.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={styles.backdrop} />
        <View accessibilityViewIsModal style={[styles.sheet, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{preview ? '审阅设定草稿' : mode === 'organize' ? '生成分类档案' : '构建世界观'}</Text>
            {(busy || generated) && <Pressable accessibilityRole="button" onPress={background} style={styles.textButton}>
              <Text style={[styles.buttonText, { color: theme.accent }]}>{busy ? '转入后台' : '暂存草稿'}</Text>
            </Pressable>}
            <Pressable accessibilityRole="button" onPress={close} style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}>
              <Text style={[styles.buttonText, { color: theme.accent }]}>{busy ? '取消任务' : generated ? '放弃草稿' : '关闭'}</Text>
            </Pressable>
          </View>
          <ScrollView key={preview ? 'preview' : 'requirements'} style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            {preview && generated ? <>
              {mode === 'world' ? <>
                <WorldField label="世界名称" value={generated.draft.worldName} onChangeText={(value) => editDraft('worldName', value)} />
                <WorldField label="世界背景" value={generated.draft.worldEra} onChangeText={(value) => editDraft('worldEra', value)} multiline large />
                <WorldField label="写作约束（可选）" value={generated.draft.gameRules} onChangeText={(value) => editDraft('gameRules', value)} multiline />
              </> : <Text style={[styles.label, { color: theme.text }]}>{generated.draft.worldName}</Text>}
              <View style={[styles.draftHeading, { borderTopColor: theme.border }]}>
                <Text style={[styles.title, { color: theme.text }]}>分类档案</Text>
                <Text style={[styles.help, { color: theme.textSecondary }]}>已选 {selectedIds.size} / {generated.entries.length}</Text>
              </View>
              <Text style={[styles.help, { color: theme.textSecondary }]}>{generated.entries.length
                ? '每份档案包含完整设定与 AI 摘要。可查看、修改或取消选择，采纳时一并保存。'
                : '未识别出需要新增的条目。已有档案保持不变。'}</Text>
              {NOVEL_LORE_TYPES.map((type) => {
                const items = generated.entries.filter((entry) => entry.type === type);
                return items.length ? <View key={type} style={styles.draftGroup}>
                  <Text style={[styles.label, { color: theme.accent }]}>{NOVEL_LORE_TYPE_LABELS[type]} · {items.length}</Text>
                  {items.map((entry) => <View key={entry.id} style={[styles.entryRow, { borderColor: theme.border }]}>
                    <Pressable accessibilityRole="checkbox" accessibilityLabel={`采纳${entry.name}`} accessibilityState={{ checked: selectedIds.has(entry.id) }}
                      style={styles.checkButton} onPress={() => setSelectedIds((current) => { const next = new Set(current); if (next.has(entry.id)) next.delete(entry.id); else next.add(entry.id); return next; })}>
                      <Text style={[styles.check, { color: theme.accent }]}>{selectedIds.has(entry.id) ? '☑' : '☐'}</Text>
                    </Pressable>
                    <View style={styles.entryBody}>
                      <Text style={[styles.label, { color: theme.text }]}>{entry.name}</Text>
                      <Text numberOfLines={2} style={[styles.help, { color: theme.textSecondary }]}>{getLorePromptContent(entry) || '摘要待更新'}</Text>
                      <Text style={[styles.help, { color: theme.textMuted }]}>{entry.content.length} 字档案{getLoreSummaryStatus(entry) !== 'ready' ? ' · 摘要待更新' : ''}</Text>
                    </View>
                    <Pressable accessibilityRole="button" accessibilityLabel={`查看${entry.name}档案`} onPress={() => setEditingEntry(entry)} style={styles.textButton}>
                      <Text style={[styles.buttonText, { color: theme.accent }]}>查看</Text>
                    </Pressable>
                  </View>)}
                </View> : null;
              })}
            </> : <>
              <TaskModelSelector task="world" disabled={busy} />
              {adding ? <WorldField label="本轮补充要求" value={supplement} onChangeText={setSupplement} editable={!busy} multiline
                placeholder={mode === 'organize' ? '写下还想从已有世界背景中整理的设定。' : '例如：补充沿岸驿站的来历，再为两座驿站建档。'} /> : mode === 'organize' ? <>
                <Text style={[styles.help, { color: theme.textSecondary }]}>直接依据已保存的世界观和总纲生成分类档案，审阅后保存。</Text>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: showExtraInstructions, disabled: busy }} disabled={busy}
                  onPress={() => setShowExtraInstructions((current) => !current)}
                  style={({ pressed }) => [styles.extraInstructionsButton, pressed && styles.pressed]}>
                  <Text style={[styles.buttonText, { color: theme.accent }]}>{showExtraInstructions ? '− 收起补充说明' : brief.trim() ? '＋ 补充说明（已填写）' : '＋ 补充说明（可选）'}</Text>
                </Pressable>
                {showExtraInstructions ? <WorldField label="补充说明" value={brief} onChangeText={setBrief} editable={!busy} multiline
                  placeholder="仅在想调整侧重点时填写，无需重复已有设定。" /> : null}
              </> : <>
                <WorldField label={novel?.worldEra.trim() ? '这次想扩展什么' : '世界构建要求'} value={brief} onChangeText={setBrief} editable={!busy} multiline large
                  placeholder={novel?.worldEra.trim() ? '写下新方向，已有世界背景会自动作为基座。' : '用一句话写下你的世界，以及一定要保留的设定。'} />
                <Text style={[styles.help, { color: theme.textSecondary }]}>这里会同时生成世界背景与多个分类的档案。只想补充地点时，可直接进入山河舆图。</Text>
              </>}
              {busy ? <View style={styles.progress} accessibilityLiveRegion="polite">
                <ActivityIndicator color={theme.accent} />
                <Text style={[styles.help, { color: theme.text }]}>{progress}</Text>
              </View> : null}
            </>}
          </ScrollView>
          <View style={[styles.footer, { borderTopColor: theme.border, paddingBottom: Math.max(insets.bottom, 16) }]}>
            {error ? <Text accessibilityRole="alert" style={[styles.error, { color: theme.error }]}>{error}</Text> : null}
            {preview ? <>
              <Pressable accessibilityRole="button" onPress={() => { setAdding(false); setPreview(false); setError(''); }} style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}>
                <Text style={[styles.buttonText, { color: theme.accent }]}>{mode === 'organize' ? '返回设置' : '修改要求'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => { setAdding(true); setPreview(false); setError(''); }} style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}>
                <Text style={[styles.buttonText, { color: theme.accent }]}>继续补充</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={!canApply} accessibilityState={{ disabled: !canApply }} onPress={apply}
                style={({ pressed }) => [styles.primaryButton, { backgroundColor: theme.accent }, !canApply && styles.disabled, pressed && styles.pressed]}>
                <Text style={[styles.buttonText, { color: theme.onPrimary }]}>采纳并保存</Text>
              </Pressable>
            </> : <>
              {generated && !busy ? <Pressable accessibilityRole="button" onPress={() => { setPreview(true); setError(''); }} style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}>
                <Text style={[styles.buttonText, { color: theme.accent }]}>返回草稿</Text>
              </Pressable> : null}
              <Pressable accessibilityRole="button" disabled={!canGenerate} accessibilityState={{ disabled: !canGenerate, busy }} onPress={() => void generate()}
                style={({ pressed }) => [styles.primaryButton, { backgroundColor: theme.accent }, !canGenerate && styles.disabled, pressed && styles.pressed]}>
                <Text style={[styles.buttonText, { color: theme.onPrimary }]}>{busy ? '生成中…' : adding ? '继续生成' : generated ? '重新生成' : mode === 'organize' ? '生成分类档案' : '生成世界观与档案'}</Text>
              </Pressable>
            </>}
          </View>
        </View>
      </KeyboardAvoidingView>
    </ModelPickerHost>
    {visible && editingEntry && generated && novel ? <LoreEntryEditorModal key={editingEntry.id} useDraftWorld startEditing
      novel={{ ...novel, ...generated.draft, loreEntries: [...novel.loreEntries, ...generated.entries] }} entry={editingEntry}
      collections={getNovelLoreCollections(novel.loreCollections, novel.hiddenLoreCollectionIds)} onClose={() => setEditingEntry(null)}
      onSave={(entry) => { setGenerated((current) => current ? { ...current, entries: current.entries.map((item) => item.id === entry.id ? entry : item) } : current); setEditingEntry(null); }} /> : null}
    </>
  );
}

function WorldField({ label, value, onChangeText, multiline, large, editable = true, placeholder }: {
  label: string; value: string; onChangeText: (value: string) => void;
  multiline?: boolean; large?: boolean; editable?: boolean; placeholder?: string;
}) {
  const theme = useTheme();
  return <View style={styles.field}>
    <Text style={[styles.label, { color: theme.text }]}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} editable={editable} multiline={multiline}
      placeholder={placeholder} placeholderTextColor={theme.textMuted}
      style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.surface }, multiline && styles.multiline, large && styles.largeInput]} />
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(18, 12, 9, 0.58)' },
  sheet: { width: '100%', maxWidth: 840, maxHeight: '94%', flexShrink: 1, alignSelf: 'center', borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontFamily: 'serif', fontSize: 24, lineHeight: 32, fontWeight: '600', flexShrink: 1 },
  scroll: { flexShrink: 1 },
  content: { padding: 20, gap: 20 },
  field: { gap: 8 },
  label: { fontSize: 15, lineHeight: 22, fontWeight: '600' },
  input: { borderWidth: 1, borderRadius: 8, minHeight: 48, paddingHorizontal: 12, fontSize: 16, lineHeight: 26 },
  multiline: { minHeight: 120, paddingVertical: 12, textAlignVertical: 'top' },
  largeInput: { minHeight: 260, maxHeight: 420 },
  help: { fontSize: 14, lineHeight: 22 },
  error: { width: '100%', fontSize: 14, lineHeight: 22 },
  progress: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 12, paddingHorizontal: 20, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  textButton: { minHeight: 48, minWidth: 48, paddingHorizontal: 8, justifyContent: 'center', alignItems: 'center' },
  extraInstructionsButton: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', paddingVertical: 10 },
  primaryButton: { minHeight: 48, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 8, justifyContent: 'center', alignItems: 'center' },
  buttonText: { fontSize: 15, lineHeight: 22, fontWeight: '600' },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.45 },
  draftHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 24, borderTopWidth: StyleSheet.hairlineWidth, gap: 12 },
  draftGroup: { gap: 12 },
  entryRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  entryBody: { flex: 1, minWidth: 0, gap: 6 },
  checkButton: { width: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  check: { fontSize: 24 },
});
