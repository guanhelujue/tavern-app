import type { ContentStyleSettings } from '../types/tavern';
import { normalizeWritingModSettings } from './writing-mods';
import type { ContentBanFlags } from '@/constants/content-bans';

/** @deprecated Legacy content-ban UI was removed; always returns empty string. */
export function buildContentBanPrompt(_bans?: Partial<ContentBanFlags>): string {
  return '';
}

/** Normalize optional MOD writing extensions without coupling to character dossiers. */
export function normalizeWritingPromptExtensions(settings?: Partial<ContentStyleSettings> | null) {
  const mods = normalizeWritingModSettings(settings);
  const activeMods = mods.modLibrary.filter((item) => item.enabled && item.content.trim());
  return {
    modEnabled: Array.isArray(settings?.modLibrary) ? activeMods.length > 0 : settings?.modEnabled === true,
    modPrompt: Array.isArray(settings?.modLibrary)
      ? activeMods.length === 1 ? activeMods[0].content
        : activeMods.map((item) => `【${item.name}】\n${item.content.trim()}`).join('\n\n')
      : typeof settings?.modPrompt === 'string' ? settings.modPrompt : '',
  };
}

/** Disabled or empty extensions contribute no text. */
export function buildWritingPromptExtensionBlocks(settings?: Partial<ContentStyleSettings> | null): string[] {
  const extensions = normalizeWritingPromptExtensions(settings);
  return extensions.modEnabled && extensions.modPrompt.trim()
    ? [`【MOD】\n${extensions.modPrompt.trim()}`]
    : [];
}
