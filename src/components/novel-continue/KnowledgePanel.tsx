import { useMemo, useState } from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";

import { WorkbenchPanel } from "@/components/novel-continue/WorkbenchPanel";
import { ThemedText } from "@/components/themed-text";
import { Spacing } from "@/constants/theme";
import { useTheme } from "@/hooks/use-theme";
import {
  dedupeCharactersInAnalysis,
  normalizeAnalysisEntityIds,
} from "@/services/novel-story-state";
import { useTavernStore } from "@/store/tavern-store";
import type {
  NovelPlotThread,
  NovelStoryAnalysis,
  NovelTimelineEvent,
} from "@/types/tavern";

type KnowledgeSection = "plots" | "events" | "facts";

const PLOT_KIND_LABEL: Record<NovelPlotThread["kind"], string> = {
  main: "主线",
  sub: "支线",
  arc: "情感弧",
};

const TIMELINE_TYPE_LABEL: Record<NovelTimelineEvent["type"], string> = {
  timeline: "事件",
  location: "地点",
  faction: "势力",
  item: "物品",
  resource: "资源",
};

/** 只读展示状态分析生成的剧情线与事件资料；正式设定统一进入各自知识页。 */
export function KnowledgePanel({ novelId }: { novelId: string }) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const mobile = width < 600;
  const novel = useTavernStore((state) =>
    state.novels.find((item) => item.id === novelId),
  );
  const [section, setSection] = useState<KnowledgeSection>("plots");
  const analysis = useMemo(() => {
    if (!novel?.novelStoryAnalysis) {
      return null;
    }
    return normalizeAnalysisEntityIds(
      dedupeCharactersInAnalysis(novel.novelStoryAnalysis),
    );
  }, [novel]);
  const finalChapterIndexes = new Set((novel?.chapters ?? [])
    .filter((chapter) => chapter.status === "final").map((chapter) => chapter.index));

  return (
    <WorkbenchPanel
      title="剧情资料"
      subtitle="查看定稿章节提取的剧情线、事件与世界事实。"
    >
      <View
        style={[
          [styles.segmentRow, mobile && styles.mobileSegmentRow],
          { backgroundColor: theme.backgroundElement },
        ]}
      >
        {(
          [
            ["plots", "剧情"],
            ["events", "事件"],
            ["facts", "世界事实"],
          ] as const
        ).map(([key, label]) => {
          const active = section === key;
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => setSection(key)}
              style={[
                styles.segmentItem,
                active && {
                  backgroundColor: theme.surface,
                  borderColor: theme.accent,
                },
              ]}
            >
              <ThemedText
                type="smallBold"
                themeColor={active ? "accent" : "textMuted"}
              >
                {label}
              </ThemedText>
            </Pressable>
          );
        })}
      </View>

      {!analysis ? (
        <View style={styles.emptyBlock}>
          <ThemedText type="small" themeColor="textMuted">
            还没有剧情资料。章节定稿后可在这里查看提取的记录。
          </ThemedText>
        </View>
      ) : section === "plots" ? (
        <PlotSection analysis={analysis} />
      ) : section === "events" ? (
        <EventSection analysis={analysis} finalChapterIndexes={finalChapterIndexes} />
      ) : analysis.worldFacts.length ? (
        <View style={styles.section}>
          {analysis.worldFacts.map(fact => <View key={fact.id} style={[styles.listCard, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
            <View style={styles.listRowHeader}>
              <ThemedText type="smallBold" style={styles.listTitle}>{fact.subject}</ThemedText>
              {fact.stale ? <TagChip label="来源待核实" /> : fact.canon ? <TagChip label="已定稿" /> : null}
            </View>
            <ThemedText>{fact.content}</ThemedText>
            <ThemedText type="small" themeColor="textMuted">
              {fact.sourceChapter ? `来源 · 第 ${fact.sourceChapter} 章` : "全书性设定"}{fact.validUntilChapter != null ? ` · 有效至第 ${fact.validUntilChapter} 章` : ""}
            </ThemedText>
          </View>)}
        </View>
      ) : (
        <EmptyHint text="暂无从定稿章节提取的世界事实。" />
      )}
    </WorkbenchPanel>
  );
}

function PlotSection({ analysis }: { analysis: NovelStoryAnalysis }) {
  const theme = useTheme();

  if (analysis.plotThreads.length === 0) {
    return <EmptyHint text="暂无剧情线记录。" />;
  }

  return (
    <View style={styles.section}>
      {analysis.plotThreads.map((thread) => (
        <View
          key={thread.id}
          style={[
            styles.listCard,
            {
              backgroundColor: theme.backgroundElement,
              borderColor: theme.border,
            },
          ]}
        >
          <View style={styles.listRowHeader}>
            <ThemedText
              type="smallBold"
              numberOfLines={1}
              style={styles.listTitle}
            >
              {thread.title}
            </ThemedText>
            <TagChip label={PLOT_KIND_LABEL[thread.kind] ?? thread.kind} />
          </View>
          <ThemedText type="small" themeColor="textMuted">
            {thread.description}
          </ThemedText>
          <View
            style={[
              styles.progressBlock,
              {
                backgroundColor: theme.backgroundSelected,
                borderColor: theme.border,
              },
            ]}
          >
            <ThemedText type="smallBold">当前进度</ThemedText>
            <ThemedText type="small" themeColor="textMuted">
              {thread.progress || "（未推进）"}
            </ThemedText>
            <ThemedText type="small" themeColor="textMuted">
              起于第 {thread.startChapter} 章
            </ThemedText>
          </View>
        </View>
      ))}
    </View>
  );
}

function EventSection({
  analysis,
  finalChapterIndexes,
}: {
  analysis: NovelStoryAnalysis;
  finalChapterIndexes: Set<number>;
}) {
  const theme = useTheme();
  const misaligned = analysis.chapterSummaries.some((row) => !finalChapterIndexes.has(row.chapter));
  const timeline = useMemo(
    () => [...analysis.timeline].sort((a, b) => a.chapter - b.chapter),
    [analysis.timeline],
  );
  const summaries = useMemo(
    () => [...analysis.chapterSummaries].sort((a, b) => a.chapter - b.chapter),
    [analysis.chapterSummaries],
  );

  return (
    <View style={styles.section}>
      {misaligned ? (
        <View
          style={[
            styles.warningCard,
            {
              backgroundColor: theme.backgroundSelected,
              borderColor: theme.border,
            },
          ]}
        >
          <ThemedText type="smallBold" themeColor="accent">
            章节编号异常
          </ThemedText>
          <ThemedText type="small" themeColor="textMuted">
            已有摘要的章节编号与定稿记录不一致，请对照原文章节核实。
          </ThemedText>
        </View>
      ) : null}

      {summaries.length > 0 ? (
        <>
          <ThemedText type="smallBold">章节摘要</ThemedText>
          {summaries.map((row) => (
            <View
              key={row.chapter}
              style={[
                styles.listCard,
                {
                  backgroundColor: theme.backgroundElement,
                  borderColor: theme.border,
                },
              ]}
            >
              <ThemedText type="smallBold">
                第 {row.chapter} 章 {row.title}
              </ThemedText>
              <ThemedText type="small" themeColor="textMuted">
                {row.events}
              </ThemedText>
              {row.stateChanges ? (
                <ThemedText type="small" themeColor="textMuted">
                  章末：{row.stateChanges}
                </ThemedText>
              ) : null}
              {row.hookActivity ? (
                <ThemedText type="small" themeColor="textMuted">
                  伏笔：{row.hookActivity}
                </ThemedText>
              ) : null}
              {row.mood ? <TagChip label={`基调 ${row.mood}`} /> : null}
            </View>
          ))}
        </>
      ) : null}

      {timeline.length > 0 ? (
        <>
          <ThemedText type="smallBold">时间线（{timeline.length}）</ThemedText>
          {timeline.map((event) => (
            <View
              key={event.id}
              style={[
                styles.listCard,
                {
                  backgroundColor: theme.backgroundElement,
                  borderColor: theme.border,
                },
              ]}
            >
              <View style={styles.listRowHeader}>
                <ThemedText
                  type="smallBold"
                  numberOfLines={1}
                  style={styles.listTitle}
                >
                  {event.subject}
                </ThemedText>
                <View style={styles.tagGroup}>
                  <TagChip
                    label={TIMELINE_TYPE_LABEL[event.type] ?? event.type}
                  />
                  <TagChip label={`第${event.chapter}章`} />
                </View>
              </View>
              <ThemedText type="small" themeColor="textMuted">
                {event.event}
              </ThemedText>
            </View>
          ))}
        </>
      ) : null}

      {timeline.length === 0 && summaries.length === 0 ? (
        <EmptyHint text="暂无事件记录。" />
      ) : null}
    </View>
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <ThemedText type="small" themeColor="textMuted">
      {text}
    </ThemedText>
  );
}

function TagChip({ label }: { label: string }) {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.tagChip,
        {
          backgroundColor: theme.backgroundSelected,
          borderColor: theme.border,
        },
      ]}
    >
      <ThemedText type="small" themeColor="textMuted">
        {label}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: Spacing.two },
  segmentRow: { flexDirection: "row", borderRadius: 12, padding: 3, gap: 4 },
  mobileSegmentRow: { minHeight: 48, padding: 4 },
  segmentItem: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "transparent",
  },
  emptyBlock: { gap: 12 },
  listCard: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.two,
    gap: 4,
  },
  listRowHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.two,
  },
  listTitle: { flex: 1 },
  tagGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 4,
  },
  tagChip: {
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  progressBlock: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.two,
    gap: 2,
  },
  warningCard: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.two,
    gap: 4,
  },
});
