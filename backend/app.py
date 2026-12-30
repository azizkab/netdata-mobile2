"""API REST NetData : authentification JWT, association des téléphones et synchronisation des données."""
import hashlib
import json
import os
import secrets
import time
from datetime import datetime, timedelta, timezone
from functools import wraps

import pandas as pd
import pyotp
from flask import Flask, Response, jsonify, request, send_file
from flask_jwt_extended import (
    JWTManager,
    create_access_token,
    create_refresh_token,
    get_jwt,
    get_jwt_identity,
    jwt_required,
    verify_jwt_in_request,
)
from pymongo.errors import BulkWriteError
from werkzeug.security import check_password_hash, generate_password_hash

import analysis
import feedback
from analysis import request_analysis, run_all, start_worker
from cells import registry_list
from db import SYNC_COLLECTIONS, get_db, init_db

PAIRING_CODE_MINUTES = 10
PAIRING_MAX_FAILURES = 10          # essais ratés autorisés par adresse IP...
PAIRING_FAILURE_WINDOW = 600       # ...sur 10 minutes
LOGIN_MAX_FAILURES = 5             # connexions ratées autorisées par adresse IP sur 10 minutes
MIN_PASSWORD_LENGTH = 12

# Distribution de l'application (APK publié depuis le dashboard)
RELEASES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "releases")
APK_PATH = os.path.join(RELEASES_DIR, "netdata.apk")
RELEASE_META_PATH = os.path.join(RELEASES_DIR, "release.json")

app = Flask(__name__)
app.config["JWT_SECRET_KEY"] = os.environ["JWT_SECRET_KEY"]
app.config["JWT_ACCESS_TOKEN_EXPIRES"] = timedelta(hours=1)
app.config["JWT_REFRESH_TOKEN_EXPIRES"] = timedelta(days=30)
app.config["MAX_CONTENT_LENGTH"] = 200 * 1024 * 1024  # 200 Mo par requête (envoi de l'APK)

jwt = JWTManager(app)
init_db()
start_worker()  # analyse en temps réel, déclenchée à chaque synchronisation


# ---------------------------------------------------------------------------
# Jetons : administrateur (compte utilisateur) ou téléphone (association par code)
# ---------------------------------------------------------------------------

def is_device_token(claims):
    return claims.get("role") == "device"


def device_tokens(device_id):
    """Jetons d'un téléphone : le jeton de rafraîchissement n'expire pas, mais le téléphone peut être révoqué."""
    identity = f"device:{device_id}"
    claims = {"role": "device", "device_id": device_id}
    return {
        "access_token": create_access_token(identity=identity, additional_claims=claims),
        "refresh_token": create_refresh_token(identity=identity, additional_claims=claims, expires_delta=False),
    }


def device_revoked(device_id):
    device = get_db().devices.find_one({"_id": device_id}, {"revoked": 1})
    return device is None or device.get("revoked", False)


def user_claims(user):
    """Revendications d'un compte administrateur ; tv change à chaque changement de mot de passe."""
    return {"role": "user", "tv": user.get("token_version", 0)}


def token_outdated(claims):
    """Jeton émis avant le dernier changement de mot de passe (ou compte supprimé)."""
    user = get_db().users.find_one({"username": get_jwt_identity()}, {"token_version": 1})
    return user is None or claims.get("tv", 0) != user.get("token_version", 0)


def admin_required(fn):
    """Route réservée aux comptes utilisateurs (dashboard, consultation) : refusée aux jetons de téléphone."""
    @wraps(fn)
    def wrapper(*args, **kwargs):
        verify_jwt_in_request()
        claims = get_jwt()
        if is_device_token(claims):
            return {"error": "Accès réservé à l'administrateur"}, 403
        if token_outdated(claims):
            return {"msg": "Session expirée"}, 401
        return fn(*args, **kwargs)
    return wrapper


def audit(action, target=None, details=None, actor=None, ok=True):
    """Journal d'audit : qui a fait quoi, quand et depuis quelle adresse (conservé 180 jours)."""
    if actor is None:
        try:
            actor = get_jwt_identity()
        except Exception:  # noqa: BLE001 - requête sans jeton (connexion, association)
            actor = None
    get_db().audit_log.insert_one({
        "at": datetime.now(timezone.utc), "actor": actor, "ip": client_ip(), "action": action,
        "target": target, "details": details, "ok": ok,
    })


# Limitation des essais de code d'association (protection contre les essais au hasard)
_pairing_failures = {}


def client_ip():
    return request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip()


def too_many_failures(ip, failures=None, limit=PAIRING_MAX_FAILURES):
    failures = _pairing_failures if failures is None else failures
    now = time.time()
    attempts = [t for t in failures.get(ip, []) if now - t < PAIRING_FAILURE_WINDOW]
    failures[ip] = attempts
    return len(attempts) >= limit


_login_failures = {}


# ---------------------------------------------------------------------------
# En-têtes de sécurité HTTP
# ---------------------------------------------------------------------------

def inline_script_hashes():
    """Empreintes des scripts intégrés aux pages HTML (autorisés un par un par la politique CSP)."""
    import base64
    import re
    hashes = []
    for name in ("index.html", "install.html"):
        path = os.path.join(app.static_folder, name)
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8", newline="") as f:
            # le navigateur calcule l'empreinte après conversion des fins de ligne Windows (CRLF) en LF
            for script in re.findall(r"<script>(.*?)</script>", f.read().replace("\r\n", "\n"), re.S):
                digest = hashlib.sha256(script.encode("utf-8")).digest()
                hashes.append(f"'sha256-{base64.b64encode(digest).decode()}'")
    return " ".join(hashes)


CSP = (
    "default-src 'self'; "
    f"script-src 'self' https://cdnjs.cloudflare.com {inline_script_hashes()}; "
    "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; "
    "img-src 'self' data: blob: https://tile.openstreetmap.org https://cdnjs.cloudflare.com; "
    "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; "
    "form-action 'self'; frame-ancestors 'none'"
)


@app.after_request
def security_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if response.mimetype == "text/html":
        response.headers["Content-Security-Policy"] = CSP
    if request.headers.get("X-Forwarded-Proto") == "https":
        response.headers["Strict-Transport-Security"] = "max-age=31536000"
    return response


# ---------------------------------------------------------------------------
# Authentification
# ---------------------------------------------------------------------------

@app.get("/")
def dashboard():
    """Dashboard web de supervision (fichiers du dossier static/)."""
    return app.send_static_file("index.html")


@app.get("/install")
def install_page():
    """Page publique d'installation de l'app (cible du QR code)."""
    return app.send_static_file("install.html")


# ---------------------------------------------------------------------------
# Distribution de l'application
# ---------------------------------------------------------------------------

def release_info():
    if not (os.path.exists(APK_PATH) and os.path.exists(RELEASE_META_PATH)):
        return None
    with open(RELEASE_META_PATH, encoding="utf-8") as f:
        return json.load(f)


@app.get("/api/app/latest")
def app_latest():
    """Version publiée de l'app (publique : affichée sur la page d'installation)."""
    info = release_info()
    if not info:
        return {"error": "Aucune version publiée"}, 404
    return {**info, "download_url": "/install/netdata.apk"}


@app.get("/install/netdata.apk")
def app_download():
    info = release_info()
    if not info:
        return {"error": "Aucune version publiée"}, 404
    return send_file(APK_PATH, mimetype="application/vnd.android.package-archive",
                     as_attachment=True, download_name=f"netdata-{info['version']}.apk")


@app.post("/api/app/upload")
@admin_required
def app_upload():
    """Publie une nouvelle version de l'APK (formulaire : fichier « apk » + champ « version »)."""
    apk = request.files.get("apk")
    version = (request.form.get("version") or "").strip()[:20]
    if not apk or not apk.filename.lower().endswith(".apk"):
        return {"error": "Fichier .apk manquant"}, 400
    if not version:
        return {"error": "Numéro de version manquant"}, 400

    os.makedirs(RELEASES_DIR, exist_ok=True)
    tmp_path = APK_PATH + ".tmp"
    apk.save(tmp_path)

    with open(tmp_path, "rb") as f:
        if f.read(2) != b"PK":  # un APK est une archive ZIP
            os.remove(tmp_path)
            return {"error": "Ce fichier n'est pas un APK valide"}, 400

    sha256 = hashlib.sha256()
    with open(tmp_path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            sha256.update(chunk)

    os.replace(tmp_path, APK_PATH)  # remplacement atomique : jamais d'APK à moitié écrit
    info = {
        "version": version,
        "size": os.path.getsize(APK_PATH),
        "sha256": sha256.hexdigest(),
        "uploaded_at": datetime.now(timezone.utc).isoformat(),
        "uploaded_by": get_jwt_identity(),
    }
    with open(RELEASE_META_PATH, "w", encoding="utf-8") as f:
        json.dump(info, f)
    audit("publication de l'application", details=f"version {version}")
    return info


@app.get("/api/health")
def health():
    get_db().command("ping")
    return {"status": "ok"}


@app.post("/api/auth/login")
def login():
    ip = client_ip()
    if too_many_failures(ip, _login_failures, LOGIN_MAX_FAILURES):
        return {"error": "Trop d'essais, réessaie dans quelques minutes"}, 429

    body = request.get_json(silent=True) or {}
    username = str(body.get("username") or "")[:100]
    user = get_db().users.find_one({"username": username})
    if not user or not check_password_hash(user["password_hash"], str(body.get("password", ""))):
        _login_failures.setdefault(ip, []).append(time.time())
        audit("connexion", details="identifiants invalides", actor=username or None, ok=False)
        return {"error": "Identifiants invalides"}, 401

    # Double authentification : code à 6 chiffres de l'application d'authentification
    if user.get("totp_enabled"):
        code = str(body.get("code") or "").strip()
        if not code:
            return {"error": "Code de vérification requis", "totp_required": True}, 401
        if not pyotp.TOTP(user["totp_secret"]).verify(code, valid_window=1):
            _login_failures.setdefault(ip, []).append(time.time())
            audit("connexion", details="code de vérification invalide", actor=username, ok=False)
            return {"error": "Code de vérification invalide", "totp_required": True}, 401

    audit("connexion", actor=username)
    claims = user_claims(user)
    return {
        "access_token": create_access_token(identity=username, additional_claims=claims),
        "refresh_token": create_refresh_token(identity=username, additional_claims=claims),
    }


@app.post("/api/auth/refresh")
@jwt_required(refresh=True)
def refresh():
    claims = get_jwt()
    if is_device_token(claims):
        if device_revoked(claims["device_id"]):
            return {"error": "Téléphone révoqué"}, 401
        return {"access_token": create_access_token(
            identity=get_jwt_identity(),
            additional_claims={"role": "device", "device_id": claims["device_id"]},
        )}
    if token_outdated(claims):
        return {"msg": "Session expirée"}, 401
    user = get_db().users.find_one({"username": get_jwt_identity()})
    return {"access_token": create_access_token(identity=get_jwt_identity(), additional_claims=user_claims(user))}


# ---------------------------------------------------------------------------
# Compte administrateur : mot de passe, double authentification, journal
# ---------------------------------------------------------------------------

def current_user():
    return get_db().users.find_one({"username": get_jwt_identity()})


@app.get("/api/account")
@admin_required
def account():
    user = current_user()
    return {"username": user["username"], "totp_enabled": bool(user.get("totp_enabled"))}


@app.post("/api/account/password")
@admin_required
def change_password():
    body = request.get_json(silent=True) or {}
    user = current_user()
    new = str(body.get("new_password") or "")
    if not check_password_hash(user["password_hash"], str(body.get("current_password") or "")):
        audit("changement de mot de passe", details="mot de passe actuel incorrect", ok=False)
        return {"error": "Mot de passe actuel incorrect"}, 400
    if len(new) < MIN_PASSWORD_LENGTH:
        return {"error": f"Le nouveau mot de passe doit faire au moins {MIN_PASSWORD_LENGTH} caractères"}, 400
    if check_password_hash(user["password_hash"], new):
        return {"error": "Le nouveau mot de passe doit être différent de l'actuel"}, 400
    # token_version + 1 : toutes les sessions ouvertes avec l'ancien mot de passe sont fermées
    get_db().users.update_one({"_id": user["_id"]}, {
        "$set": {"password_hash": generate_password_hash(new)}, "$inc": {"token_version": 1}})
    audit("changement de mot de passe")
    return {"ok": True}


@app.post("/api/account/2fa/setup")
@admin_required
def totp_setup():
    """Nouveau secret (en attente de confirmation par un premier code valide)."""
    user = current_user()
    secret = pyotp.random_base32()
    get_db().users.update_one({"_id": user["_id"]}, {"$set": {"totp_pending": secret}})
    uri = pyotp.TOTP(secret).provisioning_uri(name=user["username"], issuer_name="NetData Supervision")
    return {"secret": secret, "uri": uri}


@app.post("/api/account/2fa/enable")
@admin_required
def totp_enable():
    user = current_user()
    code = str((request.get_json(silent=True) or {}).get("code") or "").strip()
    secret = user.get("totp_pending")
    if not secret or not pyotp.TOTP(secret).verify(code, valid_window=1):
        return {"error": "Code invalide : vérifie l'heure du téléphone et réessaie"}, 400
    get_db().users.update_one({"_id": user["_id"]}, {
        "$set": {"totp_secret": secret, "totp_enabled": True}, "$unset": {"totp_pending": ""}})
    audit("double authentification activée")
    return {"ok": True}


@app.post("/api/account/2fa/disable")
@admin_required
def totp_disable():
    body = request.get_json(silent=True) or {}
    user = current_user()
    if not user.get("totp_enabled"):
        return {"ok": True}
    if not check_password_hash(user["password_hash"], str(body.get("password") or "")) \
            or not pyotp.TOTP(user["totp_secret"]).verify(str(body.get("code") or "").strip(), valid_window=1):
        audit("double authentification désactivée", details="mot de passe ou code invalide", ok=False)
        return {"error": "Mot de passe ou code invalide"}, 400
    get_db().users.update_one({"_id": user["_id"]}, {
        "$set": {"totp_enabled": False}, "$unset": {"totp_secret": "", "totp_pending": ""}})
    audit("double authentification désactivée")
    return {"ok": True}


@app.get("/api/audit")
@admin_required
def audit_log():
    limit = min(request.args.get("limit", 200, type=int), 1000)
    docs = get_db().audit_log.find({}, {"_id": 0}).sort("at", -1).limit(limit)
    return jsonify([{**d, "at": d["at"].isoformat()} for d in docs])


# ---------------------------------------------------------------------------
# Association des téléphones par code
# ---------------------------------------------------------------------------

@app.post("/api/pairing/code")
@admin_required
def pairing_code():
    """Génère un code à 6 chiffres, valable 10 minutes et utilisable une seule fois."""
    body = request.get_json(silent=True) or {}
    db = get_db()
    now = datetime.now(timezone.utc)

    code = f"{secrets.randbelow(1_000_000):06d}"
    while db.pairing_codes.find_one({"_id": code}):
        code = f"{secrets.randbelow(1_000_000):06d}"

    expires = now + timedelta(minutes=PAIRING_CODE_MINUTES)
    db.pairing_codes.insert_one({
        "_id": code,
        "name": (str(body.get("name") or "").strip()[:60]) or None,
        "created_by": get_jwt_identity(),
        "created_at": now,
        "expires_at": expires,
        "used": False,
    })
    audit("code d'association créé", details=(str(body.get("name") or "").strip()[:60]) or None)
    return {"code": code, "expires_at": expires.isoformat(), "expires_in": PAIRING_CODE_MINUTES * 60}


@app.post("/api/pairing/pair")
def pair():
    """Le téléphone échange un code valide contre ses propres jetons."""
    ip = client_ip()
    if too_many_failures(ip):
        return {"error": "Trop d'essais, réessaie dans quelques minutes"}, 429

    body = request.get_json(silent=True) or {}
    code = str(body.get("code", "")).strip()
    device_id = body.get("device_id")
    if not isinstance(device_id, str) or not 0 < len(device_id) <= 100:
        return {"error": "device_id manquant"}, 400

    db = get_db()
    now = datetime.now(timezone.utc)
    entry = db.pairing_codes.find_one_and_update(
        {"_id": code, "used": False, "expires_at": {"$gt": now}},
        {"$set": {"used": True, "used_by": device_id, "used_at": now}},
    )
    if not entry:
        _pairing_failures.setdefault(ip, []).append(time.time())
        return {"error": "Code invalide ou expiré"}, 400

    info = body.get("device_info") or {}
    name = entry.get("name") or " ".join(filter(None, [info.get("manufacturer"), info.get("model")])) or device_id
    db.devices.update_one(
        {"_id": device_id},
        {
            "$set": {"name": name, "info": info, "revoked": False, "paired_at": now},
            "$setOnInsert": {"first_seen": now},
        },
        upsert=True,
    )
    return {**device_tokens(device_id), "device_name": name}


# ---------------------------------------------------------------------------
# Synchronisation
# ---------------------------------------------------------------------------

@app.post("/api/sync")
@jwt_required()
def sync():
    """
    Reçoit les enregistrements de la base locale du téléphone.
    Format : {"device_id": "...", "device_info": {...},
              "records": {"system_metrics": [{"local_id": 1, "timestamp": 0, "kind": null, "data": {...}}]}}
    Retourne les local_id acceptés par table, pour que le mobile les marque comme synchronisés.
    """
    body = request.get_json(silent=True) or {}
    device_id = body.get("device_id")
    if not isinstance(device_id, str) or not device_id:
        return {"error": "device_id manquant"}, 400

    claims = get_jwt()
    if is_device_token(claims):
        if device_id != claims["device_id"]:
            return {"error": "Ce téléphone ne peut envoyer que ses propres données"}, 403
        if device_revoked(device_id):
            return {"error": "Téléphone révoqué"}, 401

    db = get_db()
    now = datetime.now(timezone.utc)

    update = {"last_sync": now, "user": get_jwt_identity()}
    if body.get("device_info"):  # n'efface pas les infos connues si le téléphone n'en envoie pas
        update["info"] = body["device_info"]
    db.devices.update_one({"_id": device_id}, {"$set": update, "$setOnInsert": {"first_seen": now}}, upsert=True)

    accepted = {}
    for table, records in (body.get("records") or {}).items():
        if table not in SYNC_COLLECTIONS or not isinstance(records, list):
            continue

        docs = []
        for r in records:
            if not isinstance(r, dict) or not isinstance(r.get("data"), dict):
                continue
            data = {k: v for k, v in r["data"].items() if k != "_id"}
            docs.append({
                **data,
                "device_id": device_id,
                "local_id": r.get("local_id"),
                "timestamp": r.get("timestamp"),
                "kind": r.get("kind"),
                "received_at": now,
            })

        if docs:
            try:
                db[table].insert_many(docs, ordered=False)
            except BulkWriteError as e:
                # 11000 = doublon déjà reçu lors d'une synchronisation précédente : ignoré
                if any(err["code"] != 11000 for err in e.details["writeErrors"]):
                    raise
        accepted[table] = [d["local_id"] for d in docs]

    request_analysis(device_id)
    # Dernier état de risque connu, renvoyé au téléphone (affichage + notification)
    risk = db.risk_live.find_one({"_id": device_id}, {"_id": 0})
    return {"accepted": accepted, "risk": risk}


# ---------------------------------------------------------------------------
# Gestion des téléphones et consultation (administrateur)
# ---------------------------------------------------------------------------

@app.get("/api/devices")
@admin_required
def devices():
    db = get_db()
    fields = {"name": 1, "info": 1, "last_sync": 1, "first_seen": 1, "paired_at": 1, "revoked": 1}
    risks = {r["_id"]: r for r in db.risk_live.find({}, {"risk_score": 1, "risk_class": 1, "timestamp": 1, "alerts": 1})}
    result = []
    for device in db.devices.find({}, fields).sort("last_sync", -1):
        risk = risks.get(device["_id"])
        device["risk"] = {k: risk.get(k) for k in ("risk_score", "risk_class", "timestamp", "alerts")} if risk else None
        result.append(device)
    return jsonify(result)


@app.patch("/api/devices/<device_id>")
@admin_required
def rename_device(device_id):
    name = str((request.get_json(silent=True) or {}).get("name") or "").strip()[:60]
    if not name:
        return {"error": "Nom manquant"}, 400
    result = get_db().devices.update_one({"_id": device_id}, {"$set": {"name": name}})
    if result.matched_count == 0:
        return {"error": "Téléphone inconnu"}, 404
    audit("téléphone renommé", target=device_id, details=name)
    return {"device_id": device_id, "name": name}


@app.post("/api/devices/<device_id>/revoke")
@admin_required
def revoke_device(device_id):
    result = get_db().devices.update_one({"_id": device_id}, {"$set": {"revoked": True}})
    if result.matched_count == 0:
        return {"error": "Téléphone inconnu"}, 404
    audit("téléphone révoqué", target=device_id)
    return {"device_id": device_id, "revoked": True}


@app.delete("/api/devices/<device_id>")
@admin_required
def delete_device(device_id):
    """Supprime un téléphone et toutes ses données. Le téléphone ne peut plus synchroniser (nouvelle association nécessaire)."""
    db = get_db()
    if db.devices.delete_one({"_id": device_id}).deleted_count == 0:
        return {"error": "Téléphone inconnu"}, 404
    deleted = {name: db[name].delete_many({"device_id": device_id}).deleted_count for name in SYNC_COLLECTIONS}
    db.risk_live.delete_one({"_id": device_id})
    db.feedback.delete_many({"device_id": device_id})
    audit("téléphone supprimé", target=device_id, details=f"{sum(deleted.values())} enregistrement(s) effacé(s)")
    return {"device_id": device_id, "deleted": deleted}


def data_query():
    """Filtres communs : device_id, kind (une ou plusieurs valeurs séparées par des virgules), since / until (ms)."""
    query = {}
    device_id = request.args.get("device_id")
    if device_id:
        query["device_id"] = device_id
    kind = request.args.get("kind")
    if kind:
        kinds = [k for k in kind.split(",") if k]
        query["kind"] = kinds[0] if len(kinds) == 1 else {"$in": kinds}
    since = request.args.get("since", type=int)
    until = request.args.get("until", type=int)
    if since or until:
        query["timestamp"] = {**({"$gte": since} if since else {}), **({"$lte": until} if until else {})}
    return query


@app.get("/api/data/<collection>")
@admin_required
def data(collection):
    if collection not in SYNC_COLLECTIONS:
        return {"error": "Collection inconnue"}, 404
    limit = min(request.args.get("limit", 100, type=int), 2000)
    # fields : champs à renvoyer (ex. timestamp,risk_class), pour alléger les réponses
    fields = [f for f in request.args.get("fields", "").split(",") if f]
    projection = {"_id": 0, **{f: 1 for f in fields}}
    max_points = request.args.get("max_points", type=int)
    since = request.args.get("since", type=int)
    if max_points and since:
        # Échantillonnage : au plus un document par intervalle de temps (carte sur 24 h / 7 jours)
        until = request.args.get("until", type=int) or int(time.time() * 1000)
        bucket = max(1, -(-(until - since) // max_points))
        pipeline = [
            {"$match": data_query()},
            {"$sort": {"timestamp": 1}},
            {"$group": {"_id": {"$floor": {"$divide": ["$timestamp", bucket]}}, "doc": {"$first": "$$ROOT"}}},
            {"$replaceRoot": {"newRoot": "$doc"}},
            {"$project": projection},
            {"$sort": {"timestamp": -1}},
            {"$limit": min(max_points, limit)},
        ]
        return jsonify(list(get_db()[collection].aggregate(pipeline, allowDiskUse=True)))
    docs = get_db()[collection].find(data_query(), projection).sort("timestamp", -1).limit(limit)
    return jsonify(list(docs))


@app.get("/api/export/<collection>")
@admin_required
def export_csv(collection):
    """Export CSV (séparateur ; et encodage UTF-8 avec BOM pour une ouverture directe dans Excel)."""
    if collection not in SYNC_COLLECTIONS:
        return {"error": "Collection inconnue"}, 404
    docs = list(get_db()[collection].find(data_query(), {"_id": 0}).sort("timestamp", 1).limit(100_000))
    df = pd.json_normalize(docs) if docs else pd.DataFrame()
    if "timestamp" in df:
        dates = pd.to_datetime(pd.to_numeric(df["timestamp"], errors="coerce"), unit="ms", utc=True)
        df.insert(0, "date_utc", dates.dt.strftime("%Y-%m-%d %H:%M:%S"))
    csv = "﻿" + df.to_csv(index=False, sep=";")
    return Response(csv, mimetype="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{collection}.csv"'})


@app.post("/api/analysis/run")
@admin_required
def analysis_run():
    """Lance immédiatement l'analyse de tous les terminaux."""
    return jsonify({"results": run_all()})


@app.get("/api/analysis/latest")
@admin_required
def analysis_latest():
    """État de risque en direct (d'un terminal précis si device_id est fourni)."""
    query = {}
    device_id = request.args.get("device_id")
    if device_id:
        query["_id"] = device_id
    doc = get_db().risk_live.find_one(query, {"_id": 0}, sort=[("timestamp", -1)])
    if not doc:
        return {"error": "Aucune analyse disponible"}, 404
    return jsonify(doc)


@app.get("/api/cells")
@admin_required
def cells_list():
    """Registre des antennes vues par la flotte (suspect=1 : seulement les antennes signalées)."""
    return jsonify(registry_list(get_db(), suspect_only=request.args.get("suspect") == "1"))


# ---------------------------------------------------------------------------
# Retour de l'administrateur sur les alertes et qualité des détections
# ---------------------------------------------------------------------------

@app.post("/api/feedback")
@admin_required
def give_feedback():
    """Avis sur une analyse : vraie menace ou faux positif (+ éléments à ne plus signaler)."""
    body = request.get_json(silent=True) or {}
    device_id, local_id, verdict = body.get("device_id"), body.get("local_id"), body.get("verdict")
    if verdict not in feedback.VERDICTS:
        return {"error": "Avis invalide"}, 400
    db = get_db()
    pred = db.ml_predictions.find_one({"device_id": device_id, "local_id": local_id, "kind": "risk"}, {"_id": 0})
    if not pred:
        return {"error": "Analyse introuvable"}, 404

    # Seuls les éléments réellement mis en cause dans cette analyse peuvent être ajoutés à la liste
    allowed = feedback.entities(pred) if verdict == "false_positive" else {}
    allow = [a for a in body.get("allow") or []
             if isinstance(a, dict) and a.get("value") in allowed.get(a.get("type"), [])]
    actor = get_jwt_identity()
    now = datetime.now(timezone.utc)
    contributions = (pred.get("explanation") or {}).get("contributions") or pred.get("components") or {}
    db.feedback.replace_one({"_id": f"{device_id}:{local_id}"}, {
        "device_id": device_id, "local_id": local_id, "verdict": verdict,
        "comment": str(body.get("comment") or "")[:500],
        "prediction_ts": pred["timestamp"], "window_start": pred.get("window_start", pred["timestamp"] - 60_000),
        "window_end": pred.get("window_end", pred["timestamp"]),
        "risk_score": pred.get("risk_score"), "risk_class": pred.get("risk_class"), "alerts": pred.get("alerts", []),
        "alert_types": sorted({feedback.alert_type(a) for a in pred.get("alerts", [])}),
        "main_component": max(contributions, key=contributions.get) if contributions else None,
        "allow": allow, "by": actor, "at": now.isoformat(),
    }, upsert=True)
    db.ml_predictions.update_many({"device_id": device_id, "local_id": local_id}, {"$set": {"feedback": verdict}})
    for a in allow:
        db.allowlist.update_one({"_id": f"{a['type']}:{a['value']}"}, {"$setOnInsert": {
            "type": a["type"], "value": a["value"], "by": actor, "at": now.isoformat(),
            "reason": f"faux positif du {datetime.fromtimestamp(pred['timestamp'] / 1000, timezone.utc):%d/%m/%Y %H:%M} UTC"}}, upsert=True)
    feedback.invalidate()
    analysis._models.pop(device_id, None)   # réentraînement à la prochaine analyse
    audit("avis sur une alerte", device_id, f"{verdict} ({local_id})" + (f", ne plus signaler : {', '.join(a['value'] for a in allow)}" if allow else ""))
    return {"ok": True, "allowed": allow}


@app.delete("/api/feedback")
@admin_required
def cancel_feedback():
    device_id, local_id = request.args.get("device_id"), request.args.get("local_id")
    db = get_db()
    if not db.feedback.delete_one({"_id": f"{device_id}:{local_id}"}).deleted_count:
        return {"error": "Aucun avis à annuler"}, 404
    db.ml_predictions.update_many({"device_id": device_id, "local_id": local_id}, {"$unset": {"feedback": ""}})
    analysis._models.pop(device_id, None)
    audit("annulation d'un avis", device_id, local_id)
    return {"ok": True}


@app.get("/api/feedback/entities")
@admin_required
def feedback_entities():
    """Éléments d'une analyse qui peuvent être ajoutés à la liste « ne plus signaler »."""
    pred = get_db().ml_predictions.find_one({"device_id": request.args.get("device_id"),
                                             "local_id": request.args.get("local_id"), "kind": "risk"}, {"_id": 0})
    if not pred:
        return {"error": "Analyse introuvable"}, 404
    return feedback.entities(pred)


@app.get("/api/ml/quality")
@admin_required
def ml_quality():
    return jsonify(feedback.quality(get_db(), dict(analysis._models)))


@app.delete("/api/allowlist/<path:entry_id>")
@admin_required
def allowlist_delete(entry_id):
    if not get_db().allowlist.delete_one({"_id": entry_id}).deleted_count:
        return {"error": "Élément introuvable"}, 404
    feedback.invalidate()
    audit("retrait de la liste « ne plus signaler »", entry_id)
    return {"ok": True}

