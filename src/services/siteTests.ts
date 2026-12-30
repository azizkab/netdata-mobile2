// Tests de sites web : saisie libre, sites connus, favoris et test automatique périodique
import NetworkTests from '../native/NetworkTests';
import NetworkMetrics from '../native/NetworkMetrics';
import { insert, getSetting, setSetting } from '../database/db';

export interface Site {
  name: string;
  url: string;
}

export const KNOWN_SITES: { category: string; sites: Site[] }[] = [
  { category: 'Recherche', sites: [
    { name: 'Google', url: 'https://www.google.com' },
    { name: 'Bing', url: 'https://www.bing.com' },
  ] },
  { category: 'Réseaux sociaux', sites: [
    { name: 'Facebook', url: 'https://www.facebook.com' },
    { name: 'Instagram', url: 'https://www.instagram.com' },
    { name: 'TikTok', url: 'https://www.tiktok.com' },
    { name: 'X', url: 'https://x.com' },
    { name: 'LinkedIn', url: 'https://www.linkedin.com' },
  ] },
  { category: 'Vidéo et musique', sites: [
    { name: 'YouTube', url: 'https://www.youtube.com' },
    { name: 'Netflix', url: 'https://www.netflix.com' },
    { name: 'Spotify', url: 'https://open.spotify.com' },
    { name: 'Twitch', url: 'https://www.twitch.tv' },
  ] },
  { category: 'Messagerie', sites: [
    { name: 'WhatsApp', url: 'https://web.whatsapp.com' },
    { name: 'Gmail', url: 'https://mail.google.com' },
    { name: 'Outlook', url: 'https://outlook.live.com' },
  ] },
  { category: 'Cloud', sites: [
    { name: 'Cloudflare', url: 'https://www.cloudflare.com' },
    { name: 'AWS', url: 'https://aws.amazon.com' },
    { name: 'Microsoft', url: 'https://www.microsoft.com' },
    { name: 'Apple', url: 'https://www.apple.com' },
  ] },
  { category: 'Info et achats', sites: [
    { name: 'Wikipédia', url: 'https://fr.wikipedia.org' },
    { name: 'Le Monde', url: 'https://www.lemonde.fr' },
    { name: 'Amazon', url: 'https://www.amazon.fr' },
  ] },
];

export const AUTO_TEST_INTERVAL_MS = 15 * 60 * 1000;

export type Verdict = 'Rapide' | 'Correct' | 'Lent' | 'Échec';

export interface SiteResult {
  timestamp: number;
  name: string;
  url: string;
  host: string;
  auto: boolean;             // lancé par le test automatique
  transport: string | null;  // Wi-Fi, Mobile...
  networkType: string | null; // 4G, 5G NSA...
  dnsMs: number | null;      // résolution DNS (moyenne de 3 essais)
  tcpMs: number | null;      // connexion TCP (moyenne de 5 essais)
  jitterMs: number | null;
  lossPercent: number | null;
  tlsMs: number | null;      // négociation TLS (HTTPS)
  responseMs: number | null; // attente de la première réponse du serveur
  totalMs: number | null;    // chargement de l'en-tête de la page, de bout en bout
  statusCode: number | null;
  verdict: Verdict;
  error: string | null;
}

// Ajoute https:// si besoin et vérifie que l'adresse est valide
export const normalizeUrl = (input: string): string | null => {
  const text = input.trim();
  if (!text) return null;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  const match = withScheme.match(/^(https?):\/\/([^/:?#\s]+)(:\d+)?([/?#][^\s]*)?$/i);
  if (!match || !match[2].includes('.')) return null;
  return withScheme;
};

const hostOf = (url: string) => url.replace(/^https?:\/\//i, '').split(/[/:?#]/)[0];
const portOf = (url: string) => {
  const m = url.match(/^https?:\/\/[^/:?#]+:(\d+)/i);
  return m ? Number(m[1]) : url.toLowerCase().startsWith('http://') ? 80 : 443;
};
const valid = (v: number) => (v >= 0 ? Math.round(v) : null);

export const verdictOf = (totalMs: number | null, statusCode: number | null): Verdict => {
  if (totalMs === null || statusCode === null || statusCode < 0 || statusCode >= 500) return 'Échec';
  return totalMs < 500 ? 'Rapide' : totalMs < 1500 ? 'Correct' : 'Lent';
};

// Teste un site (DNS, TCP, HTTP/HTTPS) et enregistre le résultat (envoyé au serveur avec la synchronisation)
export async function testSite(site: Site, auto = false): Promise<SiteResult> {
  const host = hostOf(site.url);
  const result: SiteResult = {
    timestamp: Date.now(), name: site.name, url: site.url, host, auto,
    transport: null, networkType: null, dnsMs: null, tcpMs: null, jitterMs: null, lossPercent: null,
    tlsMs: null, responseMs: null, totalMs: null, statusCode: null, verdict: 'Échec', error: null,
  };
  try {
    result.transport = (await NetworkMetrics.getConnectionInfo()).transport;
    result.networkType = (await NetworkMetrics.getMobileInfo()).networkType;
  } catch {
    // contexte réseau indisponible : le test continue
  }
  try {
    const dns = await NetworkTests.dnsTest(host, 'system', 3);
    result.dnsMs = valid(dns.avgMs);
    if (result.dnsMs === null) throw new Error('Nom de domaine introuvable');
    const tcp = await NetworkTests.tcpTest(host, portOf(site.url), 5);
    result.tcpMs = valid(tcp.avgMs);
    result.jitterMs = Math.round(tcp.jitterMs * 10) / 10;
    result.lossPercent = Math.round(tcp.lossPercent);
    const http = await NetworkTests.httpTest(site.url);
    result.tlsMs = valid(http.tlsMs);
    result.responseMs = valid(http.responseMs);
    result.totalMs = valid(http.totalMs);
    result.statusCode = http.statusCode;
    result.verdict = verdictOf(result.totalMs, result.statusCode);
  } catch (e: any) {
    result.error = e?.message ?? String(e);
    result.verdict = 'Échec';
  }
  try {
    await insert('network_metrics', result, 'site');
  } catch (e) {
    console.warn('Enregistrement du test de site :', e);
  }
  return result;
}

/* ---------- Favoris et test automatique (stockés dans les paramètres de l'app) ---------- */

export const getFavorites = async (): Promise<Site[]> => {
  try {
    return JSON.parse((await getSetting('site_favorites')) ?? '[]');
  } catch {
    return [];
  }
};

export const saveFavorites = (sites: Site[]) => setSetting('site_favorites', JSON.stringify(sites));

export const isAutoTestEnabled = async () => (await getSetting('site_autotest')) === '1';

export const setAutoTestEnabled = (enabled: boolean) => setSetting('site_autotest', enabled ? '1' : '0');

let autoRunning = false;
let lastAutoRun = 0;

// Appelé à chaque cycle de collecte : reteste les favoris toutes les 15 min si l'option est activée
export async function runAutoSiteTests() {
  if (autoRunning || Date.now() - lastAutoRun < AUTO_TEST_INTERVAL_MS) return;
  if (!(await isAutoTestEnabled())) return;
  const favorites = await getFavorites();
  if (favorites.length === 0) return;
  autoRunning = true;
  lastAutoRun = Date.now();
  try {
    for (const site of favorites) {
      await testSite(site, true);
    }
  } finally {
    autoRunning = false;
  }
}
