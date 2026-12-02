import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { NovelOutline } from '@/types/tavern';

(globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ = false;
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: vi.fn(async () => null), setItem: vi.fn(async () => undefined), removeItem: vi.fn(async () => undefined) } }));
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (values: Record<string, unknown>) => values.web ?? values.default }, AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) }, InteractionManager: { runAfterInteractions: (task: () => void) => task() }, NativeModules: {}, Alert: { alert: vi.fn() }, Linking: { openURL: vi.fn() }, Dimensions: { get: vi.fn(() => ({ width: 1200, height: 800 })) }, StyleSheet: { create: (value: unknown) => value } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: vi.fn(async () => null), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('expo-sharing', () => ({ isAvailableAsync: vi.fn(async () => false), shareAsync: vi.fn() }));
vi.mock('expo-file-system/legacy', () => ({ EncodingType: { UTF8: 'utf8' }, cacheDirectory: null, documentDirectory: null }));
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: vi.fn(), MediaTypeOptions: {} }));
vi.mock('expo-media-library', () => ({ Asset: {}, requestPermissionsAsync: vi.fn() }));
vi.mock('@/db/migration-coordinator', () => ({ runMigrationCoordinator: vi.fn(async () => ({ status: 'web-fallback' })) }));
vi.mock('expo-sqlite', () => ({ openDatabaseSync: vi.fn(), openDatabaseAsync: vi.fn() }));

function outline(summary: string, rootTitle: string, rootGoal: string): NovelOutline {
  return {
    summary,
    updatedAt: '2026-01-01T00:00:00.000Z',
    chapters: [{ index: 1, title: rootTitle, goal: rootGoal }],
    volumes: [{ id: 'v1', title: '第一卷', summary: '卷方向', chapters: [{ index: 5, title: '卷内章', goal: '保留卷内计划' }] }],
  };
}

function makeNovel(outlineValue: NovelOutline) {
  return {
    id: 'ungrouped-outline-test', name: '根章节测试', createdAt: '', updatedAt: '',
    systemPrompt: '', writingStyle: '', chapters: [], cast: [], characterDossiers: [], loreEntries: [], foreshadowings: [], audits: [],
    outline: outlineValue, outlineVersions: [], outlineProposals: [], novelGenerationJobs: [],
  } as any;
}

describe('store root-level outline chapters', () => {
  let useTavernStore: any;

  beforeEach(async () => {
    ({ useTavernStore } = await import('./tavern-store'));
    useTavernStore.setState({ novels: [makeNovel(outline('旧主线', '旧章', '旧目标'))] });
  });

  it('saves root chapters and snapshots an isolated outline version', () => {
    const next = outline('新主线', '新章', '新目标');
    useTavernStore.getState().saveNovelOutlineAtScope('ungrouped-outline-test', 'novel', next, '保存根章节');

    next.chapters![0].title = '外部修改';
    const saved = useTavernStore.getState().novels[0];
    expect(saved.outline.chapters[0].title).toBe('新章');
    expect(saved.outlineVersions).toHaveLength(1);
    expect(saved.outlineVersions[0].outline.chapters[0].title).toBe('新章');
  });

  it('accepts root revise and append proposals without a target volume', () => {
    const reviseId = useTavernStore.getState().saveNovelOutlineProposal('ungrouped-outline-test', {
      scopeId: 'novel', operation: 'revise', targetChapterIndexes: [1], prompt: '修改根章',
      candidateOutline: { ...outline('主线', '改写章', '改写目标'), chapters: [{ index: 1, title: '改写章', goal: '改写目标' }, { index: 2, title: '保留章', goal: '保留目标' }] },
    });
    expect(reviseId).toBeTruthy();
    expect(useTavernStore.getState().acceptNovelOutlineProposal('ungrouped-outline-test', reviseId).ok).toBe(true);

    const appendId = useTavernStore.getState().saveNovelOutlineProposal('ungrouped-outline-test', {
      scopeId: 'novel', operation: 'append', prompt: '追加根章',
      candidateOutline: { ...outline('主线', '改写章', '改写目标'), chapters: [{ index: 1, title: '改写章', goal: '改写目标' }, { index: 2, title: '追加章', goal: '追加目标' }] },
    });
    expect(appendId).toBeTruthy();
    expect(useTavernStore.getState().acceptNovelOutlineProposal('ungrouped-outline-test', appendId).ok).toBe(true);

    const chapters = useTavernStore.getState().novels[0].outline.chapters;
    expect(chapters.map((chapter: any) => chapter.title)).toEqual(['改写章', '追加章']);
    expect(useTavernStore.getState().novels[0].outline.volumes[0].chapters).toEqual([{ index: 5, title: '卷内章', goal: '保留卷内计划' }]);
  });

  it('restores an older root-chapter version through a proposal', () => {
    const store = useTavernStore.getState();
    store.saveNovelOutlineAtScope('ungrouped-outline-test', 'novel', outline('第一版', '旧章', '旧目标'), '第一版');
    store.saveNovelOutlineAtScope('ungrouped-outline-test', 'novel', outline('第二版', '新章', '新目标'), '第二版');
    const saved = useTavernStore.getState().novels[0];
    const old = saved.outlineVersions[0].outline;
    const proposalId = useTavernStore.getState().saveNovelOutlineProposal('ungrouped-outline-test', { scopeId: 'novel', operation: 'create', prompt: '恢复旧版本', candidateOutline: old });
    expect(proposalId).toBeTruthy();
    expect(useTavernStore.getState().acceptNovelOutlineProposal('ungrouped-outline-test', proposalId).ok).toBe(true);
    expect(useTavernStore.getState().novels[0].outline.chapters[0].title).toBe('旧章');
    expect(useTavernStore.getState().novels[0].outline.summary).toBe('第一版');
  });

  it('does not let a historical world-scoped proposal overwrite the root outline', () => {
    const root = useTavernStore.getState().novels[0].outline;
    useTavernStore.setState((state: any) => ({
      novels: state.novels.map((novel: any) => ({
        ...novel,
        outlineProposals: [{
          id: 'old-world-proposal', scopeId: 'world-old', operation: 'create', prompt: '旧世界提案',
          baseHash: 'irrelevant', patch: { op: 'replace_outline', outline: outline('错误覆盖', '错误章', '错误目标'), beforeHash: 'irrelevant' },
          status: 'pending', createdAt: '', updatedAt: '',
        }],
      })),
    }));
    expect(useTavernStore.getState().acceptNovelOutlineProposal('ungrouped-outline-test', 'old-world-proposal')).toEqual({ ok: false, reason: 'invalid' });
    expect(useTavernStore.getState().novels[0].outline).toEqual(root);
  });
});
