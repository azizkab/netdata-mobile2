"""
Détection de fausses antennes (IMSI catcher), à partir de l'historique de toute la flotte.

Registre des antennes (collection cell_registry) : chaque antenne de service vue par un téléphone,
avec sa position moyenne (GPS), ses identifiants (TAC, PCI, fréquence), son signal et ses voisines habituels.

Indicateurs vérifiés sur l'antenne de service actuelle :
  - antenne inconnue dans une zone déjà cartographiée
  - antenne vue loin de sa position habituelle (identifiant cloné)
  - identité incohérente : même identifiant avec un PCI, une fréquence ou un TAC différent
  - TAC jamais vu dans la zone
  - signal anormalement fort pour cette antenne
  - bascule forcée en 2G juste après un changement d'antenne
  - liste d'antennes voisines vide alors qu'elle ne l'est pas habituellement
  - rejet d'enregistrement sur une antenne inconnue ou suspecte
"""
import math
import time

import numpy as np

NEW_CELL_MINUTES = 10          # antenne « nouvelle » : vue pour la première fois il y a moins de 10 min
MAPPED_MIN_AGE_HOURS = 24      # antennes voisines connues depuis au moins 24 h
NEARBY_KM = 2
TAC_ZONE_KM = 5
FAR_KM = 20
MIN_KNOWN_NEARBY = 3
MIN_OBSERVATIONS = 20
MIN_LOCATED = 5
GPS_MAX_GAP_MS = 30_000
GPS_MAX_ACCURACY_M = 100
BATCH = 5000


def haversine_km(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(a))


def _valid(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v not in (2147483647, -1)


def cell_key(c):
    plmn = f"{c.get('mcc') or '?'}-{c.get('mnc') or '?'}"
    if _valid(c.get("cell_id")):
        return f"{c.get('tech')}:{plmn}:{int(c['cell_id'])}"
    if _valid(c.get("pci")):
        return f"{c.get('tech')}:{plmn}:tac{c.get('tac')}:pci{c.get('pci')}:arfcn{c.get('arfcn')}"
    return None


def serving_cell(measurement):
    cells = measurement.get("serving") or []
    return next((c for c in cells if c.get("registered")), cells[0] if cells else None)


class _Gps:
    """Position la plus proche dans le temps (±30 s, précision ≤ 100 m)."""

    def __init__(self, points):
        pts = [p for p in points if _valid(p.get("latitude")) and _valid(p.get("longitude"))
               and (p.get("accuracy") is None or p["accuracy"] <= GPS_MAX_ACCURACY_M)]
        pts.sort(key=lambda p: p["timestamp"])
        self.ts = np.array([p["timestamp"] for p in pts], dtype=float)
        self.pts = pts

    def at(self, ts):
        if not len(self.ts):
            return None
        i = int(np.searchsorted(self.ts, ts))
        best = min((j for j in (i - 1, i) if 0 <= j < len(self.ts)), key=lambda j: abs(self.ts[j] - ts))
        if abs(self.ts[best] - ts) > GPS_MAX_GAP_MS:
            return None
        return self.pts[best]["latitude"], self.pts[best]["longitude"]


def _gps(db, device_id, start, end):
    return _Gps(list(db.gps_metrics.find(
        {"device_id": device_id, "timestamp": {"$gte": start - GPS_MAX_GAP_MS, "$lte": end + GPS_MAX_GAP_MS}},
        {"_id": 0, "timestamp": 1, "latitude": 1, "longitude": 1, "accuracy": 1})))


# ---------------------------------------------------------------------------
# Registre des antennes (mise à jour incrémentale)
# ---------------------------------------------------------------------------

def update_registry(db, device_id):
    cursor = db.cell_cursors.find_one({"_id": device_id}) or {"ts": 0}
    docs = list(db.rrc_messages.find(
        {"device_id": device_id, "kind": "measurement", "timestamp": {"$gt": cursor["ts"]}},
        {"_id": 0, "timestamp": 1, "serving": 1, "neighbors": 1}).sort("timestamp", 1).limit(BATCH))
    if not docs:
        return
    gps = _gps(db, device_id, docs[0]["timestamp"], docs[-1]["timestamp"])

    agg, known = {}, {}
    for m in docs:
        cell = serving_cell(m)
        key = cell_key(cell) if cell else None
        if not key:
            continue
        a = agg.setdefault(key, {"cell": cell, "n": 0, "first": m["timestamp"], "last": m["timestamp"],
                                 "located": 0, "lat": 0.0, "lon": 0.0, "rsrp_n": 0, "rsrp": 0.0, "rsrp2": 0.0,
                                 "nb_n": 0, "nb": 0, "tacs": {}, "pcis": {}, "arfcns": {}})
        a["n"] += 1
        a["last"] = m["timestamp"]
        pos = gps.at(m["timestamp"])
        if key not in known:
            known[key] = db.cell_registry.find_one({"_id": key}, {"lat": 1, "lon": 1, "located": 1})
        ref = known[key]
        # Position très éloignée de la position habituelle (antenne clonée) : ne fausse pas la position moyenne
        if pos and ref and ref.get("located", 0) >= MIN_OBSERVATIONS and ref.get("lat") is not None \
                and haversine_km(pos[0], pos[1], ref["lat"], ref["lon"]) > FAR_KM:
            pos = None
        if pos:
            a["located"] += 1
            a["lat"] += pos[0]
            a["lon"] += pos[1]
        level = cell.get("rsrp") if _valid(cell.get("rsrp")) else cell.get("dbm")
        if _valid(level) and level < 0:
            a["rsrp_n"] += 1
            a["rsrp"] += level
            a["rsrp2"] += level * level
        if cell.get("tech") in ("LTE", "NR"):
            a["nb_n"] += 1
            a["nb"] += len(m.get("neighbors") or [])
        for field, bucket in (("tac", "tacs"), ("pci", "pcis"), ("arfcn", "arfcns")):
            if _valid(cell.get(field)):
                v = str(int(cell[field]))
                a[bucket][v] = a[bucket].get(v, 0) + 1

    for key, a in agg.items():
        c = a["cell"]
        inc = {"observations": a["n"], "located": a["located"], "lat_sum": a["lat"], "lon_sum": a["lon"],
               "rsrp_n": a["rsrp_n"], "rsrp_sum": a["rsrp"], "rsrp_sq": a["rsrp2"], "nb_n": a["nb_n"], "nb_sum": a["nb"]}
        for bucket in ("tacs", "pcis", "arfcns"):
            for v, count in a[bucket].items():
                inc[f"{bucket}.{v}"] = count
        db.cell_registry.update_one({"_id": key}, {
            "$setOnInsert": {"tech": c.get("tech"), "mcc": c.get("mcc"), "mnc": c.get("mnc"),
                             "cell_id": c.get("cell_id") if _valid(c.get("cell_id")) else None},
            "$min": {"first_seen": a["first"]},
            "$max": {"last_seen": a["last"]},
            "$addToSet": {"devices": device_id},
            "$inc": inc,
        }, upsert=True)
        r = db.cell_registry.find_one({"_id": key}, {"located": 1, "lat_sum": 1, "lon_sum": 1})
        if r.get("located"):
            db.cell_registry.update_one({"_id": key}, {"$set": {"lat": r["lat_sum"] / r["located"],
                                                                "lon": r["lon_sum"] / r["located"]}})

    db.cell_cursors.replace_one({"_id": device_id}, {"_id": device_id, "ts": docs[-1]["timestamp"]}, upsert=True)


def _nearby(db, lat, lon, km, plmn=None):
    dlat = km / 111.0
    dlon = km / (111.0 * max(0.1, math.cos(math.radians(lat))))
    query = {"lat": {"$gte": lat - dlat, "$lte": lat + dlat}, "lon": {"$gte": lon - dlon, "$lte": lon + dlon},
             "located": {"$gte": MIN_LOCATED}}
    if plmn:
        query.update(mcc=plmn[0], mnc=plmn[1])
    return [r for r in db.cell_registry.find(query) if haversine_km(lat, lon, r["lat"], r["lon"]) <= km]


def _dominant(counts):
    return {k for k, v in (counts or {}).items() if v >= 0.1 * sum(counts.values())}


# ---------------------------------------------------------------------------
# Analyse de l'antenne de service actuelle
# ---------------------------------------------------------------------------

def analyze(db, device_id, now_ms, allowed=()):
    """Retourne (score 0-100, alertes, détail) ; évalue l'état actuel AVANT d'ajouter les nouvelles mesures au registre."""
    recent = list(db.rrc_messages.find(
        {"device_id": device_id, "kind": "measurement", "timestamp": {"$gte": now_ms - 120_000}},
        {"_id": 0}).sort("timestamp", -1).limit(3))
    findings, detail = [], None
    if recent and now_ms - recent[0]["timestamp"] <= 60_000:
        m = recent[0]
        cell = serving_cell(m)
        key = cell_key(cell) if cell else None
        if key:
            findings, detail = _evaluate(db, device_id, now_ms, m, cell, key, recent)
            if key in allowed:   # antenne marquée « ne plus signaler » par l'administrateur
                findings = []
    update_registry(db, device_id)

    if findings and detail:
        db.cell_registry.update_one({"_id": detail["key"]}, {
            "$inc": {"suspect_count": 1},
            "$set": {"suspect_at": now_ms, "suspect_reasons": [f["type"] for f in findings], "suspect_device": device_id},
        })
    score = min(100, sum(f["score"] for f in findings))
    alerts = [f"Antenne suspecte ({f['type']}) : {f['detail']}" for f in findings]
    return score, alerts, {"serving": detail, "findings": findings, "score": score}


def _evaluate(db, device_id, now_ms, m, cell, key, recent):
    entry = db.cell_registry.find_one({"_id": key})
    pos = _gps(db, device_id, m["timestamp"], m["timestamp"]).at(m["timestamp"])
    level = cell.get("rsrp") if _valid(cell.get("rsrp")) else cell.get("dbm")
    is_new = entry is None or entry.get("first_seen", now_ms) >= now_ms - NEW_CELL_MINUTES * 60_000
    findings = []

    def add(kind, text, score):
        findings.append({"type": kind, "detail": text, "score": score})

    nearby = _nearby(db, pos[0], pos[1], NEARBY_KM) if pos else []
    known_nearby = [r for r in nearby if r["_id"] != key
                    and r.get("first_seen", now_ms) <= now_ms - MAPPED_MIN_AGE_HOURS * 3_600_000]

    # 1. Antenne inconnue dans une zone déjà cartographiée
    if is_new and len(known_nearby) >= MIN_KNOWN_NEARBY:
        add("antenne inconnue", f"jamais vue alors que {len(known_nearby)} antennes sont connues à moins de {NEARBY_KM} km"
            + (f", signal très fort ({level:.0f} dBm)" if _valid(level) and level >= -70 else ""), 25)

    if entry and not is_new:
        # 2. Antenne loin de sa position habituelle
        if pos and entry.get("located", 0) >= MIN_OBSERVATIONS and entry.get("lat") is not None:
            distance = haversine_km(pos[0], pos[1], entry["lat"], entry["lon"])
            if distance > FAR_KM:
                add("position incohérente", f"vue à {distance:.0f} km de sa position habituelle (identifiant cloné ?)", 35)

        # 3. Identité incohérente
        if entry.get("observations", 0) >= MIN_OBSERVATIONS:
            for field, bucket, label in (("pci", "pcis", "PCI"), ("arfcn", "arfcns", "fréquence (ARFCN)")):
                usual = _dominant(entry.get(bucket))
                if _valid(cell.get(field)) and usual and str(int(cell[field])) not in usual:
                    add("identité incohérente", f"{label} {int(cell[field])} au lieu de {', '.join(sorted(usual))}", 30)
            usual_tac = _dominant(entry.get("tacs"))
            if _valid(cell.get("tac")) and usual_tac and str(int(cell["tac"])) not in usual_tac:
                add("TAC inhabituel", f"TAC {int(cell['tac'])} au lieu de {', '.join(sorted(usual_tac))}", 25)

        # 5. Signal anormalement fort pour cette antenne
        if _valid(level) and entry.get("rsrp_n", 0) >= 30:
            mean = entry["rsrp_sum"] / entry["rsrp_n"]
            std = math.sqrt(max(0.0, entry["rsrp_sq"] / entry["rsrp_n"] - mean * mean))
            if level > mean + max(15, 3 * std):
                add("signal anormal", f"{level:.0f} dBm au lieu de {mean:.0f} dBm habituellement", 20)

    # 4. TAC jamais vu dans la zone (même opérateur)
    if pos and _valid(cell.get("tac")) and not any(f["type"] == "TAC inhabituel" for f in findings):
        zone = [r for r in _nearby(db, pos[0], pos[1], TAC_ZONE_KM, (cell.get("mcc"), cell.get("mnc")))
                if r["_id"] != key and r.get("first_seen", now_ms) <= now_ms - MAPPED_MIN_AGE_HOURS * 3_600_000]
        tacs = set().union(*[_dominant(r.get("tacs")) for r in zone]) if zone else set()
        if len(zone) >= MIN_KNOWN_NEARBY and tacs and str(int(cell["tac"])) not in tacs:
            add("TAC inconnu dans la zone", f"TAC {int(cell['tac'])} absent des {len(zone)} antennes connues à moins de {TAC_ZONE_KM} km", 20)

    # 6. Bascule en 2G juste après un changement d'antenne / 8. rejet d'enregistrement
    events = list(db.rrc_messages.find(
        {"device_id": device_id, "kind": "android_event", "timestamp": {"$gte": now_ms - 120_000}},
        {"_id": 0}).sort("timestamp", 1))
    changes = [e["timestamp"] for e in events if e.get("event") == "cell_change"]
    for e in events:
        if e.get("event") == "technology_change" and e.get("to_tech") == "2G" \
                and any(0 <= e["timestamp"] - t <= 30_000 for t in changes):
            add("bascule 2G forcée", "changement d'antenne suivi d'une bascule en 2G en moins de 30 s", 35)
            break

    # 7. Liste de voisines vide (3 mesures consécutives)
    if cell.get("tech") in ("LTE", "NR") and len(recent) >= 3 and all(not r.get("neighbors") for r in recent):
        refs = [entry] if entry and entry.get("nb_n", 0) >= MIN_OBSERVATIONS else known_nearby
        values = [r["nb_sum"] / r["nb_n"] for r in refs if r.get("nb_n")]
        usual = float(np.mean(values)) if values else 0
        if usual >= 2:
            add("aucune antenne voisine", f"aucune voisine annoncée depuis 30 s (habituellement {usual:.0f})", 20)

    suspicious_cell = is_new or bool(findings) or (entry or {}).get("suspect_count", 0) > 0
    if suspicious_cell and any(e.get("event") == "registration" and e.get("to_registration") == "denied" for e in events):
        add("rejet d'enregistrement", "enregistrement refusé sur une antenne inconnue ou suspecte", 25)

    detail = {
        "key": key, "tech": cell.get("tech"), "mcc": cell.get("mcc"), "mnc": cell.get("mnc"),
        "cell_id": cell.get("cell_id"), "tac": cell.get("tac"), "pci": cell.get("pci"), "arfcn": cell.get("arfcn"),
        "level": level, "neighbors": len(m.get("neighbors") or []), "known": not is_new,
        "observations": (entry or {}).get("observations", 0), "devices": len((entry or {}).get("devices", [])),
        "first_seen": (entry or {}).get("first_seen"), "known_nearby": len(known_nearby),
    }
    return findings, detail


def registry_list(db, suspect_only=False, limit=5000):
    query = {"suspect_count": {"$gt": 0}} if suspect_only else {}
    out = []
    for r in db.cell_registry.find(query).sort("last_seen", -1).limit(limit):
        rsrp = r["rsrp_sum"] / r["rsrp_n"] if r.get("rsrp_n") else None
        out.append({
            "key": r["_id"], "tech": r.get("tech"), "mcc": r.get("mcc"), "mnc": r.get("mnc"), "cell_id": r.get("cell_id"),
            "tacs": sorted(_dominant(r.get("tacs"))), "pcis": sorted(_dominant(r.get("pcis"))),
            "arfcns": sorted(_dominant(r.get("arfcns"))), "lat": r.get("lat"), "lon": r.get("lon"),
            "observations": r.get("observations", 0), "devices": len(r.get("devices", [])),
            "first_seen": r.get("first_seen"), "last_seen": r.get("last_seen"),
            "level": round(rsrp, 1) if rsrp is not None else None,
            "neighbors": round(r["nb_sum"] / r["nb_n"], 1) if r.get("nb_n") else None,
            "suspect_count": r.get("suspect_count", 0), "suspect_at": r.get("suspect_at"),
            "suspect_reasons": r.get("suspect_reasons", []),
        })
    return out


if __name__ == "__main__":
    from db import get_db
    db = get_db()
    for d in db.devices.distinct("_id"):
        update_registry(db, d)
    print(db.cell_registry.count_documents({}), "antennes", time.strftime("%H:%M:%S"))
