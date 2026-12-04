#!/usr/bin/env python3
"""Smoke test du webhook n8n (sans FastAPI) : authentification, sortie structurée, mémoire de session, durée.
Usage : python scripts/smoke_n8n.py      (lit .env à la racine ; aucune dépendance externe)"""
import json, os, pathlib, sys, time, urllib.error, urllib.request, uuid

env = {}
p = pathlib.Path(__file__).resolve().parent.parent / ".env"
if p.exists():
    for line in p.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1); env[k.strip()] = v.strip()
URL = os.getenv("DOCAGENT_WEBHOOK_URL", env.get("DOCAGENT_WEBHOOK_URL", ""))
HDR = os.getenv("DOCAGENT_HEADER_NAME", env.get("DOCAGENT_HEADER_NAME", "X-DocAgent-Key"))
KEY = os.getenv("DOCAGENT_API_KEY", env.get("DOCAGENT_API_KEY", ""))
if not URL or not KEY:
    sys.exit("DOCAGENT_WEBHOOK_URL / DOCAGENT_API_KEY manquants.")

def post(body, key=KEY):
    h = {"Content-Type": "application/json"}
    if key: h[HDR] = key
    req = urllib.request.Request(URL, json.dumps(body).encode(), h, method="POST")
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return r.status, json.loads(r.read().decode() or "null"), time.time() - t
    except urllib.error.HTTPError as e:
        return e.code, None, time.time() - t

def check(label, ok, extra=""):
    print(("PASS " if ok else "FAIL ") + label + (f"  {extra}" if extra else "")); return ok

sid = "smoke_" + uuid.uuid4().hex[:8]
good = True
code, _, _ = post({}, key="")
good &= check("auth : sans clé -> 403", code == 403, f"(code {code})")

doc = "[p1] Le projet a démaré en mars 2025.\n\n[p2] Il a commencé en janvier 2025."
code, d, dt = post({"sessionId": sid, "action": "traitement_complet", "instructions": "Analyse et corrige ce document. Aucune recherche web.", "document": doc})
good &= check("analyse : HTTP 200", code == 200, f"({dt:.1f}s)")
if code == 200 and isinstance(d, dict):
    for k in ("success", "sessionId", "reply", "propositions", "anomalies", "summary", "metadata"):
        good &= check(f"schéma : champ « {k} »", k in d)
    good &= check("propositions non vides (sortie structurée)", bool(d.get("propositions")), f"{len(d.get('propositions') or [])} prop., {len(d.get('anomalies') or [])} anom.")
    print("  threadId :", (d.get("metadata") or {}).get("threadId"))
    code, d2, dt2 = post({"sessionId": sid, "action": "chat", "instructions": "De quels paragraphes parlait-on ? Réponds en une phrase."})
    good &= check("mémoire : suivi sans document", code == 200 and any(w in json.dumps(d2).lower() for w in ("p1", "p2", "mars", "janvier", "démar")), f"({dt2:.1f}s)")
    code, d3, _ = post({"sessionId": sid + "_autre", "action": "chat", "instructions": "De quel document parlait-on ?"})
    print("  isolation des sessions (à lire) :", (d3 or {}).get("reply", "")[:160].replace("\n", " "))
sys.exit(0 if good else 1)
