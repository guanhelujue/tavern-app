// Expo's async-require shim reads the React Native development global.
// Vitest runs in Node where Metro does not provide it.
if (typeof (globalThis as { __DEV__?: boolean }).__DEV__ !== 'boolean') {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
}
