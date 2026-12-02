import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Novel, NovelChapter, NovelConversation, NovelSlotBook } from '@/types/tavern';

const novel = (id: string, overrides: Partial<Novel> = {}) => ({ id, name: id, cast: [], chapters: [], ...overrides }) as Novel;
const chapter = (id: string, content: string) => ({ id, index: 1, content, status: 'draft' }) as NovelChapter;
beforeEach(() => { vi.resetModules(); vi.stubGlobal('indexedDB', new IDBFactory()); });

describe('web entity repository', () => {
  it('migrates once, preserves newer entities and never resurrects deleted entities', async () => {
    const repo = await import('./web-novel-repository');
    await repo.commitWorkspacePatch({}, { novels: [novel('one', { name: 'new', chapters: [chapter('c', 'new body')] })] });
    await repo.migrateWorkspaceSnapshot({ novels: [novel('one', { name: 'old', chapters: [chapter('c', 'old body'), chapter('extra', 'archive')] })] });
    let workspace = await repo.loadWorkspace();
    expect(workspace.novels[0].name).toBe('new');
    expect(workspace.novels[0].chapters?.map(c => c.content)).toEqual(['new body', 'archive']);
    await repo.deleteNovelWorkspace('one');
    await repo.migrateWorkspaceSnapshot({ novels: [novel('one')] });
    workspace = await repo.loadWorkspace();
    expect(workspace.novels).toEqual([]);
  });

  it('persists actual planning domains and deletes removed chapters and session scopes', async () => {
    const repo = await import('./web-novel-repository');
    const first = novel('one', { chapters: [chapter('a', 'first')], foreshadowings: [] });
    await repo.commitWorkspacePatch({}, { novels: [first], novelSlotBooks: { 'one::world': { activeSlotId: 's' } as NovelSlotBook } });
    const before = await repo.loadWorkspace();
    const next = { ...before, novels: [{ ...before.novels[0], chapters: [chapter('b', 'second')], foreshadowings: undefined }], novelSlotBooks: {} };
    await repo.commitWorkspacePatch(before, next);
    const after = await repo.loadWorkspace();
    expect(after.novels[0].chapters?.map(c => c.id)).toEqual(['b']);
    expect(after.novels[0].foreshadowings).toBeUndefined();
    expect(after.novelSlotBooks).toEqual({});
  });

  it('rolls back earlier writes when a later value cannot be cloned', async () => {
    const repo = await import('./web-novel-repository');
    const invalid = { ...novel('invalid'), name: () => 'invalid' } as unknown as Novel;
    await expect(repo.commitWorkspacePatch({}, { novels: [novel('valid'), invalid] })).rejects.toThrow();
    expect((await repo.loadWorkspace()).novels).toEqual([]);
  });

  it('merges disjoint queued metadata changes without restoring an old field', async () => {
    const repo = await import('./web-novel-repository');
    const base = novel('one', { name: 'old', shortIntro: 'old' });
    await repo.commitWorkspacePatch({}, { novels: [base] });
    await Promise.all([
      repo.commitWorkspacePatch({ novels: [base] }, { novels: [{ ...base, name: 'renamed' }] }),
      repo.commitWorkspacePatch({ novels: [base] }, { novels: [{ ...base, shortIntro: 'new intro' }] }),
    ]);
    expect((await repo.loadWorkspace()).novels[0]).toMatchObject({ name: 'renamed', shortIntro: 'new intro' });
  });

  it('writes complete metadata when a diff patch arrives for a novel not yet stored in IndexedDB', async () => {
    const repo = await import('./web-novel-repository');
    const base = novel('missing', { name: '未迁移作品', playerName: '沈砚舟', shortIntro: '旧简介' });
    await repo.commitWorkspacePatch({ novels: [base] }, { novels: [{ ...base, shortIntro: '新简介' }] });
    expect((await repo.loadWorkspace()).novels[0]).toMatchObject({
      id: 'missing',
      name: '未迁移作品',
      playerName: '沈砚舟',
      shortIntro: '新简介',
    });
  });

  it('deletes child sessions and biographies together with their novel', async () => {
    const repo = await import('./web-novel-repository');
    await repo.commitWorkspacePatch({}, { novels: [novel('one')], novelWorldSessions: { 'one::world': { messages: [], meta: {} as NovelConversation } } });
    await repo.writeWebBiographies('one', 'character', [{ id: 'bio', content: 'body' } as never]);
    await repo.deleteNovelWorkspace('one');
    expect((await repo.loadWorkspace()).novelWorldSessions).toEqual({});
    expect(await repo.readWebBiographies('one', 'character')).toBeUndefined();
  });
});
