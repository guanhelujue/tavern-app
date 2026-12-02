import { KeyboardAwareScrollView as ScrollView, KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemedText } from '@/components/themed-text';
import { TaskModelSelector } from '@/components/TaskModelSelector';
import { ModelPickerHost } from '@/components/ModelPickerHost';
import { ThemedView } from '@/components/themed-view';
import {
  MAX_NOVEL_LORE_SUMMARY_LENGTH,
  NOVEL_LORE_TYPE_LABELS,
} from '@/constants/novel-lore';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { extractNovelLocationsFromBackground } from '@/services/novel-create-ai';
import { resolveApiSettings, useTavernStore } from '@/store/tavern-store';
import type { Novel, NovelLoreEntry } from '@/types/tavern';
import { confirmAppAction, showAppAlert } from '@/utils/app-alert';
import { mergeIntroForDisplay } from '@/utils/novel-intro';
import { buildLoreSummarySourceHash, getLoreSummaryStatus } from '@/utils/novel-lore';

type Props = {
  visible: boolean;
  novel: Novel;
  existingEntries: NovelLoreEntry[];
  onAccept: (entries: NovelLoreEntry[]) => void;
  onClose: () => void;
};

function aliasesToText(aliases: string[]) {
  return aliases.join('，');
}

function textToAliases(value: string) {
  return value
    .split(/[,，、|]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .filter((item, index, list) =>
      list.findIndex((other) => other.toLowerCase() === item.toLowerCase()) === index,
    );
}

function summaryText(entry: NovelLoreEntry) {
  return entry.aiSummary?.text ?? '';
}

export function NovelLoreBatchGeneratorModal({
  visible,
  novel,
  existingEntries,
  onAccept,
  onClose,
}: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const providers = useTavernStore((state) => state.providers);
  const generationSettings = useTavernStore((state) => state.generationSettings);
  const recordNovelContinuationUsage = useTavernStore(
    (state) => state.recordNovelContinuationUsage,
  );
  const [background, setBackground] = useState(novel.worldEra);
  const [drafts, setDrafts] = useState<NovelLoreEntry[]>([]);
  const [draftAliasTexts, setDraftAliasTexts] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState('');
  const [resultNotice, setResultNotice] = useState('');
  const generationController = useRef<AbortController | null>(null);

  useEffect(() => () => { generationController.current?.abort(); }, []);
  const selectedCount = drafts.filter((entry) => selectedIds.has(entry.id)).length;
  const reviewSummary = `${drafts.length} 条地点候选`;

  function resetState() {
    setBackground(novel.worldEra);
    setDrafts([]);
    setDraftAliasTexts({});
    setSelectedIds(new Set());
    setError('');
    setResultNotice('');
    setIsGenerating(false);
  }

  async function requestClose() {
    generationController.current?.abort();
    generationController.current = null;
    setIsGenerating(false);
    if (drafts.length > 0 || background !== novel.worldEra) {
      const confirmed = await confirmAppAction(
        '放弃候选草稿',
        '关闭会清除本次输入和未采纳的候选。',
        { confirmLabel: '放弃' },
      );
      if (!confirmed) {
        return;
      }
    }
    resetState();
    onClose();
  }

  async function handleGenerate() {
    if (isGenerating) {
      return;
    }
    if (!background.trim()) {
      setError('请先填写世界背景。');
      return;
    }
    const controller = new AbortController();
    generationController.current = controller;
    setIsGenerating(true);
    setError('');
    setDrafts([]);
    setDraftAliasTexts({});
    setSelectedIds(new Set());
    setResultNotice('');
    try {
      const apiSettings = resolveApiSettings(providers, generationSettings, {
        task: 'world', purpose: 'utility',
      });
      if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) {
        showAppAlert('未配置 API Key', '请先在设置中填写小模型或默认厂商的 API Key。');
        return;
      }
      const onUsage = (usage: { completionTokens: number }) => {
        if (usage.completionTokens > 0) recordNovelContinuationUsage(novel.id, 'create-lore', usage.completionTokens);
      };
      const entries = await extractNovelLocationsFromBackground({
        apiSettings,
        novelCreateMaxTokens: generationSettings.novelCreateMaxTokens,
        novelName: novel.name,
        intro: mergeIntroForDisplay(novel.shortIntro, novel.detailedIntro),
        worldName: novel.worldName,
        worldEra: novel.worldEra,
        worldRules: novel.gameRules,
        existingEntries,
        characterSource: { cast: novel.cast, novelStoryAnalysis: novel.novelStoryAnalysis },
        background: background.trim(),
        signal: controller.signal,
        onUsage,
      });
      if (controller.signal.aborted) return;
      setDrafts(entries);
      setDraftAliasTexts(Object.fromEntries(entries.map((entry) => [entry.id, aliasesToText(entry.aliases)])));
      setSelectedIds(new Set(entries.map((entry) => entry.id)));
      if (!entries.length) setResultNotice('背景中没有整理出新的地点。');
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '地点提取失败，请稍后重试。');
    } finally {
      if (generationController.current === controller && !controller.signal.aborted) {
        generationController.current = null;
        setIsGenerating(false);
      }
    }
  }

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function updateDraft(id: string, updates: Partial<NovelLoreEntry>) {
    setDrafts((current) =>
      current.map((entry) =>
        entry.id === id
          ? { ...entry, ...updates, updatedAt: new Date().toISOString() }
          : entry,
      ),
    );
  }

  function removeDraft(id: string) {
    setDrafts((current) => current.filter((entry) => entry.id !== id));
    setDraftAliasTexts((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setSelectedIds((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }

  function handleAccept() {
    const selected = drafts.filter((entry) => selectedIds.has(entry.id));
    if (selected.length === 0) {
      setError('请至少选择 1 条候选设定。');
      return;
    }
    const existingNames = new Set(
      existingEntries.flatMap((entry) => [entry.name, ...entry.aliases])
        .map((name) => name.trim().toLowerCase()).filter(Boolean),
    );
    const selectedNames = new Set<string>();
    for (const entry of selected) {
      const name = entry.name.trim();
      const content = entry.content.trim();
      const summary = summaryText(entry).trim();
      const keys = [name, ...textToAliases(draftAliasTexts[entry.id] ?? aliasesToText(entry.aliases))];
      if (!name || !content) {
        setError('选中的每条候选都必须填写名称和正文。');
        return;
      }
      if (summary.length > MAX_NOVEL_LORE_SUMMARY_LENGTH) {
        setError(`摘要不能超过 ${MAX_NOVEL_LORE_SUMMARY_LENGTH} 字。`);
        return;
      }
      const conflict = keys.find((key) => existingNames.has(key.toLowerCase()) || selectedNames.has(key.toLowerCase()));
      if (conflict) {
        setError(`「${name}」的名称或别名「${conflict}」与其他条目重复。`);
        return;
      }
      keys.forEach((key) => selectedNames.add(key.toLowerCase()));
    }

    onAccept(selected.map((entry) => ({
      ...entry,
      name: entry.name.trim(),
      aliases: textToAliases(draftAliasTexts[entry.id] ?? aliasesToText(entry.aliases)),
      content: entry.content.trim(),
      updatedAt: new Date().toISOString(),
    })));
    resetState();
    onClose();
  }

  return (
    <ModelPickerHost
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={() => {
        void requestClose();
      }}>
      <KeyboardAvoidingView
        accessibilityViewIsModal
        style={[styles.modalRoot, { paddingTop: insets.top }]}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Pressable
          style={styles.modalBackdrop}
          onPress={() => {
            void requestClose();
          }}
        />
        <View
          style={[
            styles.modalSheet,
            { backgroundColor: theme.background, borderColor: theme.border },
          ]}>
          <View style={styles.modalHeader}>
            <View style={styles.headerCopy}>
              <ThemedText type="subtitle">从世界背景提取地点</ThemedText>
              <TaskModelSelector task="world" disabled={isGenerating} />
            </View>
            <Pressable
              onPress={() => {
                void requestClose();
              }}
              accessibilityRole="button"
              hitSlop={8}>
              <ThemedText type="code" themeColor="accent">
                {isGenerating ? '停止并关闭' : '关闭'}
              </ThemedText>
            </Pressable>
          </View>

          <ScrollView
            contentContainerStyle={[styles.modalContent, { paddingBottom: Math.max(Spacing.six, insets.bottom) }]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            {drafts.length === 0 ? (
              <>
                <ThemedView
                  type="surface"
                  style={[styles.capacityPanel, { borderColor: theme.border }]}>
                  <View style={styles.field}>
                    <ThemedText type="smallBold">世界背景</ThemedText>
                    <TextInput value={background} onChangeText={(value) => { setBackground(value); setResultNotice(''); setError(''); }} editable={!isGenerating} multiline placeholder="只填写世界背景中关于地点的内容。" placeholderTextColor={theme.textMuted} accessibilityLabel="世界背景" style={[styles.input, styles.briefInput, { backgroundColor: theme.backgroundElement, borderColor: theme.border, color: theme.text }]} />
                    <ThemedText type="small" themeColor="textMuted">只提取背景中已有地点，保存前可逐条审阅。</ThemedText>
                  </View>
                </ThemedView>

                {error ? (
                  <ThemedText type="small" style={styles.errorText} accessibilityRole="alert">
                    {error}
                  </ThemedText>
                ) : null}
                {resultNotice ? <ThemedText type="small" themeColor="textSecondary" accessibilityLiveRegion="polite">{resultNotice}</ThemedText> : null}

                <Pressable
                  onPress={() => {
                    void handleGenerate();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="从世界背景提取地点"
                  disabled={isGenerating}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    { backgroundColor: theme.accent },
                    (pressed || isGenerating) && styles.pressed,
                  ]}>
                  <ThemedText type="smallBold" style={{ color: theme.onPrimary }}>
                    {isGenerating ? '正在提取地点…' : '提取地点'}
                  </ThemedText>
                </Pressable>
              </>
            ) : (
              <>
                <View style={styles.reviewHeader}>
                  <View style={styles.headerCopy}>
                    <ThemedText type="smallBold">审阅候选</ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      {reviewSummary}，已选 {selectedCount} 条。
                    </ThemedText>
                  </View>
                  <Pressable
                    onPress={() => {
                      setDrafts([]);
                      setDraftAliasTexts({});
                      setSelectedIds(new Set());
                      setError('');
                    }}
                    style={[styles.textButton, { borderColor: theme.border }]}>
                    <ThemedText type="code" themeColor="accent">重新生成</ThemedText>
                  </Pressable>
                </View>

                {drafts.map((entry) => {
                  const selected = selectedIds.has(entry.id);
                  return (
                    <ThemedView
                      key={entry.id}
                      type="surface"
                      style={[
                        styles.draftCard,
                        {
                          borderColor: selected ? theme.accent : theme.border,
                          opacity: selected ? 1 : 0.62,
                        },
                      ]}>
                      <View style={styles.draftTopRow}>
                        <Pressable
                          onPress={() => toggleSelected(entry.id)}
                          style={styles.selectionControl}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: selected }}
                          accessibilityLabel={`选择候选设定 ${entry.name}`}>
                          <View
                            style={[
                              styles.checkbox,
                              {
                                borderColor: selected ? theme.accent : theme.border,
                                backgroundColor: selected ? theme.accent : 'transparent',
                              },
                            ]}>
                            {selected ? (
                              <ThemedText type="code" style={{ color: theme.onPrimary }}>✓</ThemedText>
                            ) : null}
                          </View>
                          <ThemedText type="code" themeColor="accent">
                            {NOVEL_LORE_TYPE_LABELS[entry.type]}
                          </ThemedText>
                        </Pressable>
                        <Pressable onPress={() => removeDraft(entry.id)} hitSlop={8}>
                          <ThemedText type="code" style={styles.deleteText}>移除</ThemedText>
                        </Pressable>
                      </View>

                      <View style={styles.field}>
                        <ThemedText type="smallBold">名称</ThemedText>
                        <TextInput
                          accessibilityLabel="地点名称"
                          value={entry.name}
                          onChangeText={(name) => updateDraft(entry.id, { name })}
                          placeholder="设定名称"
                          placeholderTextColor={theme.textMuted}
                          style={[
                            styles.input,
                            {
                              backgroundColor: theme.backgroundElement,
                              borderColor: theme.border,
                              color: theme.text,
                            },
                          ]}
                        />
                      </View>

                      <View style={styles.field}>
                        <ThemedText type="smallBold">别名</ThemedText>
                        <TextInput
                          accessibilityLabel="地点别名"
                          value={draftAliasTexts[entry.id] ?? aliasesToText(entry.aliases)}
                          onChangeText={(value) =>
                            setDraftAliasTexts((current) => ({ ...current, [entry.id]: value }))
                          }
                          placeholder="逗号分隔，可填写多个别名"
                          placeholderTextColor={theme.textMuted}
                          style={[
                            styles.input,
                            {
                              backgroundColor: theme.backgroundElement,
                              borderColor: theme.border,
                              color: theme.text,
                            },
                          ]}
                        />
                      </View>

                      <View style={styles.field}>
                        <ThemedText type="smallBold">完整档案</ThemedText>
                        <TextInput
                          accessibilityLabel="地点完整档案"
                          value={entry.content}
                          onChangeText={(content) =>
                            updateDraft(entry.id, { content })
                          }
                          placeholder="背景中已明确的地点设定"
                          placeholderTextColor={theme.textMuted}
                          multiline
                          style={[
                            styles.input,
                            styles.contentInput,
                            {
                              backgroundColor: theme.backgroundElement,
                              borderColor: theme.border,
                              color: theme.text,
                            },
                          ]}
                        />
                      </View>

                      <View style={styles.field}>
                        <ThemedText type="smallBold">AI 摘要</ThemedText>
                        <TextInput
                          accessibilityLabel="地点 AI 摘要"
                          value={summaryText(entry)}
                          onChangeText={(text) => updateDraft(entry.id, {
                            aiSummary: { text, sourceHash: buildLoreSummarySourceHash({ ...entry, aliases: textToAliases(draftAliasTexts[entry.id] ?? aliasesToText(entry.aliases)) }) },
                          })}
                          placeholder="供正文检索的短事实（可选）"
                          placeholderTextColor={theme.textMuted}
                          multiline
                          style={[styles.input, styles.contentInput, { backgroundColor: theme.backgroundElement, borderColor: theme.border, color: theme.text }]}
                        />
                        <ThemedText type="code" themeColor="textMuted">
                          {summaryText(entry).length} / {MAX_NOVEL_LORE_SUMMARY_LENGTH}
                        </ThemedText>
                        {getLoreSummaryStatus({ ...entry, aliases: textToAliases(draftAliasTexts[entry.id] ?? aliasesToText(entry.aliases)) }) !== 'ready'
                          ? <ThemedText type="small" themeColor="textSecondary">摘要待更新；保存后后台补齐，期间先用前 200 字参与正文匹配。</ThemedText> : null}
                      </View>
                    </ThemedView>
                  );
                })}

                {error ? (
                  <ThemedText type="small" style={styles.errorText} accessibilityRole="alert">
                    {error}
                  </ThemedText>
                ) : null}

                <Pressable
                  onPress={handleAccept}
                  disabled={selectedCount === 0}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    { backgroundColor: theme.accent },
                    (pressed || selectedCount === 0) && styles.pressed,
                  ]}>
                  <ThemedText type="smallBold" style={{ color: theme.onPrimary }}>
                    加入选中的 {selectedCount} 条
                  </ThemedText>
                </Pressable>
              </>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </ModelPickerHost>
  );
}

const styles = StyleSheet.create({
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  modalBackdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(18, 12, 9, 0.45)',
  },
  modalSheet: {
    maxHeight: '94%',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    paddingTop: Spacing.three,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
  },
  headerCopy: { flex: 1, gap: 4 },
  modalContent: {
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.six,
    gap: Spacing.three,
  },
  capacityPanel: {
    borderWidth: 1,
    borderRadius: 18,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  countRow: {
    flexDirection: 'row',
    gap: Spacing.three,
  },
  countField: { flex: 1, gap: Spacing.two },
  countInput: {
    borderWidth: 1,
    borderRadius: 16,
    minHeight: 52,
    paddingHorizontal: Spacing.three,
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
  },
  field: { gap: Spacing.two },
  input: {
    borderWidth: 1,
    borderRadius: 16,
    minHeight: 44,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
  briefInput: {
    minHeight: 86,
    paddingVertical: Spacing.two,
    textAlignVertical: 'top',
  },
  contentInput: {
    minHeight: 112,
    paddingVertical: Spacing.two,
    textAlignVertical: 'top',
  },
  primaryButton: {
    borderRadius: 16,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
  },
  reviewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  textButton: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  draftCard: {
    borderWidth: 1,
    borderRadius: 18,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  draftTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  typeRail: { gap: Spacing.one, paddingRight: Spacing.two },
  typeChip: { minHeight: 44, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  selectionControl: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  checkbox: {
    width: 24,
    height: 24,
    borderWidth: 1,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorText: { color: '#b54a3c' },
  deleteText: { color: '#b54a3c', fontWeight: '700' },
  pressed: { opacity: 0.68 },
});
