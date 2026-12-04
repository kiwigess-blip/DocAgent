import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from core import *  # noqa

DOC = "[p1] Le budjet est de 10 000 €. Contact marie@ex.fr\n\n[p2] Tel 06 12 34 56 78 ou marie@ex.fr"

def test_parse_roundtrip():
    b = parse_document(DOC); assert len(b) == 2 and b[0].startswith("Le budjet")
    assert parse_document(serialize_document(b)) == b

def test_mask_unmask_same_token():
    b = parse_document(DOC); m, t = mask_blocks(b, True)
    assert "marie@ex.fr" not in "".join(m) and "06 12" not in "".join(m)
    assert m[0].count("[CONTACT_1]") == 1 and "[CONTACT_1]" in m[1]      # même valeur -> même jeton
    assert unmask_value(m, t) == b

def test_mask_iban():
    m, t = mask_blocks(["IBAN FR76 3000 6000 0112 3456 7890 189"], True)
    assert "FR76" not in m[0]

def test_normalize_validates_against_real_blocks():
    blocks = parse_document(DOC)
    raw = {"reply": "ok", "propositions": [
        {"id": "M1", "block_id": "p1", "type": "bizarre", "before": "FAUX", "after": "Le budget est de 10 000 €.", "confidence": 92},
        {"id": "M2", "block_id": "p9", "after": "x"},                       # bloc inexistant
        {"id": "M3", "block_id": "p2", "after": blocks[1]},                 # inchangé
    ], "anomalies": [{"id": "A1", "type": "contradiction", "severity": "high", "blocks": ["p1", "p7"], "excerpt": "e", "suggestion": "s"}],
        "summary": "Résumé\n- point un\n- point deux"}
    r = normalize_response(raw, "s", blocks, {}, "t1")
    assert len(r["propositions"]) == 1
    p = r["propositions"][0]
    assert p["before"] == blocks[0] and p["type"] == "correction" and p["confidence"] == 0.92
    assert p["id"] == "t1:M1" and p["flag"] and p["anomaly_ids"] == ["t1:A1"]
    assert r["anomalies"][0]["blocks"] == ["p1"]
    assert r["points_cles"] == ["point un", "point deux"]

def test_degraded_text():
    assert get_response_object("juste du texte")["_degraded"]
    r = normalize_response(get_response_object("juste du texte"), "s", [], {})
    assert r["degraded"] and r["reply"] == "juste du texte" and r["propositions"] == []

def test_wrappers():
    assert get_response_object([{"data": {"reply": "x"}}])["reply"] == "x"

def test_decisions_context():
    assert "REFUSÉE" in decisions_context([{"agent_id": "M2", "block_id": "p3", "status": "rejected"}])
    assert decisions_context([]) == ""
