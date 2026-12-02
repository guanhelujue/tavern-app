import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import { ThemedText } from '@/components/themed-text';
import { Fonts } from '@/constants/theme';
import type { ContentBanFlags } from '@/constants/content-bans';
import { useTheme } from '@/hooks/use-theme';
import { useTavernStore } from '@/store/tavern-store';
import type { ApiSettings, Novel, NovelOutline } from '@/types/tavern';
import {
  addSlotAfterAnchor,
  applySlotCandidateDraw,
  drawSlotModuleCandidates,
  expandSlotModuleCard,
  flattenBlueprintToChapters,
  generateVolumeBlueprint,
  insertModuleIntoSlot,
  removeChapterFromModule,
  removeModuleFromSlot,
  removeSlotFromBlueprint,
  toggleSlotCandidatePin,
  type BlueprintModuleCandidate,
  type BlueprintSlot,
  type VolumeBlueprint,
} from '@/services/novel-chapter-blueprint';
import type { ChapterScheme, ChapterSchemeChapter } from '@/services/novel-chapter-schemes';
import { generateId } from '@/utils/helpers';
import { getChapterPlans, getOutlineChapters } from '@/utils/novel-outline-structure';

export type ChapterSchemeSelection = {
  scheme: ChapterScheme;
  targetIndexes: number[];
  insertAfterIndex?: number;
  tokens: number;
  instruction: string;
  wordsPerChapter?: number;
};

function Button({
  label,
  onPress,
  primary,
  quiet,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  quiet?: boolean;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }) => [
        styles.button,
        {
          borderColor: quiet ? 'transparent' : primary ? theme.primary : theme.outlineVariant,
          backgroundColor: primary ? theme.primary : hovered ? theme.surfaceVariant : 'transparent',
          opacity: pressed || disabled ? 0.5 : 1,
        },
      ]}
    >
      <ThemedText type="smallBold" style={{ color: primary ? theme.onPrimary : theme.textSecondary }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

export function ChapterPlanner({
  novel,
  outline,
  volumeId,
  apiSettings,
  proseIndexes,
  initialChapterIndex,
  onBusyChange,
  onPreview,
  onResultsReady,
}: {
  novel: Novel;
  outline: NovelOutline;
  volumeId?: string;
  apiSettings: ApiSettings;
  contentBans?: ContentBanFlags;
  proseIndexes: number[];
  initialChapterIndex?: number;
  onBusyChange: (busy: boolean) => void;
  onPreview: (selection: ChapterSchemeSelection) => void;
  onResultsReady?: (resultsView: View) => void;
}) {
  const theme = useTheme();
  const writingExtensions = useTavernStore((state) => state.contentStyleSettings);
  const group = useMemo(() => getChapterPlans(outline, volumeId).slice().sort((a, b) => a.index - b.index), [outline, volumeId]);
  const locked = useMemo(() => new Set(proseIndexes), [proseIndexes]);
  const lastLockedPosition = group.reduce((last, chapter, position) => (locked.has(chapter.index) ? position : last), -1);

  const [selected, setSelected] = useState<number[]>(() =>
    initialChapterIndex !== undefined ? [initialChapterIndex] : group.slice(lastLockedPosition + 1).map((chapter) => chapter.index),
  );
  const [insertAfter, setInsertAfter] = useState<number | undefined>();
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [drawingSlotId, setDrawingSlotId] = useState<string | null>(null);
  const [expandingCardId, setExpandingCardId] = useState<string | null>(null);
  const [error, setError] = useState('');

  // Anchor + Slot modular blueprint state
  const [blueprint, setBlueprint] = useState<VolumeBlueprint | null>(null);
  const [blueprintTokens, setBlueprintTokens] = useState(0);
  const [blueprintScope, setBlueprintScope] = useState<Omit<ChapterSchemeSelection, 'scheme' | 'tokens'>>();
  const [slotHints, setSlotHints] = useState<Record<string, string>>({});
  const [editingModuleChapters, setEditingModuleChapters] = useState<Record<string, boolean>>({});

  const abort = useRef<AbortController | null>(null);
  const live = useRef(true);
  const resultsRef = useRef<View>(null);
  const [resultGeneration, setResultGeneration] = useState(0);
  const revealResults = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      abort.current?.abort();
    };
  }, []);

  const inputStyle = [styles.input, { color: theme.text, borderColor: theme.outlineVariant, backgroundColor: theme.surface }];

  const previewStartIndex = useMemo(() => {
    const positions = group.flatMap((chapter, position) => (selected.includes(chapter.index) ? [position] : []));
    if (positions.length) return group[positions[0]].index;
    if (insertAfter !== undefined) return insertAfter + 1;
    if (group.length) return group.at(-1)!.index + 1;
    const existingIndexes = [...getOutlineChapters(outline).map((chapter) => chapter.index), ...proseIndexes];
    return Math.max((outline.baseChapterIndex ?? 1) - 1, ...existingIndexes) + 1;
  }, [group, insertAfter, outline, proseIndexes, selected]);

  const flattenedBlueprint = useMemo(
    () => (blueprint ? flattenBlueprintToChapters(blueprint, previewStartIndex) : []),
    [blueprint, previewStartIndex],
  );

  const chapterIndexLookup = useMemo(() => {
    const anchorIndex = new Map<string, number>();
    const moduleChapterIndex = new Map<string, number>();
    for (const item of flattenedBlueprint) {
      if (item.kind === 'anchor') {
        anchorIndex.set(item.sourceId, item.computedIndex);
      } else {
        moduleChapterIndex.set(`${item.sourceId}:${item.chapterOffsetInSource}`, item.computedIndex);
      }
    }
    return { anchorIndex, moduleChapterIndex };
  }, [flattenedBlueprint]);

  function validateScopeSelection() {
    if (selected.some((index) => locked.has(index))) throw new Error('请选择尚未建立正文的章节。');
    const positions = group.flatMap((chapter, position) => (selected.includes(chapter.index) ? [position] : []));
    if (positions.length && positions.at(-1)! - positions[0] + 1 !== positions.length) {
      throw new Error('局部重拟请选择连续的章节。');
    }
  }

  async function generateBlueprint() {
    if (busy) return;
    try {
      validateScopeSelection();
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);
      onBusyChange(true);
      setError('');
      const result = await generateVolumeBlueprint({
        novel,
        outline,
        volumeId,
        apiSettings,
        writingExtensions,
        instruction,
        targetChapterIndexes: selected.length ? selected : undefined,
        insertAfterIndex: selected.length ? undefined : insertAfter,
        signal: controller.signal,
      });
      if (live.current && !controller.signal.aborted) {
        setResultGeneration((value) => value + 1);
        revealResults.current = true;
        setBlueprint(result.blueprint);
        setBlueprintTokens(result.tokens);
        setSlotHints({});
        setBlueprintScope({
          targetIndexes: [...selected],
          insertAfterIndex: selected.length ? undefined : insertAfter,
          instruction,
        });
      }
    } catch (cause) {
      if (live.current) {
        setError(abort.current?.signal.aborted ? '已停止生成，原有内容保留。' : cause instanceof Error ? cause.message : '卷纲骨架生成失败。');
      }
    } finally {
      if (live.current) {
        setBusy(false);
        onBusyChange(false);
      }
    }
  }

  async function drawForSlot(slotId: string) {
    if (busy || !blueprint) return;
    const slot = blueprint.slots.find((item) => item.id === slotId);
    if (!slot) return;
    const existingCandidates = slot.drawnCandidates ?? [];
    const pinnedSet = new Set(slot.pinnedCandidateIds ?? []);
    const pinnedCards = existingCandidates.filter((card) => pinnedSet.has(card.id));
    const drawCount = existingCandidates.length > 0 ? Math.max(0, 3 - pinnedCards.length) : 3;
    if (drawCount === 0) return;

    try {
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);
      setDrawingSlotId(slotId);
      onBusyChange(true);
      setError('');
      const result = await drawSlotModuleCandidates({
        novel,
        outline,
        volumeId,
        blueprint,
        slotId,
        apiSettings,
        writingExtensions,
        slotInstruction: slotHints[slotId],
        baseIndex: previewStartIndex,
        count: drawCount,
        pinnedCards,
        signal: controller.signal,
      });
      if (live.current && !controller.signal.aborted) {
        setBlueprint((old) => (old ? applySlotCandidateDraw(old, slotId, result.cards) : old));
        setBlueprintTokens((prev) => prev + result.tokens);
      }
    } catch (cause) {
      if (live.current) {
        setError(abort.current?.signal.aborted ? '已取消本轮抽卡。' : cause instanceof Error ? cause.message : '抽卡生成失败，请重试。');
      }
    } finally {
      if (live.current) {
        setBusy(false);
        setDrawingSlotId(null);
        onBusyChange(false);
      }
    }
  }

  function handleTogglePin(slotId: string, candidateId: string) {
    setBlueprint((old) => (old ? toggleSlotCandidatePin(old, slotId, candidateId) : old));
  }

  async function handleSelectAndExpandCard(slotId: string, candidate: BlueprintModuleCandidate) {
    if (busy || !blueprint) return;
    try {
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);
      setExpandingCardId(candidate.id);
      onBusyChange(true);
      setError('');
      const instanceId = generateId('slot-mod');
      const result = await expandSlotModuleCard({
        novel,
        outline,
        volumeId,
        blueprint,
        slotId,
        candidate,
        instanceId,
        apiSettings,
        writingExtensions,
        slotInstruction: slotHints[slotId],
        baseIndex: previewStartIndex,
        signal: controller.signal,
      });
      if (live.current && !controller.signal.aborted) {
        setBlueprint((old) => (old ? insertModuleIntoSlot(old, slotId, result.module, result.module.id) : old));
        setBlueprintTokens((prev) => prev + result.tokens);
      }
    } catch (cause) {
      if (live.current) {
        setError(abort.current?.signal.aborted ? '已取消展开该模组，候选卡已保留。' : cause instanceof Error ? cause.message : '展开模组细纲失败，请重试。');
      }
    } finally {
      if (live.current) {
        setBusy(false);
        setExpandingCardId(null);
        onBusyChange(false);
      }
    }
  }

  function handleRemoveModule(slotId: string, moduleId: string) {
    setBlueprint((old) => (old ? removeModuleFromSlot(old, slotId, moduleId) : old));
  }

  function handleRemoveModuleChapter(slotId: string, moduleId: string, offset: number) {
    setBlueprint((old) => (old ? removeChapterFromModule(old, slotId, moduleId, offset) : old));
  }

  function handleUpdateAnchor(anchorId: string, patch: Partial<ChapterSchemeChapter>) {
    setBlueprint((old) =>
      old
        ? {
            ...old,
            anchors: old.anchors.map((anchor) =>
              anchor.id === anchorId ? { ...anchor, chapter: { ...anchor.chapter, ...patch } } : anchor,
            ),
          }
        : old,
    );
  }

  function handleRemoveAnchor(anchorId: string) {
    setBlueprint((old) => {
      if (!old || old.anchors.length < 2) return old;
      const index = old.anchors.findIndex((item) => item.id === anchorId);
      if (index < 0) return old;
      const fallbackAfter = index > 0 ? old.anchors[index - 1].id : null;
      return {
        ...old,
        anchors: old.anchors.filter((item) => item.id !== anchorId),
        slots: old.slots.map((slot) => (slot.afterAnchorId === anchorId ? { ...slot, afterAnchorId: fallbackAfter } : slot)),
      };
    });
  }

  function handleUpdateModuleChapter(slotId: string, moduleId: string, offset: number, patch: Partial<ChapterSchemeChapter>) {
    setBlueprint((old) =>
      old
        ? {
            ...old,
            slots: old.slots.map((slot) =>
              slot.id === slotId
                ? {
                    ...slot,
                    insertedModules: slot.insertedModules.map((mod) =>
                      mod.id === moduleId
                        ? { ...mod, chapters: mod.chapters.map((chapter, idx) => (idx === offset ? { ...chapter, ...patch } : chapter)) }
                        : mod,
                    ),
                  }
                : slot,
            ),
          }
        : old,
    );
  }

  function handleAddGapSlot(afterAnchorId: string | null, anchorLabel?: string) {
    setBlueprint((old) => {
      if (!old) return old;
      const existingCount = old.slots.filter((slot) => slot.afterAnchorId === afterAnchorId).length;
      const ordinal = existingCount + 1;
      const title = anchorLabel
        ? `「${anchorLabel}」后插槽 ${ordinal}`
        : `开篇前插槽 ${ordinal}`;
      return addSlotAfterAnchor(
        old,
        afterAnchorId,
        generateId('slot'),
        title,
        '写明本插槽想补充的剧情、人物或触发方向。',
      );
    });
  }

  function handleRemoveSlot(slotId: string) {
    setBlueprint((old) => (old ? removeSlotFromBlueprint(old, slotId) : old));
  }

  function handlePreviewBlueprint() {
    if (!blueprint || !blueprintScope || !flattenedBlueprint.length) return;
    const insertedModules = blueprint.slots.flatMap((slot) => slot.insertedModules);
    const additions = insertedModules.length
      ? `已插入 ${insertedModules.length} 个抽卡模组：${insertedModules.map((mod) => `${mod.title}（${mod.chapters.length}章）`).join('、')}`
      : '仅采用卷纲必触发锚点骨架，未额外插入发散模组。';
    onPreview({
      ...blueprintScope,
      tokens: blueprintTokens,
      scheme: {
        title: blueprint.title,
        summary: blueprint.summary,
        additions,
        chapters: flattenedBlueprint.map((item) => item.chapter),
      },
    });
  }

  function renderSlotSection(slot: BlueprintSlot) {
    const isDrawingThis = drawingSlotId === slot.id;
    const pinnedSet = new Set(slot.pinnedCandidateIds ?? []);
    const candidates = slot.drawnCandidates ?? [];
    const pinnedCount = candidates.filter((card) => pinnedSet.has(card.id)).length;
    const unpinnedCount = candidates.length > 0 ? Math.max(0, 3 - pinnedCount) : 3;
    const drawLabel = isDrawingThis
      ? `正在抽卡（${unpinnedCount} 张）…`
      : candidates.length > 0
        ? unpinnedCount === 0
          ? '已全部固定（取消固定可重抽）'
          : pinnedCount > 0
            ? `重抽未固定（换 ${unpinnedCount} 张）`
            : '换一批（重抽 3 张）'
        : slot.insertedModules.length
          ? '继续追加抽卡 3 选 1'
          : '抽卡 3 选 1';

    return (
      <View key={slot.id} style={[styles.slotCard, { borderColor: theme.outlineVariant, backgroundColor: theme.surfaceVariant }]}>
        <View style={styles.slotHeader}>
          <View style={styles.slotHeaderCopy}>
            <ThemedText type="smallBold" themeColor="primary">
              ＋ {slot.title}
            </ThemedText>
          </View>
          <Button label="移除插槽" quiet disabled={busy} onPress={() => handleRemoveSlot(slot.id)} />
        </View>

        {slot.insertedModules.map((mod) => (
          <View key={mod.id} style={[styles.insertedModule, { borderColor: theme.primary, backgroundColor: theme.surface }]}>
            <View style={styles.row}>
              <View style={styles.flex}>
                <ThemedText type="smallBold" themeColor="primary">
                  {mod.title}（{mod.chapters.length} 章）
                </ThemedText>
                {Boolean(mod.summary) && (
                  <ThemedText type="small" themeColor="textSecondary">
                    {mod.summary}
                  </ThemedText>
                )}
              </View>
              <Button label="移除模组" quiet disabled={busy} onPress={() => handleRemoveModule(slot.id, mod.id)} />
            </View>
            {mod.chapters.map((chapter, offset) => {
              const liveIndex = chapterIndexLookup.moduleChapterIndex.get(`${mod.id}:${offset}`);
              const editKey = `${mod.id}:${offset}`;
              const isEditing = Boolean(editingModuleChapters[editKey]);
              return (
                <View key={offset} style={[styles.chapter, { borderTopColor: theme.outlineVariant }]}>
                  <View style={styles.row}>
                    <ThemedText type="code" themeColor="primary">
                      第{liveIndex ?? '?'}章
                    </ThemedText>
                    <ThemedText type="smallBold" style={styles.flex}>
                      {chapter.title}
                    </ThemedText>
                    <Button
                      label={isEditing ? '完成编辑' : '编辑'}
                      quiet
                      disabled={busy}
                      onPress={() => setEditingModuleChapters((old) => ({ ...old, [editKey]: !old[editKey] }))}
                    />
                    <Button
                      label="移除本章"
                      quiet
                      disabled={busy}
                      onPress={() => handleRemoveModuleChapter(slot.id, mod.id, offset)}
                    />
                  </View>

                  {isEditing ? (
                    <View style={styles.editChapterStack}>
                      <TextInput
                        accessibilityLabel={`模组${mod.title}第${offset + 1}章标题`}
                        value={chapter.title}
                        editable={!busy}
                        onChangeText={(title) => handleUpdateModuleChapter(slot.id, mod.id, offset, { title })}
                        placeholder="章节标题"
                        placeholderTextColor={theme.textMuted}
                        style={[inputStyle, styles.chapterTitle]}
                      />
                      <TextInput
                        accessibilityLabel={`模组${mod.title}第${offset + 1}章内容`}
                        value={chapter.goal}
                        editable={!busy}
                        onChangeText={(goal) => handleUpdateModuleChapter(slot.id, mod.id, offset, { goal })}
                        multiline
                        textAlignVertical="top"
                        placeholder="本章情节目标"
                        placeholderTextColor={theme.textMuted}
                        style={[inputStyle, styles.instructions]}
                      />
                      <TextInput
                        accessibilityLabel={`模组${mod.title}第${offset + 1}章人物变化`}
                        value={chapter.characterChange ?? ''}
                        editable={!busy}
                        onChangeText={(characterChange) => handleUpdateModuleChapter(slot.id, mod.id, offset, { characterChange: characterChange || undefined })}
                        multiline
                        textAlignVertical="top"
                        placeholder="人物变化（选填）"
                        placeholderTextColor={theme.textMuted}
                        style={inputStyle}
                      />
                      <TextInput
                        accessibilityLabel={`模组${mod.title}第${offset + 1}章伏笔`}
                        value={chapter.foreshadowing ?? ''}
                        editable={!busy}
                        onChangeText={(foreshadowing) => handleUpdateModuleChapter(slot.id, mod.id, offset, { foreshadowing: foreshadowing || undefined })}
                        multiline
                        textAlignVertical="top"
                        placeholder="伏笔与线索（选填）"
                        placeholderTextColor={theme.textMuted}
                        style={inputStyle}
                      />
                      <TextInput
                        accessibilityLabel={`模组${mod.title}第${offset + 1}章章末衔接`}
                        value={chapter.endingHook ?? ''}
                        editable={!busy}
                        onChangeText={(endingHook) => handleUpdateModuleChapter(slot.id, mod.id, offset, { endingHook: endingHook || undefined })}
                        placeholder="章末衔接（选填）"
                        placeholderTextColor={theme.textMuted}
                        style={inputStyle}
                      />
                    </View>
                  ) : (
                    <View style={styles.chapterDetailBody}>
                      <ThemedText style={styles.chapterGoalText}>{chapter.goal}</ThemedText>
                      {Boolean(chapter.characterChange) && (
                        <ThemedText type="small" themeColor="textSecondary">
                          人物变化：{chapter.characterChange}
                        </ThemedText>
                      )}
                      {Boolean(chapter.foreshadowing) && (
                        <ThemedText type="small" themeColor="textSecondary">
                          伏笔与线索：{chapter.foreshadowing}
                        </ThemedText>
                      )}
                      {Boolean(chapter.endingHook) && (
                        <ThemedText type="small" themeColor="textSecondary">
                          章末衔接：{chapter.endingHook}
                        </ThemedText>
                      )}
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        ))}

        <TextInput
          accessibilityLabel={`插槽${slot.title}补充要求`}
          value={slotHints[slot.id] ?? ''}
          onChangeText={(value) => setSlotHints((old) => ({ ...old, [slot.id]: value }))}
          editable={!busy}
          placeholder="选填：想在这个空档加什么戏、侧重哪位人物或大致几章？"
          placeholderTextColor={theme.textMuted}
          style={inputStyle}
        />

        <View style={styles.row}>
          <Button
            label={drawLabel}
            primary={!slot.insertedModules.length && unpinnedCount > 0}
            disabled={busy || unpinnedCount === 0}
            onPress={() => void drawForSlot(slot.id)}
          />
          {isDrawingThis && <Button label="停止抽卡" onPress={() => abort.current?.abort()} />}
          {Boolean(candidates.length) && !isDrawingThis && (
            <Button
              label="收起候选"
              quiet
              disabled={busy}
              onPress={() =>
                setBlueprint((old) =>
                  old
                    ? {
                        ...old,
                        slots: old.slots.map((item) =>
                          item.id === slot.id ? { ...item, drawnCandidates: undefined, pinnedCandidateIds: undefined } : item,
                        ),
                      }
                    : old,
                )
              }
            />
          )}
        </View>

        {Boolean(candidates.length) && (
          <View style={styles.candidateGrid}>
            {candidates.map((card, cardIndex) => {
              const isExpandingThis = expandingCardId === card.id;
              const isPinned = pinnedSet.has(card.id);
              return (
                <View
                  key={card.id}
                  style={[
                    styles.candidateCard,
                    { borderColor: isPinned ? theme.primary : theme.outlineVariant, backgroundColor: theme.surface },
                  ]}
                >
                  <View style={styles.row}>
                    <ThemedText type="smallBold" style={styles.flex}>
                      {cardIndex + 1}. {card.title}
                    </ThemedText>
                    <ThemedText type="code" themeColor="primary">
                      {card.flavor} · {card.beats.length} 章
                    </ThemedText>
                  </View>
                  <ThemedText type="small" themeColor="textSecondary" style={styles.candidateSummary}>
                    {card.summary}
                  </ThemedText>
                  <View style={styles.previewList}>
                    {card.beats.map((item, idx) => (
                      <View key={idx} style={[styles.beatRow, { borderLeftColor: theme.outlineVariant }]}>
                        <ThemedText type="smallBold">
                          {idx + 1}. 《{item.title}》
                        </ThemedText>
                        <ThemedText type="small" themeColor="textSecondary" style={styles.beatBody}>
                          {item.beat}
                        </ThemedText>
                      </View>
                    ))}
                  </View>
                  <View style={styles.row}>
                    <Button
                      label={isExpandingThis ? `正在展开细纲（${card.beats.length} 章）…` : `选中并展开插入（+${card.beats.length} 章）`}
                      primary
                      disabled={busy}
                      onPress={() => void handleSelectAndExpandCard(slot.id, card)}
                    />
                    <Button
                      label={isPinned ? '📌 已固定' : '固定保留'}
                      primary={isPinned}
                      disabled={busy}
                      onPress={() => handleTogglePin(slot.id, card.id)}
                    />
                    {isExpandingThis && <Button label="停止展开" onPress={() => abort.current?.abort()} />}
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={styles.root}>
      {group.length > 0 && (
        <View style={styles.block}>
          <View style={styles.row}>
            <ThemedText type="smallBold">调整范围</ThemedText>
            <Button
              label="补充新情节"
              disabled={busy}
              onPress={() => {
                setSelected([]);
                setInsertAfter(group.at(-1)?.index);
              }}
            />
          </View>
          {group.map((chapter) => (
            <View key={chapter.index} style={[styles.scopeRow, { borderBottomColor: theme.outlineVariant }]}>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel={`选择第${chapter.index}章 ${chapter.title}`}
                accessibilityState={{ checked: selected.includes(chapter.index), disabled: busy || locked.has(chapter.index) }}
                disabled={busy || locked.has(chapter.index)}
                onPress={() => {
                  setSelected((old) =>
                    old.includes(chapter.index)
                      ? old.filter((index) => index !== chapter.index)
                      : [...old, chapter.index].sort((a, b) => a - b),
                  );
                  setInsertAfter(undefined);
                }}
                style={styles.scopeChoice}
              >
                <ThemedText themeColor={locked.has(chapter.index) ? 'textMuted' : 'text'}>
                  {selected.includes(chapter.index) ? '☑' : '□'} 第{chapter.index}章　{chapter.title}
                  {locked.has(chapter.index) ? ' · 已建立正文' : ''}
                </ThemedText>
              </Pressable>
              {!selected.length && (
                <Button
                  label={insertAfter === chapter.index ? '将在此后补充' : '在此后补充'}
                  disabled={busy}
                  primary={insertAfter === chapter.index}
                  onPress={() => setInsertAfter(chapter.index)}
                />
              )}
            </View>
          ))}
        </View>
      )}

      <View style={styles.block}>
        <ThemedText type="smallBold">这次想怎么写</ThemedText>
        <TextInput
          accessibilityLabel="章节规划要求"
          value={instruction}
          onChangeText={setInstruction}
          editable={!busy}
          multiline
          textAlignVertical="top"
          placeholder="选填：说明视角、群像侧重或必须保留的关键事件。"
          placeholderTextColor={theme.textMuted}
          style={[inputStyle, styles.instructions]}
        />
      </View>
      <View style={styles.row}>
        <Button
          label={busy && !drawingSlotId && !expandingCardId ? '正在提取锚点…' : blueprint ? '重新提取锚点' : '生成卷纲锚点'}
          primary
          disabled={busy}
          onPress={() => void generateBlueprint()}
        />
        {busy && !drawingSlotId && !expandingCardId && <Button label="停止生成" onPress={() => abort.current?.abort()} />}
      </View>
      {Boolean(error) && (
        <ThemedText accessibilityRole="alert" themeColor="error">
          {error}
        </ThemedText>
      )}

      {blueprint && (
        <View
          key={resultGeneration}
          ref={resultsRef}
          onLayout={() => {
            if (revealResults.current && resultsRef.current) {
              revealResults.current = false;
              onResultsReady?.(resultsRef.current);
            }
          }}
          style={[styles.results, { borderTopColor: theme.outlineVariant }]}
        >
          <View style={styles.block}>
            <ThemedText type="subtitle">{blueprint.title}</ThemedText>
            <ThemedText style={styles.prose}>{blueprint.summary}</ThemedText>
          </View>

          {blueprint.slots.filter((slot) => slot.afterAnchorId === null).map(renderSlotSection)}
          <View style={styles.addSlotRow}>
            <Button
              label="＋ 添加插槽"
              quiet
              disabled={busy}
              onPress={() => handleAddGapSlot(null)}
            />
          </View>

          {blueprint.anchors.map((anchor) => {
            const liveIndex = chapterIndexLookup.anchorIndex.get(anchor.id);
            const afterSlots = blueprint.slots.filter((slot) => slot.afterAnchorId === anchor.id);
            return (
              <View key={anchor.id} style={styles.anchorGroup}>
                <View style={[styles.anchorCard, { borderColor: theme.outlineVariant, backgroundColor: theme.surface }]}>
                  <View style={styles.row}>
                    <ThemedText type="code" themeColor="primary">
                      第{liveIndex ?? '?'}章
                    </ThemedText>
                    <ThemedText type="smallBold" themeColor="textSecondary" style={styles.flex}>
                      {anchor.label}
                    </ThemedText>
                    <Button
                      label="移除锚点"
                      quiet
                      disabled={busy || blueprint.anchors.length < 2}
                      onPress={() => handleRemoveAnchor(anchor.id)}
                    />
                  </View>
                  <TextInput
                    accessibilityLabel={`锚点${anchor.label}标题`}
                    value={anchor.chapter.title}
                    editable={!busy}
                    onChangeText={(title) => handleUpdateAnchor(anchor.id, { title })}
                    style={[inputStyle, styles.chapterTitle]}
                  />
                  <TextInput
                    accessibilityLabel={`锚点${anchor.label}情节`}
                    value={anchor.chapter.goal}
                    editable={!busy}
                    onChangeText={(goal) => handleUpdateAnchor(anchor.id, { goal })}
                    multiline
                    textAlignVertical="top"
                    style={[inputStyle, styles.compactInstructions]}
                  />
                </View>

                {afterSlots.map(renderSlotSection)}
                <View style={styles.addSlotRow}>
                  <Button
                    label="＋ 添加插槽"
                    quiet
                    disabled={busy}
                    onPress={() => handleAddGapSlot(anchor.id, anchor.label)}
                  />
                </View>
              </View>
            );
          })}

          <View style={styles.row}>
            <Button
              label={`预览并落定章纲（共 ${flattenedBlueprint.length} 章）`}
              primary
              disabled={busy || !flattenedBlueprint.length}
              onPress={handlePreviewBlueprint}
            />
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 20 },
  block: { gap: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  flex: { flex: 1, minWidth: 140 },
  field: { flex: 1, flexBasis: 180, gap: 8 },
  input: { borderWidth: 1, borderRadius: 5, padding: 12, minHeight: 48, fontFamily: Fonts.sans, fontSize: 16, lineHeight: 26 },
  button: { minHeight: 44, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderRadius: 5, justifyContent: 'center' },
  instructions: { minHeight: 118 },
  compactInstructions: { minHeight: 84 },
  scopeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 8 },
  scopeChoice: { flex: 1, minWidth: 200, minHeight: 44, justifyContent: 'center' },
  results: { borderTopWidth: 1, paddingTop: 22, gap: 18 },
  prose: { fontSize: 16, lineHeight: 28 },
  chapter: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 14, gap: 10 },
  chapterTitle: { flex: 1, minWidth: 160, fontFamily: Fonts.serif, fontWeight: '600' },
  anchorGroup: { gap: 12 },
  anchorCard: { borderWidth: 1, borderRadius: 8, padding: 14, gap: 10 },
  slotCard: { borderWidth: 1, borderStyle: 'dashed', borderRadius: 8, padding: 14, gap: 12 },
  slotHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  slotHeaderCopy: { flex: 1, gap: 4 },
  addSlotRow: { alignItems: 'flex-start' },
  insertedModule: { borderWidth: 1, borderRadius: 8, padding: 12, gap: 10 },
  candidateGrid: { gap: 12 },
  candidateCard: { borderWidth: 1, borderRadius: 8, padding: 14, gap: 10 },
  candidateSummary: { lineHeight: 22 },
  previewList: { gap: 8 },
  beatRow: { borderLeftWidth: 2, paddingLeft: 10, gap: 3 },
  beatBody: { lineHeight: 22 },
  chapterDetailBody: { gap: 6 },
  chapterGoalText: { fontSize: 15, lineHeight: 25 },
  editChapterStack: { gap: 8 },
});
