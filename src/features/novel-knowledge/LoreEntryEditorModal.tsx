import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView,  Platform, Pressable, StyleSheet, Switch, Text, View, useWindowDimensions } from 'react-native';
import Markdown from 'react-native-markdown-display';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TaskModelSelector } from '@/components/TaskModelSelector';
import { ModelPickerHost } from '@/components/ModelPickerHost';
import { KeyboardAwareScrollView as ScrollView, KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import { MAX_NOVEL_LORE_SUMMARY_LENGTH, getSystemLoreCollectionId, type NovelLoreCollection } from '@/constants/novel-lore';
import { Fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { resolveApiSettings, useTavernStore } from '@/store/tavern-store';
import type { Novel, NovelLoreEntry } from '@/types/tavern';
import { buildLoreSummarySourceHash, getLoreActivationMode, getLorePromptContent, getLoreSummaryStatus, getStoryLoreSource } from '@/utils/novel-lore';
import { generateLoreDossier, generateLoreSummary } from './lore-generation';
import { confirmAppAction } from '@/utils/app-alert';

function resolveEditorClassification(entry: NovelLoreEntry, collections: NovelLoreCollection[]) {
  const existing = entry.collectionId ? collections.find((item) => item.id === entry.collectionId) : undefined;
  const fallbackId = [getSystemLoreCollectionId(entry.type), 'atlas-custom']
    .find((id) => collections.some((item) => item.id === id));
  const collection = existing ?? collections.find((item) => item.id === fallbackId) ?? collections[0];
  return collection
    ? { type: collection.defaultType === 'custom' ? entry.type : collection.defaultType, collectionId: collection.id }
    : { type: entry.type, collectionId: undefined };
}

/** Mounted per entry so drafts and pending requests never leak into another record. */
export function LoreEntryEditorModal({ novel, entry, collections, isNew = false, startEditing = false, useDraftWorld = false, onSave, onClose }: {
  novel: Novel; entry: NovelLoreEntry; collections: NovelLoreCollection[]; isNew?: boolean; startEditing?: boolean; useDraftWorld?: boolean;
  onSave: (entry: NovelLoreEntry) => void; onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const wide = useWindowDimensions().width >= 900;
  const motionEnabled = useTavernStore((state) => state.appearanceSettings.motionEnabled);
  const [draft, setDraft] = useState<NovelLoreEntry>(() => ({ ...entry, ...resolveEditorClassification(entry, collections) }));
  const [priorityText, setPriorityText] = useState(String(entry.priority ?? 0));
  const [aliases, setAliases] = useState(entry.aliases.join('，'));
  const [tab, setTab] = useState<'dossier' | 'summary'>('dossier');
  const [narrowPanel, setNarrowPanel] = useState<'dossier' | 'properties' | 'assistant'>('dossier');
  const [reading, setReading] = useState(!isNew && !startEditing && Boolean(entry.content));
  const [picker, setPicker] = useState<'collection' | null>(null);
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState<'dossier' | 'summary' | null>(null);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const closing = useRef(false);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);

  const current = { ...draft, aliases: [...new Set(aliases.split(/[,，、|]/).map((value) => value.trim()).filter(Boolean))] };
  const snapshot = JSON.stringify(current);
  const [baseline] = useState(snapshot);
  const dirty = baseline !== snapshot || priorityText !== String(entry.priority ?? 0) || Boolean(brief.trim());
  const status = getLoreSummaryStatus(current);
  const summary = current.aiSummary?.text ?? getLorePromptContent(current);
  const collection = collections.find((item) => item.id === current.collectionId);
  const referenceOnly = getLoreActivationMode(current) === 'reference';
  const statusText = current.summaryError ? `摘要后台生成失败：${current.summaryError}` : referenceOnly ? '仅供查阅' : current.enabled === false ? '正文匹配已关闭' : {
    ready: getLoreActivationMode(current) === 'constant' ? '已就绪 · 常驻正文上下文' : '已就绪 · 正文命中时使用',
    missing: '尚无摘要 · 完整档案可以先保存',
    stale: '档案已修改 · 暂用前 200 字匹配正文',
    'too-long': `摘要超出 ${MAX_NOVEL_LORE_SUMMARY_LENGTH} 字 · 暂用前 200 字匹配正文`,
  }[status];

  async function close() {
    if (closing.current) return;
    const needsConfirmation = dirty || Boolean(busy);
    if (needsConfirmation) {
      const message = busy
        ? '关闭将停止正在进行的生成任务。未保存的修改也会丢失。'
        : '关闭后当前档案修改将丢失。';
      closing.current = true;
      try {
        if (!(await confirmAppAction('放弃当前操作？', message, { confirmLabel: '放弃并关闭', cancelLabel: '继续编辑' }))) return;
      } finally { closing.current = false; }
    }
    request.current?.abort(); request.current = null;
    setBusy(null);
    onClose();
  }
  function saveEntry(next: NovelLoreEntry) {
    const priority = Number(priorityText.trim() || 0);
    if (!Number.isFinite(priority)) throw new Error('优先级需填写有效数字。');
    const changedDossier = buildLoreSummarySourceHash(next) !== buildLoreSummarySourceHash(entry);
    const saved = { ...next, ...(priority || entry.priority !== undefined ? { priority } : {}), name: next.name.trim(), content: next.content.trim(),
      ...(changedDossier && getStoryLoreSource(entry) ? { provenance: 'author' as const } : {}),
      stale: false, updatedAt: new Date().toISOString() };
    onSave(saved);
  }
  function save() {
    setError('');
    if (!current.name.trim()) { setError('请填写设定名称。'); return; }
    try {
      saveEntry(current);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败。'); }
  }

  async function generate(kind: 'dossier' | 'summary', saveAfter = false) {
    if (request.current) return;
    if (kind === 'summary' && (referenceOnly || !current.name.trim() || !current.content.trim())) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(kind);
    setError('');
    try {
      const state = useTavernStore.getState();
      const source = state.novels.find((item) => item.id === novel.id);
      if (!source) throw new Error('这部作品已不存在，请重新打开。');
      const apiSettings = resolveApiSettings(state.providers, state.generationSettings, { task: 'world', purpose: 'utility' });
      if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) throw new Error('请先为世界观模型配置 API Key。');
      const result = kind === 'dossier'
        ? await generateLoreDossier({ novel: useDraftWorld ? novel : source, current, brief, apiSettings, maxTokens: state.generationSettings.novelCreateMaxTokens, signal: controller.signal })
        : await generateLoreSummary({ entry: current, apiSettings, signal: controller.signal });
      if (request.current !== controller || controller.signal.aborted) return;
      if (result.usage.completionTokens > 0) state.recordNovelContinuationUsage(novel.id, `create-lore-${kind}`, result.usage.completionTokens);
      if ('entry' in result) {
        setDraft(result.entry);
        setAliases(result.entry.aliases.join('，'));
        setReading(true);
        setTab('dossier');
        setNarrowPanel('dossier');
      } else {
        const next = { ...current, aiSummary: result.aiSummary };
        setDraft(next);
        setTab('summary');
        setNarrowPanel('dossier');
        if (saveAfter) saveEntry(next);
      }
    } catch (cause) {
      if (request.current === controller && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : '生成失败，请重试。');
    } finally {
      if (request.current === controller) { request.current = null; setBusy(null); }
    }
  }

  return <ModelPickerHost visible animationType={motionEnabled ? 'fade' : 'none'} onRequestClose={() => void close()}>
    <KeyboardAvoidingView style={[styles.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <View accessibilityViewIsModal style={[styles.sheet, { backgroundColor: theme.background, borderColor: theme.border }]}>
        <View style={[styles.header, !wide && styles.headerNarrow, { borderBottomColor: theme.border }]}>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{isNew ? '新建设定' : entry.name || '编辑设定'}</Text>
          <Button label="关闭" onPress={() => void close()} />
        </View>
        <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.body, wide && styles.bodyWide]}>
          <View style={[styles.main, !wide && styles.mainNarrow]}>
            <Field label="名称" value={current.name} onChangeText={(name) => setDraft({ ...current, name })} editable={!busy} placeholder="给这份设定一个名字" prominent />
            {!wide && <View style={[styles.narrowTabs, { borderBottomColor: theme.border }]}>
              {(['dossier', 'properties', 'assistant'] as const).map((id) => <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: narrowPanel === id }} onPress={() => setNarrowPanel(id)} style={[styles.narrowTab, { borderBottomColor: narrowPanel === id ? theme.accent : 'transparent' }]}>
                <Text style={[styles.tabText, { color: narrowPanel === id ? theme.accent : theme.textSecondary }]}>{id === 'dossier' ? '正文' : id === 'properties' ? '属性与触发词' : 'AI 助手'}</Text>
              </Pressable>)}
            </View>}
            {(wide || narrowPanel === 'dossier') && <View style={[styles.tabs, { borderBottomColor: theme.border }] }>
              {(['dossier', 'summary'] as const).map((id) => <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id }} onPress={() => setTab(id)}
                style={[styles.tab, { borderBottomColor: tab === id ? theme.accent : 'transparent' }]}>
                <Text style={[styles.tabText, { color: tab === id ? theme.accent : theme.textSecondary }]}>{id === 'dossier' ? '完整档案' : 'AI 摘要'}</Text>
              </Pressable>)}
            </View>}
            {(wide || narrowPanel === 'dossier') && (tab === 'dossier' ? <View style={styles.document}>
              <View style={styles.documentTools}>
                <Text style={[styles.meta, { color: theme.textMuted }]}>{current.content.length} 字</Text>
                <Button label={reading ? '编辑内容' : '阅读预览'} onPress={() => setReading(!reading)} />
              </View>
              {reading ? <View style={styles.reading}>
                {current.content ? <Markdown onLinkPress={() => false} style={{ body: { color: theme.text, fontSize: 16, lineHeight: 29 }, heading1: { fontFamily: Fonts.serif, fontSize: 25, marginVertical: 16 }, heading2: { fontFamily: Fonts.serif, fontSize: 21, marginTop: 22, marginBottom: 10 }, heading3: { fontSize: 18, marginTop: 18, marginBottom: 8 } }}>{current.content}</Markdown>
                  : <Text style={[styles.meta, { color: theme.textMuted }]}>可手动填写，也可使用 AI 助手生成。</Text>}
              </View> : <TextInput accessibilityLabel="完整档案" value={current.content} onChangeText={(content) => setDraft({ ...current, content })} editable={!busy} multiline
                placeholder="写清它是什么、如何运转，与其他设定有什么关系。可以分段写下历史、规则、细节与例外。" placeholderTextColor={theme.textMuted}
                style={[styles.documentInput, !wide && styles.documentInputNarrow, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border }]} />}
            </View> : <View style={styles.document}>
              <View style={styles.documentTools}>
                <Text style={[styles.meta, { color: status === 'too-long' ? theme.error : theme.textMuted }]}>{summary.length} / {MAX_NOVEL_LORE_SUMMARY_LENGTH}</Text>
                {!referenceOnly && <Button label="从档案更新摘要" disabled={!!busy || !current.name.trim() || !current.content.trim()} onPress={() => void generate('summary')} />}
                {current.aiSummary?.text.trim() && status === 'stale' && <Button label="已核对，保留当前摘要" disabled={!!busy} onPress={() => setDraft({ ...current, aiSummary: { text: current.aiSummary!.text, sourceHash: buildLoreSummarySourceHash(current) } })} />}
              </View>
              <TextInput accessibilityLabel="AI 摘要" value={summary} editable={!busy} multiline
                onChangeText={(text) => setDraft({ ...current, aiSummary: { text, sourceHash: buildLoreSummarySourceHash(current) } })}
                placeholder="只保留正文容易写错的身份、关系、规则、代价与例外。" placeholderTextColor={theme.textMuted}
                style={[styles.documentInput, styles.summaryInput, !wide && styles.summaryInputNarrow, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border }]} />
              <Text style={[styles.help, { color: theme.textSecondary }]}>摘要只来自完整档案。正文按需读取摘要，完整档案保留供你阅读和深化。</Text>
            </View>)}
          </View>
          {(wide || narrowPanel !== 'dossier') && <View style={[styles.sidebar, wide ? { borderLeftColor: theme.border, borderLeftWidth: StyleSheet.hairlineWidth } : { width: '100%', borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth }]}>
            {(wide || narrowPanel === 'properties') && <View style={styles.metadata}>
              <Choice label="归入分类" value={collection?.name ?? '暂无分类'} expanded={picker === 'collection'} disabled={!!busy || !collections.length} onPress={() => setPicker(picker === 'collection' ? null : 'collection')} />
              {picker === 'collection' ? <View style={styles.choices}>{collections.map((item) => <Button key={item.id} label={item.name} disabled={!!busy} onPress={() => {
                setDraft({ ...current, type: item.defaultType === 'custom' && current.type === 'item' ? 'custom' : item.defaultType === 'custom' ? current.type : item.defaultType, collectionId: item.id }); setPicker(null);
              }} />)}</View> : null}
              <Field label={referenceOnly ? '别名' : '别名与触发词'} value={aliases} onChangeText={setAliases} placeholder="多个名称用逗号分隔" editable={!busy} />
              <Choice label="正文参与方式" value={{ keyword: '命中关键词', constant: '常驻注入', reference: '仅供查阅' }[getLoreActivationMode(current)]}
                expanded={false} disabled={!!busy} onPress={() => {
                  const modes = ['keyword', 'constant', 'reference'] as const;
                  const next = modes[(modes.indexOf(getLoreActivationMode(current)) + 1) % modes.length];
                  setDraft({ ...current, activationMode: next });
                }} />
              <Field label="优先级" value={priorityText} onChangeText={setPriorityText} placeholder="0" editable={!busy} />
              <View style={styles.choice}>
                <Text style={[styles.label, { color: theme.text }]}>锁定档案，保留手工设定</Text>
                <Switch accessibilityLabel="锁定档案" value={!!current.locked} disabled={!!busy} onValueChange={(locked) => setDraft({ ...current, locked })} />
              </View>
              {entry.stale && <Text style={[styles.help, { color: theme.accent }]}>章节修改后，这条设定已暂停使用。核实内容并保存即可恢复。</Text>}
              {!referenceOnly ? <View style={styles.choice}>
                <Text style={[styles.label, { color: theme.text }]}>用于正文匹配</Text>
                <Switch accessibilityLabel="用于正文匹配" value={current.enabled} disabled={!!busy} onValueChange={(enabled) => setDraft({ ...current, enabled })}
                  trackColor={{ false: theme.backgroundSelected, true: theme.accentMuted }} thumbColor={current.enabled ? theme.accent : theme.textMuted} />
              </View> : null}
              <Text accessibilityLiveRegion="polite" style={[styles.help, { color: status === 'ready' ? theme.textSecondary : theme.accent }]}>{statusText}</Text>
            </View>}
            {(wide || narrowPanel === 'assistant') && <View style={[styles.assistant, { borderTopColor: theme.border }] }>
              <Text style={[styles.asideTitle, { color: theme.text }]}>构建与深化</Text>
              <TaskModelSelector task="world" disabled={!!busy} />
              <Field label="补充说明（可选）" value={brief} onChangeText={setBrief} editable={!busy} multiline placeholder="可补充希望调整的细节；留空时依据名称、现有档案和作品资料生成。" />
              <Button label={busy === 'dossier' ? '正在深化档案…' : current.content.trim() ? '深化档案与摘要' : '生成档案与摘要'} primary disabled={!!busy || (!current.name.trim() && !brief.trim())} onPress={() => void generate('dossier')} />
              {busy ? <View style={styles.progress}><ActivityIndicator color={theme.accent} /><Text style={[styles.help, { color: theme.textSecondary }]}>{busy === 'summary' ? '正在提炼摘要…' : '生成后可继续编辑，保存后生效。'}</Text></View> : null}
            </View>}
          </View>}
        </ScrollView>
        <View style={[styles.footer, !wide && styles.footerNarrow, { borderTopColor: theme.border, paddingBottom: Math.max(14, insets.bottom) }]}>
          <View style={styles.footerMessage}>{error ? <Text accessibilityRole="alert" style={[styles.help, { color: theme.error }]}>{error}</Text>
            : <Text style={[styles.help, { color: theme.textSecondary }]}>{referenceOnly
              ? '档案可保存，仅供查阅'
              : current.enabled === false
                ? '正文匹配已关闭；可随时重新开启'
                : status === 'ready' ? '保存完整档案与对应摘要' : '保存后后台补齐摘要；期间先用前 200 字参与正文匹配'}</Text>}</View>
          <View style={styles.footerActions}>
            {status !== 'ready' && !referenceOnly && current.enabled !== false && current.name.trim() && current.content.trim() ? <Button label="生成摘要并保存" disabled={!!busy} onPress={() => void generate('summary', true)} /> : null}
            <Button label="保存设定" primary disabled={!!busy} onPress={save} />
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  </ModelPickerHost>;
}

function Button({ label, onPress, primary, disabled }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean }) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, primary && [styles.primary, { backgroundColor: theme.accent }], (pressed || disabled) && styles.dimmed]}>
    <Text style={[styles.buttonText, { color: primary ? theme.onPrimary : theme.accent }]}>{label}</Text>
  </Pressable>;
}
function Choice({ label, value, expanded, disabled, onPress }: { label: string; value: string; expanded: boolean; disabled: boolean; onPress: () => void }) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={`${label}：${value}`} accessibilityState={{ expanded, disabled }} disabled={disabled} onPress={onPress} style={styles.choice}>
    <Text style={[styles.label, { color: theme.textSecondary }]}>{label}</Text><Text style={[styles.choiceValue, { color: theme.text }]}>{value} {expanded ? '−' : '⌄'}</Text>
  </Pressable>;
}
function Field({ label, value, onChangeText, placeholder, editable, multiline, prominent }: {
  label: string; value: string; onChangeText: (text: string) => void; placeholder: string; editable: boolean; multiline?: boolean; prominent?: boolean;
}) {
  const theme = useTheme();
  return <View style={styles.field}>
    <Text style={[styles.label, { color: theme.textSecondary }]}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} editable={editable} placeholder={placeholder} placeholderTextColor={theme.textMuted} multiline={multiline}
      style={[styles.input, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border }, multiline && styles.brief, prominent && styles.name]} />
  </View>;
}
const styles = StyleSheet.create({
  root: { flex: 1, width: '100%', height: '100%' },
  sheet: { flex: 1, width: '100%', maxHeight: '100%', alignSelf: 'stretch', borderWidth: 0, borderRadius: 0, overflow: 'hidden' },
  header: { paddingHorizontal: 24, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  headerNarrow: { paddingHorizontal: 16, gap: 8 },
  title: { fontFamily: Fonts.serif, fontSize: 25, lineHeight: 34, flexShrink: 1 },
  scroll: { flexShrink: 1 },
  body: { flexGrow: 1 },
  bodyWide: { flexDirection: 'row', alignItems: 'stretch' },
  main: { flex: 1, minWidth: 0, padding: 28, gap: 20 },
  mainNarrow: { flex: 0, padding: 20 },
  sidebar: { width: 310, maxWidth: '100%', padding: 24, gap: 24, flexShrink: 0 },
  metadata: { gap: 18 },
  assistant: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 24, gap: 18 },
  asideTitle: { fontFamily: Fonts.serif, fontSize: 20, lineHeight: 28 },
  field: { gap: 8 },
  label: { fontSize: 14, lineHeight: 22 },
  input: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, minHeight: 48, fontSize: 16, lineHeight: 25 },
  name: { fontSize: 26, fontFamily: Fonts.serif, lineHeight: 36, minHeight: 60, borderWidth: 0, paddingHorizontal: 0, backgroundColor: 'transparent' },
  brief: { minHeight: 144, paddingVertical: 12, textAlignVertical: 'top' },
  tabs: { flexDirection: 'row', gap: 24, borderBottomWidth: 1 },
  narrowTabs: { flexDirection: 'row', borderBottomWidth: 1, marginBottom: 4 },
  narrowTab: { flex: 1, minHeight: 44, paddingHorizontal: 4, paddingVertical: 10, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 2 },
  tab: { minHeight: 48, paddingVertical: 12, borderBottomWidth: 2, justifyContent: 'center' },
  tabText: { fontSize: 16, fontWeight: '600' },
  document: { gap: 12 },
  documentTools: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  documentInput: { borderWidth: 1, borderRadius: 6, padding: 18, fontSize: 16, lineHeight: 29, minHeight: 380, textAlignVertical: 'top' },
  documentInputNarrow: { minHeight: 260, padding: 14 },
  summaryInput: { minHeight: 280 },
  summaryInputNarrow: { minHeight: 220 },
  reading: { minHeight: 320, paddingHorizontal: 4, paddingBottom: 24 },
  choice: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  choiceValue: { fontSize: 15, lineHeight: 23, flexShrink: 1 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  button: { minHeight: 44, paddingHorizontal: 8, paddingVertical: 10, alignItems: 'center', justifyContent: 'center' },
  primary: { paddingHorizontal: 20, borderRadius: 6, minHeight: 48 },
  buttonText: { fontSize: 15, lineHeight: 22, fontWeight: '600' },
  meta: { fontSize: 13, lineHeight: 20 },
  help: { fontSize: 13, lineHeight: 21 },
  progress: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 24, paddingTop: 14, flexDirection: 'row', alignItems: 'center', gap: 16 },
  footerNarrow: { paddingHorizontal: 16, flexDirection: 'column', alignItems: 'stretch', gap: 8 },
  footerMessage: { flex: 1 },
  footerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dimmed: { opacity: 0.5 },
});
