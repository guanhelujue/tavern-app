import { useLocalSearchParams } from 'expo-router';
import { DesktopNovelSettings } from '@/components/desktop/DesktopNovelSettings';

export default function EditNovelScreen() {
  const params = useLocalSearchParams<{ novelId: string }>();
  const novelId = Array.isArray(params.novelId) ? params.novelId[0] : params.novelId;
  return <DesktopNovelSettings key={novelId} novelId={novelId} />;
}
