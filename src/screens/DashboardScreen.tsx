import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, View, StyleSheet, Dimensions, TouchableOpacity } from 'react-native';
import { LineChart, BarChart } from 'react-native-chart-kit';
import Svg, { Circle } from 'react-native-svg';
import SystemMetrics, { MemoryInfo, StorageInfo, BatteryInfo, CpuInfo, ThermalZone } from '../native/SystemMetrics';
import NetworkMetrics, { ConnectionInfo, MobileInfo } from '../native/NetworkMetrics';
import { RiskReport, getLastRisk } from '../services/sync';
import { Text, Theme, useTheme, useThemedStyles, classColor, FONTS } from '../ui/theme';

const toGo = (bytes: number) => (bytes / 1024 ** 3).toFixed(2) + ' Go';

const MAX_POINTS = 20;
const REFRESH_OPTIONS = [1000, 5000, 10000];
const chartWidth = Dimensions.get('window').width - 64;

// Couleur du thème avec transparence (les graphiques attendent du rgba)
const rgba = (hex: string, opacity: number) => {
  const v = parseInt(hex.slice(1), 16);
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${opacity})`;
};

const makeChartConfig = (t: Theme) => ({
  backgroundGradientFrom: t.surface,
  backgroundGradientTo: t.surface,
  decimalPlaces: 0,
  color: (opacity = 1) => rgba(t.cyan, opacity),
  labelColor: (opacity = 1) => rgba(t.muted, opacity),
  propsForDots: { r: '0' },
  propsForBackgroundLines: { stroke: t.line, strokeDasharray: '3 6' },
  propsForLabels: { fontFamily: FONTS.regular },
});

const RING_RADIUS = 48;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

// Série invisible pour fixer l'échelle des courbes en pourcentage entre 0 et 100
const SCALE_0_100 = { data: [0, 100], color: () => 'transparent', withDots: false };

const getCpuTemp = (zones: ThermalZone[]) => {
  const cpuZones = zones.filter(z => z.type.toLowerCase().includes('cpu'));
  return cpuZones.length > 0 ? Math.max(...cpuZones.map(z => z.temp)) : null;
};

const pushPoint = (arr: number[], v: number) => [...arr, v].slice(-MAX_POINTS);

// Indicateur avec barre de niveau
function Tile({ label, value, unit, percent }: { label: string; value: string; unit?: string; percent: number | null }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.tile}>
      <Text style={styles.tileLabel}>{label}</Text>
      <Text display style={styles.tileValue}>
        {value}
        {unit ? <Text style={styles.tileUnit}> {unit}</Text> : null}
      </Text>
      <View style={styles.meter}>
        <View style={[styles.meterFill, { width: `${Math.max(0, Math.min(100, percent ?? 0))}%` }]} />
      </View>
    </View>
  );
}

export default function DashboardScreen() {
  const { theme } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const chartConfig = useMemo(() => makeChartConfig(theme), [theme]);
  const [risk, setRisk] = useState<RiskReport | null>(null);
  const [connection, setConnection] = useState<ConnectionInfo | null>(null);
  const [mobile, setMobile] = useState<MobileInfo | null>(null);
  const [memory, setMemory] = useState<MemoryInfo | null>(null);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [battery, setBattery] = useState<BatteryInfo | null>(null);
  const [cpu, setCpu] = useState<CpuInfo | null>(null);
  const [thermal, setThermal] = useState<ThermalZone[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [refreshMs, setRefreshMs] = useState(5000);
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [ramHistory, setRamHistory] = useState<number[]>([]);
  const [tempHistory, setTempHistory] = useState<number[]>([]);

  useEffect(() => {
    const load = async () => {
      try {
        const [m, s, b, c, t] = await Promise.all([
          SystemMetrics.getMemoryInfo(),
          SystemMetrics.getStorageInfo(),
          SystemMetrics.getBatteryInfo(),
          SystemMetrics.getCpuInfo(),
          SystemMetrics.getThermalInfo(),
        ]);
        setMemory(m);
        setStorage(s);
        setBattery(b);
        setCpu(c);
        setThermal(t);
        setError(null);

        try {
          setRisk(await getLastRisk());
          setConnection(await NetworkMetrics.getConnectionInfo());
          setMobile(await NetworkMetrics.getMobileInfo());
        } catch {
          // état réseau ou score indisponibles : le reste de l'écran s'affiche quand même
        }

        setCpuHistory(h => pushPoint(h, Math.max(0, c.usagePercent)));
        setRamHistory(h => pushPoint(h, m.usagePercent));
        const temp = getCpuTemp(t);
        if (temp !== null) {
          setTempHistory(h => pushPoint(h, temp));
        }
      } catch (e: any) {
        setError(e?.message ?? String(e));
      }
    };

    load();
    const id = setInterval(load, refreshMs);
    return () => clearInterval(id);
  }, [refreshMs]);

  const cpuTemp = getCpuTemp(thermal);
  const systemZone = thermal.find(z => z.type === 'xo-therm-usr');

  return (
    <ScrollView contentContainerStyle={styles.container}>
      {error && <Text style={styles.error}>Erreur : {error}</Text>}

      <View style={[styles.card, styles.state]}>
        <View style={styles.ring}>
          <Svg width={112} height={112} viewBox="0 0 112 112">
            <Circle cx={56} cy={56} r={RING_RADIUS} fill="none" stroke={theme.raised} strokeWidth={9} />
            {risk && (
              <Circle
                cx={56} cy={56} r={RING_RADIUS} fill="none" stroke={classColor(theme, risk.risk_class)} strokeWidth={9}
                strokeLinecap="round" strokeDasharray={`${RING_LENGTH}`}
                strokeDashoffset={RING_LENGTH * (1 - Math.min(100, risk.risk_score) / 100)}
                transform="rotate(-90 56 56)"
              />
            )}
          </Svg>
          <View style={styles.ringText}>
            <Text display style={[styles.ringValue, { color: risk ? classColor(theme, risk.risk_class) : theme.muted }]}>
              {risk ? Math.round(risk.risk_score) : '–'}
            </Text>
            <Text style={styles.ringUnit}>sur 100</Text>
          </View>
        </View>
        <View style={styles.stateInfo}>
          <Text display style={[styles.stateTitle, { color: risk ? classColor(theme, risk.risk_class) : theme.muted }]}>
            {risk ? (risk.risk_class === 'Normal' ? 'Aucune menace' : risk.risk_class) : 'Pas encore d’analyse'}
          </Text>
          <Text style={styles.stateText}>
            {risk ? `${risk.alerts.length} alerte(s) en cours` : 'Associe le téléphone dans Paramètres'}
          </Text>
          <View style={styles.tags}>
            {connection && <Text style={styles.tag}>{connection.transport}</Text>}
            {mobile && <Text style={styles.tag}>{mobile.networkType}</Text>}
            {mobile?.signalDbm != null && <Text style={styles.tag}>{mobile.signalDbm} dBm</Text>}
            {mobile?.operator ? <Text style={styles.tag}>{mobile.operator}</Text> : null}
          </View>
        </View>
      </View>

      <View style={styles.grid}>
        <Tile label="CPU" value={cpu && cpu.usagePercent >= 0 ? cpu.usagePercent.toFixed(0) : 'N/A'} unit="%" percent={cpu?.usagePercent ?? null} />
        <Tile label="RAM" value={memory ? memory.usagePercent.toFixed(0) : '…'} unit="%" percent={memory?.usagePercent ?? null} />
        <Tile label="Batterie" value={battery ? battery.level.toFixed(0) : '…'} unit={battery?.isCharging ? '% ⚡' : '%'} percent={battery?.level ?? null} />
        <Tile label="Stockage" value={storage ? storage.usagePercent.toFixed(0) : '…'} unit="%" percent={storage?.usagePercent ?? null} />
      </View>

      <View style={styles.card}>
        <View style={styles.titleRow}>
          <Text display style={styles.title}>CPU et RAM</Text>
          <View style={styles.segment}>
            {REFRESH_OPTIONS.map(ms => (
              <TouchableOpacity
                key={ms}
                style={[styles.segmentItem, refreshMs === ms && styles.segmentItemActive]}
                onPress={() => setRefreshMs(ms)}>
                <Text display style={[styles.segmentText, refreshMs === ms && styles.segmentTextActive]}>{ms / 1000} s</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        {cpuHistory.length >= 2 ? (
          <LineChart
            data={{
              labels: cpuHistory.map(() => ''),
              datasets: [
                { data: cpuHistory, color: (o = 1) => rgba(theme.cyan, o) },
                { data: ramHistory, color: (o = 1) => rgba(theme.violet, o) },
                SCALE_0_100,
              ],
              legend: ['CPU', 'RAM'],
            }}
            width={chartWidth}
            height={200}
            yAxisSuffix="%"
            chartConfig={chartConfig}
            bezier
          />
        ) : <Text style={styles.muted}>Collecte des données...</Text>}
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>CPU</Text>
        {cpu ? (
          <>
            <Text>Cœurs : {cpu.cores}</Text>
            <Text>Charge globale (estimée) : {cpu.usagePercent >= 0 ? cpu.usagePercent.toFixed(1) + ' %' : 'N/A'}</Text>
            <Text>Charge moyenne : {cpu.loadAverage >= 0 ? cpu.loadAverage.toFixed(2) : 'N/A'}</Text>
            {cpu.perCore.map(core => (
              <Text key={core.id}>
                Cœur {core.id} : {core.curFreqMHz >= 0
                  ? `${core.curFreqMHz.toFixed(0)} / ${core.maxFreqMHz.toFixed(0)} MHz (${core.load.toFixed(0)} %)`
                  : 'hors ligne'}
              </Text>
            ))}
            <BarChart
              data={{
                labels: cpu.perCore.map(core => 'C' + core.id),
                datasets: [{ data: cpu.perCore.map(core => Math.max(0, core.load)) }],
              }}
              width={chartWidth}
              height={200}
              yAxisLabel=""
              yAxisSuffix="%"
              fromZero
              chartConfig={chartConfig}
              style={styles.chart}
            />
          </>
        ) : <Text style={styles.muted}>Chargement...</Text>}
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>Température</Text>
        <Text>CPU : {cpuTemp !== null ? cpuTemp.toFixed(1) + ' °C' : 'N/A'}</Text>
        <Text>Batterie : {battery ? battery.temperature.toFixed(1) + ' °C' : 'N/A'}</Text>
        <Text>Système : {systemZone ? systemZone.temp.toFixed(1) + ' °C' : 'N/A'}</Text>
        <Text>Zones thermiques lisibles : {thermal.length}</Text>
        {tempHistory.length >= 2 && (
          <LineChart
            data={{
              labels: tempHistory.map(() => ''),
              datasets: [{ data: tempHistory, color: (o = 1) => rgba(theme.threat, o) }],
              legend: ['CPU (°C)'],
            }}
            width={chartWidth}
            height={180}
            yAxisSuffix="°"
            chartConfig={chartConfig}
            bezier
            style={styles.chart}
          />
        )}
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>RAM</Text>
        {memory ? (
          <>
            <Text>Totale : {toGo(memory.total)}</Text>
            <Text>Utilisée : {toGo(memory.used)}</Text>
            <Text>Disponible : {toGo(memory.available)}</Text>
            <Text>Utilisation : {memory.usagePercent.toFixed(1)} %</Text>
          </>
        ) : <Text style={styles.muted}>Chargement...</Text>}
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>Stockage</Text>
        {storage ? (
          <>
            <Text>Total : {toGo(storage.total)}</Text>
            <Text>Utilisé : {toGo(storage.used)}</Text>
            <Text>Libre : {toGo(storage.free)}</Text>
            <Text>Occupation : {storage.usagePercent.toFixed(1)} %</Text>
          </>
        ) : <Text style={styles.muted}>Chargement...</Text>}
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>Batterie</Text>
        {battery ? (
          <>
            <Text>Niveau : {battery.level.toFixed(0)} %</Text>
            <Text>En charge : {battery.isCharging ? 'Oui' : 'Non'}</Text>
            <Text>Santé : {battery.health}</Text>
            <Text>Température : {battery.temperature.toFixed(1)} °C</Text>
            <Text>Tension : {battery.voltage.toFixed(2)} V</Text>
            <Text>Intensité : {battery.currentNow.toFixed(0)} mA</Text>
            <Text>
              Temps avant charge complète :{' '}
              {battery.chargeTimeRemaining > 0
                ? Math.round(battery.chargeTimeRemaining / 60000) + ' min'
                : 'N/A'}
            </Text>
          </>
        ) : <Text style={styles.muted}>Chargement...</Text>}
      </View>
    </ScrollView>
  );
}

const makeStyles = (t: Theme) => StyleSheet.create({
  container: { padding: 16, backgroundColor: t.bg },
  card: { backgroundColor: t.surface, borderRadius: 12, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: t.line },
  title: { fontSize: 17, marginBottom: 8 },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  muted: { color: t.muted },
  error: { color: t.danger, marginBottom: 12 },
  chart: { marginTop: 8 },
  state: { flexDirection: 'row', alignItems: 'center' },
  ring: { width: 112, height: 112 },
  ringText: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  ringValue: { fontSize: 34, fontWeight: 'bold', lineHeight: 38 },
  ringUnit: { fontSize: 11, color: t.muted },
  stateInfo: { flex: 1, marginLeft: 14 },
  stateTitle: { fontSize: 18 },
  stateText: { fontSize: 13, color: t.muted, marginTop: 2, marginBottom: 8 },
  tags: { flexDirection: 'row', flexWrap: 'wrap' },
  tag: {
    fontSize: 12, paddingHorizontal: 9, paddingVertical: 2, borderRadius: 10, overflow: 'hidden',
    backgroundColor: t.raised, borderWidth: 1, borderColor: t.line, marginRight: 6, marginBottom: 6,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  tile: { width: '48.5%', backgroundColor: t.surface, borderRadius: 10, borderWidth: 1, borderColor: t.line, padding: 12, marginBottom: 10 },
  tileLabel: { fontSize: 12, color: t.muted },
  tileValue: { fontSize: 22 },
  tileUnit: { fontSize: 13, color: t.muted },
  meter: { height: 4, borderRadius: 2, backgroundColor: t.raised, marginTop: 6, overflow: 'hidden' },
  meterFill: { height: 4, borderRadius: 2, backgroundColor: t.cyan },
  segment: { flexDirection: 'row', backgroundColor: t.raised, borderRadius: 8, padding: 2, marginBottom: 8 },
  segmentItem: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 6 },
  segmentItemActive: { backgroundColor: t.surface },
  segmentText: { fontSize: 12, color: t.muted },
  segmentTextActive: { color: t.cyan },
});
