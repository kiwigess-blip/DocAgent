"""DocAgent – API FastAPI : extraction, masquage RGPD, relais webhook n8n Cloud, validation, export."""
from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import time
import uuid
from collections import OrderedDict, defaultdict, deque
from pathlib import Path
from typing import Any, Literal
from xml.sax.saxutils import escape

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

try:
    from . import core
except ImportError:  # exécution directe : python backend/main.py
    import core  # type: ignore

PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env", override=False)

WEBHOOK_URL = os.getenv("DOCAGENT_WEBHOOK_URL", "").strip()
HEADER_NAME = os.getenv("DOCAGENT_HEADER_NAME", "X-DocAgent-Key").strip() or "X-DocAgent-Key"
API_KEY = os.getenv("DOCAGENT_API_KEY", "")
DEMO = os.getenv("DEMO_MODE", "false").strip().lower() == "true"
CORS_ORIGINS = [o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",") if o.strip()]
N8N_TIMEOUT = float(os.getenv("N8N_TIMEOUT", "180"))
RATE_PER_MIN = int(os.getenv("RATE_LIMIT_PER_MIN", "30"))
MAX_UPLOAD = 10 * 1024 * 1024

FOOT = "Document édité avec l’assistance d’une IA (DocAgent) ; modifications validées par un humain."
log = logging.getLogger("docagent")
logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))

app = FastAPI(title="DocAgent API", version="3.0.0")
app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS or ["*"], allow_methods=["GET", "POST"], allow_headers=["*"])


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Cache-Control", "no-store") if request.url.path.startswith("/api/") else None
    return response


# ---------- modèles ----------
class Decision(BaseModel):
    agent_id: str = ""
    block_id: str = ""
    status: Literal["accepted", "rejected"]


class AgentRequest(BaseModel):
    sessionId: str = Field(min_length=1, max_length=200)
    action: str = Field(default="chat", max_length=40)
    instructions: str = Field(default="", max_length=8000)
    document: str | None = None
    mask_pii: bool = True
    decisions: list[Decision] = Field(default_factory=list, max_length=200)


class ExportIn(BaseModel):
    format: Literal["docx", "pdf", "md", "json"]
    blocks: list[str] = Field(max_length=2000)
    synthese: dict | None = None
    anomalies: list[dict[str, Any]] = Field(default_factory=list)
    modifications: list[dict[str, Any]] = Field(default_factory=list)


# ---------- état en mémoire (le navigateur renvoie le document : le backend reste reconstructible) ----------
SESSION_CACHE: OrderedDict[str, dict[str, Any]] = OrderedDict()
SESSION_LOCKS: OrderedDict[str, asyncio.Lock] = OrderedDict()
JOBS: OrderedDict[str, dict[str, Any]] = OrderedDict()
HITS: dict[str, deque] = defaultdict(deque)
MAX_SESSIONS, MAX_JOBS = 300, 200


def _lock_for(session_id: str) -> asyncio.Lock:
    lock = SESSION_LOCKS.get(session_id)
    if lock is None:
        lock = SESSION_LOCKS[session_id] = asyncio.Lock()
        while len(SESSION_LOCKS) > MAX_SESSIONS:
            SESSION_LOCKS.popitem(last=False)
    SESSION_LOCKS.move_to_end(session_id)
    return lock


def _rate_limit(request: Request) -> None:
    ip = request.headers.get("x-forwarded-for", request.client.host if request.client else "?").split(",")[0].strip()
    now = time.monotonic()
    q = HITS[ip]
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= RATE_PER_MIN:
        raise HTTPException(429, "Trop de requêtes. Patientez une minute avant de réessayer.")
    q.append(now)
    if len(HITS) > 5000:
        HITS.clear()


# ---------- appel n8n ----------
async def call_n8n(payload: dict[str, Any]) -> dict[str, Any]:
    if DEMO:
        return demo_response(payload)
    if not WEBHOOK_URL:
        raise HTTPException(502, "Webhook n8n non configuré (DOCAGENT_WEBHOOK_URL).")
    if not API_KEY:
        raise HTTPException(502, "Clé du webhook n8n non configurée (DOCAGENT_API_KEY).")
    headers = {"Content-Type": "application/json", HEADER_NAME: API_KEY}
    last_error = "Erreur inconnue."
    for attempt in range(3):
        try:
            async with httpx.AsyncClient(timeout=N8N_TIMEOUT) as client:
                response = await client.post(WEBHOOK_URL, json=payload, headers=headers)
        except httpx.TimeoutException:
            raise HTTPException(502, f"L’agent n’a pas répondu dans le délai de {int(N8N_TIMEOUT)} s. Essayez avec un document plus court.") from None
        except httpx.HTTPError:
            last_error = "Impossible de joindre le webhook n8n."
            if attempt == 0:
                await asyncio.sleep(1.5); continue
            raise HTTPException(502, last_error + " Vérifiez la connexion et l’URL de production.") from None
        code = response.status_code
        if code == 200:
            try:
                return core.get_response_object(response.json())
            except ValueError:
                return core.get_response_object(response.text)
        if code == 403:
            raise HTTPException(502, "Accès au webhook n8n refusé (403). Vérifiez la clé et le nom de l’en-tête.")
        if code == 404:
            raise HTTPException(502, "Webhook n8n introuvable (404). Le workflow doit être publié et l’URL être celle de production.")
        if code in (429, 502, 503, 504) and attempt < 2:
            await asyncio.sleep(2 * (attempt + 1)); continue
        if code >= 500 and attempt == 0:
            await asyncio.sleep(1.5); continue
        last_error = f"Le webhook n8n a répondu avec le code {code}."
        break
    raise HTTPException(502, last_error)


def demo_response(payload: dict[str, Any]) -> dict[str, Any]:
    blocks = core.parse_document(payload.get("document"))
    action = payload.get("action", "chat")
    base = {"success": True, "sessionId": payload.get("sessionId"), "metadata": {"finishReason": "stop"}}
    if action in {"chat", "accepter", "refuser"} or not blocks:
        return {**base, "reply": "Mode démonstration : connectez le webhook n8n Cloud pour obtenir les réponses de l’agent.",
                "propositions": [], "anomalies": [], "summary": ""}
    fixes = [("budjet", "budget"), ("c’est réunie", "s’est réunie"), ("à présenté", "a présenté"),
             ("reste à corriger", "restent à corriger"), ("validation final", "validation finale")]
    props = []
    for i, block in enumerate(blocks, start=1):
        after = block
        for old, new in fixes:
            after = after.replace(old, new)
        if after != block:
            props.append({"id": f"M{len(props) + 1}", "block_id": f"p{i}", "type": "correction", "before": block,
                          "after": after, "reason": "Orthographe et accords", "confidence": 0.96})
    text = " ".join(blocks)
    anomalies = []
    if "10 000 €" in text and "12 500 €" in text:
        anomalies.append({"id": "A1", "type": "contradiction", "severity": "high", "blocks": ["p2", "p3"],
                          "excerpt": "10 000 € vs 12 500 €", "suggestion": "Confirmer le montant du budget"})
    return {**base, "reply": "Analyse de démonstration terminée. Les propositions restent soumises à votre validation.",
            "propositions": props, "anomalies": anomalies,
            "summary": "Contradiction budgétaire à confirmer et chronologie des tests à vérifier.\n- Budget : 10 000 € vs 12 500 €\n- Tests prévus avant la livraison"}


# ---------- traitement d'une requête ----------
async def handle_agent_request(req: AgentRequest, default_action: str) -> dict[str, Any]:
    action = (req.action or default_action).strip() or default_action
    session_id = req.sessionId.strip()
    if not session_id:
        raise HTTPException(422, "sessionId est obligatoire.")
    if req.document is not None and len(req.document) > core.MAX_DOCUMENT_CHARS:
        raise HTTPException(413, f"Document trop volumineux (maximum {core.MAX_DOCUMENT_CHARS:,} caractères).".replace(",", " "))

    async with _lock_for(session_id):                       # une seule requête à la fois par document
        cached = SESSION_CACHE.get(session_id, {})
        if req.document is not None:
            blocks = core.parse_document(req.document)
        else:
            blocks = list(cached.get("blocks", []))
        if not blocks and action not in {"chat"}:
            raise HTTPException(422, "Aucun document dans cette session : envoyez d’abord le texte.")
        masked, table = core.mask_blocks(blocks, req.mask_pii)
        SESSION_CACHE[session_id] = {"blocks": blocks}
        SESSION_CACHE.move_to_end(session_id)
        while len(SESSION_CACHE) > MAX_SESSIONS:
            SESSION_CACHE.popitem(last=False)

        # Le document courant est renvoyé à chaque tour : la mémoire n8n peut résumer les anciens échanges,
        # le texte exact (source de vérité = ici) ne doit jamais dépendre d'elle.
        parts = [core.GUARD]
        if req.instructions:
            parts.append(req.instructions)
        ctx = core.decisions_context([d.model_dump() for d in req.decisions])
        if ctx:
            parts.append(ctx)
        payload: dict[str, Any] = {"sessionId": session_id, "action": action, "instructions": "\n\n".join(parts)}
        if blocks:
            payload["document"] = core.serialize_document(masked)

        t0 = time.monotonic()
        raw = await call_n8n(payload)
        log.info("n8n ok session=%s action=%s %.1fs", session_id[:8], action, time.monotonic() - t0)
        return core.normalize_response(raw, session_id, blocks, table, uuid.uuid4().hex[:6])


async def _run_job(job_id: str, req: AgentRequest, default_action: str) -> None:
    job = JOBS[job_id]
    try:
        job["result"] = await handle_agent_request(req, default_action)
        job["status"] = "done"
    except HTTPException as exc:
        job["status"], job["error"] = "error", str(exc.detail)
    except Exception:  # noqa: BLE001
        log.exception("job %s", job_id)
        job["status"], job["error"] = "error", "Erreur interne du serveur."


def _start_job(req: AgentRequest, default_action: str) -> dict[str, str]:
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {"status": "running", "created": time.time()}
    while len(JOBS) > MAX_JOBS:
        JOBS.popitem(last=False)
    asyncio.create_task(_run_job(job_id, req, default_action))
    return {"jobId": job_id}


# ---------- routes ----------
@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"ok": True, "mode": "demo" if DEMO else "n8n", "version": app.version,
            "configured": DEMO or bool(WEBHOOK_URL and API_KEY)}


@app.post("/api/analyze")
async def analyze(req: AgentRequest, request: Request, wait: bool = False):
    _rate_limit(request)
    return await handle_agent_request(req, "traitement_complet") if wait else _start_job(req, "traitement_complet")


@app.post("/api/chat")
async def chat(req: AgentRequest, request: Request, wait: bool = False):
    _rate_limit(request)
    return await handle_agent_request(req, "chat") if wait else _start_job(req, "chat")


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Tâche introuvable ou expirée.")
    return {k: v for k, v in job.items() if k != "created"}


@app.post("/api/extract")
async def extract(request: Request, file: UploadFile = File(...)) -> dict[str, str]:
    _rate_limit(request)
    raw = await file.read(MAX_UPLOAD + 1)
    if len(raw) > MAX_UPLOAD:
        raise HTTPException(413, "Fichier trop volumineux (maximum 10 Mo).")
    name = (file.filename or "").lower()
    try:
        if name.endswith(".pdf"):
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(raw))
            if len(reader.pages) > 200:
                raise HTTPException(413, "PDF limité à 200 pages.")
            text = "\n\n".join((p.extract_text() or "").strip() for p in reader.pages)
        elif name.endswith(".docx"):
            from docx import Document
            text = "\n\n".join(p.text for p in Document(io.BytesIO(raw)).paragraphs if p.text.strip())
        elif name.endswith((".txt", ".md", "")):
            text = raw.decode("utf-8-sig", "ignore")
        else:
            raise HTTPException(415, "Format non pris en charge (PDF, DOCX, TXT, MD).")
    except HTTPException:
        raise
    except Exception:  # noqa: BLE001
        raise HTTPException(422, "Le fichier n’a pas pu être extrait. Vérifiez son format et son intégrité.") from None
    text = text.strip()
    if not text:
        raise HTTPException(422, "Aucun texte extractible (PDF scanné ? l’OCR n’est pas pris en charge).")
    return {"text": text}


def _journal(mods: list[dict[str, Any]]) -> list[str]:
    done = [m for m in mods if m.get("statut") == "accepted"]
    return [f"§{m.get('paragraphe')} · {m.get('type')} : « {m.get('avant')} » → « {m.get('apres')} »" for m in done]


@app.post("/api/export")
def export(req: ExportIn) -> Response:
    summary = req.synthese or {}
    points = [str(p) for p in summary.get("points_cles", [])]
    journal = _journal(req.modifications)
    if req.format == "json":
        data = json.dumps({"genere_avec_ia": True, "mention": FOOT, "document": req.blocks, "synthese": req.synthese,
                           "anomalies": req.anomalies, "modifications": req.modifications},
                          ensure_ascii=False, indent=2).encode()
        media = "application/json"
    elif req.format == "md":
        md = "# Document final\n\n" + "\n\n".join(req.blocks)
        if summary.get("resume"):
            md += "\n\n---\n\n## Synthèse\n\n" + summary["resume"].split("\n- ")[0] + "\n\n" + "\n".join("- " + p for p in points)
        if journal:
            md += "\n\n## Journal des modifications validées\n\n" + "\n".join("- " + j for j in journal)
        data, media = (md + f"\n\n*{FOOT}*\n").encode(), "text/markdown; charset=utf-8"
    elif req.format == "docx":
        from docx import Document
        d = Document()
        d.add_heading("Document final", 0)
        for b in req.blocks:
            d.add_paragraph(b)
        if summary.get("resume"):
            d.add_heading("Synthèse", 1)
            d.add_paragraph(summary["resume"].split("\n- ")[0])
            for p in points:
                d.add_paragraph(p, style="List Bullet")
        if journal:
            d.add_heading("Journal des modifications validées", 1)
            for j in journal:
                d.add_paragraph(j, style="List Bullet")
        d.add_paragraph().add_run(FOOT).italic = True
        buf = io.BytesIO(); d.save(buf)
        data, media = buf.getvalue(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    else:
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer
        st = getSampleStyleSheet(); buf = io.BytesIO()
        flow = [Paragraph("Document final", st["Title"])]
        for b in req.blocks:
            flow += [Paragraph(escape(b).replace("\n", "<br/>"), st["BodyText"]), Spacer(1, 6)]
        if summary.get("resume"):
            flow += [Paragraph("Synthèse", st["Heading2"]), Paragraph(escape(summary["resume"].split("\n- ")[0]), st["BodyText"])]
            flow += [Paragraph("• " + escape(p), st["BodyText"]) for p in points]
        if journal:
            flow.append(Paragraph("Journal des modifications validées", st["Heading2"]))
            flow += [Paragraph("• " + escape(j), st["BodyText"]) for j in journal]
        flow.append(Paragraph(f"<i>{escape(FOOT)}</i>", st["BodyText"]))
        SimpleDocTemplate(buf, title="Document final").build(flow)
        data, media = buf.getvalue(), "application/pdf"
    return Response(data, media_type=media)


FRONTEND_DIR = PROJECT_ROOT / "frontend"
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
