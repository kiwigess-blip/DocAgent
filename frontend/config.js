// CONFIGURATION DU BACKEND DOCAGENT — FRONTEND UNIQUEMENT
// API : origine HTTPS publique de FastAPI si le frontend est hébergé séparément
//       (ex. "https://docagent-api.votre-domaine.fr"). Laisser "" si FastAPI sert aussi le frontend.
// parentOrigin : (mode intégré ?embed=1) origine exacte de l'application hôte qui reçoit le document
//       via postMessage, ex. "https://mon-projet.example". Vide = déduit du referrer.
// Ne jamais mettre ici la clé ou l'URL n8n, ni de "/api" à la fin de API.
window.DOCAGENT = {
  API: "http://localhost:8000",
  parentOrigin: "",
  formats: ["docx", "pdf", "md", "json"]
};
