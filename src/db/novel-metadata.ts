// Keep the aggregate self-contained: new Novel fields must survive native
// restore without requiring a serializer allow-list update. Entity-owned
// bodies remain in their normalized tables.
const NOVEL_ENTITY_FIELDS = new Set([
  'chapters', 'messages', 'novelStoryAnalysis', 'novelStoryFacts',
  'novelForecasts', 'novelContinuationPlans', 'novelBranches',
  'novelStorySnapshots', 'novelGenerationJobs', 'novelRewriteAudits',
  'novelConsistencyAudits', 'chapterBackups', 'audits', 'biographies',
  'characterBiographies', 'runtime', 'isGenerating',
  'jsonExtra', 'storyAnalysisJson', 'storageRevision', 'aggregateSchemaVersion', 'schema', 'loreStorage',
]);

/** Stores only bounded novel metadata; chapters and message bodies live in tables. */
export function serializeNovelMetadata(value: Record<string, unknown>, options: { includeLore?: boolean } = {}) {
  const includeLore = options.includeLore ?? true;
  const metadata: Record<string, unknown> = { schema: 'novel-metadata-v3' };
  if (!includeLore) metadata.loreStorage = 'tables';
  for (const [key, field] of Object.entries(value)) {
    if (!NOVEL_ENTITY_FIELDS.has(key) && (includeLore || (key !== 'loreEntries' && key !== 'loreMaps'))) {
      if (key === 'cast' && Array.isArray(field)) {
        metadata[key] = field.map((entry) => {
          if (!entry || typeof entry !== 'object') return entry;
          const copy = { ...(entry as Record<string, unknown>) };
          delete copy.biographies;
          delete copy.biography;
          return copy;
        });
      } else {
        metadata[key] = field;
      }
    }
  }
  return JSON.stringify(metadata);
}

export function serializeChapterMetadata(value: Record<string, unknown>) {
  const keys = ['id', 'index', 'chapterIndex', 'title', 'summary', 'goal', 'planning', 'targetWords', 'status', 'createdAt', 'updatedAt'];
  const metadata: Record<string, unknown> = { schema: 'chapter-metadata-v2' };
  for (const key of keys) {
    if (key in value) {
      metadata[key] = value[key];
    }
  }
  return JSON.stringify(metadata);
}
