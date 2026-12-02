import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import { createWebNovelStateStorage } from './novel-persistence-gate';

export default Platform.OS === 'web' ? createWebNovelStateStorage(AsyncStorage) : AsyncStorage;
