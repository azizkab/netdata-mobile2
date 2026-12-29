import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { GpsPoint, onGpsPoint } from '../services/collector';
import { getSampled, getRecent } from '../database/db';
import { SignalingEvent } from '../native/SignalingMonitor';
import MAP_CORE from '../map/mapCore';
import { Text, Theme, useTheme, useThemedStyles } from '../ui/theme';

const MAX_POINTS = 2000;
const MAX_EVENTS = 500;
const EVENTS_REFRESH_MS = 30000;

// Métriques affichables (les mêmes clés que METRICS dans la page de la carte)
const METRIC_OPTIONS = [
  { key: 'technology', label: 'Technologie' },
  { key: 'signal', label: 'Signal' },
  { key: 'rsrp', label: 'RSRP' },
  { key: 'rsrq', label: 'RSRQ' },
  { key: 'sinr', label: 'SINR' },
  { key: 'wifi', label: 'Wi-Fi' },
  { key: 'cell', label: 'Cellule' },
  { key: 'rx', label: 'Débit' },
  { key: 'battery', label: 'Batterie' },
  { key: 'cpu', label: 'CPU' },
  { key: 'risk', label: 'Risque' },
];

const PERIODS = [
  { label: '1 h', ms: 3600 * 1000 },
  { label: '24 h', ms: 24 * 3600 * 1000 },
  { label: '7 j', ms: 7 * 24 * 3600 * 1000 },
];

// Page de la carte : le code commun avec le dashboard (MAP_CORE) est généré depuis backend/static/map-core.js
const buildHtml = (dark: boolean, background: string) => `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script src="https://unpkg.com/leaflet.heat@0.2.0/dist/leaflet-heat.js"></script>
  <style>html, body, #map { height: 100%; margin: 0; padding: 0; background: ${background}; }</style>
</head>
<body>
  <div id="map"></div>
  <script>${MAP_CORE}</script>
  <script>
    var netmap = NetMap.create(document.getElementById('map'), { follow: true, dark: ${dark} });

    // Messages envoyés par l'app React Native (postMessage)
    document.addEventListener('message', function (event) {
      var msg = JSON.parse(event.data);
      if (msg.metric) netmap.setMetric(msg.metric);
      if (msg.type === 'init') netmap.setPoints(msg.points, true);
      if (msg.type === 'events') netmap.setEvents(msg.events);
      if (msg.type === 'point') netmap.addPoint(msg.point);
    });

    window.ReactNativeWebView.postMessage('ready');
  </script>
</body>
</html>`;

const show = (v: number | null, unit: string, digits = 0) => (v === null ? 'N/A' : v.toFixed(digits) + unit);

export default function MapScreen() {
  const { theme } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const html = useMemo(() => buildHtml(theme.name === 'dark', theme.bg), [theme]);
  const webViewRef = useRef<WebView>(null);
  const mapReady = useRef(false);
  const metricRef = useRef('technology');
  const periodRef = useRef(PERIODS[0].ms);
  const [metric, setMetric] = useState('technology');
  const [period, setPeriod] = useState(PERIODS[0].ms);
  const [last, setLast] = useState<GpsPoint | null>(null);
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const send = (msg: object) => webViewRef.current?.postMessage(JSON.stringify(msg));

  // Charge les points de la période choisie depuis la base locale
  const loadPoints = async () => {
    try {
      const points = await getSampled<GpsPoint>('gps_metrics', Date.now() - periodRef.current, MAX_POINTS);
      send({ type: 'init', points, metric: metricRef.current });
      setCount(points.length);
      if (points.length > 0) {
        setLast(prev => prev ?? points[points.length - 1]);
      }
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
    await loadEvents();
  };

  // Événements de signalisation de la période (affichés en icônes sur la carte)
  const loadEvents = async () => {
    try {
      const since = Date.now() - periodRef.current;
      const events = await getRecent<SignalingEvent>('rrc_messages', MAX_EVENTS, 'android_event');
      send({ type: 'events', events: events.filter(e => e.timestamp >= since) });
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  };

  // Les points sont collectés et enregistrés par le service de collecte ; l'écran ne fait que les afficher
  useEffect(
    () =>
      onGpsPoint(point => {
        setLast(point);
        setCount(c => c + 1);
        if (mapReady.current) send({ type: 'point', point });
      }),
    [],
  );

  useEffect(() => {
    const timer = setInterval(() => {
      if (mapReady.current) loadEvents();
    }, EVENTS_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const onMessage = async (event: WebViewMessageEvent) => {
    if (event.nativeEvent.data !== 'ready') return;
    await loadPoints();
    mapReady.current = true;
  };

  const selectMetric = (key: string) => {
    metricRef.current = key;
    setMetric(key);
    send({ type: 'metric', metric: key });
  };

  const selectPeriod = (ms: number) => {
    periodRef.current = ms;
    setPeriod(ms);
    if (mapReady.current) loadPoints();
  };

  return (
    <View style={styles.container}>
      <View style={styles.panel}>
        {error && <Text style={styles.error}>{error}</Text>}
        {last ? (
          <>
            <Text style={styles.muted}>Lat : {last.latitude.toFixed(6)} · Lon : {last.longitude.toFixed(6)}</Text>
            <Text>
              Altitude : {show(last.altitude, ' m')} · Vitesse :{' '}
              {last.speed !== null ? (last.speed * 3.6).toFixed(1) + ' km/h' : 'N/A'} · Cap : {show(last.bearing, '°')}
            </Text>
            <Text>
              Précision : {show(last.accuracy, ' m')} · Source : {last.provider} · Heure :{' '}
              {new Date(last.timestamp).toLocaleTimeString()}
            </Text>
            <Text>
              {last.networkType} · Cell ID {last.cellId ?? 'N/A'} · PCI {last.pci ?? 'N/A'} · {last.band} · Points : {count}
            </Text>
          </>
        ) : (
          !error && <Text>Recherche de la position... (localisation activée ?)</Text>
        )}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips}>
          {METRIC_OPTIONS.map(o => (
            <TouchableOpacity
              key={o.key}
              style={[styles.chip, metric === o.key && styles.chipActive]}
              onPress={() => selectMetric(o.key)}>
              <Text style={[styles.chipText, metric === o.key && styles.chipTextActive]}>{o.label}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
        <View style={styles.periods}>
          {PERIODS.map(p => (
            <TouchableOpacity
              key={p.label}
              style={[styles.chip, period === p.ms && styles.chipActive]}
              onPress={() => selectPeriod(p.ms)}>
              <Text style={[styles.chipText, period === p.ms && styles.chipTextActive]}>{p.label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
      <WebView
        ref={webViewRef}
        source={{ html }}
        originWhitelist={['*']}
        onMessage={onMessage}
        style={styles.map}
      />
    </View>
  );
}

const makeStyles = (t: Theme) => StyleSheet.create({
  container: { flex: 1, backgroundColor: t.bg },
  panel: { backgroundColor: t.surface, padding: 12, borderBottomWidth: 1, borderBottomColor: t.line },
  muted: { color: t.muted, fontSize: 13 },
  error: { color: t.danger, marginBottom: 4 },
  chips: { marginTop: 8 },
  periods: { flexDirection: 'row', marginTop: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: t.raised, borderWidth: 1, borderColor: t.line, marginRight: 6 },
  chipActive: { backgroundColor: t.cyan + '2A', borderColor: t.cyan + '99' },
  chipText: { color: t.muted, fontSize: 13 },
  chipTextActive: { color: t.cyan },
  map: { flex: 1, backgroundColor: t.bg },
});
