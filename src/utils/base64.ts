import { fromByteArray, toByteArray } from 'base64-js';

export function bytesToBase64(bytes: Uint8Array) {
  return fromByteArray(bytes);
}

/** Decode strict standard base64 without relying on browser atob. */
export function base64ToBytes(value: string) {
  // atob historically accepted ASCII whitespace and omitted trailing padding.
  // Normalize those two forms before validating without a large repeated regex.
  const normalized = value.replace(/[\t\n\f\r ]/g, '');
  if (/[^A-Za-z0-9+/=]/.test(normalized) || normalized.length % 4 === 1) {
    throw new Error('无效的 Base64 图像数据。');
  }
  const firstPadding = normalized.indexOf('=');
  if (firstPadding >= 0) {
    const paddingLength = normalized.length - firstPadding;
    if (paddingLength > 2 || /[^=]/.test(normalized.slice(firstPadding))) {
      throw new Error('无效的 Base64 图像数据。');
    }
    if (normalized.length % 4 !== 0) {
      throw new Error('无效的 Base64 图像数据。');
    }
  }
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  return toByteArray(padded);
}
