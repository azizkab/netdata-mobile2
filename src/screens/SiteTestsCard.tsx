// Carte « Tester un site » de l'onglet Réseau : URL libre, sites connus, favoris, test automatique
import React, { useEffect, useState } from 'react';
import { View, StyleSheet, TouchableOpacity, Switch, Keyboard } from 'react-native';
import { Text, TextInput, Theme, useTheme, useThemedStyles } from '../ui/theme';
import {
  Site, SiteResult, KNOWN_SITES, normalizeUrl, testSite,
  getFavorites, saveFavorites, isAutoTestEnabled, setAutoTestEnabled,
} from '../services/siteTests';

const hostName = (url: string) => url.replace(/^https?:\/\//i, '').split(/[/:?#]/)[0];
const ms = (v: number | null) => (v === null ? 'N/A' : `${v} ms`);

export default function SiteTestsCard() {
  const { theme } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [favorites, setFavorites] = useState<Site[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [autoTest, setAutoTest] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [results, setResults] = useState<SiteResult[]>([]);

  useEffect(() => {
    getFavorites().then(setFavorites).catch(() => {});
    isAutoTestEnabled().then(setAutoTest).catch(() => {});
  }, []);

  const verdictColor = (r: SiteResult) =>
    r.verdict === 'Rapide' ? theme.ok : r.verdict === 'Correct' ? theme.warn : theme.danger;

  // Teste une liste de sites l'un après l'autre, puis classe du plus rapide au plus lent
  const run = async (sites: Site[]) => {
    if (running || sites.length === 0) return;
    Keyboard.dismiss();
    setRunning(true);
    setResults([]);
    const done: SiteResult[] = [];
    for (let i = 0; i < sites.length; i++) {
      setProgress(`Test ${i + 1}/${sites.length} : ${sites[i].name}`);
      done.push(await testSite(sites[i]));
      setResults([...done]);
    }
    setProgress(null);
    setRunning(false);
  };

  const parsedInput = () => {
    const url = normalizeUrl(input);
    setInputError(url ? null : 'Adresse invalide (exemple : www.exemple.com)');
    return url ? { name: hostName(url), url } : null;
  };

  const testInput = () => {
    const site = parsedInput();
    if (site) run([site]);
  };

  const addFavorite = async (site: Site | null) => {
    if (!site || favorites.some(f => f.url === site.url)) return;
    const next = [...favorites, site];
    setFavorites(next);
    await saveFavorites(next);
  };

  const removeFavorite = async (url: string) => {
    const next = favorites.filter(f => f.url !== url);
    setFavorites(next);
    setSelected(s => s.filter(u => u !== url));
    await saveFavorites(next);
  };

  const toggle = (url: string) => setSelected(s => (s.includes(url) ? s.filter(u => u !== url) : [...s, url]));

  const toggleAuto = async (enabled: boolean) => {
    setAutoTest(enabled);
    await setAutoTestEnabled(enabled);
  };

  const allSites = [...favorites, ...KNOWN_SITES.flatMap(c => c.sites)];
  const selectedSites = selected.map(url => allSites.find(s => s.url === url)).filter((s): s is Site => !!s);
  const ranking = [...results].sort((a, b) => (a.totalMs ?? Infinity) - (b.totalMs ?? Infinity));

  const chip = (site: Site, removable = false) => {
    const on = selected.includes(site.url);
    return (
      <TouchableOpacity
        key={site.url}
        style={[styles.chip, on && styles.chipOn]}
        onPress={() => toggle(site.url)}
        onLongPress={removable ? () => removeFavorite(site.url) : undefined}>
        <Text style={[styles.chipText, on && styles.chipTextOn]}>{removable ? `★ ${site.name}` : site.name}</Text>
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.card}>
      <Text display style={styles.title}>Tester un site</Text>

      <View style={styles.row}>
        <TextInput
          style={styles.input}
          value={input}
          onChangeText={t => { setInput(t); setInputError(null); }}
          placeholder="www.exemple.com"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          onSubmitEditing={testInput}
        />
        <TouchableOpacity style={[styles.button, running && styles.disabled]} disabled={running} onPress={testInput}>
          <Text style={styles.buttonText}>Tester</Text>
        </TouchableOpacity>
      </View>
      {inputError && <Text style={styles.error}>{inputError}</Text>}
      <TouchableOpacity onPress={() => addFavorite(parsedInput())}>
        <Text style={styles.link}>☆ Ajouter cette adresse aux favoris</Text>
      </TouchableOpacity>

      {favorites.length > 0 && (
        <>
          <Text style={styles.subtitle}>Favoris <Text style={styles.small}>(appui long pour retirer)</Text></Text>
          <View style={styles.chips}>{favorites.map(f => chip(f, true))}</View>
          <View style={styles.switchRow}>
            <Text style={styles.switchText}>Tester les favoris automatiquement toutes les 15 min</Text>
            <Switch value={autoTest} onValueChange={toggleAuto} trackColor={{ false: theme.line, true: theme.cyan }} thumbColor={autoTest ? theme.text : theme.muted} />
          </View>
        </>
      )}

      <Text style={styles.subtitle}>Sites connus</Text>
      {KNOWN_SITES.map(c => (
        <View key={c.category} style={styles.category}>
          <Text style={styles.small}>{c.category}</Text>
          <View style={styles.chips}>{c.sites.map(s => chip(s))}</View>
        </View>
      ))}

      <View style={styles.row}>
        <TouchableOpacity
          style={[styles.button, styles.grow, (running || selectedSites.length === 0) && styles.disabled]}
          disabled={running || selectedSites.length === 0}
          onPress={() => run(selectedSites)}>
          <Text style={styles.buttonText}>Tester la sélection ({selectedSites.length})</Text>
        </TouchableOpacity>
        {selected.length > 0 && (
          <TouchableOpacity style={[styles.button, styles.secondary]} onPress={() => setSelected([])}>
            <Text style={styles.buttonTextSecondary}>Effacer</Text>
          </TouchableOpacity>
        )}
      </View>

      {progress && <Text style={styles.progress}>{progress}</Text>}

      {ranking.length > 0 && (
        <>
          <Text style={styles.subtitle}>Résultats {ranking.length > 1 ? '(du plus rapide au plus lent)' : ''}</Text>
          {ranking.map((r, i) => (
            <View key={`${r.url}-${r.timestamp}`} style={[styles.result, { borderLeftColor: verdictColor(r) }]}>
              <View style={styles.resultHead}>
                <Text style={styles.resultName}>{ranking.length > 1 ? `${i + 1}. ` : ''}{r.name}</Text>
                <Text display style={[styles.resultTotal, { color: verdictColor(r) }]}>
                  {r.totalMs !== null ? `${r.totalMs} ms` : '–'} · {r.verdict}
                </Text>
              </View>
              {r.error ? (
                <Text style={styles.error}>{r.error}</Text>
              ) : (
                <Text style={styles.small}>
                  DNS {ms(r.dnsMs)} · TCP {ms(r.tcpMs)} · TLS {ms(r.tlsMs)} · 1re réponse {ms(r.responseMs)} · code {r.statusCode}
                  {r.lossPercent ? ` · perte ${r.lossPercent} %` : ''}
                </Text>
              )}
              <Text style={styles.small}>{r.transport ?? ''}{r.transport === 'Mobile' && r.networkType ? ` (${r.networkType})` : ''}</Text>
            </View>
          ))}
        </>
      )}
    </View>
  );
}

const makeStyles = (t: Theme) => StyleSheet.create({
  card: { backgroundColor: t.surface, borderRadius: 12, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: t.line },
  title: { fontSize: 17, marginBottom: 10 },
  subtitle: { fontSize: 15, fontWeight: 'bold', marginTop: 14, marginBottom: 6, color: t.cyan },
  small: { fontSize: 12, color: t.muted },
  error: { color: t.danger, fontSize: 13, marginTop: 4 },
  link: { color: t.cyan, fontSize: 13, marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  input: { flex: 1, borderWidth: 1, borderColor: t.line, backgroundColor: t.raised, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9, marginRight: 8 },
  button: { backgroundColor: t.cyan, paddingVertical: 11, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center' },
  grow: { flex: 1, marginRight: 8 },
  secondary: { backgroundColor: t.raised, borderWidth: 1, borderColor: t.line },
  disabled: { opacity: 0.5 },
  buttonText: { color: t.onAccent, fontWeight: 'bold' },
  buttonTextSecondary: { color: t.text, fontWeight: 'bold' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: t.raised, borderWidth: 1, borderColor: t.line, marginRight: 6, marginBottom: 6 },
  chipOn: { backgroundColor: t.cyan + '2A', borderColor: t.cyan + '99' },
  chipText: { color: t.muted, fontSize: 13 },
  chipTextOn: { color: t.cyan },
  category: { marginBottom: 4 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
  switchText: { flex: 1, marginRight: 8, fontSize: 13 },
  progress: { color: t.cyan, marginTop: 10 },
  result: { borderLeftWidth: 3, paddingLeft: 10, marginBottom: 10 },
  resultHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  resultName: { fontWeight: 'bold', flexShrink: 1 },
  resultTotal: { fontSize: 15 },
});
