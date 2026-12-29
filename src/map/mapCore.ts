// Fichier généré par « node scripts/sync-map-core.js » : ne pas le modifier ici.
// Modifier backend/static/map-core.js puis relancer la commande.
export default String.raw`/*
 * Carte NetData partagée : dashboard web (page d'un téléphone) et application mobile (onglet Carte).
 * Ce fichier est la seule source. Après une modification, lancer depuis NetdataMobile :
 *   node scripts/sync-map-core.js
 * pour mettre à jour la copie utilisée par l'application (src/map/mapCore.ts).
 * Règle : pas d'apostrophe inversée ni de dollar suivi d'une accolade dans ce fichier.
 */
(function () {
  'use strict';

  var GREEN_RED = ['#1a9850', '#91cf60', '#fc8d59', '#d73027'];
  var GREEN_RED_3 = ['#1a9850', '#fc8d59', '#d73027'];
  var BLUES = ['#08306b', '#2171b5', '#6baed6', '#c6dbef'];
  var NO_VALUE = '#9e9e9e';
  var QUALITY = ['Excellent', 'Bon', 'Moyen', 'Faible'];
  var PALETTE = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#17becf', '#bcbd22', '#393b79'];
  var RISK_LEVELS = { 'Normal': 0, 'Anomalie réseau': 1, 'Menace potentielle': 2, 'Menace confirmée': 3 };
  var RISK_COLORS = ['#27ae60', '#f39c12', '#e67e22', '#c0392b'];

  function isNum(v) { return typeof v === 'number' && !isNaN(v); }
  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(v, digits, unit) { return isNum(v) ? v.toFixed(digits) + (unit || '') : 'N/A'; }
  function kb(v) { return isNum(v) ? v / 1024 : null; }
  function orNA(v) { return v === null || v === undefined ? 'N/A' : v; }

  /* ---------- Métriques affichables ---------- */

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
    rx: { label: 'Débit reçu', unit: ' Ko/s', get: function (p) { return kb(p.rx_rate); },
      steps: [1000, 100, 10], higher: true, names: ['Très élevé', 'Élevé', 'Moyen', 'Faible'], colors: BLUES },
    battery: { label: 'Batterie', unit: ' %', get: function (p) { return p.battery_level; }, steps: [50, 20], higher: true, names: ['Bonne', 'Moyenne', 'Faible'] },
    cpu: { label: 'CPU', unit: ' %', get: function (p) { return isNum(p.cpu_usage) && p.cpu_usage >= 0 ? p.cpu_usage : null; },
      steps: [50, 80], higher: false, names: ['Normal', 'Élevé', 'Très élevé'] },
    risk: { label: 'Score de risque', unit: '', get: function (p) { return p.risk_score; }, steps: [30, 55, 75], higher: false,
      names: ['Normal', 'Anomalie réseau', 'Menace potentielle', 'Menace confirmée'], colors: RISK_COLORS }
  };

  function classIndex(m, v) {
    for (var i = 0; i < m.steps.length; i++) {
      if (m.higher ? v >= m.steps[i] : v < m.steps[i]) return i;
    }
    return m.steps.length;
  }
  function palette(m) { return m.colors || (m.steps.length === 2 ? GREEN_RED_3 : GREEN_RED); }
  function hasValue(m, v) { return v !== null && v !== undefined && (m.type === 'cat' || isNum(v)); }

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

  /* ---------- Événements de signalisation ---------- */

  var STATE_LABELS = { in_service: 'en service', out_of_service: 'hors service', emergency_only: 'urgences uniquement', power_off: 'radio coupée' };
  var REG_LABELS = { registered: 'enregistré', registered_roaming: 'enregistré (itinérance)', searching: 'recherche de réseau', denied: 'refusé', not_registered: 'non enregistré' };
  var NR_LABELS = { NONE: 'non disponible', RESTRICTED: 'restreinte', NOT_RESTRICTED: 'disponible', CONNECTED: 'connectée' };

  function label(map, v) { return map[v] || orNA(v); }
  function cellText(c) { return c ? (c.tech || '?') + ' ' + orNA(c.cell_id) + ' (PCI ' + orNA(c.pci) + ')' : '?'; }

  // Symbole, couleur et texte d'un événement (null si le type est inconnu)
  function eventInfo(e) {
    if (e.event === 'cell_change') {
      var ho = e.change_type === 'handover';
      return { sym: ho ? 'H' : 'R', color: '#2980b9', title: 'Changement de cellule (' + (ho ? 'handover' : 'resélection') + ')',
        detail: cellText(e.from_cell) + ' → ' + cellText(e.to_cell) };
    }
    if (e.event === 'technology_change') {
      var down = !!e.downgrade;
      return { sym: down ? '▼' : '▲', color: down ? (e.to_tech === '2G' ? '#c0392b' : '#e67e22') : '#27ae60',
        title: down ? (e.to_tech === '2G' ? 'Passage en 2G' : 'Passage à une technologie inférieure') : 'Passage à une technologie supérieure',
        detail: orNA(e.from_tech) + ' → ' + orNA(e.to_tech) };
    }
    if (e.event === 'service_state') {
      var lost = e.to_state !== 'in_service';
      return { sym: lost ? '!' : '✓', color: lost ? '#c0392b' : '#27ae60', title: lost ? 'Perte de service' : 'Retour du service',
        detail: label(STATE_LABELS, e.from_state) + ' → ' + label(STATE_LABELS, e.to_state) };
    }
    if (e.event === 'registration') {
      var denied = e.to_registration === 'denied';
      return { sym: denied ? '✕' : 'E', color: denied ? '#c0392b' : '#7f8c8d', title: denied ? 'Enregistrement refusé' : "Changement d'enregistrement",
        detail: label(REG_LABELS, e.from_registration) + ' → ' + label(REG_LABELS, e.to_registration) +
          (isNum(e.reject_cause) ? ' (cause ' + e.reject_cause + ')' : '') };
    }
    if (e.event === 'nr_state') {
      return { sym: '5G', color: '#8e44ad', title: 'État 5G NSA', detail: label(NR_LABELS, e.from_nr_state) + ' → ' + label(NR_LABELS, e.to_nr_state) };
    }
    return null;
  }

  /* ---------- Styles (injectés une seule fois) ---------- */

  // Thème clair par défaut ; la classe nm-dark (thème sombre) change les couleurs
  var CSS = [
    '.nm-box { background: #fff; color: #0C1A33; border: 1px solid #D3DDEE; border-radius: 10px; box-shadow: 0 1px 4px rgba(12,26,51,.12);',
    '  font: 12px/18px Barlow, system-ui, sans-serif; padding: 6px 8px; }',
    '.nm-box i { display: inline-block; width: 12px; height: 12px; border-radius: 50%; margin-right: 6px; vertical-align: -2px; }',
    '.nm-box b { font-family: "Chakra Petch", Barlow, sans-serif; font-weight: 600; }',
    '.nm-tools { display: flex; flex-wrap: wrap; gap: 4px; max-width: 230px; justify-content: flex-end; padding: 4px; }',
    '.nm-tools button, .nm-replay button { border: 1px solid #D3DDEE; background: #fff; color: #0A93AA; border-radius: 12px; padding: 3px 9px;',
    '  font: 500 12px Barlow, system-ui, sans-serif; cursor: pointer; }',
    '.nm-tools button.on { background: #0A93AA; color: #fff; border-color: #0A93AA; }',
    '.nm-tools button:disabled { opacity: .4; cursor: default; }',
    '.nm-replay { display: none; align-items: center; gap: 6px; padding: 4px 6px; }',
    '.nm-replay input { width: 120px; accent-color: #0A93AA; }',
    '.nm-legend { max-width: 210px; }',
    '.nm-popup td { padding: 1px 6px 1px 0; font-size: 12px; vertical-align: top; }',
    '.nm-popup td:first-child { color: #5B6C8E; }',
    '.nm-icon span { display: block; width: 20px; height: 20px; border-radius: 50%; border: 2px solid #fff; box-sizing: border-box; color: #fff;',
    '  font: bold 10px/16px sans-serif; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,.5); }',
    '.nm-alert span { border-radius: 5px; font-size: 12px; }',
    '.nm-here span { display: block; width: 16px; height: 16px; border-radius: 50%; background: #0A93AA; border: 3px solid #fff;',
    '  box-shadow: 0 0 0 6px rgba(10,147,170,.25); box-sizing: border-box; }',
    '.nm-dark .nm-box { background: #0F1B2E; color: #E4EDFB; border-color: #213657; box-shadow: 0 2px 10px rgba(0,0,0,.45); }',
    '.nm-dark .nm-tools button, .nm-dark .nm-replay button { background: #0F1B2E; border-color: #213657; color: #3DDCEB; }',
    '.nm-dark .nm-tools button.on { background: rgba(61,220,235,.16); border-color: rgba(61,220,235,.6); color: #3DDCEB; box-shadow: 0 0 12px rgba(61,220,235,.2); }',
    '.nm-dark .nm-replay input { accent-color: #3DDCEB; }',
    '.nm-dark .nm-popup td:first-child { color: #8699BB; }',
    '.nm-dark .nm-icon span { border-color: #08111F; }',
    '.nm-dark .nm-here span { background: #3DDCEB; border-color: #08111F; box-shadow: 0 0 0 6px rgba(61,220,235,.22), 0 0 14px #3DDCEB; }',
    '.nm-dark .leaflet-popup-content-wrapper, .nm-dark .leaflet-popup-tip { background: #0F1B2E; color: #E4EDFB; border: 1px solid #213657; }',
    '.nm-dark .leaflet-popup-close-button { color: #8699BB; }',
    '.nm-dark .leaflet-bar a { background: #0F1B2E; color: #E4EDFB; border-color: #213657; }',
    '.nm-dark .leaflet-control-attribution { background: rgba(8,17,31,.7); color: #8699BB; }',
    '.nm-dark .leaflet-control-attribution a { color: #3DDCEB; }',
    '.nm-dark.leaflet-container { background: #08111F; }',
    '.nm-dark .leaflet-tile-pane { filter: invert(100%) hue-rotate(195deg) brightness(.85) contrast(.9) saturate(.6); }'
  ].join('\n');

  // Fond de carte OpenStreetMap (sans clé). En thème sombre, il est assombri par un filtre CSS (classe nm-dark)
  function tiles() {
    return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' });
  }

  function injectCss() {
    if (document.getElementById('nm-css')) return;
    var style = document.createElement('style');
    style.id = 'nm-css';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  // Applique le thème de la carte à un élément (styles injectés + classe nm-dark)
  function prepare(element, dark) {
    injectCss();
    if (dark) element.classList.add('nm-dark');
  }

  function control(map, position, className, html) {
    var c = L.control({ position: position });
    c.onAdd = function () {
      var div = L.DomUtil.create('div', className);
      div.innerHTML = html || '';
      L.DomEvent.disableClickPropagation(div);
      L.DomEvent.disableScrollPropagation(div);
      return div;
    };
    c.addTo(map);
    return c.getContainer();
  }

  /* ---------- Carte ---------- */

  // options : { follow: suivre la position par défaut, dark: thème sombre (par défaut : thème de la page) }
  function create(element, options) {
    options = options || {};
    var dark = options.dark !== undefined ? !!options.dark : document.documentElement.getAttribute('data-theme') !== 'light';
    prepare(element, dark);
    var dotBorder = dark ? '#08111F' : '#fff';

    var map = L.map(element, { preferCanvas: true }).setView([46.6, 2.4], 5);
    tiles(dark).addTo(map);

    var points = [];
    var events = [];
    var metric = 'technology';
    var follow = !!options.follow;
    var show = { heat: false, events: true, alerts: true };
    var replay = null;     // { index, timer } pendant le rejeu du trajet
    var catIndex = {};
    var overlays = [];     // marqueurs d'événements et d'alertes : { t, marker }

    var track = L.polyline([], { color: dark ? '#4B6A95' : '#7f8c8d', weight: 3, opacity: 0.6 }).addTo(map);
    var dots = L.layerGroup().addTo(map);
    var overlayLayer = L.layerGroup().addTo(map);
    var heat = L.heatLayer ? L.heatLayer([], {
      radius: 20, blur: 15, max: 2, maxZoom: 0, minOpacity: 0.3,
      gradient: { 0.2: '#1a9850', 0.45: '#91cf60', 0.7: '#fc8d59', 1: '#d73027' }
    }) : null;
    var current = null;

    /* Contrôles */
    var tools = control(map, 'topright', 'nm-box nm-tools',
      '<button data-a="center" title="Centrer sur la dernière position">Recentrer</button>' +
      '<button data-a="follow">Suivre</button>' +
      '<button data-a="heat">Chaleur</button>' +
      '<button data-a="events">Événements</button>' +
      '<button data-a="alerts">Alertes</button>' +
      '<button data-a="replay">Rejeu</button>');
    var replayBox = control(map, 'topright', 'nm-box nm-replay',
      '<button data-a="play">▶</button><input type="range" min="0" max="0" value="0"><span class="nm-time"></span>');
    var legendBox = control(map, 'bottomleft', 'nm-box nm-legend', '<div></div><div class="nm-stats"></div>');
    var legendText = legendBox.firstChild;
    var statsBox = legendBox.lastChild;

    var slider = replayBox.querySelector('input');
    var playBtn = replayBox.querySelector('button');
    var timeLabel = replayBox.querySelector('.nm-time');
    if (!heat) tools.querySelector('[data-a="heat"]').disabled = true;

    function refreshButtons() {
      var state = { follow: follow, heat: show.heat, events: show.events, alerts: show.alerts, replay: !!replay };
      Array.prototype.forEach.call(tools.querySelectorAll('button'), function (b) {
        b.classList.toggle('on', !!state[b.getAttribute('data-a')]);
      });
    }

    // La légende est masquée pendant l'affichage du détail d'un point (sinon elle le recouvre)
    map.on('popupopen', function () { legendBox.style.display = 'none'; });
    map.on('popupclose', function () { legendBox.style.display = ''; });
    map.on('moveend', updateStats);
    map.on('zoomend', function () { if (show.heat && heat) heat.setLatLngs(heatData(visible())); });

    /* Couleurs */
    function catColor(m, v) {
      if (m.colors) return m.colors[v] || '#34495e';
      if (!(v in catIndex)) catIndex[v] = Object.keys(catIndex).length;
      return PALETTE[catIndex[v] % PALETTE.length];
    }
    function colorOf(p) {
      var m = METRICS[metric];
      var v = m.get(p);
      if (!hasValue(m, v)) return NO_VALUE;
      return m.type === 'cat' ? catColor(m, v) : palette(m)[classIndex(m, v)];
    }
    // Carte de chaleur : intensité forte = valeur mauvaise (métriques chiffrées), sinon densité des points
    function heatPoint(p) {
      var m = METRICS[metric];
      var v = m.get(p);
      var w = m.type !== 'cat' && isNum(v) ? (classIndex(m, v) + 1) / (m.steps.length + 1) : 0.5;
      return [p.latitude, p.longitude, w];
    }
    // Un point de chaleur par case de 20 px (moyenne), pour que la couleur reflète la valeur et non la densité
    function heatData(list) {
      var cells = {}, zoom = map.getZoom();
      list.forEach(function (p) {
        var h = heatPoint(p);
        var xy = map.project([h[0], h[1]], zoom);
        var k = Math.floor(xy.x / 20) + ':' + Math.floor(xy.y / 20);
        var c = cells[k] || (cells[k] = { lat: 0, lon: 0, w: 0, n: 0 });
        c.lat += h[0]; c.lon += h[1]; c.w += h[2]; c.n += 1;
      });
      return Object.keys(cells).map(function (k) {
        var c = cells[k];
        return [c.lat / c.n, c.lon / c.n, c.w / c.n];
      });
    }

    /* Détail d'un point */
    function popup(p) {
      var rows = [
        ['Date', new Date(p.timestamp).toLocaleString('fr-FR')],
        ['Position', p.latitude.toFixed(5) + ', ' + p.longitude.toFixed(5) + (isNum(p.accuracy) ? ' (± ' + p.accuracy.toFixed(0) + ' m)' : '')],
        ['Vitesse', isNum(p.speed) ? (p.speed * 3.6).toFixed(1) + ' km/h' : 'N/A'],
        ['Connexion', p.transport || 'N/A'],
        ['Réseau', (p.networkType || 'N/A') + (p.operator ? ' · ' + p.operator : '')],
        ['Cell ID / PCI / TAC', [orNA(p.cellId), orNA(p.pci), orNA(p.tac)].join(' / ')],
        ['Bande', p.band || 'N/A'],
        ['Signal', fmt(p.signal_dbm, 0, ' dBm')],
        ['RSRP / RSRQ / SINR', fmt(p.rsrp, 0, ' dBm') + ' / ' + fmt(p.rsrq, 0, ' dB') + ' / ' + fmt(p.sinr, 0, ' dB')],
        ['Wi-Fi', fmt(p.wifi_rssi, 0, ' dBm')],
        ['Débit reçu / envoyé', fmt(kb(p.rx_rate), 1, ' Ko/s') + ' / ' + fmt(kb(p.tx_rate), 1, ' Ko/s')],
        ['Batterie', fmt(p.battery_level, 0, ' %')],
        ['CPU', fmt(METRICS.cpu.get(p), 0, ' %')],
        ['Score de risque', fmt(p.risk_score, 0, '') + (p.risk_class ? ' (' + p.risk_class + ')' : '')]
      ];
      return table(rows);
    }
    function table(rows) {
      return '<table class="nm-popup">' + rows.map(function (r) {
        return '<tr><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td></tr>';
      }).join('') + '</table>';
    }

    /* Points affichés (tous, ou jusqu'à la position du rejeu) */
    function visible() { return replay ? points.slice(0, replay.index + 1) : points; }
    function lastTime() {
      var list = visible();
      return list.length ? list[list.length - 1].timestamp : -Infinity;
    }

    function addDot(p) {
      L.circleMarker([p.latitude, p.longitude], { radius: 5, weight: 1, color: dotBorder, fillColor: colorOf(p), fillOpacity: 0.9 })
        .bindPopup(popup(p)).addTo(dots);
    }

    function updateCurrent(p) {
      if (!p) {
        if (current) { map.removeLayer(current); current = null; }
        return;
      }
      var ll = [p.latitude, p.longitude];
      if (!current) current = L.marker(ll, { icon: L.divIcon({ className: 'nm-here', html: '<span></span>', iconSize: [16, 16] }), zIndexOffset: 2000 }).addTo(map);
      else current.setLatLng(ll);
      current.bindPopup(popup(p));
    }

    function draw() {
      catIndex = {};
      var list = visible();
      track.setLatLngs(list.map(function (p) { return [p.latitude, p.longitude]; }));
      dots.clearLayers();
      if (show.heat && heat) {
        heat.setLatLngs(heatData(list));
        if (!map.hasLayer(heat)) heat.addTo(map);
      } else {
        if (heat && map.hasLayer(heat)) map.removeLayer(heat);
        list.forEach(addDot);
      }
      updateCurrent(list[list.length - 1]);
      showOverlays();
      updateLegend();
      updateStats();
    }

    /* Événements et alertes, placés au point GPS le plus proche dans le temps */
    function nearest(t) {
      var lo = 0, hi = points.length - 1;
      if (hi < 0) return null;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (points[mid].timestamp < t) lo = mid + 1; else hi = mid;
      }
      var best = points[lo];
      if (lo > 0 && Math.abs(points[lo - 1].timestamp - t) < Math.abs(best.timestamp - t)) best = points[lo - 1];
      // Écart maximal : 2 min, ou 3 intervalles moyens entre points (périodes échantillonnées)
      var span = points.length > 1 ? (points[points.length - 1].timestamp - points[0].timestamp) / (points.length - 1) : 0;
      return Math.abs(best.timestamp - t) <= Math.max(120000, 3 * span) ? best : null;
    }

    function icon(cls, sym, color) {
      return L.divIcon({ className: 'nm-icon ' + cls, html: '<span style="background:' + color + '">' + esc(sym) + '</span>', iconSize: [20, 20], iconAnchor: [10, 10] });
    }

    function buildOverlays() {
      overlays = [];
      events.forEach(function (e) {
        var info = eventInfo(e);
        var p = info && nearest(e.timestamp);
        if (!p) return;
        var marker = L.marker([p.latitude, p.longitude], { icon: icon('nm-event', info.sym, info.color), zIndexOffset: 500 })
          .bindPopup('<b>' + esc(info.title) + '</b>' + table([
            ['Date', new Date(e.timestamp).toLocaleString('fr-FR')],
            ['Détail', info.detail],
            ['Position', 'point GPS le plus proche']
          ]));
        overlays.push({ t: e.timestamp, kind: 'events', marker: marker });
      });

      // Alerte : début d'un épisode de risque ou aggravation du niveau
      var previous = 0;
      points.forEach(function (p) {
        var level = RISK_LEVELS[p.risk_class];
        if (level === undefined) return;
        if (level >= 1 && level > previous) {
          var alerts = p.alerts && p.alerts.length ? p.alerts : ['Aucun détail enregistré'];
          var marker = L.marker([p.latitude, p.longitude], { icon: icon('nm-alert', '⚠', RISK_COLORS[level]), zIndexOffset: 1000 })
            .bindPopup('<b>' + esc(p.risk_class) + '</b>' + table([
              ['Date', new Date(p.timestamp).toLocaleString('fr-FR')],
              ['Score de risque', fmt(p.risk_score, 0, '')]
            ].concat(alerts.map(function (a) { return ['Alerte', a]; }))));
          overlays.push({ t: p.timestamp, kind: 'alerts', marker: marker });
        }
        previous = level;
      });
    }

    function showOverlays() {
      var maxT = lastTime();
      overlays.forEach(function (o) {
        var wanted = show[o.kind] && o.t <= maxT;
        var shown = overlayLayer.hasLayer(o.marker);
        if (wanted && !shown) overlayLayer.addLayer(o.marker);
        if (!wanted && shown) overlayLayer.removeLayer(o.marker);
      });
    }

    /* Légende */
    function updateLegend() {
      var m = METRICS[metric];
      var list = visible();
      var rows = [];
      var missing = false;
      if (m.type === 'cat') {
        var counts = {};
        list.forEach(function (p) {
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
        missing = list.some(function (p) { return !isNum(m.get(p)); });
      }
      if (missing && !show.heat) rows.push('<i style="background:' + NO_VALUE + '"></i>Pas de mesure');
      if (show.heat) rows.push(m.type === 'cat' ? 'Chaleur : densité des points' : 'Chaleur : rouge = valeurs les plus mauvaises');
      legendText.innerHTML = '<b>' + esc(m.label) + '</b><br>' + (rows.length ? rows.join('<br>') : 'Aucun point');
    }

    /* Statistiques des points visibles à l'écran */
    function updateStats() {
      var m = METRICS[metric];
      var bounds = map.getBounds();
      var inView = visible().filter(function (p) { return bounds.contains([p.latitude, p.longitude]); });
      var html = '<hr style="border:0;border-top:1px solid #ddd;margin:4px 0"><b>Zone affichée</b><br>';
      if (!inView.length) {
        statsBox.innerHTML = html + 'Aucun point';
        return;
      }
      html += inView.length + ' point(s)<br>';
      if (m.type === 'cat') {
        var counts = {}, n = 0;
        inView.forEach(function (p) {
          var v = m.get(p);
          if (v !== null && v !== undefined) { counts[v] = (counts[v] || 0) + 1; n++; }
        });
        var keys = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
        html += n ? keys.slice(0, 3).map(function (k) { return esc(k) + ' : ' + Math.round(100 * counts[k] / n) + ' %'; }).join('<br>') : 'Pas de mesure';
      } else {
        var vals = inView.map(m.get).filter(isNum);
        if (!vals.length) {
          html += esc(m.label) + ' : pas de mesure';
        } else {
          var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
          var avg = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
          var d = m.unit === ' Ko/s' ? 1 : 0;
          html += esc(m.label) + '<br>min ' + min.toFixed(d) + ' · moy ' + avg.toFixed(d) + ' · max ' + max.toFixed(d) + esc(m.unit);
        }
      }
      statsBox.innerHTML = html;
    }

    /* Rejeu du trajet */
    function replayStep() { return Math.max(1, Math.ceil(points.length / 600)); }   // environ 1 min pour tout le trajet

    function setReplayIndex(i, incremental) {
      i = Math.max(0, Math.min(i, points.length - 1));
      if (incremental && i > replay.index) {
        for (var k = replay.index + 1; k <= i; k++) {
          var p = points[k];
          track.addLatLng([p.latitude, p.longitude]);
          if (!(show.heat && heat)) addDot(p);
        }
        replay.index = i;
        if (show.heat && heat) heat.setLatLngs(heatData(visible()));
        updateCurrent(points[i]);
        showOverlays();
      } else {
        replay.index = i;
        draw();
      }
      slider.value = String(i);
      timeLabel.textContent = points[i] ? new Date(points[i].timestamp).toLocaleString('fr-FR') : '';
      if (follow && points[i]) map.panTo([points[i].latitude, points[i].longitude]);
    }

    function pause() {
      if (replay && replay.timer) { clearInterval(replay.timer); replay.timer = null; }
      playBtn.textContent = '▶';
    }

    function play() {
      if (!replay || !points.length) return;
      if (replay.index >= points.length - 1) setReplayIndex(0, false);
      playBtn.textContent = '⏸';
      replay.timer = setInterval(function () {
        setReplayIndex(replay.index + replayStep(), true);
        if (replay.index >= points.length - 1) {
          pause();
          updateLegend();
          updateStats();
        }
      }, 100);
    }

    function toggleReplay() {
      if (replay) {
        pause();
        replay = null;
        replayBox.style.display = 'none';
        draw();
      } else {
        if (!points.length) return;
        replay = { index: 0, timer: null };
        slider.max = String(points.length - 1);
        replayBox.style.display = 'flex';
        setReplayIndex(0, false);
      }
      refreshButtons();
    }

    slider.addEventListener('input', function () {
      pause();
      setReplayIndex(Number(slider.value), false);
    });
    playBtn.addEventListener('click', function () {
      if (replay && replay.timer) { pause(); updateLegend(); updateStats(); } else play();
    });

    function center() {
      var list = visible();
      var p = list[list.length - 1];
      if (p) map.setView([p.latitude, p.longitude], Math.max(map.getZoom(), 15));
    }

    tools.addEventListener('click', function (e) {
      var a = e.target.getAttribute && e.target.getAttribute('data-a');
      if (!a) return;
      if (a === 'center') center();
      if (a === 'follow') { follow = !follow; if (follow) center(); }
      if (a === 'heat') { show.heat = !show.heat; draw(); }
      if (a === 'events' || a === 'alerts') { show[a] = !show[a]; showOverlays(); }
      if (a === 'replay') toggleReplay();
      refreshButtons();
    });

    refreshButtons();
    updateLegend();
    updateStats();

    function signature(list) {
      return list.length ? list.length + ':' + list[0].timestamp + ':' + list[list.length - 1].timestamp : '0';
    }
    var pointsKey = null, eventsKey = null;

    return {
      map: map,

      // Remplace les points (triés par date croissante). fit : cadrer la carte sur le trajet
      setPoints: function (list, fit) {
        var key = signature(list);
        if (key === pointsKey) return;   // inchangé : on garde la carte telle quelle (popups ouverts)
        pointsKey = key;
        points = list.slice().sort(function (a, b) { return a.timestamp - b.timestamp; });
        if (replay) {
          pause();
          slider.max = String(Math.max(0, points.length - 1));
          replay.index = Math.min(replay.index, Math.max(0, points.length - 1));
        }
        overlayLayer.clearLayers();
        buildOverlays();
        draw();
        if (fit && points.length) map.fitBounds(track.getBounds(), { maxZoom: 16, padding: [20, 20] });
        else if (follow && !replay) center();
      },

      // Ajoute un point en direct (application mobile)
      addPoint: function (p) {
        points.push(p);
        pointsKey = signature(points);
        if (replay) { slider.max = String(points.length - 1); return; }
        track.addLatLng([p.latitude, p.longitude]);
        if (show.heat && heat) heat.setLatLngs(heatData(points));
        else addDot(p);
        updateCurrent(p);
        buildOverlays();
        overlayLayer.clearLayers();
        showOverlays();
        updateLegend();
        updateStats();
        if (follow) map.panTo([p.latitude, p.longitude]);
      },

      // Événements de signalisation (rrc_messages, kind « android_event »)
      setEvents: function (list) {
        var key = signature(list);
        if (key === eventsKey) return;
        eventsKey = key;
        events = list.slice();
        overlayLayer.clearLayers();
        buildOverlays();
        showOverlays();
      },

      setMetric: function (key) {
        if (!METRICS[key] || key === metric) return;
        metric = key;
        draw();
      }
    };
  }

  window.NetMap = { create: create, tiles: tiles, prepare: prepare, METRICS: METRICS, PALETTE: PALETTE, esc: esc };
})();
`;
