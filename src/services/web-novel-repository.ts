import type { Novel, NovelCharacterBiography, Message, NovelConversation, NovelSlotBook } from '@/types/tavern';
import type { SceneInspirationChatMessage } from '@/features/scene-inspiration/domain';

export type WebWorkspace = {
  novels: Novel[];
  novelConversations: Record<string, Message[]>;
  novelConversationMeta: Record<string, NovelConversation>;
  novelSlotBooks: Record<string, NovelSlotBook>;
  novelWorldSessions: Record<string, { messages: Message[]; meta: NovelConversation }>;
  novelInspirationChats: Record<string, SceneInspirationChatMessage[]>;
};
const DB_NAME = 'tavern-novel-repository-v1';
const STORES = ['novels', 'chapters', 'planning', 'biographies', 'sessions', 'meta'] as const;
type StoreName = typeof STORES[number];
const PLANNING = ['outline', 'outlineVersions', 'outlineProposals', 'chapterBackups', 'foreshadowings', 'audits', 'novelForecasts', 'novelContinuationPlans', 'novelBranches', 'novelStorySnapshots', 'novelGenerationJobs', 'novelRewriteAudits', 'novelStoryAnalysis', 'novelStoryFacts'] as const satisfies readonly (keyof Novel)[];
const SESSIONS = ['novelConversations', 'novelConversationMeta', 'novelSlotBooks', 'novelWorldSessions', 'novelInspirationChats'] as const;
const MARKER = 'web-novel-repository-v1';
let connection: Promise<IDBDatabase> | undefined;
const key = (...parts: string[]) => JSON.stringify(parts);

function db(): Promise<IDBDatabase> {
  if (connection) return connection;
  connection = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB 不可用，无法保存作品。')); return; }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => { for (const name of STORES) request.result.createObjectStore(name); };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); connection = undefined; };
      resolve(request.result);
    };
    request.onerror = () => { connection = undefined; reject(request.error); };
    request.onblocked = () => { connection = undefined; reject(new Error('IndexedDB 升级被其他标签页阻塞，请关闭其他标签页后重试。')); };
  });
  void connection.catch(() => { connection = undefined; });
  return connection;
}

function transaction(database: IDBDatabase, stores: readonly StoreName[], mode: IDBTransactionMode, task: (tx: IDBTransaction) => void) {
  return new Promise<void>((resolve, reject) => {
    const tx = database.transaction([...stores], mode);
    let failure: unknown;
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(failure ?? tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('IndexedDB transaction aborted.'));
    try { task(tx); } catch (error) { failure = error; tx.abort(); }
  });
}

function insertMissing(store: IDBObjectStore, id: string, value: unknown) {
  const read = store.getKey(id);
  read.onsuccess = () => { if (read.result === undefined) store.add(value, id); };
}

function metadata(novel: Novel): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...novel };
  delete copy.chapters;
  for (const field of PLANNING) delete copy[field];
  copy.cast = novel.cast?.map(({ biographies: _biographies, ...character }) => character);
  return copy;
}

function writeNovel(tx: IDBTransaction, novel: Novel, previous?: Novel, missingOnly = false) {
  const write = (store: StoreName, id: string, value: unknown) => missingOnly
    ? insertMissing(tx.objectStore(store), id, value) : tx.objectStore(store).put(value, id);
  const nextMetadata = metadata(novel);
  if (missingOnly || !previous) write('novels', novel.id, nextMetadata);
  else {
    const oldMetadata = metadata(previous);
    const changed = Object.keys({ ...oldMetadata, ...nextMetadata }).filter((field) => field !== 'cast'
      ? oldMetadata[field] !== nextMetadata[field] : previous.cast !== novel.cast);
    if (changed.length) {
      const read = tx.objectStore('novels').get(novel.id);
      read.onsuccess = () => {
        const merged = read.result ? { ...read.result } : { ...nextMetadata };
        if (read.result) {
          for (const field of changed) {
            if (field in nextMetadata) merged[field] = nextMetadata[field]; else delete merged[field];
          }
        }
        tx.objectStore('novels').put(merged, novel.id);
      };
    }
  }
  if (novel.chapters !== previous?.chapters) {
    const old = new Map(previous?.chapters?.map((chapter) => [chapter.id, chapter]));
    for (const chapter of novel.chapters ?? []) {
      if (chapter !== old.get(chapter.id)) write('chapters', key(novel.id, chapter.id), { novelId: novel.id, chapter });
      old.delete(chapter.id);
    }
    if (!missingOnly) for (const id of old.keys()) tx.objectStore('chapters').delete(key(novel.id, id));
  }
  for (const field of PLANNING) if (novel[field] !== previous?.[field]) {
    if (novel[field] !== undefined) write('planning', key(novel.id, field), { novelId: novel.id, field, value: novel[field] });
    else if (!missingOnly) tx.objectStore('planning').delete(key(novel.id, field));
  }
}

function writeSessions(tx: IDBTransaction, previous: Partial<WebWorkspace>, next: Partial<WebWorkspace>, missingOnly = false) {
  for (const domain of SESSIONS) {
    if (!(domain in next)) continue;
    const before = previous[domain] ?? {};
    const after = next[domain] ?? {};
    const store = tx.objectStore('sessions');
    for (const [scopeId, value] of Object.entries(after)) if (value !== before[scopeId]) {
      const row = { scopeId, domain, value };
      if (missingOnly) insertMissing(store, key(domain, scopeId), row); else store.put(row, key(domain, scopeId));
    }
    if (!missingOnly) for (const scopeId of Object.keys(before)) if (!(scopeId in after)) store.delete(key(domain, scopeId));
  }
}

export async function loadWorkspace(): Promise<WebWorkspace> {
  const workspace: WebWorkspace = { novels: [], novelConversations: {}, novelConversationMeta: {}, novelSlotBooks: {}, novelWorldSessions: {}, novelInspirationChats: {} };
  const rows: Partial<Record<StoreName, Record<string, any>[]>> = {};
  await transaction(await db(), ['novels', 'chapters', 'planning', 'sessions'], 'readonly', (tx) => {
    for (const name of ['novels', 'chapters', 'planning', 'sessions'] as const) {
      const read = tx.objectStore(name).getAll();
      read.onsuccess = () => { rows[name] = read.result; };
    }
  });
  workspace.novels = (rows.novels ?? []) as Novel[];
  const novels = new Map(workspace.novels.map((novel) => [novel.id, novel]));
  for (const novel of novels.values()) novel.chapters = [];
  for (const row of rows.chapters ?? []) novels.get(row.novelId)?.chapters?.push(row.chapter);
  for (const novel of novels.values()) novel.chapters?.sort((a, b) => a.index - b.index);
  for (const row of rows.planning ?? []) { const novel = novels.get(row.novelId); if (novel) Object.assign(novel, { [row.field]: row.value }); }
  for (const row of rows.sessions ?? []) {
    if (SESSIONS.includes(row.domain)) Object.assign(workspace[row.domain as typeof SESSIONS[number]], { [row.scopeId]: row.value });
  }
  return workspace;
}

export async function migrateWorkspaceSnapshot(snapshot: Partial<WebWorkspace>) {
  await transaction(await db(), STORES, 'readwrite', (tx) => {
    const marker = tx.objectStore('meta').get(MARKER);
    marker.onsuccess = () => {
      if (marker.result?.status === 'validated') return;
      for (const novel of snapshot.novels ?? []) {
        writeNovel(tx, novel, undefined, true);
        for (const character of novel.cast ?? []) {
          if (!character.biographies?.length) continue;
          insertMissing(tx.objectStore('biographies'), key(novel.id, character.id), {
            novelId: novel.id, characterId: character.id, value: character.biographies,
          });
        }
      }
      writeSessions(tx, {}, snapshot, true);
      tx.objectStore('meta').put({ status: 'validated', migratedAt: new Date().toISOString() }, MARKER);
    };
  });
}

function deleteNovelInTransaction(tx: IDBTransaction, novelId: string) {
  tx.objectStore('novels').delete(novelId);
  for (const store of ['chapters', 'planning', 'biographies', 'sessions'] as const) {
    const read = tx.objectStore(store).openCursor();
    read.onsuccess = () => {
      const cursor = read.result;
      if (!cursor) return;
      const row = cursor.value;
      if (row.novelId === novelId || row.scopeId === novelId || row.scopeId?.startsWith(novelId + '::')) cursor.delete();
      cursor.continue();
    };
  }
}

export async function commitWorkspacePatch(previous: Partial<WebWorkspace>, next: Partial<WebWorkspace>) {
  await transaction(await db(), STORES, 'readwrite', (tx) => {
    const before = new Map(previous.novels?.map((novel) => [novel.id, novel]));
    for (const novel of next.novels ?? []) if (novel !== before.get(novel.id)) writeNovel(tx, novel, before.get(novel.id));
    if (next.novels) for (const id of before.keys()) if (!next.novels.some((novel) => novel.id === id)) deleteNovelInTransaction(tx, id);
    writeSessions(tx, previous, next);
  });
}

export async function deleteNovelWorkspace(novelId: string) {
  await transaction(await db(), STORES, 'readwrite', (tx) => deleteNovelInTransaction(tx, novelId));
}

export async function readWebBiographies(novelId: string, characterId: string): Promise<NovelCharacterBiography[] | undefined> {
  let value: NovelCharacterBiography[] | undefined;
  await transaction(await db(), ['biographies'], 'readonly', (tx) => {
    const request = tx.objectStore('biographies').get(key(novelId, characterId));
    request.onsuccess = () => { value = request.result?.value; };
  });
  return value;
}

export async function writeWebBiographies(novelId: string, characterId: string, value: NovelCharacterBiography[], missingOnly = false) {
  await transaction(await db(), ['biographies'], 'readwrite', (tx) => {
    const row = { novelId, characterId, value };
    if (missingOnly) insertMissing(tx.objectStore('biographies'), key(novelId, characterId), row);
    else tx.objectStore('biographies').put(row, key(novelId, characterId));
  });
}

export async function deleteWebBiographies(novelId: string, characterId?: string) {
  await transaction(await db(), ['biographies'], 'readwrite', (tx) => {
    if (characterId) tx.objectStore('biographies').put({ novelId, characterId, value: [] }, key(novelId, characterId));
    else {
      const read = tx.objectStore('biographies').openCursor();
      read.onsuccess = () => { const cursor = read.result; if (!cursor) return; if (cursor.value.novelId === novelId) cursor.delete(); cursor.continue(); };
    }
  });
}

export async function migrateWebBiographyCollections(novelId: string, collections: Record<string, NovelCharacterBiography[]>) {
  await transaction(await db(), ['biographies', 'meta'], 'readwrite', (tx) => {
    const id = key('biography-migration', novelId);
    const marker = tx.objectStore('meta').getKey(id);
    marker.onsuccess = () => {
      if (marker.result !== undefined) return;
      for (const [characterId, value] of Object.entries(collections)) {
        insertMissing(tx.objectStore('biographies'), key(novelId, characterId), { novelId, characterId, value });
      }
      tx.objectStore('meta').put({ status: 'validated' }, id);
    };
  });
}

export async function replaceWebBiographyCollections(novelId: string, collections: Record<string, NovelCharacterBiography[]>) {
  await transaction(await db(), ['biographies'], 'readwrite', (tx) => {
    const store = tx.objectStore('biographies');
    const read = store.openCursor();
    read.onsuccess = () => {
      const cursor = read.result;
      if (!cursor) return;
      if (cursor.value.novelId === novelId && !(cursor.value.characterId in collections)) cursor.delete();
      cursor.continue();
    };
    for (const [characterId, value] of Object.entries(collections)) store.put({ novelId, characterId, value }, key(novelId, characterId));
  });
}
