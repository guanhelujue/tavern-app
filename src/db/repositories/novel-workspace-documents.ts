import type { SQLiteDatabase } from 'expo-sqlite';

export async function readNovelWorkspaceDocuments(db: SQLiteDatabase, novelId: string, kind?: string) {
  const rows = await db.getAllAsync<{ kind: string; scopeId: string; contentJson: string }>(
    `SELECT kind, scope_id AS scopeId, content_json AS contentJson FROM novel_workspace_documents WHERE novel_id = ? ${kind ? 'AND kind = ?' : ''}`,
    ...(kind ? [novelId, kind] : [novelId]),
  );
  return rows.map((row) => { try { return { ...row, content: JSON.parse(row.contentJson) }; } catch { throw new Error(`作品 ${novelId} 的 workspace 文档损坏。`); } });
}

export async function writeNovelWorkspaceDocument(db: SQLiteDatabase, novelId: string, kind: string, scopeId: string, content: unknown) {
  await db.runAsync('INSERT INTO novel_workspace_documents (novel_id, kind, scope_id, content_json) VALUES (?, ?, ?, ?) ON CONFLICT(novel_id, kind, scope_id) DO UPDATE SET content_json=excluded.content_json', novelId, kind, scopeId, JSON.stringify(content));
}

export async function deleteNovelWorkspaceDocuments(db: SQLiteDatabase, novelId: string, kind?: string) {
  await db.runAsync(`DELETE FROM novel_workspace_documents WHERE novel_id = ? ${kind ? 'AND kind = ?' : ''}`, ...(kind ? [novelId, kind] : [novelId]));
}
