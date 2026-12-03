const state = {
  apiUrl: localStorage.getItem("docagent_api_url") || (window.DOCAGENT_API_URL ?? ""),
  backendEnabled: Boolean(window.DOCAGENT_API_ENABLED) || Boolean(localStorage.getItem("docagent_api_url")),
  documentText: "",
  documentName: "",
  analysis: null,
  history: [],
  activeTab: "suggestions",
  busy: false
};

const $ = (id) => document.getElementById(id);
const agents = [
  ["Orchestrateur","network","Planifie les traitements, distribue les tâches et contrôle les sorties des agents.","Coordination"],
  ["Analyseur","scan-text","Cartographie le document : sections, type, ton, public cible et éléments clés.","Compréhension"],
  ["Rédacteur","pencil","Propose des corrections orthographiques, grammaticales et stylistiques sans changer le sens.","Rédaction"],
  ["Vérificateur","shield-check","Repère les contradictions, informations manquantes et incohérences numériques ou temporelles.","Contrôle"],
  ["Agrégateur","git-merge","Fusionne les résultats, supprime les doublons et signale les conflits entre propositions.","Consolidation"],
  ["Structureur","list-tree","Propose une organisation plus lisible : titres, sections, listes et tableaux.","Organisation"],
  ["Synthétiseur","file-text","Produit un résumé court, exécutif ou en points clés à partir du document.","Synthèse"]
];

function toast(message) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  $("toastRegion").appendChild(el);
  setTimeout(() => el.remove(), 3300);
}
function escapeHtml(value="") {
  return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function setConnection() {
  const connected = state.backendEnabled || Boolean(state.apiUrl);
  $("connectionText").textContent = connected ? "Backend configuré" : "Mode démonstration";
  $("connectionPill").querySelector(".status-dot").classList.toggle("online", connected);
}
function switchView(view) {
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  $(view+"View").classList.add("active");
  document.querySelectorAll(".nav-item").forEach(b => b.classList.toggle("active", b.dataset.view === view));
  $("topTitle").textContent = ({workspace:"Espace de travail",agents:"Équipe d'agents",history:"Historique"})[view];
}
document.querySelectorAll(".nav-item").forEach(b => b.addEventListener("click",()=>switchView(b.dataset.view)));

function resetWorkspace() {
  state.documentText = ""; state.documentName = ""; state.analysis = null;
  $("workspaceGrid").classList.add("hidden"); $("welcomeFooter").classList.remove("hidden");
  $("uploadPanel").classList.remove("hidden"); $("pasteInput").value = "";
  $("exportTopBtn").disabled = true;
  $("chatMessages").innerHTML = `<div class="chat-welcome"><div class="assistant-avatar large">✳</div><strong>Que souhaitez-vous faire ?</strong><p>Je peux expliquer une anomalie, résumer le document ou proposer une amélioration ciblée.</p></div>`;
}
$("newAnalysisBtn").addEventListener("click",()=>{resetWorkspace();switchView("workspace")});
$("browseBtn").addEventListener("click",()=>$("fileInput").click());
$("replaceDocBtn").addEventListener("click",()=>$("fileInput").click());
$("fileInput").addEventListener("change", async e => {
  const file=e.target.files[0]; if(!file)return;
  if(file.size>10*1024*1024){toast("Fichier trop volumineux (limite 10 Mo).");return;}
  const ext=file.name.split(".").pop().toLowerCase();
  if(["txt","md","json"].includes(ext)){
    state.documentText=await file.text(); state.documentName=file.name;
    await runAnalysis();
  } else if(state.apiUrl && ["pdf","docx"].includes(ext)){
    state.documentName=file.name;
    await runAnalysis(file);
  } else {
    toast("Pour analyser un PDF ou DOCX, configurez le backend FastAPI. En démo, utilisez TXT ou Markdown.");
  }
  e.target.value="";
});
["dragover","dragenter"].forEach(evt=>$("uploadPanel").addEventListener(evt,e=>{e.preventDefault();$("uploadPanel").classList.add("dragover")}));
["dragleave","drop"].forEach(evt=>$("uploadPanel").addEventListener(evt,e=>{e.preventDefault();$("uploadPanel").classList.remove("dragover")}));
$("uploadPanel").addEventListener("drop",async e=>{const f=e.dataTransfer.files[0];if(!f)return;$("fileInput").files=e.dataTransfer.files;$("fileInput").dispatchEvent(new Event("change"))});
$("analyzePasteBtn").addEventListener("click",async()=>{
  const text=$("pasteInput").value.trim();
  if(!text){toast("Collez d'abord un texte à analyser.");return;}
  state.documentText=text;state.documentName="Texte collé";await runAnalysis();
});
$("reanalyzeBtn").addEventListener("click",()=>runAnalysis());

function localAnalyze(text) {
  const lines=text.split(/\n+/).map(s=>s.trim()).filter(Boolean);
  const suggestions=[];
  const patterns=[
    [/\b(il a été fait|elle a été fait)\b/gi,"a été réalisé","Amélioration de la formulation"],
    [/\bmalgré que\b/gi,"bien que","Correction de la construction grammaticale"],
    [/\bsa va\b/gi,"ça va","Correction orthographique"],
    [/\bau jour d'aujourd'hui\b/gi,"aujourd'hui","Allègement stylistique"],
    [/\bpar contre\b/gi,"en revanche","Harmonisation du registre (selon le contexte)"]
  ];
  lines.forEach((line,i)=>{
    for(const [regex,replacement,reason] of patterns){
      if(regex.test(line)){
        regex.lastIndex=0;
        suggestions.push({proposal_id:"prop_"+(suggestions.length+1),block_id:"p"+(i+1),before:line,after:line.replace(regex,replacement),reason,confidence:.88,status:"pending"});
        break;
      }
    }
  });
  const anomalies=[];
  const amounts=[...text.matchAll(/(?:budget|coût|montant|total)[^\n€]{0,35}?(\d[\d\s]*(?:[,.]\d{1,2})?\s?€)/gi)];
  const unique=[...new Set(amounts.map(m=>m[1].replace(/\s+/g," ").trim()))];
  if(unique.length>1) anomalies.push({anomaly_id:"anom_1",type:"contradiction",severity:"high",excerpt:unique.join(" / "),explanation:"Plusieurs montants associés au budget ou au coût apparaissent dans le document.",suggestion:"Vérifier le montant de référence et préciser s'il s'agit de montants différents (prévisionnel, réalisé, par poste…).",confidence:.72});
  if(/date|échéance|livraison|réalisation/i.test(text) && !/\b\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}\b|\b\d{1,2}\s+(janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)\b/i.test(text)){
    anomalies.push({anomaly_id:"anom_2",type:"information_manquante",severity:"medium",excerpt:"Aucune date explicite repérée malgré des références à une échéance ou une réalisation.",explanation:"Le document évoque un repère temporel sans date identifiable par l'analyse locale.",suggestion:"Préciser la date ou l'échéance concernée.",confidence:.65});
  }
  const wordCount=(text.match(/\b[\p{L}\p{N}'’-]+\b/gu)||[]).length;
  const summary=lines.slice(0,3).join(" ").slice(0,500) || "Aucun contenu détecté.";
  const bullets=lines.slice(0,5).map(s=>s.length>150?s.slice(0,147)+"…":s);
  return {
    status:"success",mode:"demo",document_type:guessType(text),word_count:wordCount,
    analysis:{summary:`Le document contient environ ${wordCount} mots et ${lines.length} blocs de texte. ${summary}`,sections:lines.length,key_entities:extractEntities(text)},
    proposals:suggestions,
    anomalies,
    structured:{title:state.documentName.replace(/\.[^.]+$/,"")||"Document analysé",sections:lines.map((s,i)=>({title:`Bloc ${i+1}`,content:s}))},
    summary:{short:summary,points:bullets}
  };
}
function guessType(text){if(/compte rendu|réunion|participants|ordre du jour/i.test(text))return "Compte rendu";if(/rapport|étude|analyse|résultats/i.test(text))return "Rapport";if(/projet|objectif|livrable|planning/i.test(text))return "Document de projet";return "Document texte";}
function extractEntities(text){const matches=text.match(/\b(?:\d[\d\s]*(?:€|%|jours?|mois|ans?)|[A-Z][a-zà-ÿ]{3,})\b/g)||[];return [...new Set(matches)].slice(0,8);}
async function runAnalysis(file=null) {
  if(state.busy)return; state.busy=true;
  $("analyzePasteBtn").disabled=true;$("reanalyzeBtn").disabled=true;
  toast("Analyse du document en cours…");
  try{
    let result;
    if(state.apiUrl){
      const base=(state.apiUrl||"").replace(/\/$/,"");
      if(file){
        const form=new FormData();form.append("file",file);form.append("task","analyze");
        const response=await fetch(base+"/api/analyze-file",{method:"POST",credentials:"include",body:form});
        if(!response.ok)throw new Error(await response.text());
        result=await response.json();
      }else{
        const response=await fetch(base+"/api/analyze",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:state.documentText,document_name:state.documentName,language:"fr",task:"analyze"})});
        if(!response.ok)throw new Error(await response.text());
        result=await response.json();
      }
      state.documentText=result.original_text||state.documentText;
      state.analysis=normalizeResult(result);
    }else{
      if(file)throw new Error("Le mode démo local ne lit pas les PDF/DOCX. Configurez FastAPI.");
      await new Promise(r=>setTimeout(r,500));
      state.analysis=localAnalyze(state.documentText);
    }
    renderWorkspace();
    state.history.unshift({name:state.documentName,date:new Date().toLocaleString("fr-FR"),count:(state.analysis.proposals||[]).length+(state.analysis.anomalies||[]).length});
    renderHistory();
    toast("Analyse terminée.");
  }catch(err){toast("Erreur : "+(err.message||"impossible de joindre le backend."));}
  finally{state.busy=false;$("analyzePasteBtn").disabled=false;$("reanalyzeBtn").disabled=false;}
}
function normalizeResult(r){
  return {
    ...r,
    proposals:r.proposals||r.corrections||r.writer?.proposals||[],
    anomalies:r.anomalies||r.verifier?.anomalies||[],
    summary:r.summary||r.synthesis||{short:r.analysis?.summary||"Synthèse non fournie.",points:[]}
  };
}
function renderWorkspace(){
  $("uploadPanel").classList.add("hidden");$("welcomeFooter").classList.add("hidden");$("workspaceGrid").classList.remove("hidden");
  $("docName").textContent=state.documentName;$("docMeta").textContent=(state.analysis.word_count||state.documentText.split(/\s+/).length)+" mots · "+(state.analysis.document_type||"Document");
  $("documentBody").innerHTML=state.documentText.split(/\n/).map((line,i)=>`<div class="block-line" id="block-p${i+1}">${escapeHtml(line||" ")}</div>`).join("");
  $("suggestionCount").textContent=(state.analysis.proposals||[]).length;
  $("anomalyCount").textContent=(state.analysis.anomalies||[]).length;
  $("exportTopBtn").disabled=false;
  renderSuggestions();renderAnomalies();renderSummary();
}
function renderSuggestions(){
  const panel=$("suggestionsPanel");const list=state.analysis?.proposals||[];
  if(!list.length){panel.innerHTML=`<div class="empty-state"><div class="empty-icon">✓</div><strong>Aucune correction proposée</strong><p>Le rédacteur n'a pas identifié de correction automatique dans ce document.</p></div>`;return;}
  panel.innerHTML=list.map((p,i)=>`<article class="suggestion-card">
    <div class="card-top"><span class="card-type">${escapeHtml(p.type||"Correction")} · ${escapeHtml(p.block_id||"bloc")}</span><span class="tag ${p.status==="accepted"?"tag-green":p.status==="rejected"?"tag-red":"tag-purple"}">${p.status==="accepted"?"Acceptée":p.status==="rejected"?"Refusée":"À examiner"}</span></div>
    <div class="diff-label">AVANT</div><div class="diff-before">${escapeHtml(p.before||"")}</div>
    <div class="diff-label">PROPOSITION</div><div class="diff-after">${escapeHtml(p.after||"")}</div>
    <p>${escapeHtml(p.reason||"Proposition de reformulation.")} ${p.confidence!=null?`· Confiance indicative : ${Math.round(p.confidence*100)} %`:""}</p>
    ${p.status==="pending"||!p.status?`<div class="card-actions"><button class="accept-btn" data-index="${i}" data-action="accept">✓ Accepter</button><button class="reject-btn" data-index="${i}" data-action="reject">Refuser</button></div>`:`<div class="${p.status==="accepted"?"accepted-label":"rejected-label"}">${p.status==="accepted"?"✓ Modification acceptée":"✕ Proposition refusée"}</div>`}
  </article>`).join("");
  panel.querySelectorAll("[data-action]").forEach(b=>b.addEventListener("click",()=>decideProposal(Number(b.dataset.index),b.dataset.action)));
}
function decideProposal(index,action){
  const p=state.analysis.proposals[index];p.status=action==="accept"?"accepted":"rejected";
  if(action==="accept")applyProposalToText(p);
  renderSuggestions();renderDocumentBody();toast(action==="accept"?"Proposition acceptée.":"Proposition refusée.");
}
function applyProposalToText(p){
  if(!p.before||!p.after)return;
  const pos=state.documentText.indexOf(p.before);
  if(pos>=0)state.documentText=state.documentText.slice(0,pos)+p.after+state.documentText.slice(pos+p.before.length);
}
function renderDocumentBody(){
  $("documentBody").innerHTML=state.documentText.split(/\n/).map((line,i)=>`<div class="block-line">${escapeHtml(line||" ")}</div>`).join("");
}
function renderAnomalies(){
  const list=state.analysis?.anomalies||[];
  $("anomaliesPanel").innerHTML=list.length?list.map(a=>`<article class="anomaly-card ${a.severity==="high"?"high":""}">
    <div class="card-top"><span class="anomaly-title">${escapeHtml(labelAnomaly(a.type))}</span><span class="tag ${a.severity==="high"?"tag-red":"tag-amber"}">${escapeHtml(a.severity||"medium")==="high"?"Élevée":a.severity==="low"?"Faible":"Moyenne"}</span></div>
    <div class="excerpt">${escapeHtml(a.excerpt||"Extrait non fourni")}</div>
    <p>${escapeHtml(a.explanation||a.message||"Anomalie détectée.")}</p><p><strong>Piste :</strong> ${escapeHtml(a.suggestion||"Vérifier cette information.")}</p>
  </article>`).join(""):`<div class="empty-state"><div class="empty-icon">✓</div><strong>Aucune anomalie détectée</strong><p>Aucune anomalie n'a été renvoyée par l'analyse.</p></div>`;
}
function labelAnomaly(t){return ({contradiction:"Contradiction",information_manquante:"Information manquante",incoherence_chiffree:"Incohérence chiffrée",incoherence_temporelle:"Incohérence temporelle",terminologie_incoherente:"Terminologie incohérente"})[t]||t||"Anomalie";}
function renderSummary(){
  const s=state.analysis?.summary||{};
  $("summaryPanel").innerHTML=`<div class="summary-box"><h3>Synthèse du document</h3><p>${escapeHtml(s.short||s.summary||state.analysis?.analysis?.summary||"Aucune synthèse disponible.")}</p>${(s.points||[]).length?`<h3>Points clés</h3><ol>${s.points.map(p=>`<li>${escapeHtml(p)}</li>`).join("")}</ol>`:""}</div>`;
}
document.querySelectorAll(".result-tab").forEach(b=>b.addEventListener("click",()=>{
  state.activeTab=b.dataset.tab;
  document.querySelectorAll(".result-tab").forEach(x=>x.classList.toggle("active",x===b));
  ["suggestions","anomalies","summary"].forEach(t=>$(t+"Panel").classList.toggle("hidden",t!==state.activeTab));
}));
async function sendChat(message){
  if(!message.trim())return;
  addChat(message,"user");
  if(state.backendEnabled || state.apiUrl){
    try{
      const response=await fetch((state.apiUrl||"").replace(/\/$/,"")+"/api/chat",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({message,document_text:state.documentText,document_name:state.documentName})});
      if(!response.ok)throw new Error(await response.text());
      const data=await response.json();addChat(data.answer||data.message||JSON.stringify(data),"assistant");return;
    }catch(e){addChat("Je n'ai pas pu joindre le backend. Vérifiez la configuration n8n/FastAPI. "+e.message,"assistant");return;}
  }
  const lower=message.toLowerCase();let answer;
  if(lower.includes("résum")||lower.includes("synth")){
    const s=state.analysis?.summary;answer=s?.points?.length?s.points.map((p,i)=>`${i+1}. ${p}`).join("\n"):s?.short||"Importez d'abord un document pour obtenir sa synthèse.";
  }else if(lower.includes("manqu")||lower.includes("anomal")){
    const a=state.analysis?.anomalies||[];answer=a.length?a.map(x=>`• ${labelAnomaly(x.type)} : ${x.explanation} Piste : ${x.suggestion}`).join("\n"):"Aucune anomalie n'a été identifiée par l'analyse locale. Cela ne garantit pas l'absence d'erreurs.";
  }else if(lower.includes("corrig")||lower.includes("proposition")){
    const p=state.analysis?.proposals||[];answer=p.length?p.map(x=>`Avant : ${x.before}\nAprès : ${x.after}`).join("\n\n"):"Aucune proposition de correction automatique n'est disponible.";
  }else{
    answer=`J'ai accès au document « ${state.documentName} » (${state.documentText.split(/\s+/).length} mots). En mode démonstration, je peux résumer le texte, présenter les anomalies détectées ou expliquer les propositions. Pour des réponses libres contextualisées, connectez le backend FastAPI à votre workflow n8n et à un modèle de langage.`;
  }
  setTimeout(()=>addChat(answer,"assistant"),250);
}
function addChat(text,role){
  const box=$("chatMessages");const welcome=box.querySelector(".chat-welcome");if(welcome)welcome.remove();
  const div=document.createElement("div");div.className="chat-bubble "+role;div.textContent=text;box.appendChild(div);box.scrollTop=box.scrollHeight;
}
$("chatForm").addEventListener("submit",e=>{e.preventDefault();const v=$("chatInput").value;$("chatInput").value="";sendChat(v)});
document.querySelectorAll(".prompt-chip").forEach(b=>b.addEventListener("click",()=>sendChat(b.dataset.prompt)));

function downloadBlob(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download=name;a.click();URL.revokeObjectURL(url);}
async function exportDocument(){
  if(!state.analysis)return;
  const accepted=(state.analysis.proposals||[]).filter(p=>p.status==="accepted");
  const content=state.documentText;
  const md=`# ${state.documentName}\n\n${content}\n\n---\n\n## Synthèse\n${state.analysis.summary?.short||""}\n\n## Anomalies relevées\n${(state.analysis.anomalies||[]).map(a=>`- ${labelAnomaly(a.type)} : ${a.explanation}`).join("\n")}\n`;
  const format=prompt("Format d'export : docx, md, txt ou json","docx");
  if(!format)return;
  const f=format.toLowerCase().replace(".","");
  if((state.backendEnabled || state.apiUrl) && ["docx","pdf"].includes(f)){
    try{
      const response=await fetch((state.apiUrl||"").replace(/\/$/,"")+"/api/export",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({document_name:state.documentName,text:content,format:f,summary:state.analysis.summary,anomalies:state.analysis.anomalies})});
      if(!response.ok)throw new Error(await response.text());
      const blob=await response.blob();downloadBlob(blob,`${state.documentName.replace(/\.[^.]+$/,"")||"docagent"}.${f}`);toast("Document exporté.");return;
    }catch(e){toast("Export backend impossible : "+e.message);return;}
  }
  if(f==="md")downloadBlob(new Blob([md],{type:"text/markdown;charset=utf-8"}), "docagent.md");
  else if(f==="txt")downloadBlob(new Blob([content],{type:"text/plain;charset=utf-8"}),"docagent.txt");
  else if(f==="json")downloadBlob(new Blob([JSON.stringify({document:content,analysis:state.analysis,accepted_proposals:accepted},null,2)],{type:"application/json"}),"docagent.json");
  else if(f==="docx"||f==="pdf")toast("DOCX/PDF nécessite le backend FastAPI. Exportez en Markdown/TXT en mode démo.");
  else toast("Format non pris en charge.");
}
$("exportTopBtn").addEventListener("click",exportDocument);
function renderHistory(){
  const box=$("historyList");if(!state.history.length)return;
  box.innerHTML=state.history.map(h=>`<div class="history-row"><div><strong>${escapeHtml(h.name)}</strong><small>${escapeHtml(h.date)}</small></div><span class="tag tag-neutral">${h.count} résultat(s)</span></div>`).join("");
}
function renderAgents(){
  $("agentGrid").innerHTML=agents.map((a,i)=>`<article class="agent-card"><div class="agent-card-top"><div class="agent-icon">${["⌘","▤","✎","✓","⇄","☷","≡"][i]}</div><span class="tag ${i===0?"tag-purple":"tag-neutral"}">${i===0?"Coordination":"Spécialiste"}</span></div><h3>${a[0]}</h3><p>${a[2]}</p><div class="agent-meta">Domaine : ${a[3]} · Sortie structurée JSON</div></article>`).join("");
}
renderAgents();setConnection();
$("settingsBtn").addEventListener("click",()=>{$("apiUrl").value=state.apiUrl;$("settingsModal").classList.remove("hidden")});
$("closeSettings").addEventListener("click",()=>$("settingsModal").classList.add("hidden"));
$("saveSettingsBtn").addEventListener("click",()=>{state.apiUrl=$("apiUrl").value.trim().replace(/\/$/,"");state.backendEnabled=true;localStorage.setItem("docagent_api_url",state.apiUrl);setConnection();$("settingsModal").classList.add("hidden");initializeAuthentication();toast("Configuration enregistrée dans ce navigateur.")});
$("useDemoBtn").addEventListener("click",()=>{state.apiUrl="";state.backendEnabled=false;localStorage.removeItem("docagent_api_url");setConnection();$("settingsModal").classList.add("hidden");toast("Mode démonstration activé.")});
$("helpBtn").addEventListener("click",()=>$("helpModal").classList.remove("hidden"));
$("closeHelp").addEventListener("click",()=>$("helpModal").classList.add("hidden"));
$("exportTopBtn").disabled=true;

async function initializeAuthentication(){
  if(!state.backendEnabled && !state.apiUrl) return;
  const gate=$("authGate");
  gate.classList.remove("hidden");
  const base=(state.apiUrl||"").replace(/\/$/,"");
  try{
    const response=await fetch(base+"/api/session",{credentials:"include"});
    if(response.ok){gate.classList.add("hidden");return;}
  }catch(e){}
  $("loginForm").addEventListener("submit",async e=>{
    e.preventDefault();
    const button=$("loginSubmit");button.disabled=true;$("loginError").textContent="";
    try{
      const response=await fetch(base+"/api/login",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:$("loginPassword").value})});
      if(!response.ok) throw new Error(response.status===401?"Mot de passe incorrect.":"Connexion impossible.");
      gate.classList.add("hidden");$("loginPassword").value="";toast("Connexion établie.");
    }catch(err){$("loginError").textContent=err.message;}
    finally{button.disabled=false;}
  });
}

initializeAuthentication();
