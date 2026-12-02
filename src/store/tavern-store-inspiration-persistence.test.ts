import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Novel } from '@/types/tavern';
import type { SceneInspirationChatMessage } from '@/features/scene-inspiration/domain';

const novel = (id: string) => ({ id, name: id, cast: [], chapters: [] } as unknown as Novel);

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
});

describe('novel inspiration chat persistence', () => {
  it('stores, reloads, and deletes per-novel inspiration messages as an entity', async () => {
    const repo = await import('@/services/web-novel-repository');
    const message: SceneInspirationChatMessage = { id: 'm1', role: 'user', content: '雾港的雨夜' };
    await repo.commitWorkspacePatch({}, { novels: [novel('book')], novelInspirationChats: { book: [message] } });
    expect((await repo.loadWorkspace()).novelInspirationChats.book).toEqual([message]);
    const before = await repo.loadWorkspace();
    await repo.commitWorkspacePatch(before, { ...before, novelInspirationChats: {} });
    expect((await repo.loadWorkspace()).novelInspirationChats).toEqual({});
  });
});
