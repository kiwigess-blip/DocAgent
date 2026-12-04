const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const T = window.DOCAGENT || {};
// API doit être l'origine HTTPS publique de FastAPI lorsque le frontend est
// hébergé séparément. Une valeur vide signifie "même origine", mais seulement
// lorsque le site est servi en HTTP(S), jamais depuis file://.
function resolveApiConfiguration() {
  const configured = String(T.API || "").trim();
  if (!configured) {
    if (window.location.protocol === "https:" || window.location.protocol === "http:") {
      return { base: window.location.origin, error: "" };
    }
    return {
      base: "",
      error: "Le frontend est ouvert depuis file://. Ce mode ne peut pas appeler FastAPI. Publiez le site sur une adresse HTTPS et renseignez son backend dans frontend/config.js : DOCAGENT.API = \"https://votre-api.example.com\"."
    };
  }
  let parsed;
  try {
    parsed = new URL(configured);
  } catch (_) {
    return { base: "", error: "DOCAGENT.API doit contenir une URL absolue, par exemple https://api.votre-domaine.fr, sans chemin /api." };
  }
  const isLocalHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    return { base: "", error: "DOCAGENT.API doit utiliser HTTPS pour un déploiement public." };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== "/")) {
    return { base: "", error: "DOCAGENT.API doit contenir uniquement l'origine publique de FastAPI, sans identifiants, chemin, paramètres ni fragment." };
  }
  return { base: parsed.origin, error: "" };
}
const API_CONFIG = resolveApiConfiguration();
const API = API_CONFIG.base;
const apiUrl = path => {
  if (!API) throw new Error(API_CONFIG.error || "URL publique de FastAPI non configurée.");
  return `${API}${path}`;
};
const apiHealthUrl = () => API ? `${API}/api/health` : "URL publique HTTPS de FastAPI non configurée (frontend/config.js → DOCAGENT.API)";
const FMT = T.formats || ["docx", "pdf", "md", "json"];

const ok = async response => {
  if (!response.ok) {
    let detail = "";
    try { detail = (await response.json()).detail || ""; } catch (_) {}
    throw new Error(detail || `HTTP ${response.status}`);
  }
  return response;
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Le backend répond par une tâche asynchrone (jobId) : on interroge jusqu'à la fin, ce qui évite
// les coupures de connexion longues vers n8n Cloud.
async function pollJob(jobId, onTick) {
  const started = Date.now();
  while (Date.now() - started < 240000) {
    await sleep(1500);
    const job = await (await ok(await fetch(apiUrl("/api/jobs/" + encodeURIComponent(jobId)), { cache: "no-store" }))).json();
    if (onTick) onTick(Math.round((Date.now() - started) / 1000));
    if (job.status === "done") return job.result;
    if (job.status === "error") throw new Error(job.error || "Erreur de l’agent.");
  }
  throw new Error("L’agent met trop de temps à répondre. Réessayez avec un document plus court.");
}
const call = T.call || (async (path, body, onTick) => {
  const data = await (await ok(await fetch(apiUrl(path), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  }))).json();
  return data.jobId ? pollJob(data.jobId, onTick) : data;
});
const readFile = T.readFile || (async file => {
  const form = new FormData();
  form.append("file", file);
  const response = await ok(await fetch(apiUrl("/api/extract"), { method: "POST", body: form }));
  return (await response.json()).text;
});
const exportFile = T.exportFile || (async (format, data) => {
  const response = await ok(await fetch(apiUrl("/api/export"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ format, ...data })
  }));
  const objectUrl = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = "document-final." + format;
  link.click();
  URL.revokeObjectURL(objectUrl);
});
const health = T.health || (async () => {
  if (!API) throw new Error(API_CONFIG.error || "URL publique de FastAPI non configurée.");
  const response = await fetch(apiUrl("/api/health"), { headers: { "Accept": "application/json" }, cache: "no-store" });
  await ok(response);
  const status = await response.json();
  if (!status || status.ok !== true) throw new Error("Réponse de santé invalide");
  return status;
});

const S = {
  blocks: [], props: [], issues: [], synth: null, busy: false, sessionId: null, fileName: ""
};
let pid = 0;
const STORE_KEY = "docagent:v3";
const EMBED = new URLSearchParams(location.search).get("embed") === "1";
if (EMBED) document.documentElement.classList.add("embed");

const DEMO = `Compte rendu de la réunion du 12 novembre

L’équipe projet c’est réunie pour faire le point sur l’avancement du site web. Le budjet alloué est de 10 000 € et la livraison est prévue pour le 15 janvier.

Marie à présenté les maquettes. Tout le monde les trouve très bien mais certains éléments reste à corriger avant la validation final.

Concernant le financement, le budget total de 12 500 € a été confirmé par la direction. Les dépenses déjà engagées s’élèvent à 4 000 €.

La phase de tests aura lieu en décembre, après la livraison du 15 janvier. Contact pour les questions : marie.durand@exemple.fr ou 06 12 34 56 78.

Il a été décidé de recruter un prestataire pour la partie hébergement.`;

/* ---------- persistance locale (reprise après rechargement) ---------- */
function save() {
  try {
    if (!S.blocks.length) return localStorage.removeItem(STORE_KEY);
    localStorage.setItem(STORE_KEY, JSON.stringify({ blocks: S.blocks, props: S.props, issues: S.issues, synth: S.synth, sessionId: S.sessionId, fileName: S.fileName, pid }));
  } catch (_) { /* stockage indisponible : on continue sans */ }
}
function restore() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (!data || !Array.isArray(data.blocks) || !data.blocks.length || !data.sessionId) return false;
    Object.assign(S, { blocks: data.blocks, props: data.props || [], issues: data.issues || [], synth: data.synth || null, sessionId: data.sessionId, fileName: data.fileName || "" });
    pid = data.pid || S.props.length;
    S.props.forEach(p => { p.shown = false; p.editing = false; });
    return true;
  } catch (_) { return false; }
}

/* ---------- affichage sûr ---------- */
const th = $("#thread");
const down = () => { th.scrollTop = th.scrollHeight; };
const busy = on => {
  S.busy = !!on;
  document.body.classList.toggle("think", !!on);
  $("#send").disabled = !!on;
  th.setAttribute("aria-busy", on ? "true" : "false");
};
function bub(cls, html) {
  const element = document.createElement("div");
  element.className = "msg card " + cls;
  element.innerHTML = html;           // html est TOUJOURS construit à partir de esc() ou de md()
  th.append(element);
  down();
  return element;
}
const me = text => bub("me", esc(text));

// Markdown minimal et sûr : tout est échappé d'abord, puis seules quelques balises sont recréées.
function md(text) {
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  const out = []; let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  String(text ?? "").replace(/\r/g, "").split("\n").forEach(line => {
    let m;
    if ((m = line.match(/^\s*[-*•]\s+(.*)/))) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^#{1,4}\s+(.*)/))) { close(); out.push(`<h3>${inline(m[1])}</h3>`); }
    else if (!line.trim()) close();
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  });
  close();
  return out.join("");
}
const chips = choices => `<div class="chips">${choices.map(choice => `<button data-a="chip">${esc(choice)}</button>`).join("")}</div>`;
function say(text, choices) {
  text = String(text ?? "");
  const rich = /[*#`]|^\s*[-\d]/m.test(text) || text.length > 240;
  return new Promise(resolve => {
    if (rich) {
      const element = bub("agent md", md(text) + (choices ? chips(choices) : ""));
      return resolve(element);
    }
    const element = bub("agent", "");
    if (matchMedia("(prefers-reduced-motion:reduce)").matches) {
      element.textContent = text;
      if (choices) element.insertAdjacentHTML("beforeend", chips(choices));
      return resolve(element);
    }
    let index = 0;
    const step = Math.max(1, Math.ceil(text.length / 60));
    const timer = setInterval(() => {
      index += step;
      element.textContent = text.slice(0, index);
      down();
      if (index >= text.length) {
        clearInterval(timer);
        if (choices) element.insertAdjacentHTML("beforeend", chips(choices));
        down(); resolve(element);
      }
    }, 16);
  });
}

function diff(before, after) {
  const x = before.split(/(\s+)/), y = after.split(/(\s+)/);
  if (x.length * y.length > 4e6) return `<del>${esc(before)}</del> <ins>${esc(after)}</ins>`;
  const n = x.length, m = y.length;
  const matrix = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    matrix[i][j] = x[i] === y[j] ? matrix[i + 1][j + 1] + 1 : Math.max(matrix[i + 1][j], matrix[i][j + 1]);
  let i = 0, j = 0, output = "";
  while (i < n && j < m) {
    if (x[i] === y[j]) output += esc(x[i++]), j++;
    else if (matrix[i + 1][j] >= matrix[i][j + 1]) output += "<del>" + esc(x[i++]) + "</del>";
    else output += "<ins>" + esc(y[j++]) + "</ins>";
  }
  while (i < n) output += "<del>" + esc(x[i++]) + "</del>";
  while (j < m) output += "<ins>" + esc(y[j++]) + "</ins>";
  return output;
}

const blockNum = b => Number(String(b).replace(/\D/g, ""));
const sameIssue = (a, b) => a.type === b.type && a.excerpt === b.excerpt && (a.blocks || []).join() === (b.blocks || []).join();

/* ---------- propositions ---------- */
function addProps(items) {
  let count = 0;
  (items || []).forEach(item => {
    const k = blockNum(item.block_id) - 1;
    const after = item.after;
    if (!(k >= 0 && k < S.blocks.length) || typeof after !== "string" || !after.trim() || after.trim() === S.blocks[k]) return;
    if (S.props.some(p => p.k === k && p.after === after.trim() && p.st !== "stale")) return;   // pas de doublon
    S.props.push({
      id: ++pid, agentId: String(item.agent_id || item.id || `M${pid}`), k,
      before: S.blocks[k], after: after.trim(), type: item.type || "correction", reason: item.reason || "",
      flag: !!item.flag, conf: item.confidence, st: "pending"
    });
    count++;
  });
  return count;
}
function propHtml(p) {
  const label = { accepted: "✓ accepté", rejected: "✗ refusé", stale: "obsolète" }[p.st];
  const conf = Number.isFinite(Number(p.conf)) ? ` · confiance ${Math.round(Number(p.conf) * 100)} %` : "";
  const head = `<div class="meta"><span class="pill">${esc(p.type)}</span>${p.flag ? '<span class="pill high">anomalie liée : validation manuelle</span>' : ""}Paragraphe ${p.k + 1}${conf}${label ? " · " + label : ""}</div>`;
  if (p.editing) return `${head}<textarea class="edit" data-e="${p.id}" rows="4" aria-label="Modifier la proposition">${esc(p.after)}</textarea><div class="row"><button class="pri" data-a="saveedit" data-i="${p.id}">Enregistrer</button><button data-a="canceledit" data-i="${p.id}">Annuler</button></div>`;
  const canUndo = p.st === "accepted" && S.blocks[p.k] === p.after;
  const actions = p.st === "pending"
    ? `<div class="row"><button class="pri" data-a="ok" data-i="${p.id}">Accepter</button><button data-a="no" data-i="${p.id}">Refuser</button><button data-a="edit" data-i="${p.id}">Modifier</button></div>`
    : canUndo ? `<div class="row"><button data-a="undo" data-i="${p.id}">Annuler cette modification</button></div>` : "";
  return `${head}<div class="dif">${diff(p.before, p.after)}</div><div class="meta">${esc(p.reason)}</div>${actions}`;
}
function showProp(p) {
  p.shown = true;
  bub("agent wide", propHtml(p)).dataset.p = p.id;
}
const paint = p => {
  const element = th.querySelector(`[data-p="${p.id}"]`);
  if (element) { element.innerHTML = propHtml(p); element.style.opacity = p.st === "pending" ? 1 : 0.65; }
};
const issueHtml = a => `<div class="meta"><span class="pill ${a.severity === "high" ? "high" : ""}">${esc(String(a.type || "").replace(/_/g, " "))}</span>${esc((a.blocks || []).map(b => "§" + blockNum(b)).join(", "))}${a.severity ? ` · ${esc({ high: "gravité haute", medium: "gravité moyenne", low: "gravité faible" }[a.severity] || "")}` : ""}</div><p style="margin:6px 0">« ${esc(a.excerpt)} »</p><div class="meta">${esc(a.suggestion)}</div><div class="row"><button data-a="fix" data-s="${esc("Corrige ce problème : " + a.suggestion + " (extrait : " + a.excerpt + ")")}">Demander une correction</button></div>`;
const synthHtml = s => `<h2 style="font-size:15px;margin:0 0 6px">Synthèse</h2><p>${esc(String(s.resume || "").split("\n- ")[0])}</p>${(s.points_cles || []).length ? `<ul>${s.points_cles.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}`;

function stats() {
  const words = S.blocks.join(" ").split(/\s+/).filter(Boolean).length;
  const accepted = S.props.filter(p => p.st === "accepted").length;
  const pending = S.props.filter(p => p.st === "pending").length;
  $("#stats").innerHTML = S.blocks.length
    ? `<span>${S.blocks.length} §</span><span>${words} mots</span><span>${S.issues.length} anomalie(s)</span><span>${accepted} acceptée(s)</span><span>${pending} en attente</span>` : "";
}
function renderDoc(flash) {
  const warn = new Set(S.issues.flatMap(i => (i.blocks || []).map(b => blockNum(b) - 1)));
  $("#docv").innerHTML = S.blocks.length
    ? S.blocks.map((b, i) => `<p data-k="${i}"${warn.has(i) ? ' class="warn"' : ""}>${esc(b)}</p>`).join("")
    : '<p class="meta">Le document apparaîtra ici et évoluera en direct à chaque modification acceptée.</p>';
  $("#count").textContent = S.blocks.length ? S.blocks.length + " §" : "";
  if (flash != null) {
    const el = $(`#docv [data-k="${flash}"]`);
    if (el) { el.classList.add("flash"); el.scrollIntoView({ block: "nearest" }); setTimeout(() => el.classList.remove("flash"), 1600); }
  }
  stats(); save();
}

/* ---------- échanges avec l'agent ---------- */
function newSessionId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") return "doc_" + window.crypto.randomUUID();
  return "doc_" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 14);
}
// Le document courant (source de vérité) est envoyé à CHAQUE échange ; les décisions humaines aussi.
// Les clics Accepter / Refuser sont purement locaux : aucun appel à l'agent, donc instantanés et gratuits.
const decisions = () => S.props.filter(p => p.st === "accepted" || p.st === "rejected")
  .map(p => ({ agent_id: p.agentId, block_id: "p" + (p.k + 1), status: p.st }));
const sendAction = (endpoint, action, instructions, onTick) => call(endpoint, {
  sessionId: S.sessionId, action, instructions: instructions || "", mask_pii: $("#pii").checked,
  document: S.blocks.map((b, i) => `[p${i + 1}] ${b}`).join("\n\n"), decisions: decisions()
}, onTick);

function decide(id, accepted) {
  const p = S.props.find(x => x.id === id);
  if (!p || p.st !== "pending") return;
  if (accepted) {
    S.blocks[p.k] = p.after;
    p.st = "accepted";
    S.props.forEach(o => { if (o !== p && o.k === p.k && o.st === "pending") { o.st = "stale"; paint(o); } });
  } else p.st = "rejected";
  paint(p);
  renderDoc(accepted ? p.k : null);
}
function undo(id) {
  const p = S.props.find(x => x.id === id);
  if (!p || p.st !== "accepted" || S.blocks[p.k] !== p.after) return;
  S.blocks[p.k] = p.before;
  p.st = "pending";
  S.props.forEach(o => { if (o.k === p.k && o.st === "stale" && o.before === S.blocks[p.k]) { o.st = "pending"; paint(o); } });
  paint(p); renderDoc(p.k);
}
async function acceptAll() {
  const pending = S.props.filter(p => p.st === "pending" && !p.flag);
  const seen = new Set();
  pending.forEach(p => { if (!seen.has(p.k)) { seen.add(p.k); decide(p.id, true); } });   // une seule proposition par paragraphe
  const remaining = S.props.some(p => p.st === "pending");
  await say(seen.size ? `${seen.size} modification(s) appliquée(s).` + (remaining ? " Les propositions liées à une anomalie, ou concurrentes, restent à valider manuellement." : "") : "Rien à appliquer automatiquement.", ["Exporter"]);
}
function exportCard() {
  const embedBtn = EMBED ? '<button class="pri" data-a="embed">Renvoyer à l’application</button>' : "";
  bub("agent wide", `<div>Dans quel format voulez-vous récupérer le document ?</div><div class="chips">${FMT.map(f => `<button data-a="exp" data-f="${esc(f)}">.${esc(f)}</button>`).join("")}${embedBtn}</div>`);
}
function postToParent() {
  let target = T.parentOrigin || "";
  if (!target && document.referrer) { try { target = new URL(document.referrer).origin; } catch (_) {} }
  if (!target || parent === window) return false;
  parent.postMessage({ source: "docagent", type: "document", blocks: S.blocks, summary: S.synth, sessionId: S.sessionId }, target);
  return true;
}
async function doExport(format) {
  try {
    await exportFile(format, {
      blocks: S.blocks, synthese: S.synth, anomalies: S.issues,
      modifications: S.props.map(p => ({ paragraphe: p.k + 1, type: p.type, avant: p.before, apres: p.after, statut: p.st }))
    });
    await say("Export ." + format + " lancé. Le fichier porte la mention « assisté par IA ».");
  } catch (error) { await say("Export impossible : " + error.message); }
}

async function load(text, name) {
  S.blocks = text.split(/\n{2,}/).map(x => x.trim()).filter(Boolean);
  if (!S.blocks.length) return say("Le document est vide.");
  Object.assign(S, { props: [], issues: [], synth: null, sessionId: newSessionId(), fileName: name || "" });
  renderDoc();
  const words = text.split(/\s+/).filter(Boolean).length;
  await say(`Document reçu${name ? " (« " + name + " »)" : ""} : ${S.blocks.length} paragraphe(s), ${words} mots.${words > 6000 ? " Document long : l’analyse peut prendre plusieurs minutes." : ""} Que voulez-vous que j’en fasse ?`,
    ["Tout analyser", "Corriger l’orthographe", "Quelles informations manquent ?", "Résumé en 5 points", "Structurer le document"]);
}
function resetAll() {
  if (S.busy) return;
  Object.assign(S, { blocks: [], props: [], issues: [], synth: null, sessionId: null, fileName: "" });
  th.innerHTML = ""; renderDoc();
  say("Nouveau document : collez un texte ou joignez un fichier.", ["Document d’exemple"]);
}

const actionForInstruction = t => {
  t = t.toLowerCase();
  if (/résum|synth[eè]se|5 points/.test(t)) return "resume";
  if (/structur|plan|organis/.test(t)) return "structuration";
  if (/v[eé]rif|anomal|information.*manqu|coh[eé]rence/.test(t)) return "verification";
  if (/corrig|orthograph|reformul|simplifi/.test(t)) return "traitement_complet";
  return "chat";
};

function showResult(result, { announce = true } = {}) {
  let newIssues = 0;
  (result.anomalies || []).forEach(a => {
    if (!S.issues.some(x => sameIssue(x, a))) { S.issues.push(a); bub("agent wide", issueHtml(a)).dataset.issue = "1"; newIssues++; }
  });
  const count = addProps(result.propositions);
  if (result.summary) {
    S.synth = { resume: result.summary, points_cles: result.points_cles || [], informations_extraites: {} };
  }
  renderDoc();
  return { count, newIssues };
}

async function analyze(action = "traitement_complet", instructions = "Analyse le document dans son intégralité.") {
  if (!S.sessionId || !S.blocks.length) return say("Ajoutez d’abord un document à analyser.");
  busy(true);
  const progress = bub("agent wide", `<div class="meta" id="plbl">Je mobilise l’équipe d’agents… <span id="ptime"></span></div><ul class="pipe">${["Orchestrateur", "Analyseur", "Vérificateur", "Rédacteur", "Structureur"].map(n => `<li>${n}</li>`).join("")}</ul><div class="meta">Étapes indicatives : la durée réelle dépend de l’agent.</div>`);
  const items = [...progress.querySelectorAll("li")];
  const set = (idx, cls) => idx.forEach(i => { items[i].className = cls; });
  set([0], "run");
  const t1 = setTimeout(() => { set([0], "done"); set([1], "run"); }, 1500);
  const t2 = setTimeout(() => { set([1], "done"); set([2, 3, 4], "run"); }, 7000);
  try {
    const result = await sendAction("/api/analyze", action, instructions, s => { const el = progress.querySelector("#ptime"); if (el) el.textContent = s + " s"; });
    clearTimeout(t1); clearTimeout(t2); set([0, 1, 2, 3, 4], "done");
    if (action === "traitement_complet" || action === "verification") {   // ces analyses remplacent les anomalies précédentes
      S.issues = [];
      th.querySelectorAll(".msg[data-issue]").forEach(e => e.remove());
    }
    const before = S.issues.length;
    const { count, newIssues } = showResult(result);
    if (result.degraded) await say("L’agent a répondu sans données structurées (mode dégradé) : voici sa réponse brute, aucune modification n’est proposée automatiquement.");
    await say(count || newIssues
      ? `Analyse terminée : ${S.issues.length - before} nouvelle(s) anomalie(s) et ${count} modification(s) proposée(s).`
      : (result.reply || "Analyse terminée : rien à signaler."));
    if ((count || newIssues) && result.reply) await say(result.reply);
    S.props.filter(p => p.st === "pending" && !p.shown).forEach(showProp);
    if (S.synth) bub("agent wide", synthHtml(S.synth));
    if (count) await say("Validez les modifications une à une, ou laissez-moi appliquer celles qui ne sont pas liées à une anomalie.", ["Tout accepter", "Exporter", "Quelles informations manquent ?"]);
    else await say("Souhaitez-vous récupérer le résultat ?", ["Exporter"]);
  } catch (error) {
    clearTimeout(t1); clearTimeout(t2); set([0, 1, 2, 3, 4], "err");
    await say("Je n’ai pas pu terminer l’analyse : " + error.message, ["Réessayer"]);
    S.lastRetry = () => analyze(action, instructions);
  }
  busy(false);
}

async function chat(instruction, action) {
  busy(true);
  const waiting = bub("agent", "…");
  try {
    const selected = getSelection().toString().trim().slice(0, 600);
    const full = selected ? `${instruction}\n\nTexte sélectionné par l'utilisateur : ${selected}` : instruction;
    const result = await sendAction("/api/chat", action || actionForInstruction(instruction), full);
    waiting.remove();
    if (result.degraded) await say("Réponse de l’agent sans données structurées (mode dégradé).");
    await say(result.reply || "C’est fait.");
    const { count } = showResult(result);
    S.props.filter(p => p.st === "pending" && !p.shown).forEach(showProp);
    if (result.summary) bub("agent wide", synthHtml(S.synth));
    if (count) await say(count + " modification(s) à valider ci-dessus.", ["Tout accepter"]);
  } catch (error) {
    waiting.remove();
    await say("Échec : " + error.message, ["Réessayer"]);
    S.lastRetry = () => chat(instruction, action);
  }
  busy(false);
}

const isDoc = t => t.length > 280 || (t.match(/\n\s*\n/g) || []).length >= 2;
let pendingText = null;
async function onUser(text) {
  text = text.trim();
  if (!text || S.busy) return;
  me(text);
  if (/^réessayer$/i.test(text) && S.lastRetry) return S.lastRetry();
  if (text.length < 30 && /exemple|démo|demo/i.test(text)) return load(DEMO);
  if (/^remplacer le document$/i.test(text) && pendingText) { const t = pendingText; pendingText = null; return load(t); }
  if (/^(nouveau document|recommencer)$/i.test(text)) return resetAll();
  if (isDoc(text)) {
    if (S.blocks.length && S.props.some(p => p.st === "accepted")) {
      pendingText = text;
      return say("Ce texte ressemble à un nouveau document, mais le document actuel contient des modifications acceptées. Voulez-vous le remplacer ? (exportez d’abord si besoin)", ["Remplacer le document", "Exporter"]);
    }
    return load(text);
  }
  if (!S.blocks.length) return say("Je n’ai pas encore de document. Collez un texte, joignez un fichier ou prenez l’exemple.", ["Document d’exemple"]);
  if (/tout accepter/i.test(text)) return acceptAll();
  if (/export|télécharg/i.test(text)) return exportCard();
  if (/tout analyser|analyse|audit|complet|révis/i.test(text)) return analyze("traitement_complet", text);
  if (/corrig.*orthographe/i.test(text)) return analyze("traitement_complet", "Corrige l’orthographe, la grammaire et les accords. Ne propose aucune reformulation de style.");
  if (/information.*manqu/i.test(text)) return analyze("verification", text);
  if (/résum/i.test(text)) return analyze("resume", text);
  if (/structur/i.test(text)) return analyze("structuration", text);
  return chat(text);
}

async function fileIn(file) {
  if (!file || S.busy) return;
  if (file.size > 10 * 1024 * 1024) return say("Fichier trop volumineux (10 Mo maximum).");
  me("📎 " + file.name);
  busy(true);
  try {
    const text = await readFile(file);
    busy(false);
    await load(text, file.name);
  } catch (error) { busy(false); await say("Import impossible : " + error.message); }
}

/* ---------- événements ---------- */
th.addEventListener("click", event => {
  const b = event.target.closest("button");
  if (!b) return;
  const a = b.dataset.a, id = Number(b.dataset.i);
  const prop = S.props.find(p => p.id === id);
  if (a === "chip") onUser(b.textContent);
  else if (a === "ok" || a === "no") decide(id, a === "ok");
  else if (a === "undo") undo(id);
  else if (a === "edit" && prop) { prop.editing = true; paint(prop); }
  else if (a === "canceledit" && prop) { prop.editing = false; paint(prop); }
  else if (a === "saveedit" && prop) {
    const v = (th.querySelector(`[data-e="${id}"]`)?.value || "").trim();
    if (v && v !== prop.before) prop.after = v;
    prop.editing = false; paint(prop); save();
  }
  else if (a === "fix") onUser(b.dataset.s);
  else if (a === "exp") doExport(b.dataset.f);
  else if (a === "embed") say(postToParent() ? "Document renvoyé à l’application hôte." : "Aucune application hôte détectée.");
});
const msg = $("#msg");
$("#composer").onsubmit = e => { e.preventDefault(); const t = msg.value; msg.value = ""; msg.style.height = ""; onUser(t); };
msg.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#composer").requestSubmit(); } });
msg.addEventListener("input", () => { msg.style.height = "auto"; msg.style.height = msg.scrollHeight + "px"; });
$("#file").onchange = e => { fileIn(e.target.files[0]); e.target.value = ""; };
$("#tdoc").onclick = () => { const open = $("#docp").classList.toggle("open"); $("#tdoc").setAttribute("aria-expanded", open); };
$("#newdoc").onclick = resetAll;
$("#theme").onclick = () => {
  const root = document.documentElement;
  const dark = (root.dataset.theme || (matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light")) === "dark";
  root.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("docagent:theme", root.dataset.theme); } catch (_) {}
};
try { const t = localStorage.getItem("docagent:theme"); if (t) document.documentElement.dataset.theme = t; } catch (_) {}
addEventListener("keydown", e => {
  if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); msg.focus(); }
  if (e.key === "Escape") $("#docp").classList.remove("open");
});
addEventListener("dragover", e => { e.preventDefault(); $("#drop").classList.add("on"); });
addEventListener("dragleave", e => { if (!e.relatedTarget) $("#drop").classList.remove("on"); });
addEventListener("drop", e => { e.preventDefault(); $("#drop").classList.remove("on"); fileIn(e.dataTransfer.files[0]); });
addEventListener("paste", e => { const f = e.clipboardData && e.clipboardData.files && e.clipboardData.files[0]; if (f) { e.preventDefault(); fileIn(f); } });
addEventListener("pointermove", e => {
  const r = $("#orb").getBoundingClientRect();
  $("#orb").style.setProperty("--ox", 50 + ((e.clientX - r.left - 22) / innerWidth) * 40 + "%");
  $("#orb").style.setProperty("--oy", 50 + ((e.clientY - r.top - 22) / innerHeight) * 40 + "%");
}, { passive: true });

if (T.noMask) $("#pii-wrap").hidden = true;
health().then(s => {
  $("#mode").textContent = (s.mode === "demo" ? "mode démonstration" : s.configured === false ? "backend à configurer" : "agents connectés via n8n Cloud");
}).catch(error => {
  $("#mode").textContent = "connexion à configurer";
  say(`Connexion au backend DocAgent impossible. ${API_CONFIG.error || error.message || ""} Adresse de contrôle : ${apiHealthUrl()}. Vérifiez que FastAPI est déployé en HTTPS ; si le frontend est hébergé séparément, renseignez DOCAGENT.API dans frontend/config.js et autorisez l’origine du site dans CORS_ORIGINS. Ne placez jamais la clé n8n dans le frontend.`);
});

if (restore()) {
  renderDoc();
  say(`Session reprise : « ${S.fileName || "document"} » (${S.blocks.length} §). Les données restent uniquement dans votre navigateur.`, ["Nouveau document", "Exporter"]);
  S.issues.forEach(a => bub("agent wide", issueHtml(a)));
  S.props.filter(p => p.st === "pending").forEach(showProp);
} else {
  renderDoc();
  say("Bonjour, je suis DocAgent. Collez un texte, joignez un fichier (ou déposez-le n’importe où) : mon équipe d’agents l’analyse, le vérifie, le corrige et le structure. Rien n’est modifié sans votre accord.", ["Document d’exemple"]);
}
