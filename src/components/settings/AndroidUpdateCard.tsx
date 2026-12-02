import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';
import * as Linking from 'expo-linking';

import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import {
  canInstallAndroidPackages, getAndroidUpdateStatus, isAndroidUpdaterAvailable, openAndroidInstaller, startAndroidUpdate,
  type AndroidUpdateStatus,
} from '@/services/android-app-updater';
import type { AppReleaseAsset, AppUpdateCheckResult } from '@/services/app-updates';

type Actions = { download: (asset: AppReleaseAsset, version: string) => Promise<void>; install: () => Promise<void> };

export function AndroidUpdateCard({ result }: { result: AppUpdateCheckResult | null }) {
  const theme = useTheme();
  const [status, setStatus] = useState<AndroidUpdateStatus>({ state: 'idle', downloaded: 0, total: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [prevResult, setPrevResult] = useState(result);
  const [dismissedError, setDismissedError] = useState(false);
  const nativeAvailable = isAndroidUpdaterAvailable();
  const actions = useRef<Actions | null>(null);

  if (prevResult !== result) {
    setPrevResult(result);
    setError('');
    setNote('');
    setDismissedError(false);
  }

  useEffect(() => {
    if (!nativeAvailable) return;
    let disposed = false;
    let active = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let polling = false;
    let pollAgain = false;
    let acting = false;
    let openWhenReady = false;
    let awaitingPermission = false;
    let timer: ReturnType<typeof setTimeout>;
    const inFront = () => active && !disposed;
    function report(cause: unknown) {
      if (!disposed) setError(cause instanceof Error ? cause.message : '更新失败，请重试。');
    }

    async function install(returningFromSettings = false) {
      if (!inFront() || acting) return;
      acting = true;
      openWhenReady = false;
      awaitingPermission = false;
      setBusy(true);
      setError('');
      try {
        if (returningFromSettings && !(await canInstallAndroidPackages())) {
          if (inFront()) setNote('安装包已下载。允许酒馆安装应用后可继续。');
          return;
        }
        if (!inFront()) return;
        const outcome = await openAndroidInstaller();
        awaitingPermission = outcome === 'permission';
        if (!disposed) setNote(awaitingPermission ? '首次更新请允许酒馆安装应用，返回后会继续。' : '');
      } catch (cause) { report(cause); }
      finally { acting = false; if (!disposed) setBusy(false); }
    }

    async function refresh() {
      if (!inFront()) return;
      if (polling) { pollAgain = true; return; }
      polling = true;
      clearTimeout(timer);
      try {
        const next = await getAndroidUpdateStatus();
        if (!inFront()) return;
        setStatus(next);
        if (next.state === 'downloading') {
          openWhenReady = true;
          timer = setTimeout(() => void refresh(), 900);
        } else if (next.state === 'ready' && openWhenReady) {
          await install();
        }
      } catch (cause) { report(cause); }
      finally {
        polling = false;
        if (pollAgain && inFront()) { pollAgain = false; void refresh(); }
      }
    }

    actions.current = {
      install,
      async download(asset, version) {
        if (acting || !inFront() || !asset.sha256 || !asset.size) return;
        acting = true;
        setBusy(true);
        setError('');
        setNote('');
        try {
          setDismissedError(false);
          await startAndroidUpdate(asset.browserDownloadUrl, version, asset.sha256, asset.size);
          openWhenReady = true;
          awaitingPermission = false;
        } catch (cause) { report(cause); }
        finally { acting = false; if (!disposed) setBusy(false); }
        if (inFront()) await refresh();
      },
    };
    const subscription = AppState.addEventListener('change', state => {
      active = state === 'active';
      if (!active) { clearTimeout(timer); return; }
      if (awaitingPermission) void install(true);
      void refresh();
    });
    void refresh();
    return () => { disposed = true; clearTimeout(timer); actions.current = null; subscription.remove(); };
  }, [nativeAvailable]);

  const available = result?.status === 'update-available' ? result : undefined;
  const completed = status.state === 'ready';
  const downloading = status.state === 'downloading';
  const asset = available?.matchingAsset;
  const latestVersion = available?.latest.tagName.replace(/^v/, '');
  const newerAvailable = completed && !!latestVersion && latestVersion !== status.version;
  const install = completed && !newerAvailable;
  const showDownload = !!available && !install && !downloading;
  const issue = error || (!dismissedError ? status.error : '') || (showDownload && !asset ? '尚未发布当前版本类型的安装包。' :
    showDownload && !asset?.sha256 ? '发布文件缺少 SHA-256 校验值，请使用浏览器下载。' : '');
  if (!available && status.state === 'idle' && !issue) return null;
  if (!available && status.state === 'failed' && dismissedError && !error) return null;
  const percent = status.total ? Math.min(100, Math.floor(status.downloaded * 100 / status.total)) : 0;
  const readyToDownload = nativeAvailable && showDownload && !!asset?.size && !!asset.sha256;
  const fallbackUrl = available ? (asset?.browserDownloadUrl ?? available.latest.htmlUrl) : undefined;
  return <View style={[styles.panel, { backgroundColor: theme.primaryContainer, borderColor: theme.border }]}>
    <ThemedText type="subtitle">{downloading ? '正在下载酒馆 ' + status.version : install ? '酒馆 ' + status.version + ' 已下载' :
      available ? '发现新版本 ' + available.latest.tagName : '应用更新'}</ThemedText>
    {downloading && <ThemedText type="small">{percent}% · {Math.round(status.downloaded / 1048576)} / {Math.round(status.total / 1048576)} MB</ThemedText>}
    {issue ? <ThemedText accessibilityRole="alert" type="small" style={{ color: theme.error }}>{issue}</ThemedText> : null}
    {note ? <ThemedText type="small" themeColor="textSecondary">{note}</ThemedText> : null}
    {(install || readyToDownload) && <Pressable disabled={busy} accessibilityRole="button" accessibilityState={{ disabled: busy }}
      onPress={() => { if (install) void actions.current?.install(); else if (asset && latestVersion) void actions.current?.download(asset, latestVersion); }}
      style={[styles.button, { backgroundColor: theme.primary, opacity: busy ? 0.6 : 1 }]}>
      <ThemedText type="smallBold" style={{ color: theme.onPrimary }}>{install ? '安装更新' : status.state === 'failed' ? '重新下载更新' : '下载并安装更新'}</ThemedText>
    </Pressable>}
    {fallbackUrl && !readyToDownload && !install && !downloading && (
      <Pressable accessibilityRole="button" onPress={() => void Linking.openURL(fallbackUrl)} style={[styles.button, { backgroundColor: theme.primary }]}>
        <ThemedText type="smallBold" style={{ color: theme.onPrimary }}>{asset ? '在浏览器下载安装包' : '查看发布页面'}</ThemedText>
      </Pressable>
    )}
    {!available && status.state === 'failed' && !dismissedError && (
      <Pressable accessibilityRole="button" onPress={() => { setError(''); setDismissedError(true); }} style={[styles.button, { borderWidth: 1, borderColor: theme.border }]}>
        <ThemedText type="smallBold">关闭提示</ThemedText>
      </Pressable>
    )}
    {available?.latest.body ? <ThemedText type="small" themeColor="textSecondary">{available.latest.body.slice(0, 800)}</ThemedText> : null}
  </View>;
}

const styles = StyleSheet.create({
  panel: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 10 },
  button: { minHeight: 48, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
});
