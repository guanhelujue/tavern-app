import { Redirect, useLocalSearchParams } from 'expo-router';

import CreateNovelScreen from '@/features/novel-creation/CreateNovelScreen';

/** Keep the current creation screen; saved drafts open in the canonical settings page. */
export default function NovelCreateRoute() {
  const params = useLocalSearchParams<{ draftId?: string }>();
  const draftId = Array.isArray(params.draftId) ? params.draftId[0] : params.draftId;
  return draftId ? <Redirect href={`/novel/edit/${draftId}`} /> : <CreateNovelScreen />;
}
