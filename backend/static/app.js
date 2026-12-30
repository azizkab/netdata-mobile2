/* Dashboard web de supervision NetData (section 10 du CDC) */

const REFRESH_MS = 10000;
const ONLINE_MS = 2 * 60 * 1000;   // un téléphone synchronisé il y a moins de 2 min est « en ligne »

let accessToken = sessionStorage.getItem('access_token');
let refreshToken = sessionStorage.getItem('refresh_token');
let timer = null;
let charts = {};
let map = null;
let mapLayer = null;
let netmap = null;                 // carte d'un téléphone (map-core.js)
let mapMetric = 'technology';
let mapPeriod = 3600 * 1000;
let fleetPeriod = 3600 * 1000;     // carte de tous les téléphones
const fleetHidden = new Set();

// Couleurs des classes de risque : variables CSS du thème (sombre ou clair)
const CLASS_VARS = {
  'Normal': '--ok',
  'Anomalie réseau': '--warn',
  'Menace potentielle': '--threat',
  'Menace confirmée': '--danger',
};
const RISK_LEVELS = { 'Normal': 0, 'Anomalie réseau': 1, 'Menace potentielle': 2, 'Menace confirmée': 3 };
const LANE_BUCKETS = 48;            // couloirs de risque : 48 cases de 30 min sur 24 h
const LANES_REFRESH_MS = 60000;

/* ---------- Utilitaires ---------- */

const $ = sel => document.querySelector(sel);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (v, digits = 1, unit = '') => (v === null || v === undefined || Number.isNaN(Number(v)) ? 'N/A' : `${Number(v).toFixed(digits)}${unit}`);
const time = ms => new Date(ms).toLocaleTimeString('fr-FR');
const dateTime = v => (v ? new Date(v).toLocaleString('fr-FR') : 'jamais');
const classColor = c => `var(${CLASS_VARS[c] || '--muted'})`;
const barColor = v => `var(${v < 30 ? '--ok' : v < 55 ? '--warn' : v < 75 ? '--threat' : '--danger'})`;
// Valeur réelle d'une variable CSS (pour Chart.js, qui ne comprend pas var())
const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const alpha = (hex, a) => {
  const v = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`;
};
const ago = v => {
  if (!v) return 'jamais';
  const s = Math.max(0, Math.round((Date.now() - new Date(v).getTime()) / 1000));
  if (s < 60) return `il y a ${s} s`;
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return `il y a ${Math.round(s / 86400)} j`;
};
const view = html => { $('#app').innerHTML = html; };
const qs = params => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null)).toString();

/* ---------- API avec jetons JWT ---------- */

function saveTokens(access, refresh) {
  accessToken = access;
  sessionStorage.setItem('access_token', access);
  if (refresh) {
    refreshToken = refresh;
    sessionStorage.setItem('refresh_token', refresh);
  }
}

function logout() {
  accessToken = refreshToken = null;
  sessionStorage.clear();
  location.hash = '#/login';
  route();
}

async function rawFetch(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return fetch(path, { ...options, headers });
}

async function authorizedFetch(path, options = {}) {
  let res = await rawFetch(path, options);
  if (res.status === 401 && refreshToken) {
    const r = await fetch('/api/auth/refresh', { method: 'POST', headers: { Authorization: `Bearer ${refreshToken}` } });
    if (r.ok) {
      saveTokens((await r.json()).access_token);
      res = await rawFetch(path, options);
    }
  }
  if (res.status === 401 || res.status === 422) {
    logout();
    throw new Error('Session expirée');
  }
  return res;
}

async function api(path, options = {}) {
  const res = await authorizedFetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || body.msg || `Erreur ${res.status}`);
  return body;
}

/* ---------- Navigation ---------- */

function cleanup() {
  clearInterval(timer);
  timer = null;
  Object.values(charts).forEach(c => c.destroy());
  charts = {};
  if (map) {
    map.stop();   // arrête un déplacement en cours (sinon erreur Leaflet si on change de page pendant l'animation)
    map.remove();
    map = null;
    mapLayer = null;
    netmap = null;
  }
}

function route() {
  cleanup();
  const hash = location.hash || '#/devices';
  $('#topbar').classList.toggle('hidden', !accessToken);
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active', hash.startsWith(`#/${a.dataset.nav}`)));

  if (!accessToken) return renderLogin();
  if (hash.startsWith('#/device/')) return renderDevice(decodeURIComponent(hash.slice('#/device/'.length)));
  if (hash === '#/alerts') return renderAlerts();
  if (hash === '#/map') return renderFleetMap();
  if (hash === '#/install') return renderInstall();
  if (hash === '#/security') return renderSecurity();
  if (hash === '#/cells') return renderCells();
  if (hash === '#/ml') return renderQuality();
  return renderDevices();
}

window.addEventListener('hashchange', route);
$('#logout').addEventListener('click', logout);

/* ---------- Thème sombre / clair ---------- */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem('theme', theme);
  } catch (e) {
    // stockage indisponible : le thème reste valable pour cette page
  }
  document.querySelectorAll('[data-theme-choice]').forEach(b => b.classList.toggle('on', b.dataset.themeChoice === theme));
}

document.querySelectorAll('[data-theme-choice]').forEach(b => b.addEventListener('click', () => {
  applyTheme(b.dataset.themeChoice);
  route();   // redessine graphiques et carte avec les couleurs du thème
}));
applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

/* ---------- Connexion ---------- */

function renderLogin() {
  view(`
    <div class="card login">
      <div class="brand"><span class="bars" data-level="4"><span></span><span></span><span></span><span></span></span>NetData</div>
      <p class="muted">Supervision des téléphones : connexion administrateur</p>
      <form id="login-form">
        <input name="username" placeholder="Utilisateur" value="admin" autocomplete="username" required>
        <input name="password" type="password" placeholder="Mot de passe" autocomplete="current-password" required>
        <input name="code" class="hidden" placeholder="Code de vérification (6 chiffres)" inputmode="numeric" autocomplete="one-time-code" maxlength="6">
        <button class="primary" type="submit">Se connecter</button>
        <div id="login-error" class="error"></div>
      </form>
    </div>`);

  $('#login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const form = new FormData(e.target);
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: form.get('username'), password: form.get('password'), code: form.get('code') || undefined }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      // Double authentification activée : on demande le code de l'application d'authentification
      if (body.totp_required) {
        const code = e.target.querySelector('[name="code"]');
        code.classList.remove('hidden');
        code.required = true;
        code.focus();
      }
      $('#login-error').textContent = body.error || 'Connexion impossible';
      return;
    }
    saveTokens(body.access_token, body.refresh_token);
    location.hash = '#/devices';
    route();
  });
}

/* ---------- Liste des téléphones ---------- */

// Niveau de risque maximal par case de 30 min sur 24 h (null : pas d'analyse)
function laneLevels(predictions) {
  const start = Date.now() - 86400 * 1000;
  const levels = new Array(LANE_BUCKETS).fill(null);
  predictions.forEach(p => {
    const i = Math.floor((p.timestamp - start) / (86400 * 1000 / LANE_BUCKETS));
    const level = RISK_LEVELS[p.risk_class];
    if (i >= 0 && i < LANE_BUCKETS && level !== undefined) levels[i] = Math.max(levels[i] ?? 0, level);
  });
  return levels;
}

function signalLevel(dbm) {
  if (dbm === null || dbm === undefined) return 0;
  return dbm >= -85 ? 4 : dbm >= -95 ? 3 : dbm >= -105 ? 2 : 1;
}

function laneRow(d, predictions) {
  const online = d.last_sync && Date.now() - new Date(d.last_sync).getTime() < ONLINE_MS;
  const risk = d.risk;
  const levels = predictions ? laneLevels(predictions) : new Array(LANE_BUCKETS).fill(null);
  const net = d.revoked ? 'Révoqué' : online ? 'En ligne' : `Hors ligne, ${ago(d.last_sync)}`;
  const mobile = d.last_network;
  return `
    <div class="lane-row lane ${d.revoked ? 'revoked' : ''}" data-id="${esc(d._id)}">
      <div class="who">
        <b>${esc(d.name || d._id)}</b>
        <small><span class="dot ${online && !d.revoked ? 'on' : 'off'}"></span>${esc(net)}
          ${mobile ? `<span class="bars" data-level="${signalLevel(mobile.signal_dbm)}"><span></span><span></span><span></span><span></span></span>${esc(mobile.networkType ?? '')}` : ''}</small>
      </div>
      <div class="strip-cell"><div class="strip">${levels.map(l => `<i class="${l === null ? 'none' : `l${l}`}"></i>`).join('')}</div></div>
      <div class="score">
        ${risk && !d.revoked
          ? `<span class="num" style="color:${classColor(risk.risk_class)}">${Math.round(risk.risk_score)}</span><small>${esc(risk.risk_class)}</small>`
          : '<span class="num muted">–</span><small>aucune analyse</small>'}
      </div>
      <div class="lane-actions no-print">
        <button class="secondary small" data-action="rename">Renommer</button>
        ${d.revoked ? '' : '<button class="danger small" data-action="revoke">Révoquer</button>'}
        <button class="danger small" data-action="delete">Supprimer</button>
      </div>
    </div>`;
}

function alertsHtml(rows, names) {
  return rows.length
    ? rows.map(p => `
        <div class="alert-row">
          <span class="mark" style="background:${classColor(p.risk_class)}"></span>
          <div><time>${esc(new Date(p.timestamp).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }))}</time>
            <b>${esc(names[p.device_id] ?? p.device_id)}</b>
            <p>${esc(p.alerts?.[0] ?? p.risk_class)}${p.alerts?.length > 1 ? ` (+${p.alerts.length - 1})` : ''}</p></div>
        </div>`).join('')
    : '<div class="muted">Aucune alerte sur les dernières 24 h</div>';
}

async function renderDevices() {
  view(`
    <div class="toolbar">
      <div>
        <h1>Téléphones supervisés</h1>
        <div class="muted" id="fleet-sub">Chargement...</div>
      </div>
      <div class="pairing no-print">
        <input id="pair-name" placeholder="Nom du téléphone (optionnel)" maxlength="60">
        <button class="primary" id="add-device">Associer un téléphone</button>
      </div>
    </div>
    <div id="pairing-result"></div>
    <div id="error" class="error"></div>
    <div class="fleet">
      <section class="card lanes">
        <div class="lane-row lanes-head"><span>Téléphone</span>
          <div class="hours"><span>il y a 24 h</span><span>18 h</span><span>12 h</span><span>6 h</span><span>maintenant</span></div>
          <span style="text-align:right">Risque</span><span></span></div>
        <div id="device-list"></div>
        <div class="lanes-legend">
          <span><i class="l0" style="background:color-mix(in srgb, var(--ok) 32%, transparent)"></i>Normal</span>
          <span><i style="background:var(--warn)"></i>Anomalie réseau</span>
          <span><i style="background:var(--threat)"></i>Menace potentielle</span>
          <span><i style="background:var(--danger)"></i>Menace confirmée</span>
          <span><i style="background:repeating-linear-gradient(45deg, var(--line) 0 3px, transparent 3px 6px)"></i>Pas d'analyse</span>
        </div>
      </section>
      <aside class="card">
        <div class="summary">
          <div><span class="num" id="sum-online">–</span><small>en ligne</small></div>
          <div><span class="num" id="sum-alert" style="color:var(--danger)">–</span><small>en alerte</small></div>
          <div><span class="num" id="sum-minutes">–</span><small>min en alerte (24 h)</small></div>
        </div>
        <h2>Dernières alertes</h2>
        <div id="recent-alerts" class="muted">Chargement...</div>
      </aside>
    </div>`);

  $('#add-device').addEventListener('click', createPairingCode);

  $('#device-list').addEventListener('click', async e => {
    const row = e.target.closest('.lane');
    if (!row) return;
    const id = row.dataset.id;
    const action = e.target.closest('button')?.dataset.action;
    try {
      if (action === 'rename') {
        const name = prompt('Nouveau nom du téléphone :');
        if (name) await api(`/api/devices/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) });
        return load();
      }
      if (action === 'revoke') {
        if (confirm('Révoquer ce téléphone ? Il ne pourra plus envoyer de données (un nouveau code sera nécessaire).')) {
          await api(`/api/devices/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
        }
        return load();
      }
      if (action === 'delete') {
        const name = row.querySelector('.who b')?.textContent ?? id;
        if (confirm(`Supprimer définitivement « ${name} » ?\n\nToutes ses données (mesures, positions, analyses) seront effacées du serveur. `
          + 'Le téléphone ne pourra plus envoyer de données sans nouvelle association. Cette action est irréversible.')) {
          await api(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
          historyAt = 0;
        }
        return load();
      }
      location.hash = `#/device/${encodeURIComponent(id)}`;
    } catch (err) {
      $('#error').textContent = err.message;
    }
  });

  let history = {};      // analyses des 24 dernières heures, par téléphone
  let lastNetwork = {};  // dernier point GPS (réseau et signal), par téléphone
  let historyAt = 0;

  const load = async () => {
    try {
      const devices = await api('/api/devices');
      if (Date.now() - historyAt > LANES_REFRESH_MS) {
        const since = Date.now() - 86400 * 1000;
        const [risks, points] = await Promise.all([
          Promise.all(devices.map(d => api(`/api/data/ml_predictions?${qs({ device_id: d._id, kind: 'risk', since, limit: 2000, fields: 'device_id,timestamp,risk_class,risk_score,alerts' })}`).catch(() => []))),
          Promise.all(devices.map(d => api(`/api/data/gps_metrics?${qs({ device_id: d._id, limit: 1, fields: 'networkType,signal_dbm' })}`).catch(() => []))),
        ]);
        history = {};
        lastNetwork = {};
        devices.forEach((d, i) => {
          history[d._id] = risks[i].slice().reverse();
          lastNetwork[d._id] = points[i][0];
        });
        historyAt = Date.now();
      }

      devices.forEach(d => { d.last_network = lastNetwork[d._id]; });
      $('#device-list').innerHTML = devices.length
        ? devices.map(d => laneRow(d, history[d._id])).join('')
        : '<div class="lane-row"><span class="muted">Aucun téléphone associé. Clique sur « Associer un téléphone ».</span></div>';

      const active = devices.filter(d => !d.revoked);
      const online = active.filter(d => d.last_sync && Date.now() - new Date(d.last_sync).getTime() < ONLINE_MS);
      const inAlert = active.filter(d => d.risk && d.risk.risk_class !== 'Normal');
      const all = Object.values(history).flat().filter(p => p.risk_class && p.risk_class !== 'Normal');
      $('#fleet-sub').textContent = `${active.length} téléphone(s) associé(s), ${online.length} synchronisé(s) il y a moins de 2 minutes`;
      $('#sum-online').textContent = online.length;
      $('#sum-alert').textContent = inAlert.length;
      $('#sum-minutes').textContent = all.length;
      const count = $('#alert-count');
      count.textContent = inAlert.length;
      count.classList.toggle('hidden', inAlert.length === 0);

      const names = Object.fromEntries(devices.map(d => [d._id, d.name || d._id]));
      // Une alerte par épisode : même téléphone et même texte regroupés tant qu'il y a moins de 30 min d'écart
      const last = {};
      const recent = all.filter(p => p.alerts?.length).sort((a, b) => a.timestamp - b.timestamp)
        .filter(p => {
          const prev = last[p.device_id];
          last[p.device_id] = p;
          return !prev || prev.alerts[0] !== p.alerts[0] || p.timestamp - prev.timestamp > 30 * 60000;
        })
        .reverse()
        .slice(0, 6);
      $('#recent-alerts').innerHTML = alertsHtml(recent, names);
      $('#error').textContent = '';
    } catch (err) {
      $('#error').textContent = err.message;
    }
  };
  await load();
  timer = setInterval(load, REFRESH_MS);
}

async function createPairingCode() {
  try {
    const res = await api('/api/pairing/code', { method: 'POST', body: JSON.stringify({ name: $('#pair-name').value }) });
    const expires = Date.now() + res.expires_in * 1000;
    $('#pairing-result').innerHTML = `
      <div class="card section" style="box-shadow:0 0 0 1px color-mix(in srgb, var(--cyan) 35%, transparent), 0 0 30px color-mix(in srgb, var(--cyan) 10%, transparent)">
        <h2>Code d'association</h2>
        <div class="pairing">
          <div class="pairing-code">${esc(res.code)}</div>
          <div>
            <div>Dans l'app : <b>Paramètres → Associer ce téléphone</b></div>
            <div>Adresse du serveur : <b>${esc(location.origin)}</b></div>
            <div class="muted">Valable encore <span id="countdown"></span> · utilisable une seule fois</div>
          </div>
        </div>
      </div>`;
    const tick = () => {
      const left = Math.max(0, Math.round((expires - Date.now()) / 1000));
      const el = $('#countdown');
      if (el) el.textContent = left > 0 ? `${Math.floor(left / 60)} min ${String(left % 60).padStart(2, '0')} s` : 'expiré';
    };
    tick();
    const countdown = setInterval(() => (document.body.contains($('#countdown')) ? tick() : clearInterval(countdown)), 1000);
  } catch (err) {
    $('#error').textContent = err.message;
  }
}

/* ---------- Graphiques ---------- */

function lineChart(id, labels, datasets, yOptions = {}) {
  Chart.defaults.color = cssVar('--muted');
  Chart.defaults.borderColor = alpha(cssVar('--line'), 0.6);
  Chart.defaults.font.family = "'Barlow', sans-serif";
  const data = { labels, datasets: datasets.map(ds => ({ pointRadius: 0, borderWidth: 2, tension: 0.3, ...ds })) };
  if (charts[id]) {
    charts[id].data = data;
    charts[id].update('none');
    return;
  }
  charts[id] = new Chart(document.getElementById(id), {
    type: 'line',
    data,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      scales: { x: { ticks: { maxTicksLimit: 8 } }, y: yOptions },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 3 } } },
    },
  });
}

/* ---------- Détail d'un téléphone ---------- */

const STATE_LABELS = { in_service: 'en service', out_of_service: 'hors service', emergency_only: 'urgences uniquement', power_off: 'radio coupée' };
const REG_LABELS = { registered: 'enregistré', registered_roaming: 'enregistré (itinérance)', searching: 'recherche', denied: 'refusé', not_registered: 'non enregistré' };
const NR_LABELS = { NONE: 'non disponible', RESTRICTED: 'restreinte', NOT_RESTRICTED: 'disponible', CONNECTED: 'connectée' };
const cellText = c => (c ? `${c.tech} ${c.cell_id ?? '?'} (PCI ${c.pci ?? '?'})` : '?');

function eventText(e) {
  if (e.event === 'cell_change') return `${e.change_type === 'handover' ? 'Handover' : 'Resélection'} : ${cellText(e.from_cell)} → ${cellText(e.to_cell)}`;
  if (e.event === 'technology_change') return `Technologie : ${e.from_tech} → ${e.to_tech}${e.downgrade ? ' (rétrogradation)' : ''}`;
  if (e.event === 'registration') return `Enregistrement : ${REG_LABELS[e.from_registration] ?? e.from_registration} → ${REG_LABELS[e.to_registration] ?? e.to_registration}${e.reject_cause ? ` (cause ${e.reject_cause})` : ''}`;
  if (e.event === 'nr_state') return `5G NSA : ${NR_LABELS[e.from_nr_state] ?? e.from_nr_state} → ${NR_LABELS[e.to_nr_state] ?? e.to_nr_state}`;
  return `Service : ${STATE_LABELS[e.from_state] ?? e.from_state} → ${STATE_LABELS[e.to_state] ?? e.to_state}`;
}

function testText(t) {
  if (t.kind === 'dns') return [`DNS ${t.server === 'system' ? 'système' : t.server} (${t.domain})`, `${n(t.avgMs, 0, ' ms')} · échecs ${n(t.failureRate, 0, ' %')}`];
  if (t.kind === 'tcp') return [`TCP ${t.host}:${t.port}`, `latence ${n(t.avgMs, 0, ' ms')} · jitter ${n(t.jitterMs, 1, ' ms')} · perte ${n(t.lossPercent, 0, ' %')}`];
  if (t.kind === 'http') return [`HTTP ${t.url}`, `code ${t.statusCode} · DNS ${n(t.dnsMs, 0)} · TCP ${n(t.tcpMs, 0)} · TLS ${n(t.tlsMs, 0)} · total ${n(t.totalMs, 0, ' ms')}`];
  return [t.kind === 'download' ? 'Débit descendant' : 'Débit montant', n(t.mbps, 2, ' Mbit/s')];
}

function gaugeSvg(score) {
  const length = Math.PI * 90;   // demi-cercle de rayon 90
  const offset = length * (1 - Math.min(100, Math.max(0, score)) / 100);
  return `<svg viewBox="0 0 220 130" width="220" height="130" aria-hidden="true">
    <defs><linearGradient id="gauge-grad" x1="0" x2="1">
      <stop offset="0" stop-color="var(--ok)"/><stop offset=".45" stop-color="var(--warn)"/>
      <stop offset=".7" stop-color="var(--threat)"/><stop offset="1" stop-color="var(--danger)"/></linearGradient></defs>
    <path d="M20 120 A90 90 0 0 1 200 120" fill="none" stroke="var(--raised)" stroke-width="14" stroke-linecap="round"/>
    <path d="M20 120 A90 90 0 0 1 200 120" fill="none" stroke="url(#gauge-grad)" stroke-width="14" stroke-linecap="round"
      stroke-dasharray="${length.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"/>
  </svg>`;
}

function riskHtml(risk) {
  if (!risk) return '<div class="card risk-gauge"><h2>Score de risque</h2><div class="muted">Aucune analyse disponible pour ce téléphone.</div></div>';
  const color = classColor(risk.risk_class);
  const components = [['ml', 'Modèle ML (30 %)'], ['behavioral', 'Comportement (30 %)'], ['url', 'Domaines (20 %)'], ['mobile', 'Réseau mobile (20 %)']];
  return `
    <div class="card risk-gauge">
      <div class="gauge">${gaugeSvg(risk.risk_score)}
        <div class="value" style="color:${color};text-shadow:0 0 24px color-mix(in srgb, ${color} 45%, transparent)">${Math.round(risk.risk_score)}</div></div>
      <div class="class" style="color:${color}">${esc(risk.risk_class)}</div>
      <div class="muted">Analyse ${esc(ago(risk.timestamp))}</div>
      <div class="parts">
        ${components.map(([k, label]) => {
          const v = risk.components?.[k] ?? 0;
          return `<div class="part"><span>${label}</span><span class="track"><b style="width:${Math.min(100, v)}%;background:${barColor(v)}"></b></span><span class="num">${Math.round(v)}</span></div>`;
        }).join('')}
      </div>
      <div class="facts">
        <div><span>Décharge batterie</span><span class="num">${n(risk.predictions?.battery_drain_per_hour, 1, ' %/h')}</span></div>
        <div><span>Autonomie estimée</span><span class="num">${n(risk.predictions?.battery_hours_left, 1, ' h')}</span></div>
        <div><span>Signal prévu dans 30 min</span><span class="num" ${risk.predictions?.signal_loss_risk ? 'style="color:var(--threat)"' : ''}>${n(risk.predictions?.signal_dbm_30min, 0, ' dBm')}</span></div>
      </div>
    </div>`;
}

function riskDetailsHtml(risk) {
  if (!risk) return '';
  return `
    <div class="card">
      <h2>Alertes (${risk.alerts?.length ?? 0})</h2>
      ${risk.alerts?.length ? risk.alerts.map(a => `<div class="alert-item">${esc(a)}</div>`).join('') : '<div style="color:var(--ok)">Aucune alerte</div>'}
    </div>
    <div class="card">
      <h2>Domaines suspects</h2>
      ${risk.suspicious_domains?.length
        ? `<table><tr><th>Domaine</th><th>Classe</th><th>Score</th></tr>${risk.suspicious_domains.map(d => `<tr><td>${esc(d.domain)}</td><td>${esc(d.class)}</td><td class="num">${esc(d.score)}</td></tr>`).join('')}</table>`
        : '<div class="muted">Aucun</div>'}
      <div class="muted" style="margin-top:12px">
        Isolation Forest et One-Class SVM : ${risk.ml?.score !== undefined ? `actifs (${esc(risk.ml.training_windows)} min d'historique)` : esc(risk.ml?.status)}<br>
        Référence adaptative : ${risk.baseline?.score !== undefined ? 'active' : esc(risk.baseline?.status)}<br>
        Classifieur de domaines : ${esc(risk.domain_model)}
      </div>
    </div>
    ${explainHtml(risk)}
    ${threatsHtml(risk.threats)}
    ${cellHtml(risk.cells)}`;
}

const COMPONENT_LABELS = { ml: 'Modèle ML', behavioral: 'Comportement', url: 'Domaines', mobile: 'Réseau mobile' };
const COMPONENT_COLORS = { ml: '--violet', behavioral: '--threat', url: '--warn', mobile: '--cyan' };

function featureValue(f, v) {
  if (f.feature === 'bytes_per_second') return v >= 1e6 ? n(v / 1e6, 1, ' Mo/s') : n(v / 1e3, 1, ' Ko/s');
  if (f.unit === '') return f.feature.endsWith('ratio') ? n(v * 100, 0, ' %') : n(v, 2);
  return n(v, 1, ` ${f.unit}`);
}

function explainHtml(risk) {
  const e = risk.explanation;
  if (!e) return '';
  const total = Object.values(e.contributions).reduce((a, b) => a + b, 0);
  return `
    <div class="card threats">
      <h2>Pourquoi ce score ? <span class="muted" style="font:500 13px Barlow">IA explicable</span></h2>
      <h3>Composition du score (${n(total, 0)} points)</h3>
      <div class="stack-bar">${Object.entries(e.contributions).filter(([, v]) => v > 0).map(([k, v]) =>
        `<b style="flex:${v};background:var(${COMPONENT_COLORS[k]})" title="${COMPONENT_LABELS[k]} : ${n(v, 1)} pts"></b>`).join('')}</div>
      <div class="legend-row">${Object.entries(e.contributions).map(([k, v]) =>
        `<span><i style="background:var(${COMPONENT_COLORS[k]})"></i>${COMPONENT_LABELS[k]}<b class="num">${n(v, 1)}</b></span>`).join('')}</div>
      <h3 style="margin-top:16px">Ce qui rend la situation inhabituelle pour le modèle ML</h3>
      ${e.ml_features?.length
        ? `<div class="parts explain">${e.ml_features.map(f => `
            <div class="part"><span>${esc(f.label)} <span class="muted">${featureValue(f, f.value)} au lieu de ${featureValue(f, f.usual)}</span></span>
              <span class="track"><b style="width:${Math.min(100, f.contribution)}%;background:${barColor(f.contribution)}"></b></span>
              <span class="num">${n(f.contribution, 0)}</span></div>`).join('')}</div>
          <div class="muted" style="margin-top:8px">Points du score ML expliqués par chaque mesure : Isolation Forest et One-Class SVM sont réévalués en remettant chaque mesure à sa valeur habituelle.</div>`
        : `<div class="muted">${risk.ml?.score !== undefined ? 'Aucune mesure ne s\'écarte de l\'habitude.' : esc(risk.ml?.status ?? '')}</div>`}
    </div>`;
}

function cellIdText(c) {
  return `${esc(c.tech ?? '?')} ${esc(c.mcc ?? '?')}-${esc(c.mnc ?? '?')} · cellule ${esc(c.cell_id ?? '?')}`;
}

function cellHtml(c) {
  if (!c) return '';
  const s = c.serving;
  return `
    <div class="card threats">
      <h2>Antenne de service <span class="muted" style="font:500 13px Barlow">détection de fausses antennes</span></h2>
      ${s ? `
        <div class="facts cell-facts">
          <div><span>Antenne</span><span>${cellIdText(s)}</span></div>
          <div><span>TAC · PCI · ARFCN</span><span class="num">${esc(s.tac ?? '–')} · ${esc(s.pci ?? '–')} · ${esc(s.arfcn ?? '–')}</span></div>
          <div><span>Signal</span><span class="num">${n(s.level, 0, ' dBm')}</span></div>
          <div><span>Antennes voisines</span><span class="num">${esc(s.neighbors)}</span></div>
          <div><span>Connue de la flotte</span><span>${s.known
            ? `oui, ${esc(s.observations)} mesures par ${esc(s.devices)} téléphone(s) depuis ${esc(dateTime(s.first_seen))}`
            : '<span style="color:var(--warn)">non, vue pour la première fois</span>'}</span></div>
          <div><span>Antennes connues à moins de 2 km</span><span class="num">${esc(s.known_nearby)}</span></div>
        </div>` : '<div class="muted">Aucune mesure radio récente.</div>'}
      <h3 style="margin-top:16px">Indicateurs de fausse antenne (${c.findings.length})</h3>
      ${c.findings.length
        ? c.findings.map(f => `<div class="alert-item"><b>${esc(f.type)}</b> : ${esc(f.detail)} <span class="muted">(+${esc(f.score)})</span></div>`).join('')
        : '<div style="color:var(--ok)">Aucun indicateur : antenne cohérente avec l\'historique de la flotte</div>'}
    </div>`;
}

function threatsHtml(t) {
  if (!t) return '';
  const app = a => a ? esc(a) : '<span class="muted">inconnue</span>';
  const table = (title, head, rows) => `
    <h3>${title} (${rows.length})</h3>
    ${rows.length ? `<div class="table-scroll"><table><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${rows.join('')}</table></div>` : '<div class="muted">Rien de détecté</div>'}`;
  const sources = Object.entries(t.intel?.sources ?? {}).map(([name, s]) =>
    `${esc(name)} : ${s.updated_at ? `${esc(s.count)} domaines, mise à jour ${esc(ago(s.updated_at))}` : 'pas encore téléchargée'}${s.error ? ` <span style="color:var(--threat)">(dernier essai en échec)</span>` : ''}`);
  return `
    <div class="card threats">
      <h2>Menaces réseau avancées</h2>
      ${table('Domaines présents dans les listes de menaces', ['Domaine', 'Correspondance', 'Liste', 'Application'],
        (t.intel_hits ?? []).map(h => `<tr><td>${esc(h.domain)}</td><td>${esc(h.matched)}</td><td>${esc(h.sources.join(', '))}</td><td>${app(h.app)}</td></tr>`))}
      ${table('Communications périodiques (C2 beaconing)', ['Domaine', 'Intervalle', 'Requêtes (1 h)', 'Régularité', 'Application'],
        (t.beacons ?? []).map(b => `<tr><td>${esc(b.domain)}</td><td class="num">${n(b.interval_s, 0, ' s')}</td><td class="num">${esc(b.queries)}</td><td class="num">${n(b.regularity * 100, 0, ' %')}</td><td>${app(b.app)}</td></tr>`))}
      ${table('DNS tunneling', ['Domaine', 'Sous-domaines (10 min)', 'Longueur moyenne', 'Entropie', 'Application'],
        (t.tunnels ?? []).map(x => `<tr><td>${esc(x.domain)}</td><td class="num">${esc(x.subdomains)}</td><td class="num">${n(x.avg_length, 0)}</td><td class="num">${n(x.entropy, 2)}</td><td>${app(x.app)}</td></tr>`))}
      ${table('Trafic anormal par application', ['Application', 'Anomalie', 'Détail'],
        (t.apps ?? []).map(a => `<tr><td>${esc(a.app)}</td><td>${esc(a.type)}</td><td>${esc(a.detail)}</td></tr>`))}
      <div class="muted" style="margin-top:12px">Listes de menaces : ${sources.join(' · ') || 'non chargées'}</div>
    </div>`;
}

async function renderDevice(id) {
  const q = encodeURIComponent(id);
  view(`
    <div class="toolbar">
      <div>
        <a href="#/devices" class="no-print">← Téléphones</a>
        <h1 id="device-title">${esc(id)}</h1>
        <div class="muted" id="device-sub"></div>
      </div>
      <div class="no-print actions">
        <select id="export-collection">
          <option value="system_metrics">Métriques système</option>
          <option value="network_metrics">Métriques réseau et tests</option>
          <option value="flow_metrics">Flux réseau (DNS, apps)</option>
          <option value="gps_metrics">Géolocalisation</option>
          <option value="rrc_messages">Signalisation</option>
          <option value="ml_predictions">Analyses de risque</option>
        </select>
        <select id="export-period">
          <option value="3600000">Dernière heure</option>
          <option value="86400000">24 heures</option>
          <option value="604800000">7 jours</option>
        </select>
        <button class="secondary" id="export-csv">Exporter en CSV</button>
        <button class="primary" id="export-pdf">Rapport PDF</button>
      </div>
    </div>
    <div id="error" class="error"></div>

    <div class="risk-layout">
      <div id="risk"></div>
      <div>
        <div class="kpis" id="kpis"></div>
        <div class="grid-2" id="risk-details" style="margin:18px 0 0"></div>
      </div>
    </div>

    <div class="card section">
      <div class="map-head">
        <h2>Signal – 1 h <span class="muted" style="font:500 13px Barlow">source détectée automatiquement</span></h2>
        <div id="signal-now" class="signal-now"></div>
      </div>
      <div class="chart-box"><canvas id="chart-signal"></canvas></div>
    </div>

    <div class="grid-2">
      <div class="card"><h2>CPU et RAM (%) – 1 h</h2><div class="chart-box"><canvas id="chart-cpu"></canvas></div></div>
      <div class="card"><h2>Températures (°C) – 1 h</h2><div class="chart-box"><canvas id="chart-temp"></canvas></div></div>
      <div class="card"><h2>Batterie (%) – 1 h</h2><div class="chart-box"><canvas id="chart-battery"></canvas></div></div>
      <div class="card"><h2>Débit réseau (Ko/s) – 1 h</h2><div class="chart-box"><canvas id="chart-net"></canvas></div></div>
    </div>

    <div class="grid-2">
      <div class="card"><h2>Score de risque – 24 h</h2><div class="chart-box"><canvas id="chart-risk"></canvas></div></div>
      <div class="card">
        <div class="map-head">
          <h2>Carte</h2>
          <div class="no-print map-controls">
            <select id="map-metric" class="small">${Object.entries(NetMap.METRICS).map(([k, m]) => `<option value="${k}">${esc(m.label)}</option>`).join('')}</select>
            <select id="map-period" class="small">
              <option value="3600000">Dernière heure</option>
              <option value="86400000">24 heures</option>
              <option value="604800000">7 jours</option>
            </select>
          </div>
        </div>
        <div id="map"></div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card"><h2>Signalisation cellulaire</h2><div id="radio"></div><div class="table-scroll" id="events"></div></div>
      <div class="card"><h2>Tests réseau actifs</h2><div class="table-scroll" id="tests"></div></div>
    </div>

    <div class="card section">
      <h2>Tests de sites <span class="muted" style="font:500 13px Barlow">lancés depuis l'app (manuels ou automatiques)</span></h2>
      <div class="table-scroll" id="site-tests"></div>
    </div>

    <div class="grid-2">
      <div class="card"><h2>Domaines les plus contactés – 1 h</h2><div class="table-scroll" id="top-domains"></div></div>
      <div class="card"><h2>Dernières requêtes DNS</h2><div class="table-scroll" id="dns"></div></div>
    </div>`);

  $('#export-pdf').addEventListener('click', () => window.print());
  $('#export-csv').addEventListener('click', async () => {
    try {
      const collection = $('#export-collection').value;
      const since = Date.now() - Number($('#export-period').value);
      const res = await authorizedFetch(`/api/export/${collection}?${qs({ device_id: id, since })}`);
      if (!res.ok) throw new Error(`Erreur ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: `${id}_${collection}.csv` });
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      $('#error').textContent = err.message;
    }
  });

  const load = async () => {
    try {
      const hourAgo = Date.now() - 3600 * 1000;
      const [devices, risk, sys, net, tests, dns, gps, events, measures, history, mapEvents, siteTests] = await Promise.all([
        api('/api/devices'),
        api(`/api/analysis/latest?${qs({ device_id: id })}`).catch(() => null),
        api(`/api/data/system_metrics?${qs({ device_id: id, since: hourAgo, limit: 2000 })}`),
        api(`/api/data/network_metrics?${qs({ device_id: id, kind: 'passive', since: hourAgo, limit: 2000 })}`),
        api(`/api/data/network_metrics?${qs({ device_id: id, kind: 'dns,tcp,http,download,upload', limit: 60 })}`),
        api(`/api/data/flow_metrics?${qs({ device_id: id, kind: 'dns', since: hourAgo, limit: 2000 })}`),
        api(`/api/data/gps_metrics?${qs({ device_id: id, since: Date.now() - mapPeriod, max_points: 2000, limit: 2000 })}`),
        api(`/api/data/rrc_messages?${qs({ device_id: id, kind: 'android_event', limit: 40 })}`),
        api(`/api/data/rrc_messages?${qs({ device_id: id, kind: 'measurement', limit: 1 })}`),
        api(`/api/data/ml_predictions?${qs({ device_id: id, kind: 'risk', since: Date.now() - 86400 * 1000, limit: 2000 })}`),
        api(`/api/data/rrc_messages?${qs({ device_id: id, kind: 'android_event', since: Date.now() - mapPeriod, limit: 500 })}`),
        api(`/api/data/network_metrics?${qs({ device_id: id, kind: 'site', limit: 50 })}`),
      ]);

      const device = devices.find(d => d._id === id);
      if (device) {
        $('#device-title').textContent = device.name || id;
        $('#device-sub').textContent = `${device.info?.manufacturer ?? ''} ${device.info?.model ?? ''}, Android ${device.info?.android_version ?? '?'}, synchronisé ${ago(device.last_sync)}`;
      }

      $('#risk').innerHTML = riskHtml(risk);
      $('#risk-details').innerHTML = riskDetailsHtml(risk);
      renderKpis(sys[0], net[0]);
      renderCharts(sys.slice().reverse(), net.slice().reverse(), history.slice().reverse());
      renderSignal(net.slice().reverse());
      renderMap(gps.slice().reverse(), mapEvents.slice().reverse());
      renderSignaling(events, measures[0]);
      renderTests(tests);
      renderSiteTests(siteTests);
      renderDns(dns);
      $('#error').textContent = '';
    } catch (err) {
      $('#error').textContent = err.message;
    }
  };
  $('#map-metric').value = mapMetric;
  $('#map-period').value = String(mapPeriod);
  $('#map-metric').addEventListener('change', e => {
    mapMetric = e.target.value;
    netmap?.setMetric(mapMetric);
  });
  $('#map-period').addEventListener('change', e => {
    mapPeriod = Number(e.target.value);
    if (map) map.firstFit = true;
    load();
  });

  await load();
  timer = setInterval(load, REFRESH_MS);
}

function renderKpis(s, net) {
  const kpi = (label, value) => `<div class="kpi"><div class="label">${label}</div><div class="value">${String(value).replace(/ (%|°C|dBm)/, ' <small>$1</small>')}</div></div>`;
  if (!s) {
    $('#kpis').innerHTML = '<div class="card">Aucune mesure sur la dernière heure.</div>';
    return;
  }
  const mobile = net?.mobile;
  $('#kpis').innerHTML = [
    kpi('CPU', n(Math.max(0, s.cpu_usage), 0, ' %')),
    kpi('RAM', n(s.ram_usage, 0, ' %')),
    kpi('Stockage', n(s.storage_usage, 0, ' %')),
    kpi('Batterie', `${n(s.battery_level, 0, ' %')}${s.battery_charging ? ' ⚡' : ''}`),
    kpi('Temp. CPU', n(s.cpu_temperature, 1, ' °C')),
    kpi('Temp. batterie', n(s.battery_temperature, 1, ' °C')),
    kpi('Connexion', esc(net?.transport ?? 'N/A')),
    kpi('Réseau mobile', esc(mobile ? `${mobile.networkType} · ${mobile.operator || ''}` : 'N/A')),
    kpi('Signal', n(mobile?.signalDbm, 0, ' dBm')),
    kpi('Wi-Fi', esc(net?.wifi ? `${net.wifi.ssid} (${net.wifi.rssi} dBm)` : 'non connecté')),
  ].join('');
}

function renderCharts(sys, net, history) {
  const sysLabels = sys.map(d => time(d.timestamp));
  const [cyan, violet, ok, threat, danger] = ['--cyan', '--violet', '--ok', '--threat', '--danger'].map(cssVar);
  const area = color => ({ borderColor: color, backgroundColor: alpha(color, 0.12), fill: 'origin' });
  lineChart('chart-cpu', sysLabels, [
    { label: 'CPU', data: sys.map(d => Math.max(0, d.cpu_usage ?? 0)), ...area(cyan) },
    { label: 'RAM', data: sys.map(d => d.ram_usage), borderColor: violet },
  ], { min: 0, max: 100 });
  lineChart('chart-temp', sysLabels, [
    { label: 'CPU', data: sys.map(d => d.cpu_temperature), borderColor: threat },
    { label: 'Batterie', data: sys.map(d => d.battery_temperature), borderColor: violet },
  ]);
  lineChart('chart-battery', sysLabels, [
    { label: 'Niveau', data: sys.map(d => d.battery_level), ...area(ok) },
  ], { min: 0, max: 100 });
  lineChart('chart-net', net.map(d => time(d.timestamp)), [
    { label: 'Reçu', data: net.map(d => (d.rx_bytes_per_second ?? 0) / 1024), ...area(cyan) },
    { label: 'Envoyé', data: net.map(d => (d.tx_bytes_per_second ?? 0) / 1024), borderColor: violet },
  ], { min: 0 });
  lineChart('chart-risk', history.map(d => time(d.timestamp)), [
    { label: 'Score de risque', data: history.map(d => d.risk_score), ...area(danger), stepped: true, tension: 0 },
  ], { min: 0, max: 100 });
}

/* ---------- Signal : détection automatique de la source et courbe ---------- */

// Seuils de qualité par technologie (Excellent / Bon / Moyen / Faible), en dBm
const SIGNAL_SCALES = {
  wifi: { label: 'Wi-Fi (RSSI)', steps: [-50, -60, -70] },
  nr: { label: '5G (SS-RSRP)', steps: [-80, -90, -100] },
  lte: { label: '4G (RSRP)', steps: [-80, -90, -100] },
  umts: { label: '3G (RSCP)', steps: [-75, -85, -95] },
  gsm: { label: '2G (RSSI)', steps: [-70, -85, -100] },
};
const QUALITY_NAMES = ['Excellent', 'Bon', 'Moyen', 'Faible'];
const QUALITY_VARS = ['--ok', '--cyan', '--warn', '--danger'];
const SIGNAL_Y = { min: -125, max: -35 };

// Wi-Fi si c'est la connexion active, sinon le réseau mobile (mesure adaptée à la technologie)
function detectSignal(d) {
  if ((d.transport === 'Wi-Fi' || d.transport === 'VPN') && typeof d.wifi?.rssi === 'number') {
    return { dbm: d.wifi.rssi, scale: 'wifi', tech: 'Wi-Fi' };
  }
  const m = d.mobile;
  if (!m || typeof m.signalDbm !== 'number' || !m.networkType) return null;
  const t = m.networkType;
  return { dbm: m.signalDbm, scale: t === '5G SA' ? 'nr' : t === '3G' ? 'umts' : t === '2G' ? 'gsm' : 'lte', tech: t };
}

const qualityIndex = (scale, dbm) => {
  const i = SIGNAL_SCALES[scale].steps.findIndex(v => dbm >= v);
  return i === -1 ? 3 : i;
};

// Zones de qualité de la technologie actuelle + traits verticaux aux changements de source/technologie
const signalPlugin = {
  id: 'signalZones',
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea: a, scales: { x, y } } = chart;
    const info = chart.$signal;
    if (!info?.current) return;
    const colors = QUALITY_VARS.map(cssVar);
    const bounds = [SIGNAL_Y.max, ...SIGNAL_SCALES[info.current.scale].steps, SIGNAL_Y.min];
    ctx.save();
    bounds.slice(0, -1).forEach((top, i) => {
      const y1 = y.getPixelForValue(top), y2 = y.getPixelForValue(bounds[i + 1]);
      ctx.fillStyle = alpha(colors[i], 0.07);
      ctx.fillRect(a.left, y1, a.right - a.left, y2 - y1);
    });
    ctx.strokeStyle = cssVar('--violet');
    ctx.fillStyle = cssVar('--violet');
    ctx.setLineDash([4, 4]);
    ctx.font = "500 11px 'Barlow', sans-serif";
    let lastLabel = -Infinity;
    info.changes.forEach(c => {
      const px = x.getPixelForValue(c.index);
      ctx.beginPath();
      ctx.moveTo(px, a.top);
      ctx.lineTo(px, a.bottom);
      ctx.stroke();
      // Texte seulement s'il ne chevauche pas le précédent (écran étroit : nouvelle technologie seule)
      const text = a.right - a.left < 500 ? c.to : c.label;
      if (px - lastLabel > ctx.measureText(text).width + 10) {
        ctx.fillText(text, px + 4, a.top + 12);
        lastLabel = px;
      }
    });
    ctx.restore();
  },
};

function renderSignal(net) {
  const samples = net.map(d => ({ t: d.timestamp, sig: detectSignal(d) }));
  const valid = samples.filter(s => s.sig);
  const current = valid.length ? valid[valid.length - 1].sig : null;
  const colors = QUALITY_VARS.map(cssVar);

  if (current) {
    const q = qualityIndex(current.scale, current.dbm);
    const values = valid.map(s => s.sig.dbm);
    const bars = [1, 2, 3, 4].map(b => `<span style="${b <= 4 - q ? `background:${colors[q]}` : ''}"></span>`).join('');
    $('#signal-now').innerHTML = `
      <span class="bars" data-level="0" style="height:22px">${bars}</span>
      <span class="num" style="font-size:26px;font-weight:700;color:${colors[q]}">${current.dbm}<small class="muted" style="font-size:13px"> dBm</small></span>
      <span><b style="color:${colors[q]}">${QUALITY_NAMES[q]}</b><br><span class="muted">${esc(SIGNAL_SCALES[current.scale].label)}</span></span>
      <span class="muted">min ${Math.min(...values)}<br>max ${Math.max(...values)}</span>`;
  } else {
    $('#signal-now').innerHTML = '<span class="muted">Aucune mesure de signal sur la dernière heure</span>';
  }

  // Changements de source ou de technologie entre deux mesures
  const changes = [];
  let prev = null;
  samples.forEach((s, i) => {
    if (!s.sig) return;
    if (prev && (prev.scale !== s.sig.scale || prev.tech !== s.sig.tech)) changes.push({ index: i, label: `${prev.tech} → ${s.sig.tech}`, to: s.sig.tech });
    prev = s.sig;
  });

  const data = {
    labels: samples.map(s => time(s.t)),
    datasets: [{
      label: 'Signal (dBm)',
      data: samples.map(s => (s.sig ? s.sig.dbm : null)),
      borderWidth: 2.5,
      pointRadius: 0,
      tension: 0.25,
      spanGaps: false,
      // Couleur de chaque segment selon la qualité de la mesure (seuils de sa technologie)
      segment: { borderColor: c => colors[qualityIndex(samples[c.p1DataIndex].sig?.scale ?? 'lte', c.p1.parsed.y)] },
      borderColor: cssVar('--cyan'),
    }],
  };

  Chart.defaults.color = cssVar('--muted');
  Chart.defaults.borderColor = alpha(cssVar('--line'), 0.6);
  Chart.defaults.font.family = "'Barlow', sans-serif";
  if (charts['chart-signal']) {
    charts['chart-signal'].$signal = { current, changes, samples };
    charts['chart-signal'].data = data;
    charts['chart-signal'].update('none');
    return;
  }
  const chart = new Chart(document.getElementById('chart-signal'), {
    type: 'line',
    data,
    plugins: [signalPlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { ticks: { maxTicksLimit: 8 } },
        y: { min: SIGNAL_Y.min, max: SIGNAL_Y.max, afterBuildTicks: axis => { axis.ticks = [-120, -100, -80, -60, -40].map(value => ({ value })); }, ticks: { callback: v => `${v} dBm` } },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: c => {
              const sig = c.chart.$signal.samples[c.dataIndex]?.sig;
              return sig ? `${sig.dbm} dBm, ${QUALITY_NAMES[qualityIndex(sig.scale, sig.dbm)]} (${SIGNAL_SCALES[sig.scale].label})` : 'pas de mesure';
            },
          },
        },
      },
    },
  });
  chart.$signal = { current, changes, samples };
  charts['chart-signal'] = chart;
}

/* ---------- Carte d'un téléphone (module partagé map-core.js) ---------- */

function renderMap(points, events) {
  if (!netmap) {
    netmap = NetMap.create($('#map'), { follow: false });
    map = netmap.map;
    map.firstFit = true;
  }
  netmap.setMetric(mapMetric);
  netmap.setPoints(points, map.firstFit && points.length > 0);
  if (points.length) map.firstFit = false;
  netmap.setEvents(events);
}

/* ---------- Carte de tous les téléphones ---------- */

async function renderFleetMap() {
  view(`
    <div class="toolbar">
      <div>
        <h1>Carte des téléphones</h1>
        <div class="muted">Trajet et dernière position de chaque téléphone (une couleur par téléphone)</div>
      </div>
      <div class="no-print">
        <select id="fleet-period" class="small">
          <option value="3600000">Dernière heure</option>
          <option value="86400000">24 heures</option>
          <option value="604800000">7 jours</option>
        </select>
      </div>
    </div>
    <div id="error" class="error"></div>
    <div class="card">
      <div id="fleet-list" class="fleet-list"></div>
      <div id="map" class="map-large"></div>
    </div>`);

  const dark = document.documentElement.dataset.theme !== 'light';
  NetMap.prepare($('#map'), dark);
  map = L.map('map', { preferCanvas: true }).setView([46.6, 2.4], 5);
  NetMap.tiles(dark).addTo(map);
  mapLayer = L.layerGroup().addTo(map);

  let devices = [];
  let tracks = {};
  let fitted = false;
  let drawnKey = null;
  const colorOf = i => NetMap.PALETTE[i % NetMap.PALETTE.length];

  const popup = (d, p) => `<b>${esc(d.name || d._id)}</b><br>
    ${esc(dateTime(p.timestamp))}<br>
    ${esc(p.networkType ?? 'N/A')}${p.operator ? ` · ${esc(p.operator)}` : ''} · signal ${n(p.signal_dbm, 0, ' dBm')}<br>
    Batterie ${n(p.battery_level, 0, ' %')} · risque ${n(p.risk_score, 0)}${p.risk_class ? ` (${esc(p.risk_class)})` : ''}<br>
    <a href="#/device/${encodeURIComponent(d._id)}">Voir le détail</a>`;

  const draw = () => {
    const key = JSON.stringify([...fleetHidden, devices.map(d => [d._id, (tracks[d._id] || []).length, tracks[d._id]?.at(-1)?.timestamp])]);
    if (key === drawnKey) return;   // rien de nouveau : la carte reste telle quelle (popups ouverts)
    drawnKey = key;
    mapLayer.clearLayers();
    const all = [];
    devices.forEach((d, i) => {
      const pts = tracks[d._id] || [];
      if (fleetHidden.has(d._id) || !pts.length) return;
      const coords = pts.map(p => [p.latitude, p.longitude]);
      all.push(...coords);
      L.polyline(coords, { color: colorOf(i), weight: 3, opacity: 0.8 }).addTo(mapLayer);
      L.circleMarker(coords[coords.length - 1], { radius: 9, weight: 2, color: cssVar('--surface'), fillColor: colorOf(i), fillOpacity: 1 })
        .bindTooltip(esc(d.name || d._id))
        .bindPopup(popup(d, pts[pts.length - 1]))
        .addTo(mapLayer);
    });
    if (!fitted && all.length) {
      map.fitBounds(all, { maxZoom: 16, padding: [20, 20] });
      fitted = true;
    }
  };

  const renderList = () => {
    $('#fleet-list').innerHTML = devices.length
      ? devices.map((d, i) => {
          const online = d.last_sync && Date.now() - new Date(d.last_sync).getTime() < ONLINE_MS;
          return `<label><input type="checkbox" data-id="${esc(d._id)}" ${fleetHidden.has(d._id) ? '' : 'checked'}>
            <i style="background:${colorOf(i)}"></i>${esc(d.name || d._id)}
            <span class="muted">· ${online ? 'en ligne' : 'hors ligne'} · ${(tracks[d._id] || []).length} point(s)</span></label>`;
        }).join('')
      : '<div class="muted">Aucun téléphone associé</div>';
  };

  $('#fleet-list').addEventListener('change', e => {
    const id = e.target.dataset.id;
    if (!id) return;
    if (e.target.checked) fleetHidden.delete(id);
    else fleetHidden.add(id);
    draw();
  });

  const load = async () => {
    try {
      devices = await api('/api/devices');
      const since = Date.now() - fleetPeriod;
      const results = await Promise.all(devices.map(d =>
        api(`/api/data/gps_metrics?${qs({ device_id: d._id, since, max_points: 1000, limit: 1000 })}`).catch(() => [])));
      tracks = {};
      devices.forEach((d, i) => { tracks[d._id] = results[i].slice().reverse(); });
      renderList();
      draw();
      $('#error').textContent = '';
    } catch (err) {
      $('#error').textContent = err.message;
    }
  };

  $('#fleet-period').value = String(fleetPeriod);
  $('#fleet-period').addEventListener('change', e => {
    fleetPeriod = Number(e.target.value);
    fitted = false;
    load();
  });

  await load();
  timer = setInterval(load, REFRESH_MS);
}

function renderSignaling(events, measure) {
  const reg = measure?.registration;
  const serving = measure?.serving ?? [];
  $('#radio').innerHTML = measure ? `
    <div style="margin-bottom:8px">
      ${serving.map(c => `<div><b>${esc(c.tech)}</b> · Cell ID ${esc(c.cell_id ?? 'N/A')} · PCI ${esc(c.pci ?? 'N/A')} · TAC ${esc(c.tac ?? 'N/A')} ·
        RSRP ${n(c.rsrp, 0, ' dBm')} · RSRQ ${n(c.rsrq, 0, ' dB')} · SINR ${n(c.sinr, 0, ' dB')}</div>`).join('') || '<div class="muted">Aucune cellule servante</div>'}
      ${reg ? `<div class="muted">${esc(reg.operator ?? '')} · ${esc(REG_LABELS[reg.registration] ?? reg.registration ?? 'N/A')} · 5G NSA : ${esc(NR_LABELS[reg.nr_state] ?? reg.nr_state ?? 'N/A')} · ${measure.neighbors?.length ?? 0} cellule(s) voisine(s)</div>` : ''}
    </div>` : '<div class="muted">Aucune mesure radio</div>';

  $('#events').innerHTML = events.length
    ? `<table><tr><th>Heure</th><th>Événement</th></tr>${events.map(e => `<tr><td>${time(e.timestamp)}</td><td>${esc(eventText(e))}</td></tr>`).join('')}</table>`
    : '<div class="muted">Aucun événement</div>';
}

function renderTests(tests) {
  $('#tests').innerHTML = tests.length
    ? `<table><tr><th>Heure</th><th>Test</th><th>Résultat</th></tr>${tests.map(t => {
        const [name, result] = testText(t);
        return `<tr><td>${time(t.timestamp)}</td><td>${esc(name)}</td><td>${esc(result)}</td></tr>`;
      }).join('')}</table>`
    : '<div class="muted">Aucun test lancé depuis l\'app</div>';
}

const VERDICT_VARS = { 'Rapide': '--ok', 'Correct': '--warn', 'Lent': '--danger', 'Échec': '--danger' };

function renderSiteTests(rows) {
  $('#site-tests').innerHTML = rows.length
    ? `<table><tr><th>Heure</th><th>Site</th><th>Connexion</th><th>DNS</th><th>TCP</th><th>TLS</th><th>1re réponse</th><th>Total</th><th>Code</th><th>Verdict</th><th>Lancement</th></tr>${rows.map(r => `
        <tr>
          <td>${esc(dateTime(r.timestamp))}</td>
          <td title="${esc(r.url)}">${esc(r.name)}</td>
          <td>${esc(r.transport ?? '')}${r.transport === 'Mobile' && r.networkType ? ` (${esc(r.networkType)})` : ''}</td>
          <td class="num">${n(r.dnsMs, 0, ' ms')}</td>
          <td class="num">${n(r.tcpMs, 0, ' ms')}</td>
          <td class="num">${n(r.tlsMs, 0, ' ms')}</td>
          <td class="num">${n(r.responseMs, 0, ' ms')}</td>
          <td class="num"><b>${n(r.totalMs, 0, ' ms')}</b></td>
          <td class="num">${esc(r.statusCode ?? '')}</td>
          <td><span class="badge" style="color:var(${VERDICT_VARS[r.verdict] || '--muted'})" ${r.error ? `title="${esc(r.error)}"` : ''}>${esc(r.verdict)}</span></td>
          <td class="muted">${r.auto ? 'automatique' : 'manuel'}</td>
        </tr>`).join('')}</table>`
    : '<div class="muted">Aucun test de site : utilise « Tester un site » dans l\'onglet Réseau de l\'app</div>';
}

function renderDns(dns) {
  const stats = {};
  dns.forEach(d => {
    const s = (stats[d.domain] ??= { count: 0, fails: 0, time: 0, apps: new Set() });
    s.count += 1;
    s.fails += d.success ? 0 : 1;
    s.time += d.dns_time ?? 0;
    if (d.app) s.apps.add(d.app);
  });
  const top = Object.entries(stats).sort((a, b) => b[1].count - a[1].count).slice(0, 20);
  $('#top-domains').innerHTML = top.length
    ? `<table><tr><th>Domaine</th><th>Requêtes</th><th>Temps moyen</th><th>Échecs</th><th>Application</th></tr>${top.map(([domain, s]) =>
        `<tr><td>${esc(domain)}</td><td>${s.count}</td><td>${n(s.time / s.count, 0, ' ms')}</td><td>${s.fails}</td><td>${esc([...s.apps].join(', '))}</td></tr>`).join('')}</table>`
    : '<div class="muted">Aucune requête DNS (VPN DNS désactivé sur le téléphone ?)</div>';

  $('#dns').innerHTML = dns.length
    ? `<table><tr><th>Heure</th><th>Domaine</th><th>Type</th><th>Temps</th><th>Application</th></tr>${dns.slice(0, 50).map(d =>
        `<tr><td>${time(d.timestamp)}</td><td>${esc(d.domain)}</td><td>${esc(d.query_type)}</td><td>${n(d.dns_time, 0, ' ms')}</td><td>${esc(d.app ?? '')}</td></tr>`).join('')}</table>`
    : '<div class="muted">Aucune requête DNS</div>';
}

/* ---------- Installation de l'app (QR code + publication d'une version) ---------- */

async function renderInstall() {
  const installUrl = `${location.origin}/install`;
  view(`
    <div class="toolbar"><h1>Installer l'app sur un téléphone</h1></div>
    <div id="error" class="error"></div>
    <div class="grid-2">
      <div class="card">
        <h2>1. Installer</h2>
        <p>Scanne ce QR code avec l'appareil photo du téléphone :</p>
        <div id="qrcode" class="qr"></div>
        <div class="muted">ou ouvre <b>${esc(installUrl)}</b></div>
        <div id="release-info" style="margin-top:12px">Chargement...</div>
      </div>
      <div class="card">
        <h2>2. Associer</h2>
        <p>Génère un code, puis saisis-le dans l'app : <b>Paramètres → Associer ce téléphone</b>.</p>
        <div class="pairing no-print">
          <input id="pair-name" placeholder="Nom du téléphone (optionnel)" maxlength="60">
          <button class="primary" id="add-device">Générer un code</button>
        </div>
        <div id="pairing-result"></div>
      </div>
    </div>
    <div class="card">
      <h2>Publier une nouvelle version</h2>
      <form id="upload-form" class="pairing">
        <input type="file" name="apk" accept=".apk" required>
        <input name="version" placeholder="Version (ex : 1.0.1)" maxlength="20" required>
        <button class="primary" type="submit">Publier</button>
        <span id="upload-status" class="muted"></span>
      </form>
      <p class="muted">Le fichier à envoyer : android/app/build/outputs/apk/release/app-release.apk</p>
    </div>`);

  new QRCode($('#qrcode'), { text: installUrl, width: 200, height: 200 });
  $('#add-device').addEventListener('click', createPairingCode);

  const loadRelease = async () => {
    const res = await fetch('/api/app/latest');
    const info = res.ok ? await res.json() : null;
    $('#release-info').innerHTML = info
      ? `Version publiée : <b>${esc(info.version)}</b> · ${(info.size / 1024 / 1024).toFixed(1)} Mo · ${dateTime(info.uploaded_at)}
         <div class="muted" style="word-break:break-all">SHA-256 : ${esc(info.sha256)}</div>`
      : '<span class="error">Aucune version publiée : envoie l\'APK ci-dessous.</span>';
  };
  await loadRelease();

  $('#upload-form').addEventListener('submit', async e => {
    e.preventDefault();
    const button = e.target.querySelector('button');
    button.disabled = true;
    $('#upload-status').textContent = 'Envoi en cours...';
    try {
      const res = await authorizedFetch('/api/app/upload', { method: 'POST', body: new FormData(e.target) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Erreur ${res.status}`);
      $('#upload-status').textContent = `Version ${body.version} publiée`;
      e.target.reset();
      await loadRelease();
    } catch (err) {
      $('#upload-status').textContent = '';
      $('#error').textContent = err.message;
    }
    button.disabled = false;
  });
}

/* ---------- Antennes vues par la flotte (détection de fausses antennes) ---------- */

async function renderCells() {
  view(`
    <div class="toolbar"><div><h1>Antennes</h1><div class="muted">Antennes relais vues par la flotte : position moyenne (GPS) et antennes suspectes</div></div>
      <div class="no-print"><label class="muted"><input type="checkbox" id="cells-suspect"> Seulement les suspectes</label></div></div>
    <div id="error" class="error"></div>
    <div class="kpis" id="cells-kpis" style="margin-bottom:18px"></div>
    <div class="card"><div id="map" class="map-large"></div></div>
    <div class="card section">
      <h2>Antennes suspectes</h2>
      <div class="table-scroll" id="cells-suspects"></div>
    </div>`);

  const dark = document.documentElement.dataset.theme !== 'light';
  NetMap.prepare($('#map'), dark);
  map = L.map('map', { preferCanvas: true }).setView([46.6, 2.4], 5);
  NetMap.tiles(dark).addTo(map);
  mapLayer = L.layerGroup().addTo(map);
  let all = [];
  let fitted = false;

  const popup = c => `<b>${cellIdText(c)}</b><br>
    TAC ${esc(c.tacs.join(', ') || '–')} · PCI ${esc(c.pcis.join(', ') || '–')} · ARFCN ${esc(c.arfcns.join(', ') || '–')}<br>
    ${esc(c.observations)} mesures · ${esc(c.devices)} téléphone(s) · signal moyen ${n(c.level, 0, ' dBm')} · voisines ${n(c.neighbors, 1)}<br>
    Vue du ${esc(dateTime(c.first_seen))} au ${esc(dateTime(c.last_seen))}
    ${c.suspect_count ? `<br><b style="color:var(--danger)">Suspecte</b> (${esc(ago(c.suspect_at))}) : ${esc(c.suspect_reasons.join(', '))}` : ''}`;

  const draw = () => {
    const onlySuspect = $('#cells-suspect').checked;
    mapLayer.clearLayers();
    const shown = all.filter(c => c.lat != null && (!onlySuspect || c.suspect_count));
    shown.sort((a, b) => (a.suspect_count > 0) - (b.suspect_count > 0)).forEach(c => {
      const color = c.suspect_count ? cssVar('--danger') : cssVar('--ok');
      L.circleMarker([c.lat, c.lon], { radius: c.suspect_count ? 9 : 6, weight: 2, color: cssVar('--surface'), fillColor: color, fillOpacity: 0.9 })
        .bindPopup(popup(c)).addTo(mapLayer);
    });
    if (!fitted && shown.length) {
      map.fitBounds(shown.map(c => [c.lat, c.lon]), { maxZoom: 15, padding: [20, 20] });
      fitted = true;
    }
  };

  const load = async () => {
    try {
      all = await api('/api/cells');
    } catch (err) {
      $('#error').textContent = err.message;
      return;
    }
    const suspects = all.filter(c => c.suspect_count).sort((a, b) => b.suspect_at - a.suspect_at);
    const kpi = (label, value) => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div></div>`;
    $('#cells-kpis').innerHTML = [
      kpi('Antennes connues', all.length),
      kpi('Localisées', all.filter(c => c.lat != null).length),
      kpi('Suspectes', `<span style="color:var(${suspects.length ? '--danger' : '--ok'})">${suspects.length}</span>`),
      kpi('Opérateurs (MCC-MNC)', new Set(all.map(c => `${c.mcc}-${c.mnc}`)).size),
    ].join('');
    $('#cells-suspects').innerHTML = suspects.length
      ? `<table><tr><th>Antenne</th><th>TAC</th><th>PCI</th><th>Dernière alerte</th><th>Indicateurs</th><th>Mesures</th></tr>${suspects.map(c => `
          <tr><td>${cellIdText(c)}</td><td class="num">${esc(c.tacs.join(', ') || '–')}</td><td class="num">${esc(c.pcis.join(', ') || '–')}</td>
          <td>${esc(dateTime(c.suspect_at))}</td><td>${esc(c.suspect_reasons.join(', '))}</td><td class="num">${esc(c.observations)}</td></tr>`).join('')}</table>`
      : '<div style="color:var(--ok)">Aucune antenne suspecte</div>';
    draw();
  };

  $('#cells-suspect').addEventListener('change', draw);
  await load();
  timer = setInterval(load, 60000);
}

/* ---------- Qualité de l'IA : retours de l'administrateur ---------- */

async function renderQuality() {
  view(`
    <div class="toolbar"><div><h1>Qualité de l'IA</h1><div class="muted">Avis donnés sur les alertes, précision des détections et réentraînement des modèles</div></div></div>
    <div id="error" class="error"></div>
    <div class="kpis" id="q-kpis" style="margin-bottom:18px"></div>
    <div class="grid-2">
      <div class="card"><h2>Précision par type d'alerte</h2><div class="table-scroll" id="q-types"></div></div>
      <div class="card"><h2>Précision par composante du score</h2><div class="table-scroll" id="q-components"></div>
        <h2 style="margin-top:18px">Modèles ML par téléphone</h2><div class="table-scroll" id="q-models"></div></div>
    </div>
    <div class="card section"><h2>Ne plus signaler</h2><div class="table-scroll" id="q-allow"></div></div>
    <div class="card section"><h2>Derniers avis</h2><div class="table-scroll" id="q-recent"></div></div>`);

  const pct = v => (v === null || v === undefined ? 'N/A' : n(v * 100, 0, ' %'));
  const load = async () => {
    let q;
    try {
      q = await api('/api/ml/quality');
    } catch (err) {
      $('#error').textContent = err.message;
      return;
    }
    const kpi = (label, value) => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div></div>`;
    $('#q-kpis').innerHTML = [
      kpi('Alertes évaluées', q.reviews),
      kpi('Vraies menaces', q.true_positive),
      kpi('Faux positifs', q.false_positive),
      kpi('Précision', pct(q.precision)),
      kpi('Alertes (7 jours)', q.alerts_7d),
      kpi('Évaluées (7 jours)', q.reviewed_7d),
    ].join('');
    const precisionCell = r => `<td class="num" style="color:${barColor(100 - r.precision * 100)}">${pct(r.precision)}</td>`;
    $('#q-types').innerHTML = q.by_type.length
      ? `<table><tr><th>Type d'alerte</th><th>Vraies</th><th>Fausses</th><th>Précision</th></tr>${q.by_type.map(r => `
          <tr><td>${esc(r.type)}</td><td class="num">${r.tp}</td><td class="num">${r.fp}</td>${precisionCell(r)}</tr>`).join('')}</table>`
      : '<div class="muted">Aucun avis pour l\'instant : donne ton avis depuis la page Alertes.</div>';
    $('#q-components').innerHTML = q.by_component.length
      ? `<table><tr><th>Composante principale</th><th>Vraies</th><th>Fausses</th><th>Précision</th></tr>${q.by_component.map(r => `
          <tr><td>${esc(COMPONENT_LABELS[r.component] ?? r.component)}</td><td class="num">${r.tp}</td><td class="num">${r.fp}</td>${precisionCell(r)}</tr>`).join('')}</table>`
      : '<div class="muted">Aucun avis</div>';
    $('#q-models').innerHTML = q.models.length
      ? `<table><tr><th>Téléphone</th><th>Fenêtres</th><th>Exclues (menaces)</th><th>Renforcées (faux positifs)</th><th>Entraîné</th></tr>${q.models.map(m => `
          <tr><td>${esc(m.name)}</td><td class="num">${m.windows}${m.active ? '' : ' <span class="muted">(apprentissage)</span>'}</td>
          <td class="num">${m.excluded}</td><td class="num">${m.fp_windows}</td><td>${esc(ago(m.trained_at))}</td></tr>`).join('')}</table>`
      : '<div class="muted">Aucun modèle chargé</div>';
    const typeLabels = { domain: 'Domaine', app: 'Application', cell: 'Antenne' };
    $('#q-allow').innerHTML = q.allowlist.length
      ? `<table><tr><th>Type</th><th>Élément</th><th>Ajouté par</th><th>Date</th><th>Motif</th><th></th></tr>${q.allowlist.map(a => `
          <tr><td>${typeLabels[a.type] ?? esc(a.type)}</td><td>${esc(a.value)}</td><td>${esc(a.by)}</td><td>${esc(dateTime(a.at))}</td><td>${esc(a.reason ?? '')}</td>
          <td><button class="small secondary" data-allow="${esc(a._id)}">Retirer</button></td></tr>`).join('')}</table>`
      : '<div class="muted">Liste vide</div>';
    $('#q-recent').innerHTML = q.recent.length
      ? `<table><tr><th>Analyse</th><th>Téléphone</th><th>Score</th><th>Avis</th><th>Alertes</th><th>Commentaire</th><th>Par</th></tr>${q.recent.map(f => `
          <tr><td>${esc(dateTime(f.prediction_ts))}</td><td>${esc(f.device_id)}</td><td class="num">${n(f.risk_score, 0)}</td>
          <td>${f.verdict === 'true_positive' ? '<span style="color:var(--danger)">Vraie menace</span>' : '<span style="color:var(--ok)">Faux positif</span>'}</td>
          <td>${(f.alerts ?? []).map(esc).join('<br>')}</td><td>${esc(f.comment)}</td><td>${esc(f.by)}</td></tr>`).join('')}</table>`
      : '<div class="muted">Aucun avis</div>';
    $('#error').textContent = '';
  };

  $('#q-allow').addEventListener('click', async e => {
    const id = e.target.dataset.allow;
    if (!id || !confirm('Retirer cet élément ? Il pourra de nouveau être signalé.')) return;
    try {
      await api(`/api/allowlist/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      $('#error').textContent = err.message;
    }
  });
  await load();
  timer = setInterval(load, 60000);
}

/* ---------- Sécurité du compte et journal d'audit ---------- */

async function renderSecurity() {
  view(`
    <div class="toolbar"><div><h1>Sécurité</h1><div class="muted">Compte administrateur et journal des actions</div></div></div>
    <div id="error" class="error"></div>
    <div class="grid-2">
      <div class="card">
        <h2>Double authentification</h2>
        <div id="totp">Chargement...</div>
      </div>
      <div class="card">
        <h2>Changer le mot de passe</h2>
        <form id="password-form" class="stack">
          <input name="current_password" type="password" placeholder="Mot de passe actuel" autocomplete="current-password" required>
          <input name="new_password" type="password" placeholder="Nouveau mot de passe (12 caractères minimum)" autocomplete="new-password" minlength="12" required>
          <input name="confirm" type="password" placeholder="Confirmer le nouveau mot de passe" autocomplete="new-password" required>
          <button class="primary" type="submit">Changer le mot de passe</button>
          <div class="muted">Toutes les sessions ouvertes seront fermées : il faudra te reconnecter.</div>
        </form>
      </div>
    </div>
    <div class="card">
      <h2>Journal d'audit <span class="muted" style="font:500 13px Barlow">200 dernières actions, conservées 180 jours</span></h2>
      <div class="table-scroll" id="audit"></div>
    </div>`);

  const loadTotp = async () => {
    const account = await api('/api/account');
    $('#totp').innerHTML = account.totp_enabled
      ? `<p style="color:var(--ok)"><b>Activée</b> : un code est demandé à chaque connexion de <b>${esc(account.username)}</b>.</p>
         <form id="totp-disable" class="stack">
           <input name="password" type="password" placeholder="Mot de passe" autocomplete="current-password" required>
           <input name="code" placeholder="Code actuel (6 chiffres)" inputmode="numeric" maxlength="6" required>
           <button class="danger" type="submit">Désactiver</button>
         </form>`
      : `<p>Désactivée. Avec une application d'authentification (Google Authenticator, Microsoft Authenticator, Aegis…),
           un code à 6 chiffres sera demandé en plus du mot de passe.</p>
         <button class="primary" id="totp-setup">Activer la double authentification</button>
         <div id="totp-steps"></div>`;

    $('#totp-setup')?.addEventListener('click', async () => {
      const setup = await api('/api/account/2fa/setup', { method: 'POST' });
      $('#totp-steps').innerHTML = `
        <ol class="steps">
          <li>Scanne ce QR code avec ton application d'authentification :<div id="totp-qr" class="qr"></div>
            <div class="muted" style="word-break:break-all">ou saisis la clé : <b>${esc(setup.secret)}</b></div></li>
          <li>Saisis le code affiché par l'application :</li>
        </ol>
        <form id="totp-enable" class="pairing">
          <input name="code" placeholder="123456" inputmode="numeric" maxlength="6" required>
          <button class="primary" type="submit">Confirmer</button>
        </form>`;
      new QRCode($('#totp-qr'), { text: setup.uri, width: 180, height: 180 });
      $('#totp-enable').addEventListener('submit', async e => {
        e.preventDefault();
        try {
          await api('/api/account/2fa/enable', { method: 'POST', body: JSON.stringify({ code: new FormData(e.target).get('code') }) });
          await loadTotp();
          await loadAudit();
        } catch (err) {
          $('#error').textContent = err.message;
        }
      });
    });

    $('#totp-disable')?.addEventListener('submit', async e => {
      e.preventDefault();
      const form = new FormData(e.target);
      try {
        await api('/api/account/2fa/disable', { method: 'POST', body: JSON.stringify({ password: form.get('password'), code: form.get('code') }) });
        await loadTotp();
        await loadAudit();
      } catch (err) {
        $('#error').textContent = err.message;
      }
    });
  };

  const loadAudit = async () => {
    const rows = await api('/api/audit?limit=200');
    $('#audit').innerHTML = rows.length
      ? `<table><tr><th>Date</th><th>Compte</th><th>Action</th><th>Cible</th><th>Détail</th><th>Adresse IP</th><th>Résultat</th></tr>${rows.map(r => `
          <tr>
            <td>${esc(dateTime(r.at))}</td>
            <td>${esc(r.actor ?? '')}</td>
            <td>${esc(r.action)}</td>
            <td>${esc(r.target ?? '')}</td>
            <td>${esc(r.details ?? '')}</td>
            <td class="num">${esc(r.ip ?? '')}</td>
            <td><span class="badge" style="color:var(${r.ok ? '--ok' : '--danger'})">${r.ok ? 'réussi' : 'refusé'}</span></td>
          </tr>`).join('')}</table>`
      : '<div class="muted">Aucune action enregistrée</div>';
  };

  $('#password-form').addEventListener('submit', async e => {
    e.preventDefault();
    const form = new FormData(e.target);
    if (form.get('new_password') !== form.get('confirm')) {
      $('#error').textContent = 'Les deux nouveaux mots de passe ne sont pas identiques';
      return;
    }
    try {
      await api('/api/account/password', { method: 'POST', body: JSON.stringify({ current_password: form.get('current_password'), new_password: form.get('new_password') }) });
      alert('Mot de passe changé. Reconnecte-toi avec le nouveau mot de passe.');
      logout();
    } catch (err) {
      $('#error').textContent = err.message;
    }
  });

  try {
    await Promise.all([loadTotp(), loadAudit()]);
  } catch (err) {
    $('#error').textContent = err.message;
  }
}

/* ---------- Alertes (tous les téléphones) ---------- */

async function renderAlerts() {
  view(`
    <div class="toolbar"><h1>Alertes</h1><span class="muted">Analyses hors « Normal » des dernières 24 h, tous téléphones</span></div>
    <div id="error" class="error"></div>
    <div class="card"><div id="alerts">Chargement...</div></div>`);

  const load = async () => {
    try {
      const [devices, predictions] = await Promise.all([
        api('/api/devices'),
        api(`/api/data/ml_predictions?${qs({ kind: 'risk', since: Date.now() - 86400 * 1000, limit: 2000 })}`),
      ]);
      const names = Object.fromEntries(devices.map(d => [d._id, d.name || d._id]));
      const alerts = predictions.filter(p => p.risk_class && p.risk_class !== 'Normal');
      $('#alerts').innerHTML = alerts.length
        ? `<table><tr><th>Date</th><th>Téléphone</th><th>Score</th><th>Classe</th><th>Alertes</th><th>Avis</th></tr>${alerts.map(p => `
            <tr>
              <td>${dateTime(p.timestamp)}</td>
              <td><a href="#/device/${encodeURIComponent(p.device_id)}">${esc(names[p.device_id] ?? p.device_id)}</a></td>
              <td class="num">${Math.round(p.risk_score)}</td>
              <td><span class="badge" style="color:${classColor(p.risk_class)}">${esc(p.risk_class)}</span></td>
              <td>${(p.alerts ?? []).map(esc).join('<br>')}</td>
              <td class="verdict" data-device="${esc(p.device_id)}" data-id="${esc(p.local_id)}">${verdictHtml(p.feedback)}</td>
            </tr>`).join('')}</table>`
        : '<div style="color:var(--ok)">Aucune alerte sur les dernières 24 h</div>';
      $('#error').textContent = '';
    } catch (err) {
      $('#error').textContent = err.message;
    }
  };
  $('#alerts').addEventListener('click', async e => {
    const button = e.target.closest('button[data-verdict]');
    if (!button) return;
    const cell = button.closest('.verdict');
    const ref = { device_id: cell.dataset.device, local_id: cell.dataset.id };
    try {
      if (button.dataset.verdict === 'cancel') {
        await api(`/api/feedback?${qs(ref)}`, { method: 'DELETE' });
      } else if (button.dataset.verdict === 'false_positive') {
        if (!await falsePositiveDialog(ref)) return;
      } else {
        await api('/api/feedback', { method: 'POST', body: JSON.stringify({ ...ref, verdict: 'true_positive' }) });
      }
      await load();
    } catch (err) {
      $('#error').textContent = err.message;
    }
  });
  await load();
  timer = setInterval(load, REFRESH_MS);
}

function verdictHtml(verdict) {
  if (verdict === 'true_positive') return '<span class="badge" style="color:var(--danger)">Vraie menace</span> <button class="link" data-verdict="cancel">annuler</button>';
  if (verdict === 'false_positive') return '<span class="badge" style="color:var(--ok)">Faux positif</span> <button class="link" data-verdict="cancel">annuler</button>';
  return '<div class="verdict-buttons"><button class="small danger" data-verdict="true_positive">Vraie menace</button><button class="small secondary" data-verdict="false_positive">Faux positif</button></div>';
}

// Faux positif : commentaire + éléments à ne plus signaler (domaines, applications, antenne de cette analyse)
async function falsePositiveDialog(ref) {
  const found = await api(`/api/feedback/entities?${qs(ref)}`);
  const labels = { domain: 'Domaines', app: 'Applications', cell: 'Antenne' };
  const groups = Object.entries(found).filter(([, values]) => values.length);
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <form class="card dialog stack">
      <h2>Marquer comme faux positif</h2>
      <div class="muted">Le modèle ML apprendra que cette situation est normale (réentraînement automatique).</div>
      ${groups.length ? `<div><b>Ne plus signaler (toute la flotte) :</b>${groups.map(([type, values]) => `
        <div class="muted" style="margin-top:8px">${labels[type]}</div>
        ${values.map(v => `<label class="check"><input type="checkbox" data-type="${type}" value="${esc(v)}"> ${esc(v)}</label>`).join('')}`).join('')}</div>` : ''}
      <input name="comment" placeholder="Commentaire (facultatif)" maxlength="500">
      <div class="error" data-error></div>
      <div class="dialog-actions"><button type="button" class="secondary" data-close>Annuler</button><button class="primary" type="submit">Confirmer</button></div>
    </form>`;
  document.body.appendChild(overlay);
  return new Promise(resolve => {
    const close = value => { overlay.remove(); resolve(value); };
    overlay.querySelector('[data-close]').addEventListener('click', () => close(false));
    overlay.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const allow = [...overlay.querySelectorAll('input[type=checkbox]:checked')].map(c => ({ type: c.dataset.type, value: c.value }));
      try {
        await api('/api/feedback', { method: 'POST', body: JSON.stringify({ ...ref, verdict: 'false_positive', allow, comment: e.target.comment.value }) });
        close(true);
      } catch (err) {
        overlay.querySelector('[data-error]').textContent = err.message;
      }
    });
  });
}

route();