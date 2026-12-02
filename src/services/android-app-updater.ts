import { requireNativeModule, requireOptionalNativeModule } from 'expo';

export type AndroidUpdateStatus = {
  state: 'idle' | 'downloading' | 'ready' | 'failed';
  downloaded: number;
  total: number;
  version?: string;
  error?: string;
};

type AppUpdater = {
  installedVersion: string;
  installedBuild: number;
  startDownload(url: string, version: string, digest: string, size: number): Promise<void>;
  getStatus(): Promise<AndroidUpdateStatus>;
  openInstaller(): Promise<'installer' | 'permission'>;
  canInstallPackages(): Promise<boolean>;
};

function updater() {
  return requireNativeModule<AppUpdater>('TavernAppUpdater');
}

export function getInstalledAndroidBuild() {
  const native = requireOptionalNativeModule<AppUpdater>('TavernAppUpdater');
  return native ? { version: native.installedVersion, build: native.installedBuild } : null;
}

export function isAndroidUpdaterAvailable() {
  return Boolean(requireOptionalNativeModule<AppUpdater>('TavernAppUpdater'));
}

export async function startAndroidUpdate(url: string, version: string, digest: string, size: number) {
  return updater().startDownload(url, version, digest, size);
}

export async function getAndroidUpdateStatus() { return updater().getStatus(); }
export async function openAndroidInstaller() { return updater().openInstaller(); }
export async function canInstallAndroidPackages() { return updater().canInstallPackages(); }
