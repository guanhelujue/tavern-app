import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTavernStore } from './tavern-store';
import { useNovelLibraryStore } from './novel-library-store';
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (v: Record<string, unknown>) => v.web ?? v.default }, AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) }, InteractionManager: { runAfterInteractions: (task: () => void) => task() }, NativeModules: {}, Alert: { alert: vi.fn() }, Linking: { openURL: vi.fn() }, Dimensions: { get: vi.fn(() => ({ width: 1200, height: 800 })) }, StyleSheet: { create: (v: unknown) => v } }));
vi.mock('@/store/tavern-store', async () => {
  const { create } = await import('zustand');
  return { useTavernStore: create(() => ({ novels: [] })) };
});

const novel = (overrides = {}) => ({ id: 'book', name: '书', worldName: '世界', shortIntro: '', detailedIntro: '', updatedAt: '1', chapters: [{ id: 'c', content: '' }], ...overrides } as never);

describe('novel library projection', () => {
  beforeEach(() => {
    useTavernStore.setState({ novels: [novel()] });
  });
  it('keeps identity for progress and chapter body changes, updates projection fields', () => {
    const first = useNovelLibraryStore.getState().entries;
    useTavernStore.setState({ novels: [novel({ novelGenerationJobs: [{ status: 'running' }], chapters: [{ id: 'c', content: '正文' }] })] });
    expect(useNovelLibraryStore.getState().entries).toBe(first);
    useTavernStore.setState({ novels: [novel({ name: '新书' })] });
    expect(useNovelLibraryStore.getState().entries).not.toBe(first);
    expect(useNovelLibraryStore.getState().entries[0]).not.toBe(first[0]);
  });
});
