"""
Retour de l'administrateur sur les alertes (vraie menace / faux positif) :
  - collection feedback : un avis par analyse évaluée
  - collection allowlist : domaines, applications et antennes à ne plus signaler (toute la flotte)
  - fenêtres étiquetées utilisées au réentraînement (vraies menaces exclues, faux positifs renforcés)
  - indicateurs de qualité des détections
"""
import re
import time

from domain_model import registered_domain

VERDICTS = ("true_positive", "false_positive")
ALLOW_TYPES = ("domain", "app", "cell")
FP_WEIGHT = 5            # une fenêtre marquée « faux positif » compte 5 fois à l'entraînement
LABEL_MARGIN_MS = 60_000
ALLOW_CACHE_SECONDS = 30

_allow = {"at": 0.0, "data": None}


def alert_type(text):
    """« Pic de trafic : com.x, 260 Mo... » → « Pic de trafic » ; « Rafale de requêtes DNS (45/min) » → « Rafale de requêtes DNS »."""
    head = re.split(r" : | (?:vers|via) (?=\S+\.\S)", text)[0]   # « vers <domaine> » : le domaine n'est pas le type
    head = re.sub(r"\s*\([^)]*\d[^)]*\)", "", head)   # parenthèses contenant des valeurs
    head = re.sub(r"^\d+\s+", "", head)                  # « 10 domaine(s) suspect(s) »
    return head.strip() or text[:60]


def entities(pred):
    """Domaines, applications et antenne mis en cause dans une analyse (pour la liste « ne plus signaler »)."""
    t = pred.get("threats") or {}
    # Domaines suspects : domaine principal (couvre tous ses sous-domaines)
    domains = [registered_domain(d["domain"]) for d in pred.get("suspicious_domains") or [] if d.get("domain")]
    for key in ("intel_hits", "beacons", "tunnels"):
        domains += [x.get("domain") for x in t.get(key) or []]
    apps = [a.get("app") for a in t.get("apps") or []]
    apps += [x.get("app") for key in ("intel_hits", "beacons", "tunnels") for x in t.get(key) or []]
    cells = []
    c = pred.get("cells") or {}
    if c.get("findings") and (c.get("serving") or {}).get("key"):
        cells.append(c["serving"]["key"])
    uniq = lambda values: sorted({v for v in values if isinstance(v, str) and v})
    return {"domain": uniq(domains), "app": uniq(apps), "cell": uniq(cells)}


def get_allowlist(db):
    if _allow["data"] is None or time.time() - _allow["at"] > ALLOW_CACHE_SECONDS:
        data = {t: set() for t in ALLOW_TYPES}
        for a in db.allowlist.find({}, {"type": 1, "value": 1}):
            if a.get("type") in data:
                data[a["type"]].add(a["value"])
        _allow.update(at=time.time(), data=data)
    return _allow["data"]


def invalidate():
    _allow["data"] = None


def domain_allowed(domain, allow):
    d = (domain or "").lower().strip(".")
    return d in allow["domain"] or registered_domain(d) in allow["domain"]


def labeled_intervals(db, device_id, since_ms):
    """(intervalles « vraie menace », intervalles « faux positif ») en ms, avec une marge d'1 min."""
    tp, fp = [], []
    for f in db.feedback.find({"device_id": device_id, "window_end": {"$gte": since_ms}},
                              {"verdict": 1, "window_start": 1, "window_end": 1}):
        interval = (f["window_start"] - LABEL_MARGIN_MS, f["window_end"] + LABEL_MARGIN_MS)
        (tp if f["verdict"] == "true_positive" else fp).append(interval)
    return tp, fp


def quality(db, models):
    reviews = list(db.feedback.find({}, {"_id": 0}).sort("at", -1))
    tp = sum(1 for f in reviews if f["verdict"] == "true_positive")
    fp = len(reviews) - tp

    by_type, by_component = {}, {}
    for f in reviews:
        key = "tp" if f["verdict"] == "true_positive" else "fp"
        for t in set(f.get("alert_types") or []):
            by_type.setdefault(t, {"type": t, "tp": 0, "fp": 0})[key] += 1
        comp = f.get("main_component")
        if comp:
            by_component.setdefault(comp, {"component": comp, "tp": 0, "fp": 0})[key] += 1
    for row in list(by_type.values()) + list(by_component.values()):
        row["precision"] = round(row["tp"] / (row["tp"] + row["fp"]), 2)

    since = int(time.time() * 1000) - 7 * 86400 * 1000
    alerts_7d = db.ml_predictions.count_documents({"kind": "risk", "timestamp": {"$gte": since}, "risk_class": {"$ne": "Normal"}})
    reviewed_7d = sum(1 for f in reviews if f.get("prediction_ts", 0) >= since)

    names = {d["_id"]: d.get("name") or d["_id"] for d in db.devices.find({}, {"name": 1})}
    return {
        "reviews": len(reviews), "true_positive": tp, "false_positive": fp,
        "precision": round(tp / len(reviews), 2) if reviews else None,
        "alerts_7d": alerts_7d, "reviewed_7d": reviewed_7d,
        "by_type": sorted(by_type.values(), key=lambda r: (-r["fp"], -r["tp"])),
        "by_component": sorted(by_component.values(), key=lambda r: r["component"]),
        "recent": reviews[:50],
        "models": [{"device_id": d, "name": names.get(d, d), "trained_at": m.get("trained_at"),
                    "windows": m.get("n", 0), "excluded": m.get("excluded", 0), "fp_windows": m.get("fp_windows", 0),
                    "active": "iso" in m} for d, m in models.items() if d in names],
        "allowlist": list(db.allowlist.find({}, {"_id": 1, "type": 1, "value": 1, "by": 1, "at": 1, "reason": 1}).sort("at", -1)),
    }
