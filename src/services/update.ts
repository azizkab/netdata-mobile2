// Mise à jour automatique : compare la version installée avec la dernière version publiée sur le serveur
import { Linking, NativeModules } from 'react-native';
import SystemMetrics from '../native/SystemMetrics';
import { getSetting, setSetting } from '../database/db';

const NOTIFY_CHECK_MS = 6 * 60 * 60 * 1000;   // vérification en arrière-plan toutes les 6 h

export interface UpdateInfo {
  current: string;
  latest: string;
  sizeMb: number;
  url: string;
  available: boolean;
}

// Compare deux versions « 1.0.10 » / « 1.0.9 » chiffre par chiffre
export const compareVersions = (a: string, b: string) => {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

// Interroge le serveur associé (page publique /api/app/latest). null : pas de serveur ou aucune version publiée
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  const server = await getSetting('server_url');
  if (!server) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${server}/api/app/latest`, { signal: controller.signal });
    if (!res.ok) return null;
    const info = await res.json();
    const { versionName } = await SystemMetrics.getAppVersion();
    return {
      current: versionName,
      latest: String(info.version),
      sizeMb: Math.round((info.size / 1024 / 1024) * 10) / 10,
      url: `${server}${info.download_url}`,
      available: compareVersions(String(info.version), versionName) > 0,
    };
  } finally {
    clearTimeout(timer);
  }
}

// Ouvre le téléchargement de l'APK : Android propose ensuite l'installation par-dessus la version actuelle
export const installUpdate = (update: UpdateInfo) => Linking.openURL(update.url);

let lastCheck = 0;

// Appelé par la collecte (y compris en arrière-plan) : notification une seule fois par nouvelle version
export async function notifyUpdateIfNeeded() {
  if (Date.now() - lastCheck < NOTIFY_CHECK_MS) return;
  lastCheck = Date.now();
  const update = await checkForUpdate();
  if (!update?.available || (await getSetting('update_notified')) === update.latest) return;
  await NativeModules.CollectorService.showAlert(
    'Mise à jour disponible',
    `NetData ${update.latest} est disponible. Ouvre l'app pour l'installer.`,
  );
  await setSetting('update_notified', update.latest);
}
