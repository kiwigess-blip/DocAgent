"""Test navigateur du frontend avec une API simulée : python backend/tests/e2e_frontend.py"""
import json, pathlib, threading, http.server, functools, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2] / "frontend"
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
H.log_message = lambda *a, **k: None
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8765), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()

calls = []
RESULT = {"success": True, "sessionId": "s", "reply": "Voici **le résultat**\n- point A\n- <img src=x onerror=window.__xss=1>", "degraded": False,
  "propositions": [
    {"id": "t1:M1", "agent_id": "M1", "block_id": "p2", "type": "correction", "after": "Marie a présenté les maquettes. <script>window.__xss=1</script>", "reason": "r", "confidence": 0.9, "flag": False},
    {"id": "t1:M2", "agent_id": "M2", "block_id": "p3", "type": "correction", "after": "Concernant le financement, le budget total est confirmé.", "reason": "r", "confidence": 0.8, "flag": True}],
  "anomalies": [{"id": "t1:A1", "type": "contradiction", "severity": "high", "blocks": ["p1", "p3"], "excerpt": "10 000 vs 12 500", "suggestion": "Confirmer"}],
  "summary": "Synthèse courte\n- un\n- deux", "points_cles": ["un", "deux"], "metadata": {}}

def route(r):
    u = r.request.url; m = r.request.method
    if u.endswith("/api/health"): return r.fulfill(json={"ok": True, "mode": "n8n", "configured": True})
    if u.endswith("/api/analyze") or u.endswith("/api/chat"):
        calls.append(json.loads(r.request.post_data)); return r.fulfill(json={"jobId": "j1"})
    if "/api/jobs/" in u: return r.fulfill(json={"status": "done", "result": RESULT})
    if u.endswith("/api/export"): calls.append({"export": json.loads(r.request.post_data)}); return r.fulfill(body=b"x", content_type="text/markdown")
    r.continue_()

errors = []
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page()
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.route("**/api/**", route)
    pg.goto("http://127.0.0.1:8765/index.html")
    pg.wait_for_selector("#thread .msg")
    pg.fill("#msg", "exemple"); pg.press("#msg", "Enter")
    pg.wait_for_selector("text=Tout analyser")
    pg.click("button:has-text('Tout analyser')")
    pg.wait_for_selector("button[data-a=ok]", timeout=15000)
    assert len(calls) == 1 and calls[0]["document"].startswith("[p1] Compte rendu"), calls
    assert calls[0]["sessionId"].startswith("doc_") and calls[0]["decisions"] == []
    assert pg.evaluate("window.__xss") is None, "XSS !"
    n = len(calls)
    pg.click("button[data-a=ok]")                               # accepter M1
    pg.wait_for_selector("button[data-a=undo]")
    assert len(calls) == n, "accepter ne doit plus appeler l'agent"
    assert "Marie a présenté" in pg.inner_text("#docv")
    pg.click("button[data-a=undo]")                             # annuler
    pg.wait_for_selector("button[data-a=ok]")
    assert "Marie à présenté" in pg.inner_text("#docv")
    pg.click("button[data-a=ok]"); pg.wait_for_selector("button[data-a=undo]")
    pg.click("button[data-a=no] >> nth=0")                      # refuser M2 (flag)
    pg.fill("#msg", "Résumé en 5 points"); pg.press("#msg", "Enter")
    pg.wait_for_function("window.__n=(window.__n||0)+1, document.querySelectorAll('.msg').length>0")
    pg.wait_for_timeout(2500)
    last = calls[-1]
    assert last["action"] == "resume" and {"agent_id": "M1", "block_id": "p2", "status": "accepted"} in last["decisions"], last
    assert any(d["status"] == "rejected" for d in last["decisions"])
    assert "Marie a présenté" in last["document"] , "le document courant doit être renvoyé"
    # dédoublonnage des anomalies
    c = pg.locator("#thread p:has-text(\"10 000 vs 12 500\")").count(); print("issue bubbles:", c); assert c == 1
    # reprise après rechargement
    pg.reload(); pg.wait_for_selector("text=Session reprise")
    assert "Marie a présenté" in pg.inner_text("#docv")
    pg.click("button:has-text('Exporter')"); pg.click("button[data-f=md]")
    pg.wait_for_timeout(500)
    assert any("export" in c for c in calls)
    b.close()
assert not errors, errors
print("E2E OK", len(calls), "appels API")
