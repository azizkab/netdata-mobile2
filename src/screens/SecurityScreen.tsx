import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View, StyleSheet, TouchableOpacity } from 'react-native';
import { RiskReport, getLastRisk, syncOnce } from '../services/sync';
import { Text, Theme, useTheme, useThemedStyles, classColor, levelColor } from '../ui/theme';

const REFRESH_MS = 5000;

const COMPONENTS: { key: keyof RiskReport['components']; label: string; weight: string }[] = [
  { key: 'ml', label: 'Machine Learning', weight: '30 %' },
  { key: 'behavioral', label: 'Analyse comportementale', weight: '30 %' },
  { key: 'url', label: 'Réputation des domaines', weight: '20 %' },
  { key: 'mobile', label: 'Métriques mobiles', weight: '20 %' },
];

const ago = (timestamp: number) => {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  return seconds < 60 ? `il y a ${seconds} s` : `il y a ${Math.round(seconds / 60)} min`;
};

export default function SecurityScreen() {
  const { theme } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [risk, setRisk] = useState<RiskReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRisk(await getLastRisk());
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  const analyzeNow = async () => {
    setBusy(true);
    try {
      await syncOnce();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
    await load();
    setBusy(false);
  };

  if (!risk) {
    return (
      <View style={styles.empty}>
        {error && <Text style={styles.error}>{error}</Text>}
        <Text style={styles.emptyText}>Aucune analyse reçue pour l'instant.</Text>
        <Text style={styles.small}>Connecte-toi au serveur dans Paramètres : le score arrive avec la synchronisation.</Text>
      </View>
    );
  }

  const color = classColor(theme, risk.risk_class);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      {error && <Text style={styles.error}>{error}</Text>}

      <View style={[styles.scoreCard, { borderColor: color + '66', shadowColor: color }]}>
        <Text display style={[styles.scoreValue, { color, textShadowColor: color + '88' }]}>{Math.round(risk.risk_score)}</Text>
        <Text style={styles.scoreMax}>sur 100</Text>
        <Text display style={[styles.scoreClass, { color }]}>{risk.risk_class}</Text>
        <Text style={styles.scoreTime}>Analyse {ago(risk.timestamp)}</Text>
      </View>

      <TouchableOpacity style={[styles.button, busy && styles.disabled]} disabled={busy} onPress={analyzeNow}>
        <Text style={styles.buttonText}>{busy ? 'Envoi...' : 'Synchroniser et analyser'}</Text>
      </TouchableOpacity>

      <View style={styles.card}>
        <Text display style={styles.title}>Composantes du score</Text>
        {COMPONENTS.map(c => {
          const value = risk.components[c.key] ?? 0;
          return (
            <View key={c.key} style={styles.component}>
              <View style={styles.row}>
                <Text>{c.label} ({c.weight})</Text>
                <Text display style={styles.bold}>{Math.round(value)}</Text>
              </View>
              <View style={styles.barBackground}>
                <View style={[styles.bar, { width: `${Math.min(100, value)}%`, backgroundColor: levelColor(theme, value) }]} />
              </View>
            </View>
          );
        })}
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>Alertes ({risk.alerts.length})</Text>
        {risk.alerts.length === 0 ? (
          <Text style={styles.ok}>Aucune alerte</Text>
        ) : (
          risk.alerts.map(alert => (
            <Text key={alert} style={styles.alert}>• {alert}</Text>
          ))
        )}
      </View>

      {risk.suspicious_domains.length > 0 && (
        <View style={styles.card}>
          <Text display style={styles.title}>Domaines suspects</Text>
          {risk.suspicious_domains.map(d => (
            <View key={d.domain} style={styles.domain}>
              <Text style={styles.bold}>{d.domain}</Text>
              <Text style={styles.small}>
                {d.class} · score {d.score}
                {d.reasons.length > 0 ? ` · ${d.reasons.join(', ')}` : ''}
              </Text>
            </View>
          ))}
        </View>
      )}

      <View style={styles.card}>
        <Text display style={styles.title}>Prédictions</Text>
        <Text>
          Décharge batterie :{' '}
          {risk.predictions.battery_drain_per_hour !== null ? `${risk.predictions.battery_drain_per_hour} %/h` : 'N/A (en charge ou pas assez de données)'}
        </Text>
        <Text>
          Autonomie restante :{' '}
          {risk.predictions.battery_hours_left !== null ? `${risk.predictions.battery_hours_left} h` : 'N/A'}
        </Text>
        <Text>
          Signal mobile dans 30 min :{' '}
          {risk.predictions.signal_dbm_30min !== null
            ? `${risk.predictions.signal_dbm_30min} dBm${risk.predictions.signal_loss_risk ? ' (risque de perte)' : ''}`
            : 'N/A'}
        </Text>
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>État des modèles</Text>
        <Text>
          Isolation Forest / One-Class SVM :{' '}
          {risk.ml.score !== undefined ? `actifs (${risk.ml.training_windows} min d'historique)` : risk.ml.status}
        </Text>
        <Text>
          Référence adaptative : {risk.baseline.score !== undefined ? 'active' : risk.baseline.status}
        </Text>
        <Text>Classifieur de domaines : {risk.domain_model}</Text>
      </View>
    </ScrollView>
  );
}

const makeStyles = (t: Theme) => StyleSheet.create({
  container: { padding: 16, backgroundColor: t.bg },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: t.bg },
  emptyText: { fontSize: 16, fontWeight: 'bold', marginBottom: 8, textAlign: 'center' },
  card: { backgroundColor: t.surface, borderRadius: 12, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: t.line },
  scoreCard: {
    borderRadius: 14, paddingVertical: 22, marginBottom: 12, alignItems: 'center', backgroundColor: t.surface, borderWidth: 1,
    elevation: 6, shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 0 },
  },
  scoreValue: { fontSize: 64, lineHeight: 70, fontWeight: 'bold', textShadowRadius: 18, textShadowOffset: { width: 0, height: 0 } },
  scoreMax: { fontSize: 13, color: t.muted, marginTop: -4 },
  scoreClass: { fontSize: 22, marginTop: 8 },
  scoreTime: { fontSize: 12, color: t.muted, marginTop: 4 },
  title: { fontSize: 17, marginBottom: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  component: { marginBottom: 12 },
  barBackground: { height: 6, backgroundColor: t.raised, borderRadius: 3, marginTop: 6, overflow: 'hidden' },
  bar: { height: 6, borderRadius: 3 },
  bold: { fontWeight: 'bold' },
  small: { fontSize: 12, color: t.muted, textAlign: 'center' },
  alert: { color: t.danger, marginBottom: 4 },
  ok: { color: t.ok },
  domain: { marginBottom: 8 },
  error: { color: t.danger, marginBottom: 8 },
  button: { backgroundColor: t.cyan, padding: 12, borderRadius: 10, alignItems: 'center', marginBottom: 12 },
  disabled: { opacity: 0.5 },
  buttonText: { color: t.onAccent, fontWeight: 'bold' },
});
