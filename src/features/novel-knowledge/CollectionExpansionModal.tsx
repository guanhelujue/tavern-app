import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { confirmAppAction } from '@/utils/app-alert';
import * as Clipboard from 'expo-clipboard';

import {
  KeyboardAwareScrollView as ScrollView,
  KeyboardAwareTextInput as TextInput,
} from "@/components/ui/KeyboardAwareScrollView";
import { TaskModelSelector } from "@/components/TaskModelSelector";
import { ModelPickerHost } from "@/components/ModelPickerHost";
import { NOVEL_LORE_TYPE_LABELS } from "@/constants/novel-lore";
import { useTheme } from "@/hooks/use-theme";
import type { NovelLoreEntry } from "@/types/tavern";
import { resolveApiSettings, useTavernStore } from "@/store/tavern-store";
import { buildLoreSummarySourceHash, getLoreSummaryStatus, getNovelLoreCollections } from "@/utils/novel-lore";
import {
  CollectionExpansionPartialError,
  fleshOutCollectionExpansion,
  planCollectionExpansion,
  type ExpansionPlan,
} from "./collection-expansion";
import { prepareCollectionExpansionPatch } from "./collection-expansion-save";

type Phase = "brief" | "seeds" | "dossiers";

/**
 * The expansion draft is intentionally local to this modal. Nothing is written to the
 * novel until the final button is pressed, which makes retries and dismissals safe.
 */
export function CollectionExpansionModal({
  novelId,
  collectionId,
  existingTargets = [],
  visible,
  onBackground,
  onTaskStatus,
  onClose,
  onApplied,
}: {
  novelId: string;
  collectionId: string;
  existingTargets?: NovelLoreEntry[];
  visible: boolean;
  onBackground: () => void;
  onTaskStatus: (status: 'running' | 'ready' | 'failed', progress: string) => void;
  onClose: () => void;
  onApplied: (entries: NovelLoreEntry[]) => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const originalBrief = Array.from(
    new Set(
      existingTargets
        .map(entry => entry.expansionOrigin?.brief)
        .filter((value): value is string => Boolean(value?.trim())),
    ),
  ).join("\n");
  const [brief, setBrief] = useState(originalBrief);
  const [revision, setRevision] = useState("");
  const [phase, setPhase] = useState<Phase>("brief");
  const [plan, setPlan] = useState<ExpansionPlan | null>(null);
  const [entries, setEntries] = useState<NovelLoreEntry[]>([]);
  const [editingDossier, setEditingDossier] = useState<string>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const motionEnabled = useTavernStore(
    (state) => state.appearanceSettings.motionEnabled,
  );
  const novel = useTavernStore((state) =>
    state.novels.find((item) => item.id === novelId),
  );
  const replacing = existingTargets.length > 0;
  const collection = getNovelLoreCollections(novel?.loreCollections, novel?.hiddenLoreCollectionIds).find(row => row.id === collectionId);
  const colors = {
    background: theme.background,
    surface: theme.surface,
    border: theme.border,
    primary: theme.primary,
    onPrimary: theme.onPrimary,
    text: theme.text,
    secondary: theme.textSecondary,
    muted: theme.textMuted,
    error: theme.error,
  };

  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [],
  );

  const selectedCount = selected.size;
  const selectedEntries = entries.filter(entry => selected.has(entry.id));
  const remainingCount = selectedCount - selectedEntries.length;
  const status = busy ? 'running' : error ? 'failed' : 'ready';
  const detail = busy ? progress : error || (phase === "seeds" ? "清单待审阅" : phase === "dossiers" ? "档案待审阅" : "填写要求");
  useEffect(() => {
    onTaskStatus(status, [detail, brief.trim().slice(0, 36)].filter(Boolean).join(' · '));
  }, [onTaskStatus, status, detail, brief]);
  const allSelected = Boolean(
    plan && plan.seeds.length > 0 && selectedCount === plan.seeds.length,
  );
  const canPlan = !busy && Boolean(brief.trim() || replacing);
  const canDeepen = !busy && Boolean(plan && selectedCount);

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function close() {
    if ((busy || plan || brief.trim() !== originalBrief.trim() || revision.trim()) &&
        !(await confirmAppAction('放弃扩展草稿？', '关闭后会丢失未采纳的内容。', { confirmLabel: '放弃', cancelLabel: '继续编辑' }))) return;
    request.current?.abort();
    request.current = null;
    onClose();
  }

  async function runPlan(replaceIds?: string[], append = false) {
    if (!novel) { setError("这部作品已删除，无法规划。"); return; }
    if (!canPlan || request.current) return;
    if (append && (!plan || !revision.trim())) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setProgress(append ? "正在按补充要求扩展清单…" : "正在规划词条…");
    setError("");
    try {
      const state = useTavernStore.getState();
      const apiSettings = resolveApiSettings(
        state.providers,
        state.generationSettings,
        { task: "world", purpose: "utility" },
      );
      if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) {
        throw new Error('请先为世界观模型配置 API Key。');
      }
      const selectiveReroll = Boolean(replaceIds?.length);
      const result = await planCollectionExpansion({
        novel,
        collectionId,
        brief: brief.trim(),
        apiSettings,
        maxTokens: state.generationSettings.novelCreateMaxTokens,
        signal: controller.signal,
        previous: selectiveReroll || append ? (plan ?? undefined) : undefined,
        replaceIds: selectiveReroll ? replaceIds : undefined,
        instruction: revision.trim() || undefined,
        existingTargets,
        append,
        reviewedEntries: entries,
      });
      if (request.current !== controller || controller.signal.aborted) return;
      if (result.usage.completionTokens > 0) {
        state.recordNovelContinuationUsage(
          novelId,
          `expand-${collectionId}`,
          result.usage.completionTokens,
        );
      }
      setPlan(result.plan);
      if (append && plan) {
        const oldIds = new Set(plan.seeds.map(seed => seed.id));
        const additions = result.plan.seeds.filter(seed => !oldIds.has(seed.id));
        setSelected(current => new Set([...current, ...additions.map(seed => seed.id)]));
      } else {
        setSelected(new Set(replaceIds ?? result.plan.seeds.map(seed => seed.id)));
        setEntries(current => selectiveReroll ? current.filter(entry => !replaceIds!.includes(entry.id)) : []);
      }
      setRevision("");
      setPhase("seeds");
    } catch (cause) {
      if (request.current === controller && !controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "扩展规划失败，请重试。",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  async function deepen() {
    if (!novel) { setError("这部作品已删除，无法深化。"); return; }
    if (!plan || !canDeepen || request.current) return;
    const cached = new Set(entries.map(entry => entry.id));
    const missing = [...selected].filter(id => !cached.has(id));
    if (!missing.length) { setError(""); setPhase("dossiers"); return; }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setProgress("正在展开档案…");
    setError("");
    try {
      const state = useTavernStore.getState();
      const apiSettings = resolveApiSettings(
        state.providers,
        state.generationSettings,
        { task: "world", purpose: "utility" },
      );
      if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) {
        throw new Error('请先为世界观模型配置 API Key。');
      }
      const result = await fleshOutCollectionExpansion({
        novel,
        plan,
        selectedIds: missing,
        reviewedEntries: entries,
        onProgress: message => { if (request.current === controller) setProgress(message); },
        apiSettings,
        maxTokens: state.generationSettings.novelCreateMaxTokens,
        signal: controller.signal,
      });
      if (request.current !== controller || controller.signal.aborted) return;
      if (result.usage.completionTokens > 0) {
        state.recordNovelContinuationUsage(
          novelId,
          `expand-${collectionId}`,
          result.usage.completionTokens,
        );
      }
      setEntries(current => [...current, ...result.entries]);
      setPhase("dossiers");
    } catch (cause) {
      if (request.current === controller && !controller.signal.aborted) {
        if (cause instanceof CollectionExpansionPartialError) {
          const partial = cause;
          setEntries(current => [...current, ...partial.completedEntries]);
          setPhase("dossiers");
          if (partial.completedUsage?.completionTokens) {
            useTavernStore.getState().recordNovelContinuationUsage(
              novelId, `expand-${collectionId}`, partial.completedUsage.completionTokens,
            );
          }
          setError(`${partial.completedEntries.length} 条档案已完成并保留，可继续补全或直接采纳。${partial.message}`);
        } else {
          setError(cause instanceof Error ? cause.message : "档案展开失败，请重试。");
        }
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  function updateSeed(id: string, field: "name" | "brief", value: string) {
    setEntries(current => current.filter(entry => entry.id !== id));
    setPlan((current) => {
      if (!current) return current;
      const oldName = current.seeds.find((seed) => seed.id === id)?.name;
      return {
        ...current,
        seeds: current.seeds.map((seed) =>
          seed.id === id ? { ...seed, [field]: value } : seed,
        ),
        groups:
          field === "name" && oldName !== undefined
            ? current.groups?.map((group) => ({
                ...group,
                memberNames: group.memberNames.map((name) =>
                  name === oldName ? value : name,
                ),
              }))
            : current.groups,
      };
    });
  }

  function updateDossier(id: string, field: "content" | "summary", value: string) {
    setEntries(current => current.map(entry => {
      if (entry.id !== id) return entry;
      return field === "content" ? { ...entry, content: value }
        : { ...entry, aiSummary: { text: value, sourceHash: buildLoreSummarySourceHash(entry) } };
    }));
  }

  function apply() {
    if (!plan || !selectedEntries.length || busy) return;
    const state = useTavernStore.getState();
    const current = state.novels.find((item) => item.id === novelId);
    if (!current) {
      setError("作品已不存在，请关闭后重新打开。");
      return;
    }
    try {
      const patch = prepareCollectionExpansionPatch({
        novel: current,
        plan,
        entries: selectedEntries,
        existingTargets,
      });
      state.updateNovel(novelId, patch);
      onApplied(selectedEntries);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "保存扩展档案失败，请重试。",
      );
    }
  }

  const title =
    phase === "brief"
      ? (replacing ? "重做词条" : `扩展${collection?.name ?? "分类"}`)
      : phase === "seeds"
        ? (replacing ? "审阅重做清单" : "审阅扩展清单")
        : "审阅分类档案";
  return (
    <ModelPickerHost
      visible={visible}
      transparent
      animationType={motionEnabled ? "fade" : "none"}
      onRequestClose={busy || plan ? onBackground : close}
    >
      <KeyboardAvoidingView
        style={[
          styles.root,
          { paddingTop: insets.top, paddingBottom: insets.bottom },
        ]}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <View style={styles.backdrop} />
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            { backgroundColor: theme.background, borderColor: theme.border },
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text
              accessibilityRole="header"
              style={[styles.title, { color: theme.text }]}
            >
              {title}
            </Text>
            <View style={styles.headerActions}>
              {(busy || plan) && <Pressable accessibilityRole="button" onPress={onBackground} style={styles.textButton}>
                <Text style={[styles.buttonText, { color: theme.primary }]}>{busy ? "转入后台" : "暂存草稿"}</Text>
              </Pressable>}
              <Pressable accessibilityRole="button" onPress={close} style={styles.textButton}>
                <Text style={[styles.buttonText, { color: theme.primary }]}>
                  {busy ? "取消任务" : plan ? "放弃草稿" : "关闭"}
                </Text>
              </Pressable>
            </View>
          </View>
          <ScrollView
            key={phase}
            style={styles.scroll}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
          >
            {phase === "brief" ? (
              <>
                <Text style={[styles.help, { color: colors.secondary }]}>
                  {replacing ? "原始构想" : "你的构想"}
                </Text>
                {replacing ? (
                  <Text style={[styles.help, { color: colors.primary }]}>
                    {existingTargets.map(entry => entry.name).join("、")}
                  </Text>
                ) : null}
                <TextInput
                  accessibilityLabel="扩展要求"
                  value={brief}
                  onChangeText={setBrief}
                  editable={!busy}
                  multiline
                  placeholder={collection?.defaultType === "location" ? "例如：临港市包含五个区，有大学和医院，另设一处军事基地。" : "写下已确定的设定，以及想让 AI 补全的部分。"}
                  placeholderTextColor={colors.muted}
                  style={[
                    styles.input,
                    styles.largeInput,
                    {
                      color: colors.text,
                      borderColor: colors.border,
                      backgroundColor: colors.surface,
                    },
                  ]}
                />
                {replacing ? (
                  <TextInput
                    accessibilityLabel="修订方向"
                    value={revision}
                    onChangeText={setRevision}
                    editable={!busy}
                    multiline
                    placeholder="可选：只改变哪些方向？例如把第五宗门改成医道宗门。"
                    placeholderTextColor={colors.muted}
                    style={[
                      styles.input,
                      styles.revisionInput,
                      {
                        color: colors.text,
                        borderColor: colors.border,
                        backgroundColor: colors.surface,
                      },
                    ]}
                  />
                ) : null}
                <TaskModelSelector task="world" disabled={busy} />
              </>
            ) : null}
            {phase !== "brief" && plan ? (
              <>
                <Text style={[styles.groupTitle, { color: colors.text }]}>
                  本轮补充要求
                </Text>
                <TextInput
                  accessibilityLabel="本轮补充要求"
                  value={revision}
                  onChangeText={setRevision}
                  editable={!busy}
                  multiline
                  placeholder={collection?.defaultType === "location" ? "例如：沿用这五个区，再补两所大学，写清各自位于哪个区。" : "写下接下来还想增加的词条或设定。"}
                  placeholderTextColor={colors.muted}
                  style={[
                    styles.input,
                    styles.revisionInput,
                    {
                      color: colors.text,
                      borderColor: colors.border,
                      backgroundColor: colors.surface,
                    },
                  ]}
                />
                <Pressable accessibilityRole="button" disabled={busy || !revision.trim()}
                  accessibilityState={{ disabled: busy || !revision.trim() }}
                  onPress={() => void runPlan(undefined, true)}
                  style={[styles.continueButton, { borderColor: colors.primary }, (busy || !revision.trim()) && styles.disabled]}>
                  <Text style={[styles.buttonText, { color: colors.primary }]}>继续生成</Text>
                </Pressable>
              </>
            ) : null}
            {phase === "seeds" && plan ? (
              <>
                {plan.groups?.length ? (
                  <View
                    style={[
                      styles.groupBox,
                      {
                        borderColor: colors.border,
                        backgroundColor: colors.surface,
                      },
                    ]}
                  >
                    <Text style={[styles.groupTitle, { color: colors.text }]}>
                      数量与分组约束
                    </Text>
                    {plan.groups.map((group, index) => (
                      <Text
                        key={index}
                        style={[styles.groupText, { color: colors.secondary }]}
                      >
                        {group.label}：{group.exactCount} 个（
                        {group.memberNames.join("、")}）
                      </Text>
                    ))}
                  </View>
                ) : null}
                {plan.seeds.map((seed) => (
                  <View
                    key={seed.id}
                    style={[
                      styles.seedRow,
                      { borderBottomColor: colors.border },
                    ]}
                  >
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityLabel={`选择${seed.name}`}
                      accessibilityState={{ checked: selected.has(seed.id) }}
                      onPress={() => toggle(seed.id)}
                      style={styles.check}
                    >
                      <Text
                        style={[styles.checkText, { color: colors.primary }]}
                      >
                        {selected.has(seed.id) ? "☑" : "☐"}
                      </Text>
                    </Pressable>
                    <View style={styles.seedBody}>
                      <TextInput editable={!busy}
                        accessibilityLabel={`${seed.name}名称`}
                        value={seed.name}
                        onChangeText={(value) =>
                          updateSeed(seed.id, "name", value)
                        }
                        style={[
                          styles.seedName,
                          { color: colors.text, borderColor: colors.border },
                        ]}
                      />
                      <TextInput editable={!busy}
                        accessibilityLabel={`${seed.name}扩展方向`}
                        value={seed.brief}
                        onChangeText={(value) =>
                          updateSeed(seed.id, "brief", value)
                        }
                        multiline
                        style={[
                          styles.seedBrief,
                          {
                            color: colors.secondary,
                            borderColor: colors.border,
                          },
                        ]}
                      />
                      <Text style={[styles.meta, { color: colors.muted }]}>
                        {NOVEL_LORE_TYPE_LABELS[seed.type] ?? seed.type}
                      </Text>
                    </View>
                  </View>
                ))}
                <View style={styles.inlineActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      setSelected(new Set(plan.seeds.map((seed) => seed.id)))
                    }
                    style={styles.textButton}
                  >
                    <Text
                      style={[styles.buttonText, { color: colors.primary }]}
                    >
                      {allSelected ? "已全选" : "全选"}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setSelected(new Set())}
                    style={styles.textButton}
                  >
                    <Text
                      style={[styles.buttonText, { color: colors.primary }]}
                    >
                      清空
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy || !selectedCount}
                    onPress={() => void runPlan([...selected])}
                    style={styles.textButton}
                  >
                    <Text
                      style={[styles.buttonText, { color: colors.primary }]}
                    >
                      重做所选
                    </Text>
                  </Pressable>
                </View>
              </>
            ) : null}
            {phase === "dossiers" ? (
              <>
                {selectedEntries.map((entry) => (
                  <View
                    key={entry.id}
                    style={[
                      styles.dossier,
                      { borderBottomColor: colors.border },
                    ]}
                  >
                    <View style={styles.inlineActions}>
                      <Text style={[styles.dossierTitle, { color: colors.text }]}>{entry.name}</Text>
                      <Pressable accessibilityRole="button" accessibilityState={{ expanded: editingDossier === entry.id }}
                        onPress={() => setEditingDossier(editingDossier === entry.id ? undefined : entry.id)} style={styles.textButton}>
                        <Text style={[styles.buttonText, { color: colors.primary }]}>{editingDossier === entry.id ? "收起编辑" : "编辑档案"}</Text>
                      </Pressable>
                    </View>
                    {editingDossier === entry.id ? <>
                      <Text style={[styles.meta, { color: colors.secondary }]}>完整档案</Text>
                      <TextInput editable={!busy} accessibilityLabel={entry.name + "完整档案"} value={entry.content}
                        onChangeText={value => updateDossier(entry.id, "content", value)} multiline
                        style={[styles.dossierInput, { color: colors.text, borderColor: colors.border }]} />
                      <Text style={[styles.meta, { color: colors.secondary }]}>正文摘要</Text>
                      <TextInput editable={!busy} accessibilityLabel={entry.name + "正文摘要"} value={entry.aiSummary?.text ?? ""}
                        onChangeText={value => updateDossier(entry.id, "summary", value)} multiline
                        style={[styles.summaryInput, { color: colors.text, borderColor: colors.border }]} />
                      {entry.aiSummary && getLoreSummaryStatus(entry) === "stale" &&
                        <Pressable accessibilityRole="button" style={styles.textButton}
                          onPress={() => updateDossier(entry.id, "summary", entry.aiSummary!.text)}>
                          <Text style={[styles.buttonText, { color: colors.primary }]}>已核对，保留当前摘要</Text>
                        </Pressable>}
                    </> : <Text style={[styles.dossierContent, { color: colors.secondary }]}>{entry.content}</Text>}
                    {entry.type !== "item" && getLoreSummaryStatus(entry) !== "ready" &&
                      <Text style={[styles.meta, { color: colors.error }]}>保存前请核对正文与摘要。</Text>}
                  </View>
                ))}
              </>
            ) : null}
          </ScrollView>
          <View style={[styles.footer, { borderTopColor: colors.border }]}>
            {busy ? (
              <View style={styles.progress}>
                <ActivityIndicator color={colors.primary} />
                <Text style={[styles.help, { color: colors.text }]}>
                  {progress}
                </Text>
              </View>
            ) : null}
            {error ? (
              <View style={{ width: '100%', gap: 6 }}>
                <Text accessibilityRole="alert" style={[styles.error, { color: colors.error }]}>{error}</Text>
                {plan && <Pressable accessibilityRole="button" style={styles.textButton} onPress={async () => {
                  const text = entries.length ? entries.map(entry => [entry.name, entry.content, entry.aiSummary?.text].filter(Boolean).join('\n'))
                    : plan.seeds.map(seed => [seed.name, seed.brief].join('\n'));
                  try { await Clipboard.setStringAsync(text.join('\n\n')); }
                  catch { setError('无法访问剪贴板，请选中草稿文字复制。'); }
                }}>
                  <Text style={[styles.buttonText, { color: colors.primary }]}>复制草稿</Text>
                </Pressable>}
              </View>
            ) : null}
            {phase === "brief" ? (
              <Pressable
                accessibilityRole="button"
                disabled={!canPlan}
                onPress={() => void runPlan()}
                style={[
                  styles.primaryButton,
                  { backgroundColor: colors.primary },
                  !canPlan && styles.disabled,
                ]}
              >
                <Text style={[styles.buttonText, { color: colors.onPrimary }]}>
                  {replacing ? "生成重做清单" : "生成扩展清单"}
                </Text>
              </Pressable>
            ) : phase === "seeds" ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => setPhase("brief")}
                  style={styles.textButton}
                >
                  <Text style={[styles.buttonText, { color: colors.primary }]}>
                    返回修改要求
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={!canDeepen}
                  onPress={() => void deepen()}
                  style={[
                    styles.primaryButton,
                    { backgroundColor: colors.primary },
                    !canDeepen && styles.disabled,
                  ]}
                >
                  <Text
                    style={[styles.buttonText, { color: colors.onPrimary }]}
                  >
                    展开已选档案 ({selectedCount})
                  </Text>
                </Pressable>
              </>
            ) : (
              <>
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => setPhase("seeds")}
                  style={styles.textButton}
                >
                  <Text style={[styles.buttonText, { color: colors.primary }]}>
                    返回清单
                  </Text>
                </Pressable>
                {remainingCount > 0 && <Pressable accessibilityRole="button" disabled={busy}
                  accessibilityState={{ disabled: busy }} onPress={() => void deepen()}
                  style={[styles.continueButton, { borderColor: colors.primary, paddingHorizontal: 12 }, busy && styles.disabled]}>
                  <Text style={[styles.buttonText, { color: colors.primary }]}>继续补全剩余 ({remainingCount})</Text>
                </Pressable>}
                <Pressable
                  accessibilityRole="button"
                  disabled={!selectedEntries.length || busy}
                  onPress={apply}
                  style={[
                    styles.primaryButton,
                    { backgroundColor: colors.primary },
                    (!selectedEntries.length || busy) && styles.disabled,
                  ]}
                >
                  <Text
                    style={[styles.buttonText, { color: colors.onPrimary }]}
                  >
                    确认保存
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        </View>
      </KeyboardAvoidingView>
    </ModelPickerHost>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "center" },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(18,12,9,0.58)",
  },
  sheet: {
    width: "100%",
    maxWidth: 840,
    maxHeight: "94%",
    alignSelf: "center",
    borderWidth: 1,
    borderRadius: 16,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerActions: { flexDirection: "row", alignItems: "center" },
  title: { fontSize: 22, lineHeight: 30, fontWeight: "700", flexShrink: 1 },
  scroll: { flexShrink: 1 },
  content: { padding: 20, gap: 16 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    lineHeight: 25,
  },
  largeInput: { minHeight: 180, textAlignVertical: "top" },
  revisionInput: { minHeight: 96, textAlignVertical: "top" },
  help: { fontSize: 14, lineHeight: 22 },
  meta: { fontSize: 12, lineHeight: 18 },
  groupBox: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 4 },
  groupTitle: { fontSize: 14, fontWeight: "700" },
  groupText: { fontSize: 13, lineHeight: 20 },
  seedRow: {
    flexDirection: "row",
    gap: 8,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  check: {
    width: 44,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  checkText: { fontSize: 24 },
  seedBody: { flex: 1, minWidth: 0, gap: 6 },
  seedName: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    fontSize: 16,
    fontWeight: "700",
  },
  seedBrief: {
    minHeight: 54,
    borderWidth: 1,
    borderRadius: 8,
    padding: 8,
    fontSize: 14,
    lineHeight: 21,
  },
  inlineActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  continueButton: { minHeight: 48, borderWidth: 1, borderRadius: 9, justifyContent: "center", alignItems: "center" },
  dossier: {
    gap: 6,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dossierTitle: { fontSize: 18, lineHeight: 25, fontWeight: "700" },
  dossierContent: { fontSize: 15, lineHeight: 24 },
  dossierInput: { minHeight: 150, borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 15, lineHeight: 24, textAlignVertical: "top" },
  summaryInput: { minHeight: 86, borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 14, lineHeight: 22, textAlignVertical: "top" },
  progress: { width: "100%", flexDirection: "row", alignItems: "center", gap: 12 },
  error: { width: "100%", fontSize: 14, lineHeight: 22 },
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 10,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  textButton: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 8,
    justifyContent: "center",
    alignItems: "center",
  },
  primaryButton: {
    minHeight: 48,
    borderRadius: 9,
    paddingHorizontal: 18,
    paddingVertical: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  buttonText: { fontSize: 15, lineHeight: 22, fontWeight: "700" },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
});
