"""
Menaces réseau avancées :
  - listes de menaces publiques (URLhaus, OpenPhish) téléchargées chaque jour
  - C2 beaconing : un domaine interrogé à intervalles très réguliers
  - DNS tunneling : beaucoup de sous-domaines longs et aléatoires sous un même domaine
  - anomalies de trafic par application : pic de volume, envoi massif, nouvelle application, activité nocturne
"""
import json
import os
import threading
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

import numpy as np
import pandas as pd

from domain_model import entropy, registered_domain

# ---------------------------------------------------------------------------
# Listes de menaces
# ---------------------------------------------------------------------------

FEEDS = {
    "URLhaus": "https://urlhaus.abuse.ch/downloads/hostfile/",   # sites distribuant des logiciels malveillants
    "OpenPhish": "https://openphish.com/feed.txt",              # sites d'hameçonnage
}
FEEDS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", "threat_feeds.json")
FEEDS_REFRESH_SECONDS = 24 * 3600
FEEDS_RETRY_SECONDS = 3600

# Hébergements partagés très populaires : une page malveillante y est listée par son URL complète,
# l'hôte lui-même n'est donc pas un indicateur fiable
SHARED_HOSTS = {
    "docs.google.com", "drive.google.com", "sites.google.com", "forms.gle", "storage.googleapis.com",
    "firebasestorage.googleapis.com", "github.com", "raw.githubusercontent.com", "gitlab.com",
    "cdn.discordapp.com", "dropbox.com", "dl.dropboxusercontent.com", "onedrive.live.com", "1drv.ms",
    "bit.ly", "t.co", "tinyurl.com",
}

_feeds = {"hosts": {}, "sources": {}}
_feeds_lock = threading.Lock()


def parse_hosts(text):
    """Accepte un fichier hosts (« 127.0.0.1 domaine »), une liste d'URLs ou une liste de domaines."""
    hosts = set()
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        token = line.split()[-1]
        if "://" in token:
            try:
                token = urlsplit(token).hostname or ""
            except ValueError:
                continue
        token = token.lower().strip(".")
        if "." in token and token != "localhost":
            hosts.add(token)
    return hosts


def _download(url):
    request = urllib.request.Request(url, headers={"User-Agent": "NetdataMobile/1.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read().decode("utf-8", errors="replace")


def update_feeds():
    """Télécharge chaque liste ; en cas d'échec, l'ancienne version de cette liste est conservée."""
    with _feeds_lock:
        hosts = {h: set(s) for h, s in _feeds["hosts"].items()}
        sources = dict(_feeds["sources"])
    now = int(time.time() * 1000)
    for name, url in FEEDS.items():
        try:
            new = parse_hosts(_download(url))
            if not new:
                raise ValueError("liste vide")
        except Exception as e:
            sources[name] = {**sources.get(name, {}), "error": str(e)[:200], "checked_at": now}
            continue
        for h in list(hosts):
            hosts[h].discard(name)
            if not hosts[h]:
                del hosts[h]
        for h in new:
            hosts.setdefault(h, set()).add(name)
        sources[name] = {"count": len(new), "updated_at": now, "checked_at": now, "error": None}

    with _feeds_lock:
        _feeds["hosts"] = hosts
        _feeds["sources"] = sources
    try:
        os.makedirs(os.path.dirname(FEEDS_PATH), exist_ok=True)
        tmp = FEEDS_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"sources": sources, "hosts": {h: sorted(s) for h, s in hosts.items()}}, f)
        os.replace(tmp, FEEDS_PATH)
    except OSError as e:
        print(f"[menaces] sauvegarde des listes impossible : {e}", flush=True)


def load_feeds():
    try:
        with open(FEEDS_PATH, encoding="utf-8") as f:
            saved = json.load(f)
    except (OSError, ValueError):
        return
    with _feeds_lock:
        _feeds["hosts"] = {h: set(s) for h, s in saved.get("hosts", {}).items()}
        _feeds["sources"] = saved.get("sources", {})


def _feeds_age_seconds():
    updated = [s.get("updated_at") or 0 for s in _feeds["sources"].values()]
    if len(updated) < len(FEEDS) or not all(updated):
        return float("inf")
    return time.time() - min(updated) / 1000


def _feeds_worker():
    load_feeds()
    while True:
        if _feeds_age_seconds() >= FEEDS_REFRESH_SECONDS:
            update_feeds()
            ok = all(_feeds["sources"].get(n, {}).get("error") is None for n in FEEDS)
            total = len(_feeds["hosts"])
            print(f"[menaces] listes mises à jour : {total} domaines" + ("" if ok else " (certaines listes en échec)"), flush=True)
            time.sleep(FEEDS_REFRESH_SECONDS if ok else FEEDS_RETRY_SECONDS)
        else:
            time.sleep(max(60, FEEDS_REFRESH_SECONDS - _feeds_age_seconds()))


def start_feeds_updater():
    threading.Thread(target=_feeds_worker, daemon=True).start()


def feeds_status():
    with _feeds_lock:
        return {"domains": len(_feeds["hosts"]),
                "sources": {n: dict(_feeds["sources"].get(n, {"count": 0, "updated_at": None})) for n in FEEDS}}


def intel_lookup(host, whitelist):
    """Listes qui contiennent cet hôte (ou ses IP), sauf hébergements partagés populaires."""
    host = (host or "").lower().strip(".")
    if not host or host in SHARED_HOSTS:
        return []
    rd = registered_domain(host)
    if rd in whitelist and host in (rd, "www." + rd):
        return []
    with _feeds_lock:
        return sorted(_feeds["hosts"].get(host, ()))


def intel_hits(dns_now, whitelist):
    if dns_now.empty:
        return []
    hits = {}
    for _, row in dns_now.iterrows():
        domain = row.get("domain")
        ips = row.get("resolved_ips")
        for value in [domain] + (list(ips) if isinstance(ips, list) else []):
            sources = intel_lookup(value, whitelist)
            if sources and domain not in hits:
                hits[domain] = {"domain": domain, "matched": value, "sources": sources, "app": _app(row)}
    return list(hits.values())


# ---------------------------------------------------------------------------
# C2 beaconing et DNS tunneling
# ---------------------------------------------------------------------------

BEACON_WINDOW_MINUTES = 60
BEACON_MIN_QUERIES = 8          # au moins 8 requêtes, soit 7 intervalles
BEACON_MIN_INTERVAL = 10        # s
BEACON_MAX_INTERVAL = 1800      # s
BEACON_TOLERANCE = 0.2          # intervalle à ±20 % de l'intervalle médian...
BEACON_MIN_REGULARITY = 0.8     # ...pour au moins 80 % des intervalles

TUNNEL_WINDOW_MINUTES = 10
TUNNEL_MIN_SUBDOMAINS = 20
TUNNEL_MIN_LENGTH = 20
TUNNEL_MIN_ENTROPY = 3.5


def _app(row):
    app = row.get("app") if hasattr(row, "get") else None
    return app if isinstance(app, str) and app else None


def _main_app(group):
    if "app" not in group:
        return None
    apps = group["app"].dropna()
    return apps.mode().iloc[0] if not apps.empty else None


def beaconing(dns, last, whitelist):
    if dns.empty:
        return []
    recent = dns[dns.index > last - pd.Timedelta(minutes=BEACON_WINDOW_MINUTES)]
    results = []
    for domain, group in recent.groupby("domain"):
        if len(group) < BEACON_MIN_QUERIES or registered_domain(domain) in whitelist:
            continue
        # Requêtes A et AAAA envoyées ensemble : une seule occurrence
        seconds = np.sort(pd.to_numeric(group["timestamp"]).to_numpy() / 1000)
        times = [seconds[0]]
        for t in seconds[1:]:
            if t - times[-1] > 2:
                times.append(t)
        if len(times) < BEACON_MIN_QUERIES:
            continue
        intervals = np.diff(times)
        median = float(np.median(intervals))
        if not BEACON_MIN_INTERVAL <= median <= BEACON_MAX_INTERVAL:
            continue
        regularity = float((np.abs(intervals - median) <= BEACON_TOLERANCE * median).mean())
        if regularity >= BEACON_MIN_REGULARITY:
            results.append({"domain": domain, "app": _main_app(group), "queries": len(times),
                            "interval_s": round(median, 1), "regularity": round(regularity, 2)})
    return sorted(results, key=lambda r: r["regularity"], reverse=True)[:10]


def dns_tunnels(dns, last, whitelist):
    if dns.empty:
        return []
    recent = dns[dns.index > last - pd.Timedelta(minutes=TUNNEL_WINDOW_MINUTES)]
    if recent.empty:
        return []
    base = recent["domain"].str.lower().str.strip(".").map(registered_domain)
    results = []
    for rd, group in recent.groupby(base):
        if rd in whitelist:
            continue
        subs = {d.lower().strip(".")[: -len(rd)].strip(".") for d in group["domain"]}
        subs.discard("")
        if len(subs) < TUNNEL_MIN_SUBDOMAINS:
            continue
        avg_length = float(np.mean([len(s) for s in subs]))
        avg_entropy = float(np.mean([entropy(s.replace(".", "")) for s in subs]))
        if avg_length >= TUNNEL_MIN_LENGTH and avg_entropy >= TUNNEL_MIN_ENTROPY:
            results.append({"domain": rd, "app": _main_app(group), "subdomains": len(subs),
                            "avg_length": round(avg_length, 1), "entropy": round(avg_entropy, 2),
                            "bytes": int(group["domain"].str.len().sum())})
    return sorted(results, key=lambda r: r["subdomains"], reverse=True)[:10]


# ---------------------------------------------------------------------------
# Trafic par application (fenêtres de 15 min envoyées par le téléphone)
# ---------------------------------------------------------------------------

APP_HISTORY_DAYS = 7
APP_MIN_HISTORY = 8               # fenêtres d'historique pour juger un pic
APP_MIN_DEVICE_WINDOWS = 96       # 1 jour de surveillance avant de signaler une nouvelle application
APP_SPIKE_BYTES = 50e6
APP_UPLOAD_BYTES = 20e6
APP_NEW_BYTES = 100e6
NIGHT_UPLOAD_BYTES = 10e6
NIGHT_HOURS = range(1, 6)          # 1 h - 5 h, heure de Paris
MB = 1e6

try:
    from zoneinfo import ZoneInfo
    LOCAL_TZ = ZoneInfo("Europe/Paris")
except Exception:  # base de fuseaux absente : heure d'hiver
    LOCAL_TZ = timezone(timedelta(hours=1))

_app_cache = {}


def _local_hour(ms):
    return datetime.fromtimestamp(ms / 1000, LOCAL_TZ).hour


def app_anomalies(db, device_id, now_ms):
    """Analyse refaite seulement quand une nouvelle fenêtre de trafic arrive (toutes les 15 min)."""
    latest = db.flow_metrics.find_one({"device_id": device_id, "kind": "app_traffic"},
                                      {"timestamp": 1}, sort=[("timestamp", -1)])
    if not latest:
        return []
    cached = _app_cache.get(device_id)
    if cached and cached["timestamp"] == latest["timestamp"]:
        return cached["result"]

    docs = list(db.flow_metrics.find(
        {"device_id": device_id, "kind": "app_traffic", "timestamp": {"$gte": now_ms - APP_HISTORY_DAYS * 86400 * 1000}},
        {"_id": 0, "app": 1, "uid": 1, "window_start": 1, "window_end": 1, "timestamp": 1,
         "wifi_rx_bytes": 1, "wifi_tx_bytes": 1, "mobile_rx_bytes": 1, "mobile_tx_bytes": 1}))
    result = _app_rules(docs, now_ms)
    _app_cache[device_id] = {"timestamp": latest["timestamp"], "result": result}
    return result


def _app_rules(docs, now_ms):
    if not docs:
        return []
    df = pd.DataFrame(docs)
    for col in ("wifi_rx_bytes", "wifi_tx_bytes", "mobile_rx_bytes", "mobile_tx_bytes"):
        df[col] = pd.to_numeric(df.get(col), errors="coerce").fillna(0)
    df["window_end"] = pd.to_numeric(df.get("window_end"), errors="coerce").fillna(df["timestamp"])
    df["window_start"] = pd.to_numeric(df.get("window_start"), errors="coerce").fillna(df["window_end"] - 900_000)
    df["tx"] = df["wifi_tx_bytes"] + df["mobile_tx_bytes"]
    df["total"] = df["tx"] + df["wifi_rx_bytes"] + df["mobile_rx_bytes"]
    df["hours"] = ((df["window_end"] - df["window_start"]) / 3_600_000).clip(lower=0.05)
    df["app"] = df["app"].fillna("uid " + df.get("uid", pd.Series("?", index=df.index)).astype(str))
    df["night"] = df["window_end"].map(lambda ms: _local_hour(ms) in NIGHT_HOURS)

    last_end = df["window_end"].max()
    if now_ms - last_end > 30 * 60 * 1000:   # dernière fenêtre trop ancienne : rien de "en cours"
        return []
    current = df[df["window_end"] == last_end]
    past = df[df["window_end"] < last_end]
    device_windows = past["window_end"].nunique()

    results = []
    for _, row in current.iterrows():
        history = past[past["app"] == row["app"]]
        minutes = round(row["hours"] * 60)
        rate = row["total"] / row["hours"]
        tx_rate = row["tx"] / row["hours"]

        if len(history) >= APP_MIN_HISTORY:
            rates = history["total"] / history["hours"]
            med = float(rates.median())
            mad = float((rates - med).abs().median())
            # 95e centile : une application qui envoie régulièrement beaucoup (sauvegarde) n'est pas signalée
            p95 = float(rates.quantile(0.95))
            if row["total"] > APP_SPIKE_BYTES and rate > max(10 * med, med + 8 * 1.4826 * mad, 3 * p95):
                results.append({"app": row["app"], "type": "Pic de trafic",
                                "detail": f"{row['total'] / MB:.0f} Mo en {minutes} min (habituellement {med * row['hours'] / MB:.1f} Mo)"})
            tx_rates = history["tx"] / history["hours"]
            tx_med = float(tx_rates.median())
            if row["tx"] > APP_UPLOAD_BYTES and tx_rate > max(10 * tx_med, 3 * float(tx_rates.quantile(0.95)), 1):
                results.append({"app": row["app"], "type": "Envoi massif de données",
                                "detail": f"{row['tx'] / MB:.0f} Mo envoyés en {minutes} min (habituellement {tx_med * row['hours'] / MB:.1f} Mo)"})
        elif history.empty and device_windows >= APP_MIN_DEVICE_WINDOWS and row["total"] > APP_NEW_BYTES:
            results.append({"app": row["app"], "type": "Nouvelle application très active",
                            "detail": f"{row['total'] / MB:.0f} Mo en {minutes} min, jamais vue auparavant"})

        if row["night"] and row["tx"] > NIGHT_UPLOAD_BYTES:
            habit = history[history["night"] & (history["tx"] > NIGHT_UPLOAD_BYTES)]
            if len(habit) < 2:
                hour = _local_hour(row["window_end"])
                results.append({"app": row["app"], "type": "Activité nocturne inhabituelle",
                                "detail": f"{row['tx'] / MB:.0f} Mo envoyés vers {hour} h"})
    return results
