# DocAgent — fiche de présentation jury

| Objectif du défi | Ce que fait DocAgent | Où |
|---|---|---|
| 1. Analyser | Découpage en paragraphes numérotés, équipe d'agents (Analyseur, Vérificateur, Rédacteur, Structureur) | `traitement_complet` |
| 2. Améliorer | Corrections, reformulations, simplifications en **diff** mot à mot, confiance affichée | cartes de proposition |
| 3. Vérifier | Contradictions, informations manquantes, incohérences chiffrées/temporelles/terminologiques, gravité | cartes d'anomalie + liens M↔A |
| 4. Structurer | Action `structuration`, synthèse et points clés | `structuration`, `resume` |
| 5. Exploiter | Export DOCX / PDF / Markdown / JSON avec journal des modifications | `/api/export` |

**Différenciants** : validation humaine obligatoire (accepter / refuser / modifier / annuler), RGPD par conception (masquage avant envoi, aucune recherche web, stockage local seulement, clé jamais côté navigateur), transparence IA (mention dans l'interface et les exports — esprit AI Act), robustesse (document source de vérité côté serveur, IDs revalidés, jobs asynchrones, retries), intégrable en `<iframe>` dans le projet principal.

**Démo de 2 minutes** : « Document d'exemple » → *Tout analyser* → montrer la contradiction 10 000 € / 12 500 €, accepter une correction, annuler, *Tout accepter*, *Exporter* .docx.
