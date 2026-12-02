import { useLocalSearchParams } from 'expo-router';
import WorldAtlasScreen from '@/features/novel-knowledge/WorldAtlasScreen';

export default function WorldAtlasRoute() {
  const { novelId, section } = useLocalSearchParams();
  return <WorldAtlasScreen key={JSON.stringify([novelId, section])} />;
}
