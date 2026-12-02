import { create } from 'zustand';

import { useTavernStore } from './tavern-store';
import type { Novel } from '@/types/tavern';

export type NovelLibraryEntry = Pick<Novel, 'id' | 'name' | 'worldName' | 'shortIntro' | 'detailedIntro' | 'coverImageUri' | 'isDraft' | 'updatedAt'> & {
  chapterCount: number;
};

type LibraryState = { entries: NovelLibraryEntry[] };

const project = (novel: Novel): NovelLibraryEntry => ({
  id: novel.id,
  name: novel.name,
  worldName: novel.worldName,
  shortIntro: novel.shortIntro,
  detailedIntro: novel.detailedIntro,
  coverImageUri: novel.coverImageUri,
  isDraft: novel.isDraft,
  updatedAt: novel.updatedAt,
  chapterCount: novel.chapters?.length ?? 0,
});

const same = (a: NovelLibraryEntry, b: NovelLibraryEntry) =>
  a.id === b.id && a.name === b.name && a.worldName === b.worldName && a.shortIntro === b.shortIntro &&
  a.detailedIntro === b.detailedIntro && a.coverImageUri === b.coverImageUri && a.isDraft === b.isDraft &&
  a.updatedAt === b.updatedAt && a.chapterCount === b.chapterCount;

const initialEntries = useTavernStore.getState().novels.map(project);
export const useNovelLibraryStore = create<LibraryState>(() => ({ entries: initialEntries }));

let previousNovels = useTavernStore.getState().novels;
useTavernStore.subscribe((state) => {
  if (state.novels === previousNovels) return;
  previousNovels = state.novels;
  const previous = useNovelLibraryStore.getState().entries;
  const next = state.novels.map((novel, index) => {
    const projected = project(novel);
    return previous[index] && same(previous[index], projected) ? previous[index] : projected;
  });
  if (next.length === previous.length && next.every((entry, index) => entry === previous[index])) return;
  useNovelLibraryStore.setState({ entries: next });
});

