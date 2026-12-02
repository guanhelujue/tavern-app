export type NovelWorkspaceNavKey = 'chapters' | 'outline' | 'characters' | 'knowledge' | 'foreshadows' | 'import' | 'settings';
export type NovelWorkspaceNavItem = { key: NovelWorkspaceNavKey; label: string; path: string };

export const NOVEL_WORKSPACE_NAV_GROUPS: readonly { label: string; items: readonly NovelWorkspaceNavItem[] }[] = [
  { label: '写作', items: [{ key: 'chapters', label: '章节创作', path: '/novel/chapters/' }, { key: 'outline', label: '故事大纲', path: '/novel/world-outline/' }] },
  { label: '设定', items: [{ key: 'characters', label: '人物', path: '/novel/knowledge/characters/' }, { key: 'knowledge', label: '知识库', path: '/novel/knowledge/lore/' }, { key: 'foreshadows', label: '伏笔', path: '/novel/foreshadows/' }] },
  { label: '管理', items: [{ key: 'import', label: '导入资料', path: '/novel/import/' }, { key: 'settings', label: '作品设定', path: '/novel/edit/' }] },
];
export const NOVEL_WORKSPACE_NAV_ITEMS = NOVEL_WORKSPACE_NAV_GROUPS.flatMap(group => group.items);
