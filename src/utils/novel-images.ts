import {
  copyAsync,
  deleteAsync,
  documentDirectory,
  downloadAsync,
  EncodingType,
  getInfoAsync,
  makeDirectoryAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import { base64ToBytes, bytesToBase64 } from './base64';
import type { GeneratedImageSource } from '@/types/image-generation';

export const DEFAULT_CHAT_BACKGROUND_OPACITY = 0.35;
export const MIN_CHAT_BACKGROUND_OPACITY = 0.05;
export const MAX_CHAT_BACKGROUND_OPACITY = 1;

const NOVEL_IMAGE_DIR = 'novel-images';
export const MAX_REMOTE_IMAGE_BYTES = 20 * 1024 * 1024;

function getExtension(uri: string, fallback = 'jpg') {
  const match = uri.split('?')[0]?.match(/\.([a-zA-Z0-9]+)$/);
  return match?.[1]?.toLowerCase() || fallback;
}

function isRemoteOrInlineUri(uri: string) {
  return (
    uri.startsWith('http://') ||
    uri.startsWith('https://') ||
    uri.startsWith('blob:') ||
    uri.startsWith('data:')
  );
}

/** Ensure local filesystem paths are loadable by expo-image on native. */
function ensureFileUri(uri: string) {
  const trimmed = uri.trim();
  if (!trimmed || isRemoteOrInlineUri(trimmed) || trimmed.startsWith('content://')) {
    return trimmed;
  }

  if (trimmed.startsWith('file://')) {
    return trimmed;
  }

  // Absolute native paths without scheme (rare, but seen after some migrations).
  if (trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return `file://${trimmed}`;
  }

  return trimmed;
}

/** Persist only a stable relative key for app-document files. */
export function toStoredNovelImageRef(uri: string) {
  const trimmed = uri.trim();

  if (!trimmed || isRemoteOrInlineUri(trimmed) || trimmed.startsWith('content://')) {
    return trimmed;
  }

  if (trimmed.startsWith(`${NOVEL_IMAGE_DIR}/`)) return trimmed;
  const normalized = trimmed.replace(/\\/g, '/');
  const marker = normalized.lastIndexOf('/' + NOVEL_IMAGE_DIR + '/');
  if (marker >= 0) return normalized.slice(marker + 1);
  return trimmed;
}

/**
 * Resolve a stored image ref to a loadable URI at runtime.
 * Absolute documentDirectory paths break after app reinstall/update — remap them.
 */
export function resolveNovelImageUri(stored?: string | null) {
  const trimmed = stored?.trim();

  if (!trimmed) {
    return undefined;
  }

  if (isRemoteOrInlineUri(trimmed)) {
    // blob: URLs from web cannot load on native — treat as missing there.
    if (Platform.OS !== 'web' && trimmed.startsWith('blob:')) {
      return undefined;
    }
    return trimmed;
  }

  if (trimmed.startsWith(`${NOVEL_IMAGE_DIR}/`)) {
    if (!documentDirectory) {
      return undefined;
    }
    return ensureFileUri(`${documentDirectory}${trimmed}`);
  }

  const normalized = trimmed.replace(/\\/g, '/');
  const marker = `/${NOVEL_IMAGE_DIR}/`;
  const index = normalized.indexOf(marker);

  if (index >= 0) {
    if (!documentDirectory) {
      return undefined;
    }
    return ensureFileUri(`${documentDirectory}${normalized.slice(index + 1)}`);
  }

  const bareIndex = normalized.indexOf(`${NOVEL_IMAGE_DIR}/`);
  if (bareIndex >= 0) {
    if (!documentDirectory) {
      return undefined;
    }
    return ensureFileUri(`${documentDirectory}${normalized.slice(bareIndex)}`);
  }

  return ensureFileUri(trimmed);
}

function mimeTypeFromImageUri(uri: string) {
  const extension = getExtension(uri, '').toLowerCase();
  if (extension === 'svg' || extension === 'svgz') return 'image/svg+xml';
  if (extension === 'png') return 'image/png';
  if (extension === 'webp') return 'image/webp';
  if (extension === 'gif') return 'image/gif';
  if (extension === 'avif') return 'image/avif';
  return 'image/jpeg';
}

function imageMimeTypeFromBytes(bytes: Uint8Array) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46
    && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
    && (String.fromCharCode(...bytes.slice(8, 12)) === 'avif' || String.fromCharCode(...bytes.slice(8, 12)) === 'avis')) return 'image/avif';
  return undefined;
}

async function readRemoteImageBytes(response: Response, signal?: AbortSignal) {
  if (!response.body?.getReader) {
    throw new Error('远程参考图响应不支持安全的受限读取。');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    if (Number(response.headers.get('content-length')) > MAX_REMOTE_IMAGE_BYTES) {
      throw new Error('参考图超过 20 MB 大小上限。');
    }
    while (true) {
      if (signal?.aborted) throw signal.reason ?? new Error('参考图读取已取消。');
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_REMOTE_IMAGE_BYTES) throw new Error('参考图超过 20 MB 大小上限。');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function decodeBase64Image(base64: string) {
  if (base64.length > Math.ceil(MAX_REMOTE_IMAGE_BYTES / 3) * 4 + 4) {
    throw new Error('参考图超过 20 MB 大小上限。');
  }
  const bytes = base64ToBytes(base64);
  if (bytes.length > MAX_REMOTE_IMAGE_BYTES) throw new Error('参考图超过 20 MB 大小上限。');
  const mimeType = imageMimeTypeFromBytes(bytes);
  if (!mimeType) throw new Error('参考图不是受支持的图片格式。');
  return { mimeType, base64 };
}

function isAllowedLocalNovelImageUri(resolved: string): boolean {
  if (!documentDirectory) return false;
  const base = ensureFileUri(`${documentDirectory}${NOVEL_IMAGE_DIR}/`).replace(/\\/g, '/');
  let normalized = resolved.replace(/\\/g, '/');
  try {
    normalized = decodeURIComponent(normalized);
  } catch {
    return false;
  }
  if (!normalized.startsWith(base)) return false;
  const relative = normalized.slice(base.length);
  return Boolean(relative) && !relative.split('/').some((part) => part === '..' || part === '.');
}

function isSvgBytes(bytes: Uint8Array): boolean {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 256)).trimStart().replace(/^\uFEFF/, '');
  return /^<(?:svg[\s>]|(?:\?xml[\s\S]*?<svg[\s>]))/i.test(head);
}

/** Read a stored portrait into a provider-neutral inline image payload. */
export async function readNovelImageAsInlineData(storedUri: string, signal?: AbortSignal) {
  const resolved = resolveNovelImageUri(storedUri)?.trim() ?? '';
  if (!resolved) throw new Error('无法读取当前立绘。');

  const dataMatch = resolved.match(/^data:([^;,]+)?(;base64)?,(.*)$/is);
  if (dataMatch?.[2]) {
    const base64 = dataMatch[3]?.trim() || '';
    if (!base64) throw new Error('当前立绘没有可读取的图像数据。');
    const image = decodeBase64Image(base64);
    return { ...image, dataUri: `data:${image.mimeType};base64,${image.base64}` };
  }

  if (/^(?:https?:|blob:)/i.test(resolved)) {
    const fetchImpl = Platform.OS === 'web' ? globalThis.fetch : (await import('expo/fetch')).fetch;
    const response = await fetchImpl(resolved, { signal, credentials: 'omit' });
    if (!response.ok) throw new Error(`读取立绘失败（HTTP ${response.status}）。`);
    const bytes = await readRemoteImageBytes(response, signal);
    const mimeType = imageMimeTypeFromBytes(bytes);
    if (!mimeType) throw new Error('参考图不是受支持的图片格式。');
    const base64 = bytesToBase64(bytes);
    return { mimeType, base64, dataUri: `data:${mimeType};base64,${base64}` };
  }

  if (!isAllowedLocalNovelImageUri(resolved)) {
    throw new Error('不允许读取应用图片目录之外的本地文件。');
  }
  const base64 = await readAsStringAsync(resolved, { encoding: EncodingType.Base64 });
  if (!base64) throw new Error('当前立绘没有可读取的图像数据。');
  const bytes = base64ToBytes(base64);
  if (bytes.length > MAX_REMOTE_IMAGE_BYTES) throw new Error('参考图超过 20 MB 大小上限。');
  const detectedMime = imageMimeTypeFromBytes(bytes);
  const mimeType = detectedMime ?? (mimeTypeFromImageUri(resolved) === 'image/svg+xml' && isSvgBytes(bytes) ? 'image/svg+xml' : undefined);
  if (!mimeType) throw new Error('参考图不是受支持的图片格式。');
  return { mimeType, base64, dataUri: `data:${mimeType};base64,${base64}` };
}

async function ensureNovelImageDir() {
  if (!documentDirectory) {
    return null;
  }

  const directory = `${documentDirectory}${NOVEL_IMAGE_DIR}/`;

  try {
    await makeDirectoryAsync(directory, { intermediates: true });
  } catch {
    // Directory may already exist.
  }

  return directory;
}

async function copyPickedImageToTarget(sourceUri: string, targetUri: string) {
  try {
    await copyAsync({
      from: sourceUri,
      to: targetUri,
    });
  } catch {
    // Android Photo Picker content:// sometimes rejects copyAsync — fall back to base64.
    const base64 = await readAsStringAsync(sourceUri, { encoding: EncodingType.Base64 });
    await writeAsStringAsync(targetUri, base64, { encoding: EncodingType.Base64 });
  }

  const info = await getInfoAsync(targetUri);
  if (!info.exists) {
    throw new Error('图片保存失败，请重试。');
  }
}

export async function persistPickedImage(sourceUri: string, kind: 'cover' | 'background' | 'map') {
  if (Platform.OS === 'web') {
    return persistWebImageUri(sourceUri);
  }

  const directory = await ensureNovelImageDir();

  if (!directory) {
    throw new Error('无法访问应用存储目录，请检查存储权限后重试。');
  }

  const extension = getExtension(sourceUri);
  const fileName = `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
  const targetUri = `${directory}${fileName}`;

  await copyPickedImageToTarget(sourceUri, targetUri);

  // Store relative path so reinstalls/updates don't break the image.
  return `${NOVEL_IMAGE_DIR}/${fileName}`;
}

function extensionFromMimeType(mimeType?: string) {
  const normalized = mimeType?.toLowerCase().split(';')[0].trim();
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return 'jpg';
  if (normalized === 'image/webp') return 'webp';
  if (normalized === 'image/gif') return 'gif';
  if (normalized === 'image/svg+xml') return 'svg';
  return 'png';
}

function splitDataUri(uri: string) {
  const match = uri.match(/^data:([^;,]+)?(?:;[^,]*)?,(.*)$/is);
  if (!match) return undefined;
  return {
    mimeType: match[1]?.trim() || undefined,
    data: match[2] ?? '',
    base64: /;base64(?:;|$)/i.test(match[0].slice(0, match[0].indexOf(','))),
  };
}

/**
 * Browser image-picker results are commonly temporary `blob:` URLs. Keep a
 * data URI in the persisted novel state instead; blob URLs are revoked when
 * the page/session is recreated and therefore cannot survive a reload. Remote
 * generated-image URLs are converted on a best-effort basis because some
 * providers also issue expiring links.
 */
async function persistWebImageUri(sourceUri: string) {
  const trimmed = sourceUri.trim();
  const isBlob = /^blob:/i.test(trimmed);
  const isRemote = /^https?:/i.test(trimmed);
  if (!trimmed || (!isBlob && !isRemote)) {
    return trimmed;
  }

  try {
    const response = await fetch(trimmed);
    if (!response.ok) {
      throw new Error(`无法读取图片（HTTP ${response.status}）。`);
    }

    const blob = await response.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
          resolve(reader.result);
        } else {
          reject(new Error('无法将图片转换为可保存格式。'));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error('读取图片失败。'));
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    // A blob URL must be converted or the selected image will disappear after
    // reload. For remote URLs, keep the original as a graceful CORS fallback.
    if (isBlob) {
      throw error;
    }
    return trimmed;
  }
}

/** Save an image returned by a remote model and return a stable relative ref. */
export async function persistGeneratedImage(
  source: GeneratedImageSource,
  kind: 'cover' | 'background' | 'portrait' | 'scene' | 'map',
) {
  const sourceUri = source.uri?.trim() ?? '';
  const dataUri = sourceUri ? splitDataUri(sourceUri) : undefined;
  let decodedDataUriText = '';
  if (dataUri?.data && !dataUri.base64) {
    try {
      decodedDataUriText = decodeURIComponent(dataUri.data);
    } catch {
      decodedDataUriText = dataUri.data;
    }
  }
  const base64 = source.base64?.trim() || (dataUri?.base64 ? dataUri.data : decodedDataUriText ? bytesToBase64(new TextEncoder().encode(decodedDataUriText)) : '');
  const mimeType = source.mimeType || dataUri?.mimeType;

  if (Platform.OS === 'web') {
    if (sourceUri) return persistWebImageUri(sourceUri);
    if (base64) return `data:${mimeType || 'image/png'};base64,${base64}`;
    throw new Error('图像模型未返回可显示的图片。');
  }

  const directory = await ensureNovelImageDir();
  if (!directory) throw new Error('无法访问应用存储目录，图片未保存。');

  const extension = sourceUri && !dataUri ? getExtension(sourceUri, extensionFromMimeType(mimeType)) : extensionFromMimeType(mimeType);
  const fileName = `generated-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
  const targetUri = `${directory}${fileName}`;

  if (base64) {
    await writeAsStringAsync(targetUri, base64, { encoding: EncodingType.Base64 });
  } else if (/^https?:\/\//i.test(sourceUri)) {
    const result = await downloadAsync(sourceUri, targetUri);
    if (result.status < 200 || result.status >= 300) {
      await deleteAsync(targetUri, { idempotent: true });
      throw new Error(`下载生成图片失败（HTTP ${result.status}）。`);
    }
  } else {
    throw new Error('图像模型返回了无法保存的图片地址。');
  }

  const info = await getInfoAsync(targetUri);
  if (!info.exists) throw new Error('生成图片保存失败，请重试。');
  return `${NOVEL_IMAGE_DIR}/${fileName}`;
}

export async function pickNovelImage(kind: 'cover' | 'portrait') {
  // Web uses a file input — no media-library permission API.
  if (Platform.OS !== 'web') {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      throw new Error('需要相册权限才能选择图片。请在系统设置中允许访问照片。');
    }
  }

  const allowsEditing = Platform.OS !== 'web';
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing,
    aspect: [3, 4],
    quality: 0.85,
  });

  if (result.canceled || !result.assets[0]?.uri) {
    return null;
  }

  return persistPickedImage(result.assets[0].uri, kind === 'portrait' ? 'cover' : kind);
}

export function clampChatBackgroundOpacity(value: number) {
  if (Number.isNaN(value)) {
    return DEFAULT_CHAT_BACKGROUND_OPACITY;
  }

  return Math.min(MAX_CHAT_BACKGROUND_OPACITY, Math.max(MIN_CHAT_BACKGROUND_OPACITY, value));
}
