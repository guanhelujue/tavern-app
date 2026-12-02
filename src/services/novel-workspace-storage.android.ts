import AsyncStorage from '@react-native-async-storage/async-storage';
import SQLiteStorage from 'expo-sqlite/kv-store';
import type { StateStorage } from 'zustand/middleware';

// A single illustrated book can exceed the Android AsyncStorage database limit.
// Keep the original snapshot readable during upgrades and legacy database import.
const storage: StateStorage = {
  async getItem(name) {
    const snapshot = await SQLiteStorage.getItem(name);
    return snapshot ?? AsyncStorage.getItem(name);
  },
  setItem: (name, value) => SQLiteStorage.setItem(name, value),
  async removeItem(name) {
    await AsyncStorage.removeItem(name);
    await SQLiteStorage.removeItem(name);
  },
};

export default storage;
