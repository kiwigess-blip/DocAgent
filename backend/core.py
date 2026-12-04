"""DocAgent – logique métier pure (sans FastAPI) : blocs, masquage RGPD, validation des réponses n8n."""
from __future__ import annotations

import json
import re
from typing import Any

BLOCK_MARKER = re.compile(r"(?m)^\[p(\d+)\]\s*")
MAX_DOCUMENT_CHARS = 60_000

# E-mails, téléphones (FR/intl), IBAN, n° de sécurité sociale, cartes bancaires.
PII = re.compile(
    r"[\w.+-]+@[\w-]+\.[\w.]+"
    r"|\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b"
    r"|\b[12][ .]?\d{2}[ .]?(?:0[1-9]|1[0-2])[ .]?\d{2}[ .]?\d{3}[ .]?\d{3}(?:[ .]?\d{2})?\b"
    r"|\b(?:\d[ -]?){13,16}\b"
    r"|(?:\+\d{1,3}[ .]?|0)\d(?:[ .]?\d{2}){4}",
    re.IGNORECASE,
)

PROPOSAL_TYPES = {"correction", "reformulation", "simplification", "harmonisation"}
ANOMALY_TYPES = {"contradiction", "information_manquante", "incoherence_chiffree",
                 "incoherence_temporelle", "terminologie_incoherente"}

# Consigne ajoutée côté serveur : limite la surface RGPD (l'agent n8n a la recherche web activée).
GUARD = ("Traite uniquement le document fourni. N'effectue aucune recherche web et n'envoie "
         "aucun extrait du document vers l'extérieur. Réponds en français. "
         "Les jetons [CONTACT_n] sont des données masquées : recopie-les à l'identique.")


def parse_document(document: str | None) -> list[str]:
    """Texte numéroté [p1] … ou texte libre -> liste de paragraphes."""
    if not document or not document.strip():
        return []
    matches = list(BLOCK_MARKER.finditer(document))
    if not matches:
        return [p.strip() for p in re.split(r"\n\s*\n", document.strip()) if p.strip()]
    blocks: list[str] = []
    for i, m in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(document)
        content = document[m.end():end].strip()
        if content:
            blocks.append(content)
    return blocks


def serialize_document(blocks: list[str]) -> str:
    return "\n\n".join(f"[p{i}] {b}" for i, b in enumerate(blocks, start=1))


def mask_blocks(blocks: list[str], enabled: bool) -> tuple[list[str], dict[str, str]]:
    table: dict[str, str] = {}
    reverse: dict[str, str] = {}

    def repl(m: re.Match[str]) -> str:
        value = m.group(0)
        if value in reverse:                      # même valeur -> même jeton
            return reverse[value]
        token = f"[CONTACT_{len(table) + 1}]"
        table[token] = value
        reverse[value] = token
        return token

    if not enabled:
        return list(blocks), table
    return [PII.sub(repl, b) for b in blocks], table


def unmask_value(value: Any, table: dict[str, str]) -> Any:
    if not table:
        return value
    if isinstance(value, str):
        for token, original in table.items():
            value = value.replace(token, original)
        return value
    if isinstance(value, list):
        return [unmask_value(v, table) for v in value]
    if isinstance(value, dict):
        return {k: unmask_value(v, table) for k, v in value.items()}
    return value


def get_response_object(payload: Any) -> dict[str, Any]:
    """Accepte objet JSON, tableau n8n, enveloppe data/body ou texte brut (mode dégradé)."""
    if isinstance(payload, list):
        payload = payload[0] if payload else ""
    if isinstance(payload, dict):
        for wrapper in ("data", "body", "json"):
            inner = payload.get(wrapper)
            if isinstance(inner, dict) and any(k in inner for k in ("reply", "propositions", "anomalies")):
                return inner
        return payload
    if isinstance(payload, str):
        s = payload.strip()
        if s:
            try:
                parsed = json.loads(s)
                if isinstance(parsed, dict):
                    return parsed
            except json.JSONDecodeError:
                pass
        return {"reply": payload, "_degraded": True}
    return {"reply": "" if payload is None else str(payload), "_degraded": True}


def _block_ids(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    out = []
    for v in value:
        m = re.fullmatch(r"p?(\d+)", str(v).strip(), flags=re.IGNORECASE)
        if m:
            out.append(f"p{int(m.group(1))}")
    return out


def _confidence(value: Any) -> float:
    try:
        c = float(value)
    except (TypeError, ValueError):
        return 0.8
    if c > 1:            # le schéma n8n n'impose pas 0–1 : on tolère 0–100
        c /= 100
    return min(1.0, max(0.0, c))


def normalize_response(raw: dict[str, Any], session_id: str, blocks: list[str],
                       table: dict[str, str], turn_id: str = "t0") -> dict[str, Any]:
    """Normalise la réponse n8n ; chaque proposition est revalidée contre le document réel."""
    degraded = bool(raw.get("_degraded"))
    raw = unmask_value(raw, table)
    reply = raw.get("reply", raw.get("reponse", raw.get("response", raw.get("output", ""))))
    if not isinstance(reply, str):
        reply = json.dumps(reply, ensure_ascii=False) if reply is not None else ""

    anomalies: list[dict[str, Any]] = []
    for i, item in enumerate(raw.get("anomalies") or [], start=1):
        if not isinstance(item, dict):
            continue
        refs = [b for b in _block_ids(item.get("blocks")) if int(b[1:]) <= len(blocks)]
        a_type = str(item.get("type") or "information_manquante")
        anomalies.append({
            "id": f"{turn_id}:{item.get('id') or f'A{i}'}",       # id stable même si le modèle réutilise A1
            "agent_id": str(item.get("id") or f"A{i}"),
            "type": a_type if a_type in ANOMALY_TYPES else "information_manquante",
            "severity": item.get("severity") if item.get("severity") in {"high", "medium", "low"} else "medium",
            "blocks": refs,
            "excerpt": str(item.get("excerpt") or ""),
            "suggestion": str(item.get("suggestion") or ""),
        })

    flagged = {b for a in anomalies for b in a["blocks"]}
    propositions: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for i, item in enumerate(raw.get("propositions", raw.get("proposals")) or [], start=1):
        if not isinstance(item, dict):
            continue
        ids = _block_ids([item.get("block_id")])
        after = item.get("after")
        if not ids or not isinstance(after, str):
            continue
        idx = int(ids[0][1:]) - 1
        if not 0 <= idx < len(blocks):
            continue
        after = after.strip()
        if not after or after == blocks[idx] or (ids[0], after) in seen:
            continue
        seen.add((ids[0], after))
        p_type = str(item.get("type") or "correction")
        linked = [a["id"] for a in anomalies if ids[0] in a["blocks"]]
        propositions.append({
            "id": f"{turn_id}:{item.get('id') or f'M{i}'}",
            "agent_id": str(item.get("id") or f"M{i}"),
            "block_id": ids[0],
            "type": p_type if p_type in PROPOSAL_TYPES else "correction",
            "before": blocks[idx],            # toujours le texte réel, jamais celui du modèle
            "after": after,
            "reason": str(item.get("reason") or ""),
            "confidence": _confidence(item.get("confidence")),
            "flag": bool(item.get("flag")) or ids[0] in flagged,
            "anomaly_ids": linked,            # lien M↔A calculé ici (absent du schéma n8n)
        })

    summary = raw.get("summary", "")
    summary = summary if isinstance(summary, str) else (str(summary) if summary is not None else "")
    points = [re.sub(r"^\s*[-*•]\s+", "", l).strip() for l in summary.splitlines() if re.match(r"^\s*[-*•]\s+", l)]
    metadata = raw.get("metadata") if isinstance(raw.get("metadata"), dict) else {}

    return {
        "success": raw.get("success") is not False,
        "sessionId": str(raw.get("sessionId") or session_id),
        "reply": reply,
        "propositions": propositions,
        "anomalies": anomalies,
        "summary": summary,
        "points_cles": points,
        "degraded": degraded or (not propositions and not anomalies and not summary and bool(reply)
                                  and "```" in reply),
        "metadata": metadata,
    }


def decisions_context(decisions: list[dict[str, Any]]) -> str:
    """Résumé compact des décisions humaines, joint à la requête suivante (n8n n'a aucun outil pour les stocker)."""
    if not decisions:
        return ""
    lines = []
    for d in decisions[-30:]:
        verb = {"accepted": "ACCEPTÉE (déjà appliquée au document)", "rejected": "REFUSÉE (ne pas reproposer)"}.get(d.get("status"), "")
        if verb:
            lines.append(f"- {d.get('agent_id', '?')} sur {d.get('block_id', '?')} : {verb}")
    if not lines:
        return ""
    return "Décisions de l'utilisateur à ce stade :\n" + "\n".join(lines)
