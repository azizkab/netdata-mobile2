import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View, StyleSheet, TouchableOpacity, Alert, Switch } from 'react-native';
import { Text, TextInput, Theme, useTheme, useThemedStyles } from '../ui/theme';
import { TABLES, TableName, countRows, clearAll, countUnsynced, getSetting } from '../database/db';
import { COLLECT_INTERVAL_MS, startBackground, stopBackground, isBackgroundRunning } from '../services/collector';
import { login, logout, isLoggedIn, pairDevice } from '../services/api';
import { syncOnce, SYNC_INTERVAL_MS } from '../services/sync';
import FlowMonitor from '../native/FlowMonitor';
import SystemMetrics from '../native/SystemMetrics';
import { UpdateInfo, checkForUpdate, installUpdate } from '../services/update';

const errorText = (e: any) => e?.message ?? String(e);

export default function SettingsScreen() {
  const styles = useThemedStyles(makeStyles);
  const { theme, setThemeName } = useTheme();
  const [counts, setCounts] = useState<Record<TableName, number> | null>(null);
  const [background, setBackground] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [serverUrl, setServerUrl] = useState('https://netdata-aziz.duckdns.org');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [pairingCode, setPairingCode] = useState('');
  const [accountMode, setAccountMode] = useState(false);
  const [loggedIn, setLoggedIn] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [unsynced, setUnsynced] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [vpn, setVpn] = useState(false);
  const [usageAccess, setUsageAccess] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setCounts(await countRows());
      setBackground(await isBackgroundRunning());
      setLoggedIn(await isLoggedIn());
      setUnsynced(await countUnsynced());
      const last = await getSetting('last_sync');
      setLastSync(last ? new Date(Number(last)).toLocaleString() : null);
      setSyncError(await getSetting('last_sync_error'));
      setVpn(await FlowMonitor.isVpnRunning());
      setUsageAccess(await FlowMonitor.hasUsageAccess());
    } catch (e: any) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    const loadServer = async () => {
      try {
        const url = await getSetting('server_url');
        const user = await getSetting('username');
        if (url) setServerUrl(url);
        if (user) setUsername(user);
      } catch (e: any) {
        setError(errorText(e));
      }
    };
    loadServer();
    refresh();
    SystemMetrics.getAppVersion().then(v => setAppVersion(v.versionName)).catch(() => {});
  }, [refresh]);

  const handleLogin = async () => {
    setBusy(true);
    setInfo(null);
    setError(null);
    try {
      await login(serverUrl, username, password);
      setPassword('');
      setInfo('Connecté au serveur');
    } catch (e: any) {
      setError('Connexion : ' + errorText(e));
    }
    setBusy(false);
    refresh();
  };

  const handlePair = async () => {
    setBusy(true);
    setInfo(null);
    setError(null);
    try {
      await pairDevice(serverUrl, pairingCode);
      setPairingCode('');
      setUsername((await getSetting('username')) ?? username);
      setInfo('Téléphone associé au serveur');
    } catch (e: any) {
      setError('Association : ' + errorText(e));
    }
    setBusy(false);
    refresh();
  };

  const handleLogout = async () => {
    await logout();
    setInfo('Déconnecté');
    refresh();
  };

  const handleSync = async () => {
    setBusy(true);
    setInfo(null);
    setError(null);
    try {
      const sent = await syncOnce();
      setInfo(`${sent} enregistrement(s) envoyé(s)`);
    } catch (e: any) {
      setError('Synchronisation : ' + errorText(e));
    }
    setBusy(false);
    refresh();
  };

  const toggleBackground = async (enabled: boolean) => {
    try {
      if (enabled) {
        await startBackground();
      } else {
        await stopBackground();
      }
      setBackground(enabled);
    } catch (e: any) {
      setError(errorText(e));
    }
  };

  const toggleVpn = async (enabled: boolean) => {
    try {
      if (enabled) {
        const accepted = await FlowMonitor.startVpn();
        if (!accepted) setError('Autorisation VPN refusée');
        setVpn(accepted);
      } else {
        await FlowMonitor.stopVpn();
        setVpn(false);
      }
    } catch (e: any) {
      setError(errorText(e));
    }
  };

  const handleCheckUpdate = async () => {
    setUpdateMessage('Recherche...');
    try {
      const u = await checkForUpdate();
      setUpdate(u);
      setUpdateMessage(!u ? 'Associe d\'abord le téléphone à un serveur, ou aucune version n\'est publiée.'
        : u.available ? null : 'L\'application est à jour.');
    } catch (e: any) {
      setUpdateMessage('Vérification impossible : ' + errorText(e));
    }
  };

  const confirmClear = () => {
    Alert.alert('Vider la base', 'Supprimer toutes les données enregistrées ?', [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Supprimer',
        style: 'destructive',
        onPress: async () => {
          try {
            await clearAll();
          } catch (e: any) {
            setError(errorText(e));
          }
          refresh();
        },
      },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      {error && <Text style={styles.error}>Erreur : {error}</Text>}
      {info && <Text style={styles.info}>{info}</Text>}

      <View style={styles.card}>
        <Text display style={styles.title}>Serveur</Text>
        {loggedIn ? (
          <>
            <Text>Connecté à {serverUrl} ({username})</Text>
            <Text style={styles.small}>Synchronisation automatique toutes les {SYNC_INTERVAL_MS / 1000} s</Text>
            <Text>Dernière synchronisation : {lastSync ?? 'jamais'}</Text>
            <Text>En attente d'envoi : {unsynced ?? '...'}</Text>
            {syncError && <Text style={styles.error}>Dernière erreur : {syncError}</Text>}

            <TouchableOpacity style={[styles.button, busy && styles.disabled]} disabled={busy} onPress={handleSync}>
              <Text style={styles.buttonText}>{busy ? 'Envoi...' : 'Synchroniser maintenant'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.button, styles.secondary]} onPress={handleLogout}>
              <Text style={styles.buttonTextSecondary}>Se déconnecter</Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            <Text style={styles.label}>Adresse du serveur</Text>
            <TextInput
              style={styles.input}
              value={serverUrl}
              onChangeText={setServerUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />

            {accountMode ? (
              <>
                <Text style={styles.label}>Utilisateur</Text>
                <TextInput
                  style={styles.input}
                  value={username}
                  onChangeText={setUsername}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Text style={styles.label}>Mot de passe</Text>
                <TextInput style={styles.input} value={password} onChangeText={setPassword} secureTextEntry />

                <TouchableOpacity style={[styles.button, busy && styles.disabled]} disabled={busy} onPress={handleLogin}>
                  <Text style={styles.buttonText}>{busy ? 'Connexion...' : 'Se connecter'}</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <Text style={styles.label}>Code d'association (6 chiffres)</Text>
                <TextInput
                  style={[styles.input, styles.code]}
                  value={pairingCode}
                  onChangeText={t => setPairingCode(t.replace(/\D/g, '').slice(0, 6))}
                  keyboardType="number-pad"
                  maxLength={6}
                  placeholder="123456"
                />
                <Text style={styles.small}>Code généré par l'administrateur sur le dashboard web (valable 10 min)</Text>

                <TouchableOpacity
                  style={[styles.button, (busy || pairingCode.length !== 6) && styles.disabled]}
                  disabled={busy || pairingCode.length !== 6}
                  onPress={handlePair}>
                  <Text style={styles.buttonText}>{busy ? 'Association...' : 'Associer ce téléphone'}</Text>
                </TouchableOpacity>
              </>
            )}

            <TouchableOpacity onPress={() => setAccountMode(!accountMode)}>
              <Text style={styles.link}>
                {accountMode ? 'Associer avec un code' : 'Se connecter avec un compte (administrateur)'}
              </Text>
            </TouchableOpacity>
          </>
        )}
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>Application</Text>
        <View style={styles.row}>
          <Text>Version installée</Text>
          <Text style={styles.bold}>{appVersion ?? '...'}</Text>
        </View>
        {update && (
          <View style={styles.row}>
            <Text>Dernière version publiée</Text>
            <Text style={styles.bold}>{update.latest}</Text>
          </View>
        )}
        {updateMessage && <Text style={styles.small}>{updateMessage}</Text>}
        {update?.available ? (
          <TouchableOpacity style={styles.button} onPress={() => installUpdate(update)}>
            <Text style={styles.buttonText}>Installer la version {update.latest} ({update.sizeMb} Mo)</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity style={[styles.button, styles.secondary]} onPress={handleCheckUpdate}>
            <Text style={styles.buttonTextSecondary}>Rechercher une mise à jour</Text>
          </TouchableOpacity>
        )}
        <Text style={styles.small}>
          La recherche est aussi faite au lancement de l'app, et toutes les 6 h en arrière-plan (notification).
        </Text>
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>Apparence</Text>
        <View style={styles.themeSwitch}>
          {(['dark', 'light'] as const).map(name => (
            <TouchableOpacity
              key={name}
              style={[styles.themeOption, theme.name === name && styles.themeOptionOn]}
              onPress={() => setThemeName(name)}>
              <Text style={{ color: theme.name === name ? theme.text : theme.muted, fontWeight: '500' }}>
                {name === 'dark' ? 'Sombre' : 'Clair'}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>Collecte en arrière-plan</Text>
        <View style={styles.row}>
          <Text>Service actif (notification permanente)</Text>
          <Switch value={background} onValueChange={toggleBackground} trackColor={{ false: theme.line, true: theme.cyan }} thumbColor={background ? theme.text : theme.muted} />
        </View>
        <Text style={styles.small}>
          Quand il est activé, la collecte continue même si l'app est fermée ou l'écran éteint.
        </Text>
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>Flux réseau (VPN local)</Text>
        <View style={styles.row}>
          <Text>Capture des requêtes DNS</Text>
          <Switch value={vpn} onValueChange={toggleVpn} trackColor={{ false: theme.line, true: theme.cyan }} thumbColor={vpn ? theme.text : theme.muted} />
        </View>
        <Text style={styles.small}>
          Seul le DNS passe par le VPN : domaines contactés, temps de réponse et application à l'origine.
        </Text>
        <View style={styles.row}>
          <Text>Volumes par application : {usageAccess ? 'autorisé' : 'non autorisé'}</Text>
        </View>
        {!usageAccess && (
          <TouchableOpacity style={styles.button} onPress={() => FlowMonitor.openUsageAccessSettings()}>
            <Text style={styles.buttonText}>Autoriser l'accès aux statistiques</Text>
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.card}>
        <Text display style={styles.title}>Base de données locale</Text>
        <Text style={styles.small}>SQLite chiffrée (SQLCipher AES-256)</Text>
        <Text style={styles.small}>Collecte automatique toutes les {COLLECT_INTERVAL_MS / 1000} s</Text>
        {counts ? (
          TABLES.map(table => (
            <View key={table} style={styles.row}>
              <Text>{table}</Text>
              <Text style={styles.bold}>{counts[table]}</Text>
            </View>
          ))
        ) : (
          <Text>Chargement...</Text>
        )}

        <TouchableOpacity style={styles.button} onPress={refresh}>
          <Text style={styles.buttonText}>Actualiser</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.button, styles.danger]} onPress={confirmClear}>
          <Text style={styles.buttonTextDanger}>Vider la base</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const makeStyles = (t: Theme) => StyleSheet.create({
  container: { padding: 16, backgroundColor: t.bg },
  card: { backgroundColor: t.surface, borderRadius: 12, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: t.line },
  title: { fontSize: 17, marginBottom: 6 },
  small: { fontSize: 12, color: t.muted, marginBottom: 4 },
  label: { marginTop: 10, marginBottom: 4, fontWeight: 'bold', color: t.muted },
  input: { borderWidth: 1, borderColor: t.line, backgroundColor: t.raised, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9 },
  code: { fontSize: 28, letterSpacing: 10, textAlign: 'center', color: t.cyan },
  link: { color: t.cyan, textAlign: 'center', marginTop: 14 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 5 },
  bold: { fontWeight: 'bold' },
  error: { color: t.danger, marginBottom: 8 },
  info: { color: t.ok, marginBottom: 8 },
  button: { backgroundColor: t.cyan, padding: 12, borderRadius: 10, alignItems: 'center', marginTop: 12 },
  secondary: { backgroundColor: t.raised, borderWidth: 1, borderColor: t.line },
  danger: { backgroundColor: 'transparent', borderWidth: 1, borderColor: t.danger },
  disabled: { opacity: 0.5 },
  buttonText: { color: t.onAccent, fontWeight: 'bold' },
  buttonTextSecondary: { color: t.text, fontWeight: 'bold' },
  buttonTextDanger: { color: t.danger, fontWeight: 'bold' },
  themeSwitch: { flexDirection: 'row', backgroundColor: t.raised, borderRadius: 10, padding: 3, borderWidth: 1, borderColor: t.line, marginTop: 6 },
  themeOption: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
  themeOptionOn: { backgroundColor: t.surface },
});
