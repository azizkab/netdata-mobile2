import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { GpsPoint, onGpsPoint } from '../services/collector';
import { getSampled } from '../database/db';

const MAX_POINTS = 2000;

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

const LEAFLET_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    html, body, #map { height: 100%; margin: 0; padding: 0; }
    .legend { background: #fff; padding: 6px 8px; border-radius: 6px; font: 12px sans-serif; line-height: 18px; box-shadow: 0 1px 4px rgba(0,0,0,.3); max-width: 190px; }
    .legend i { display: inline-block; width: 12px; height: 12px; border-radius: 50%; margin-right: 6px; vertical-align: -2px; }
    .popup td { padding: 1px 6px 1px 0; font-size: 12px; vertical-align: top; }
    .popup td:first-child { color: #666; }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var map = L.map('map', { preferCanvas: true }).setView([46.6, 2.4], 5);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);

    var GREEN_RED = ['#1a9850', '#91cf60', '#fc8d59', '#d73027'];
    var GREEN_RED_3 = ['#1a9850', '#fc8d59', '#d73027'];
    var BLUES = ['#08306b', '#2171b5', '#6baed6', '#c6dbef'];
    var NO_VALUE = '#9e9e9e';
    var CAT_PALETTE = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#17becf', '#bcbd22', '#393b79'];
    var catIndex = {};
    var QUALITY = ['Excellent', 'Bon', 'Moyen', 'Faible'];

    var METRICS = {
      technology: { label: 'Technologie', type: 'cat',
        get: function (p) {
          if (p.transport === 'Wi-Fi') return 'Wi-Fi';
          return p.networkType && p.networkType !== 'N/A' && p.networkType !== 'Inconnu' ? p.networkType : null;
        },
        colors: { '5G SA': '#6a1b9a', '5G NSA': '#ab47bc', '4G': '#1e5aa0', '3G': '#e67e22', '2G': '#c0392b', 'Wi-Fi': '#16a085', 'IWLAN': '#16a085' } },
      signal: { label: 'Signal mobile', unit: ' dBm', get: function (p) { return p.signal_dbm; }, steps: [-80, -90, -100], higher: true, names: QUALITY },
      rsrp: { label: 'RSRP', unit: ' dBm', get: function (p) { return p.rsrp; }, steps: [-80, -90, -100], higher: true, names: QUALITY },
      rsrq: { label: 'RSRQ', unit: ' dB', get: function (p) { return p.rsrq; }, steps: [-10, -15, -20], higher: true, names: QUALITY },
      sinr: { label: 'SINR', unit: ' dB', get: function (p) { return p.sinr; }, steps: [20, 13, 0], higher: true, names: QUALITY },
      wifi: { label: 'Signal Wi-Fi', unit: ' dBm', get: function (p) { return p.wifi_rssi; }, steps: [-50, -60, -70], higher: true, names: QUALITY },
      cell: { label: 'Cellule (Cell ID)', type: 'cat', get: function (p) { return p.cellId; } },
      rx: { label: 'Débit reçu', unit: ' Ko/s', get: function (p) { return isNum(p.rx_rate) ? p.rx_rate / 1024 : null; },
        steps: [1000, 100, 10], higher: true, names: ['Très élevé', 'Élevé', 'Moyen', 'Faible'], colors: BLUES },
      battery: { label: 'Batterie', unit: ' %', get: function (p) { return p.battery_level; }, steps: [50, 20], higher: true, names: ['Bonne', 'Moyenne', 'Faible'] },
      cpu: { label: 'CPU', unit: ' %', get: function (p) { return isNum(p.cpu_usage) && p.cpu_usage >= 0 ? p.cpu_usage : null; },
        steps: [50, 80], higher: false, names: ['Normal', 'Élevé', 'Très élevé'] },
      risk: { label: 'Score de risque', unit: '', get: function (p) { return p.risk_score; }, steps: [30, 55, 75], higher: false,
        names: ['Normal', 'Anomalie réseau', 'Menace potentielle', 'Menace confirmée'], colors: ['#27ae60', '#f39c12', '#e67e22', '#c0392b'] }
    };

    var metric = 'technology';
    var points = [];
    var markers = [];
    var track = L.polyline([], { color: '#7f8c8d', weight: 3, opacity: 0.6 }).addTo(map);
    var dots = L.layerGroup().addTo(map);
    var current = null;

    var legend = L.control({ position: 'bottomleft' });
    legend.onAdd = function () { this.div = L.DomUtil.create('div', 'legend'); return this.div; };
    legend.addTo(map);
    // La légende est masquée pendant l'affichage du détail d'un point (sinon elle le recouvre)
    map.on('popupopen', function () { legend.div.style.display = 'none'; });
    map.on('popupclose', function () { legend.div.style.display = ''; });

    function isNum(v) { return typeof v === 'number' && !isNaN(v); }
    function esc(v) {
      return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }
    function fmt(v, digits, unit) { return isNum(v) ? v.toFixed(digits) + (unit || '') : 'N/A'; }

    function classIndex(m, v) {
      for (var i = 0; i < m.steps.length; i++) {
        if (m.higher ? v >= m.steps[i] : v < m.steps[i]) return i;
      }
      return m.steps.length;
    }
    function palette(m) { return m.colors || (m.steps.length === 2 ? GREEN_RED_3 : GREEN_RED); }
    // Une couleur par valeur, attribuée dans l'ordre d'apparition
    function catColor(m, v) {
      if (m.colors) return m.colors[v] || '#34495e';
      if (!(v in catIndex)) catIndex[v] = Object.keys(catIndex).length;
      return CAT_PALETTE[catIndex[v] % CAT_PALETTE.length];
    }

    function colorOf(p) {
      var m = METRICS[metric];
      var v = m.get(p);
      if (v === null || v === undefined || (m.type !== 'cat' && !isNum(v))) return NO_VALUE;
      return m.type === 'cat' ? catColor(m, v) : palette(m)[classIndex(m, v)];
    }

    function rangeText(m, i) {
      var s = m.steps, u = m.unit, last = s.length;
      if (m.higher) {
        if (i === 0) return '≥ ' + s[0] + u;
        if (i === last) return '< ' + s[last - 1] + u;
        return s[i] + ' à ' + s[i - 1] + u;
      }
      if (i === 0) return '< ' + s[0] + u;
      if (i === last) return '≥ ' + s[last - 1] + u;
      return s[i - 1] + ' à ' + s[i] + u;
    }

    function updateLegend() {
      var m = METRICS[metric];
      var rows = [];
      var missing = false;
      if (m.type === 'cat') {
        var counts = {};
        points.forEach(function (p) {
          var v = m.get(p);
          if (v === null || v === undefined) missing = true;
          else counts[v] = (counts[v] || 0) + 1;
        });
        var keys = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
        keys.slice(0, 8).forEach(function (k) {
          rows.push('<i style="background:' + catColor(m, k) + '"></i>' + esc(k) + ' (' + counts[k] + ')');
        });
        if (keys.length > 8) rows.push('+ ' + (keys.length - 8) + ' autre(s)');
      } else {
        for (var i = 0; i <= m.steps.length; i++) {
          rows.push('<i style="background:' + palette(m)[i] + '"></i>' + esc(m.names[i]) + ' : ' + esc(rangeText(m, i)));
        }
        missing = points.some(function (p) { return !isNum(m.get(p)); });
      }
      if (missing) rows.push('<i style="background:' + NO_VALUE + '"></i>Pas de mesure');
      legend.div.innerHTML = '<b>' + esc(m.label) + '</b><br>' + (rows.length ? rows.join('<br>') : 'Aucun point');
    }

    function popup(p) {
      var cell = [p.cellId, p.pci, p.tac].map(function (v) { return v === null || v === undefined ? 'N/A' : v; }).join(' / ');
      var rows = [
        ['Date', new Date(p.timestamp).toLocaleString('fr-FR')],
        ['Position', p.latitude.toFixed(5) + ', ' + p.longitude.toFixed(5) + (isNum(p.accuracy) ? ' (± ' + p.accuracy.toFixed(0) + ' m)' : '')],
        ['Vitesse', isNum(p.speed) ? (p.speed * 3.6).toFixed(1) + ' km/h' : 'N/A'],
        ['Connexion', p.transport || 'N/A'],
        ['Réseau', (p.networkType || 'N/A') + (p.operator ? ' · ' + p.operator : '')],
        ['Cell ID / PCI / TAC', cell],
        ['Bande', p.band || 'N/A'],
        ['Signal', fmt(p.signal_dbm, 0, ' dBm')],
        ['RSRP / RSRQ / SINR', fmt(p.rsrp, 0, ' dBm') + ' / ' + fmt(p.rsrq, 0, ' dB') + ' / ' + fmt(p.sinr, 0, ' dB')],
        ['Wi-Fi', fmt(p.wifi_rssi, 0, ' dBm')],
        ['Débit reçu / envoyé', fmt(isNum(p.rx_rate) ? p.rx_rate / 1024 : null, 1, ' Ko/s') + ' / ' + fmt(isNum(p.tx_rate) ? p.tx_rate / 1024 : null, 1, ' Ko/s')],
        ['Batterie', fmt(p.battery_level, 0, ' %')],
        ['CPU', fmt(isNum(p.cpu_usage) && p.cpu_usage >= 0 ? p.cpu_usage : null, 0, ' %')],
        ['Score de risque', fmt(p.risk_score, 0, '')]
      ];
      return '<table class="popup">' + rows.map(function (r) {
        return '<tr><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td></tr>';
      }).join('') + '</table>';
    }

    function addPoint(p) {
      var ll = [p.latitude, p.longitude];
      points.push(p);
      track.addLatLng(ll);
      var c = colorOf(p);
      markers.push(L.circleMarker(ll, { radius: 5, weight: 1, color: '#fff', fillColor: c, fillOpacity: 0.9 })
        .bindPopup(popup(p)).addTo(dots));
      if (!current) current = L.marker(ll).addTo(map);
      else current.setLatLng(ll);
      current.bindPopup(popup(p));
    }

    function recolor() {
      markers.forEach(function (mk, i) { mk.setStyle({ fillColor: colorOf(points[i]) }); });
      updateLegend();
    }

    function reset(list) {
      catIndex = {};
      points = [];
      markers = [];
      dots.clearLayers();
      track.setLatLngs([]);
      list.forEach(addPoint);
      updateLegend();
      if (points.length) map.fitBounds(track.getBounds(), { maxZoom: 16, padding: [20, 20] });
    }

    // Messages envoyés par l'app React Native (postMessage)
    document.addEventListener('message', function (event) {
      var msg = JSON.parse(event.data);
      if (msg.metric) metric = msg.metric;
      if (msg.type === 'init') reset(msg.points);
      if (msg.type === 'metric') recolor();
      if (msg.type === 'point') {
        addPoint(msg.point);
        updateLegend();
        map.panTo([msg.point.latitude, msg.point.longitude]);
      }
    });

    updateLegend();
    window.ReactNativeWebView.postMessage('ready');
  </script>
</body>
</html>`;

const show = (v: number | null, unit: string, digits = 0) => (v === null ? 'N/A' : v.toFixed(digits) + unit);

export default function MapScreen() {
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
            <Text>Lat : {last.latitude.toFixed(6)} · Lon : {last.longitude.toFixed(6)}</Text>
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
        source={{ html: LEAFLET_HTML }}
        originWhitelist={['*']}
        onMessage={onMessage}
        style={styles.map}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  panel: { backgroundColor: '#fff', padding: 12, elevation: 2 },
  error: { color: 'red', marginBottom: 4 },
  chips: { marginTop: 8 },
  periods: { flexDirection: 'row', marginTop: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: '#eef3f9', marginRight: 6 },
  chipActive: { backgroundColor: '#1e5aa0' },
  chipText: { color: '#1e5aa0', fontSize: 13 },
  chipTextActive: { color: '#fff' },
  map: { flex: 1 },
});
