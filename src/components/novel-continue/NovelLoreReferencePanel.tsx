import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardAwareScrollView as ScrollView, KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import { KeyboardSafeModal } from '@/components/ui/KeyboardSafeModal';
import { useTheme } from '@/hooks/use-theme';
import { resolveApiSettings, useTavernStore } from '@/store/tavern-store';
import { generateLoreSummary } from '@/features/novel-knowledge/lore-generation';
import { LEGACY_NOVEL_LORE_SUMMARY_LENGTH } from '@/constants/novel-lore';
import { ensureNovelDossiers } from '@/utils/novel-dossiers';
import { buildLoreSummarySourceHash, createEmptyLoreEntry, ensureNovelLoreEntries, getLoreActivationMode, getLoreTriggerKeys, getLoreSummaryStatus, getLorePromptContent, getNovelLoreCollections, resolveLoreCollectionId } from '@/utils/novel-lore';

type Props = { novelId: string; chapterId?: string; selectedText?: string; layout?: 'sidebar' | 'sheet' | 'inline' };

export function NovelLoreReferencePanel({ novelId, chapterId, selectedText = '', layout = 'inline' }: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const novel = useTavernStore(state => state.novels.find(item => item.id === novelId));
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(20);
  const [expandedId, setExpandedId] = useState<string>();
  const [capture, setCapture] = useState(false);
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [collectionId, setCollectionId] = useState<string>();
  const [feedback, setFeedback] = useState('');

  const [summaryId, setSummaryId] = useState('');
  const [generating, setGenerating] = useState(false);
  const lastSelection = novel?.novelGenerationJobs?.filter(job => job.kind === 'write' && chapterId && job.chapterId === chapterId && job.loreSelection)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.loreSelection;
  const collections = useMemo(() => getNovelLoreCollections(novel?.loreCollections, novel?.hiddenLoreCollectionIds),
    [novel?.loreCollections, novel?.hiddenLoreCollectionIds]);
  const references = useMemo(() => {
    if (!open || !novel) return [];
    const lore = ensureNovelLoreEntries(novel).map(entry => ({
      key: 'lore:' + entry.id, kind: entry.stale || getLoreSummaryStatus(entry) === 'stale' ? '设定 · 待核实' : '设定', name: entry.name, aliases: entry.aliases,
      content: entry.content, preview: getLorePromptContent(entry) || entry.content,
    }));
    const people = ensureNovelDossiers(novel).map(person => ({
      key: 'person:' + person.id, kind: '人物', name: person.name, aliases: person.aliases,
      content: [person.content, person.experience].filter(Boolean).join('\n\n'), preview: person.content || person.experience,
    }));
    return [...lore, ...people];
  }, [novel, open]);
  const results = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term ? references.filter(entry => [entry.name, ...entry.aliases, entry.content, entry.preview]
      .some(value => value.toLocaleLowerCase().includes(term))) : references;
  }, [query, references]);
  if (!novel) return null;

  function startCapture() {
    setName('');
    setContent(selectedText.trim());
    setCollectionId(resolveLoreCollectionId({ type: 'lore' }, collections));
    setFeedback('');
    setCapture(true);
  }

  function save() {
    const latest = useTavernStore.getState().novels.find(item => item.id === novelId);
    if (!latest) { setFeedback('作品已不存在。'); return; }
    const collection = getNovelLoreCollections(latest.loreCollections, latest.hiddenLoreCollectionIds).find(item => item.id === collectionId);
    if (!collection) { setFeedback('请选择一个可用分类。'); return; }
    if (!name.trim() || !content.trim()) { setFeedback('请填写名称和内容。'); return; }
    const current = ensureNovelLoreEntries(latest);
    if (current.some(entry => getLoreTriggerKeys(entry).some(key => key.toLowerCase() === name.trim().toLowerCase()))) {
      setFeedback('名称与已有设定的名称或别名重复。');
      return;
    }
    const entry = { ...createEmptyLoreEntry(collection.defaultType, collection.id), name: name.trim(), content: content.trim() };
    useTavernStore.getState().updateNovelLoreEntries(novelId, [...current, entry]);
    setCapture(false);
    setQuery(entry.name);
    setExpandedId('lore:' + entry.id);
    const needsSummary = getLoreActivationMode(entry) !== 'reference' && entry.content.length > LEGACY_NOVEL_LORE_SUMMARY_LENGTH;
    setSummaryId(needsSummary ? entry.id : '');
    setFeedback('已记入「' + collection.name + '」。' + (needsSummary ? '摘要将在后台补齐；生成期间先用前 200 字参与正文匹配。' : ''));
  }

  async function summarize() {
    if (generating) return;
    const state = useTavernStore.getState();
    const entry = state.novels.find(item => item.id === novelId)?.loreEntries.find(item => item.id === summaryId);
    if (!entry) { setFeedback('该设定已删除。'); setSummaryId(''); return; }
    const controller = new AbortController();
    setGenerating(true);
    try {
      const apiSettings = resolveApiSettings(state.providers, state.generationSettings, { task: 'world', purpose: 'utility' });
      if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) throw new Error('请先为世界观模型配置 API Key。');
      const { aiSummary, usage } = await generateLoreSummary({ entry, apiSettings, signal: controller.signal });
      if (controller.signal.aborted) return;
      const latest = useTavernStore.getState().novels.find(item => item.id === novelId);
      if (!latest) throw new Error('作品已删除。');
      if (usage.completionTokens) state.recordNovelContinuationUsage(novelId, 'create-lore-summary', usage.completionTokens);
      const current = latest.loreEntries.find(item => item.id === entry.id);
      if (!current || buildLoreSummarySourceHash(current) !== aiSummary.sourceHash || current.aiSummary !== entry.aiSummary) {
        throw new Error('设定已发生变化，请重新生成。');
      }
      state.updateNovelLoreEntries(novelId, latest.loreEntries.map(item => item.id === entry.id
        ? { ...item, aiSummary, updatedAt: new Date().toISOString() } : item));
      setSummaryId('');
      setFeedback('摘要已保存，正文匹配将优先使用摘要。');
    } catch (error) {
      if (!controller.signal.aborted) setFeedback(error instanceof Error ? error.message : '生成摘要失败。');
    } finally {
      if (!controller.signal.aborted) setGenerating(false);
    }
  }

  function button(label: string, action: () => void, disabled = false) {
    return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }}
      style={styles.action} onPress={action}><Text style={{ color: disabled ? theme.textMuted : theme.accent }}>{label}</Text></Pressable>;
  }

  const field = [styles.field, { color: theme.text, borderColor: theme.border, backgroundColor: theme.surface }];
  const body = open && <View style={[styles.panel, { borderColor: theme.border, backgroundColor: theme.surface }, layout === 'sheet' && styles.sheet]}>
    <View style={styles.heading}>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{capture ? '记入设定' : '设定速查'}</Text>
      {button('收起', () => setOpen(false))}
    </View>
    {capture ? <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroller} contentContainerStyle={styles.stack}>
      <TextInput accessibilityLabel="设定名称" placeholder="名称" placeholderTextColor={theme.textMuted} value={name} onChangeText={setName} style={field} />
      <TextInput accessibilityLabel="设定内容" placeholder="设定内容" placeholderTextColor={theme.textMuted} multiline value={content}
        onChangeText={setContent} style={[field, styles.multiline]} />
      <Text style={{ color: theme.textSecondary }}>归入分类</Text>
      <View style={styles.choices}>{collections.map(item => <Pressable key={item.id} accessibilityRole="radio"
        accessibilityState={{ selected: item.id === collectionId }} onPress={() => setCollectionId(item.id)}
        style={[styles.choice, { borderColor: collectionId === item.id ? theme.accent : theme.border }]}>
        <Text style={{ color: collectionId === item.id ? theme.accent : theme.text }}>{item.name}</Text>
      </Pressable>)}</View>
      {feedback ? <Text accessibilityLiveRegion="polite" style={{ color: theme.textSecondary }}>{feedback}</Text> : null}
      <View style={styles.choices}>{button('取消', () => { setCapture(false); setFeedback(''); })}{button('保存设定', save)}</View>
    </ScrollView> : <>
      <TextInput accessibilityLabel="搜索人物与设定" value={query} onChangeText={value => { setQuery(value); setLimit(20); setFeedback(''); }}
        placeholder="搜索名称、别名或内容" placeholderTextColor={theme.textMuted} style={field} />
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={[styles.scroller, layout !== 'sheet' && styles.results]}>
        <Text accessibilityRole="header" style={[styles.name, { color: theme.text }]}>本章命中设定</Text>
        {lastSelection?.length ? lastSelection.map(row =>
          <Text key={row.id} style={{ color: row.included ? theme.text : theme.textMuted }}>{row.name} · {row.included ? '' : '跳过 · '}{row.reason}</Text>)
          : <Text style={{ color: theme.textMuted }}>{lastSelection ? '上次生成没有命中设定' : '生成正文后显示本轮使用的设定'}</Text>}
        {results.slice(0, limit).map(entry => <View key={entry.key} style={[styles.row, { borderBottomColor: theme.border }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={`阅读${entry.kind} ${entry.name}`}
            accessibilityState={{ expanded: expandedId === entry.key }} onPress={() => setExpandedId(expandedId === entry.key ? undefined : entry.key)}>
            <Text style={[styles.name, { color: theme.text }]}>{entry.name}</Text>
            <Text style={{ color: theme.textMuted }} numberOfLines={1}>{entry.kind}{entry.aliases.length ? ' · ' + entry.aliases.join('、') : ''}</Text>
          </Pressable>
          <Text selectable style={[styles.detail, { color: theme.textSecondary }]} numberOfLines={expandedId === entry.key ? undefined : 1}>
            {(expandedId === entry.key ? entry.content : entry.preview) || '尚未填写内容'}
          </Text>
        </View>)}
        {!results.length && <Text style={[styles.detail, { color: theme.textMuted }]}>{query ? '没有找到匹配的资料' : '暂无人物或设定'}</Text>}
        {results.length > limit && button('查看更多', () => setLimit(value => value + 20))}
      </ScrollView>
      {feedback ? <Text accessibilityLiveRegion="polite" style={{ color: theme.textSecondary }}>{feedback}</Text> : null}
      {!!summaryId && button(generating ? '正在生成摘要…' : '生成摘要', summarize, generating)}
      {collections.length ? button(selectedText.trim() ? '将所选文字记入设定' : '＋ 记入设定', startCapture)
        : <Text style={{ color: theme.textSecondary }}>在知识库创建或恢复分类后即可记入设定。</Text>}
    </>}
  </View>;

  return <View style={layout === 'sidebar' && open ? styles.sidebar : undefined}>
    {(!open || layout === 'sheet') && button('设定速查', () => setOpen(true))}
    {layout === 'sheet' ? open && <KeyboardSafeModal visible onRequestClose={() => setOpen(false)}>
      <View style={[styles.overlay, { backgroundColor: theme.scrim, paddingBottom: insets.bottom }]}>
        <Pressable accessible={false} onPress={() => setOpen(false)} style={StyleSheet.absoluteFill} />
        {body}
      </View>
    </KeyboardSafeModal> : body}
  </View>;
}

const styles = StyleSheet.create({
  panel: { minWidth: 0, borderWidth: 1, borderRadius: 10, padding: 14, gap: 10 },
  sidebar: { width: 286, flexShrink: 0 },
  sheet: { maxHeight: '82%', minHeight: '42%', borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  overlay: { flex: 1, justifyContent: 'flex-end' },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  title: { fontSize: 17, fontWeight: '700' },
  field: { minHeight: 44, borderWidth: 1, borderRadius: 6, paddingHorizontal: 10 },
  multiline: { minHeight: 96, textAlignVertical: 'top', paddingVertical: 10 },
  scroller: { flexGrow: 0, flexShrink: 1 }, results: { maxHeight: 280 }, stack: { gap: 10 },
  row: { gap: 4, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  name: { fontSize: 15, lineHeight: 23, fontWeight: '600' }, detail: { fontSize: 14, lineHeight: 21 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice: { minHeight: 44, paddingHorizontal: 10, justifyContent: 'center', borderWidth: 1, borderRadius: 6 },
  action: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 8 },
});
