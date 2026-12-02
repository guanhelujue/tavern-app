import { describe, expect, it, vi } from 'vitest';
import { createPartitionedStore } from './create-partitioned-store';

describe('separate state ownership', () => {
  it('retains settings whose legacy snapshot used a different key', async () => {
    const setItem = vi.fn(async () => {});
    const store = createPartitionedStore(() => ({ legacyWorldbook: ['rule'], progress: 0 }), {
      name: 'legacy', storage: { getItem: async () => null, setItem, removeItem: async () => {} },
      partialize: (state) => ({ worldbookEntries: state.legacyWorldbook }),
    }, { settings: ['legacyWorldbook'], workspace: [] });
    await store.persist.rehydrate();
    store.setState({ legacyWorldbook: ['new rule'] });
    expect(setItem.mock.calls[0]).toEqual(['tavern-settings-v1', { state: { legacyWorldbook: ['new rule'] }, version: undefined }]);
  });
  it('never serializes settings for workspace or runtime updates', async () => {
    const setItem = vi.fn(async () => {});
    const partialize = vi.fn((state: { theme: string; novel: string; progress: number }) => state);
    const store = createPartitionedStore(() => ({ theme: 'dark', novel: '', progress: 0 }), {
      name: 'legacy', storage: { getItem: async () => null, setItem, removeItem: async () => {} }, partialize,
    }, { settings: ['theme'], workspace: ['novel'] });
    await store.persist.rehydrate();
    const notify = vi.fn();
    store.subscribe(notify);
    store.setState({ progress: 0.5, novel: 'one' });
    expect(setItem).not.toHaveBeenCalled();
    expect(partialize).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    store.setState({ theme: 'light' });
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem.mock.calls[0]).toEqual(['tavern-settings-v1', { state: { theme: 'light' }, version: undefined }]);
    expect(store.workspaceStore.getState()).toEqual({ novel: 'one' });
    expect(store.runtimeStore.getState()).toEqual({ progress: 0.5 });
  });
});
