<div align="center">

# AgentRouter pour VS Code & Cursor

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript: Strict](https://img.shields.io/badge/TypeScript-Strict-3178C6.svg)](https://www.typescriptlang.org/)
[![VS Code Engine](https://img.shields.io/badge/VS%20Code-%5E1.93.0-007ACC.svg)](https://code.visualstudio.com/)
[![Target: Node 20+](https://img.shields.io/badge/Node-20%2B-339933.svg)](https://nodejs.org/)

**Connecte directement les modèles AgentRouter (GPT-6 Astra, Claude Opus 5, DeepSeek V4) à VS Code, Cursor et Antigravity IDE, sans proxy externe ni port local.**

[Fonctionnalités](#-fonctionnalités) · [Installation](#-installation) · [Panneau de Contrôle](#-panneau-de-contrôle-sidebar) · [Architecture](#-architecture-technique) · [Contribuer](CONTRIBUTING.md)

</div>

---

## ⚡ Pourquoi cette extension ?

Brancher AgentRouter directement sur les outils de code génère habituellement deux blocages :
1. **L'erreur HTTP 401** : AgentRouter exige un `User-Agent` spécifique (`opencode/1.18.16`).
2. **L'incompatibilité de GPT-6 Astra** : Ce modèle refuse `/v1/chat/completions` (erreur 400) et requiert l'OpenAI Responses API (`/v1/responses`) avec des fragments strictement typés en `input_text` et `output_text`.

Cette extension intègre nativement toute la passerelle de traduction et le monitoring dans l'éditeur, rendant tout proxy Python en arrière-plan obsolète.

---

## ✨ Fonctionnalités

- **Zéro dépendance externe** : Aucun runtime Python ou port réseau local (`4182`) requis.
- **Routage hybride intelligent** :
  - `gpt-6-astra` : routage vers `/v1/responses` avec conversion automatique des schémas d'outils et de contenu.
  - `claude-opus-5` et `deepseek-v4-flash` : routage standard vers `/v1/chat/completions`.
- **Panneau de contrôle dédié (Sidebar)** :
  - Surveillance en direct de l'état des pools (200 OK vs 402 Quota épuisé).
  - Bouton de réclamation du bonus quotidien (+25 $/jour).
  - Testeur de prompts interactif intégré avec streaming en temps réel.
- **Fallback anti-coupure** : Basculement automatique sur DeepSeek V4 Flash si le quota du modèle principal est temporairement épuisé (erreur 402).
- **Sécurité maximale** : La clé API est chiffrée dans le trousseau de l'éditeur (`SecretStorage`).

---

## 🚀 Installation

### Option 1 : Fichier VSIX en un clic

Télécharge le fichier `agentrouter-vscode-1.0.0.vsix` depuis les releases, puis :

```bash
# Pour VS Code
code --install-extension agentrouter-vscode-1.0.0.vsix

# Pour Cursor
cursor --install-extension agentrouter-vscode-1.0.0.vsix

# Pour Antigravity IDE
antigravity-ide --install-extension agentrouter-vscode-1.0.0.vsix
```

### Option 2 : Depuis la source

```bash
git clone https://github.com/alexisamz/agentrouter-vscode.git
cd agentrouter-vscode
npm install
npm run build
```

---

## 🖥️ Panneau de Contrôle (Sidebar)

L'icône AgentRouter dans la barre d'activité ouvre le panneau de bord :

1. **Modèle actif** : Sélecteur direct entre GPT-6 Astra, Claude Opus 5, Claude Opus 4.8 et DeepSeek V4 Flash.
2. **Santé des Pools** : Test en un clic de la disponibilité des modèles sans consommer de tokens.
3. **Bonus Quotidien** : Déclenche le pointage journalier (+25 $) sans devoir ouvrir le navigateur.
4. **Bac à sable de test** : Évalue immédiatement les réponses du modèle en streaming.

---

## 🛠️ Architecture Technique

```
┌───────────────────────────────────────────────┐
│               VS Code / Cursor                │
│    (Sidebar Dashboard · Status Bar · Chat)    │
└───────────────────────┬───────────────────────┘
                        │
         AgentRouterClient (TypeScript)
         - User-Agent: opencode/1.18.16
         - SecretStorage (Clé chiffrée)
         - Détection 402 + Auto-Fallback
                        │
         ┌──────────────┴──────────────┐
         ▼                             ▼
   Modèles Astra                 Autres modèles
  (/v1/responses)            (/v1/chat/completions)
  - input_text                - Claude Opus 5
  - output_text               - DeepSeek V4 Flash
  - max_output_tokens >= 16   - Standard SSE Stream
```

---

## ⚙️ Configuration

Paramètres disponibles dans `settings.json` :

| Clé | Type | Défaut | Description |
|---|---|---|---|
| `agentrouter.defaultModel` | `string` | `"gpt-6-astra"` | Modèle utilisé par défaut. |
| `agentrouter.autoFallback` | `boolean` | `true` | Bascule sur DeepSeek V4 si le pool est en 402. |
| `agentrouter.autoCheckInOnStartup` | `boolean` | `true` | Réclame automatiquement les 25 $ au lancement. |

---

## 📄 Licence

Projet open source distribué sous licence [MIT](LICENSE).
Contributeurs bienvenus : voir [CONTRIBUTING.md](CONTRIBUTING.md).
