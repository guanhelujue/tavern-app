/// <reference types="node" />

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function read(relativePath: string) {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
}

const chapterWorkspaceSource = read('../desktop/DesktopChapterWorkspace.tsx');
const unsavedGuardSource = read('../../hooks/use-unsaved-changes-guard.ts');
const settingsSource = read('../../features/settings/SettingsScreen.tsx');
const storeSource = read('../../store/tavern-store.ts');
const backdropSource = read('../ThemeBackdrop.tsx');

describe('novel conversation rendering contract', () => {
  it('keeps the unified chapter workspace as the only novel writing surface', () => {
    expect(chapterWorkspaceSource).toContain('DesktopChapterWorkspace');
    expect(chapterWorkspaceSource).toContain('NovelMobileChapterHome');
  });

  it('hydrates chapter bodies on selection and protects unsaved edits', () => {
    expect(chapterWorkspaceSource).toContain('hydrateChapter(selectedId)');
    expect(chapterWorkspaceSource).toContain('useUnsavedChangesGuard(dirty || isSaving');
    expect(chapterWorkspaceSource).toContain('blockedRef: savingRef');
    expect(unsavedGuardSource).toContain('usePreventRemove(when && focused');
    expect(unsavedGuardSource).toContain('beforeunload');
  });

  it('keeps a dirty new chapter mounted until its first round is submitted', () => {
    expect(chapterWorkspaceSource).toContain('async function save(draft: Draft, navigate = true)');
    expect(chapterWorkspaceSource).toContain('save(draft, false)');
    expect(chapterWorkspaceSource).toContain('targetWords: roundTargetWords');
  });


});

describe('observatory backdrop contract', () => {
  it('uses a fixed structural backdrop without image or intensity controls', () => {
    expect(backdropSource).not.toContain("from 'expo-image'");
    expect(backdropSource).not.toContain('theme-backgrounds');
    expect(settingsSource).not.toContain('主题氛围强度');
    expect(settingsSource).not.toContain('themeBackdropVisibility');
    expect(storeSource).not.toContain('themeBackdropVisibility');
  });
});
