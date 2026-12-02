/** A concurrent save can append records without invalidating the facts used by this draft. */
export function canUseGenerationContext(original: string, current: string): boolean {
  if (original === current) return true;
  const before = JSON.parse(original);
  const after = JSON.parse(current);
  const scopedIds = Array.isArray(before.scopedLoreIds) ? new Set(before.scopedLoreIds) : undefined;
  if (scopedIds) {
    const beforeLore = (before.savedLore ?? []).filter((entry: { id?: string }) => scopedIds.has(entry.id ?? ''));
    const afterLore = (after.savedLore ?? []).filter((entry: { id?: string }) => scopedIds.has(entry.id ?? ''));
    if (JSON.stringify(beforeLore) !== JSON.stringify(afterLore)) return false;
    before.savedLore = beforeLore;
    after.savedLore = afterLore;
    before.reservedLoreNames = (before.reservedLoreNames ?? []).slice();
    after.reservedLoreNames = (after.reservedLoreNames ?? []).slice();
    delete before.scopedLoreIds;
    delete after.scopedLoreIds;
  }
  for (const key of ['savedLore', 'reservedLoreNames']) {
    if (after[key].length < before[key].length) return false;
    after[key] = after[key].slice(0, before[key].length);
  }
  return JSON.stringify(before) === JSON.stringify(after);
}
