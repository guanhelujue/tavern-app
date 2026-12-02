import type { ReactNode } from 'react';
import { useGlobalSearchParams } from 'expo-router';
import { NovelWorkspaceProvider } from '@/components/novel-workspace/NovelWorkspaceContext';
import { useTavernStore } from '@/store/tavern-store';

// Native screens keep their existing navigation and safe-area hierarchy.
export function DesktopAppShell({ children }: { children: ReactNode }) {
  const params = useGlobalSearchParams<{ novelId?: string | string[] }>();
  const novelId = Array.isArray(params.novelId) ? params.novelId[0] : params.novelId;
  const novel = useTavernStore((state) => state.novels.find((item) => item.id === novelId));
  return <NovelWorkspaceProvider key={novelId ?? 'global'} novel={novel} desktop={false}>{children}</NovelWorkspaceProvider>;
}
