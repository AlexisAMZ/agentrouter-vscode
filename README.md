# AgentRouter pour VS Code & Cursor

Extension autonome pour utiliser les modèles AgentRouter (**GPT-6 Astra**, **Claude Opus 5**, **Claude Opus 4.8**, **DeepSeek V4 Flash**) directement dans votre IDE, sans proxy Python externe ni configuration complexe.

## Fonctionnalités

- **Connexion directe** : Injection native du header `User-Agent: opencode/1.18.16` évitant l'erreur 401.
- **Support hybride Chat & Responses API** :
  - Routage transparent de `gpt-6-astra` vers `/v1/responses` avec normalisation des fragments `input_text` et `output_text`.
  - Routage classique `/v1/chat/completions` pour les modèles Claude et DeepSeek.
- **Filtrage automatique** : Élimination propre des objets `billing.summary`.
- **Fallback automatique anti-panne** : Basculement instantané sur DeepSeek V4 Flash dès qu'un pool 402 est détecté.
- **Check-in quotidien en 1 clic** : Réclamation automatique ou manuelle des +25 $ journaliers.
- **Moniteur de barre d'état** : Accès rapide au statut des quotas et basculement de modèle en temps réel.

## Installation

```bash
code --install-extension agentrouter-vscode-1.0.0.vsix
# ou pour Cursor :
cursor --install-extension agentrouter-vscode-1.0.0.vsix
```

## Configuration

1. Ouvre la palette de commandes (`Cmd+Shift+P`).
2. Tape `AgentRouter : Définir la clé API` et saisis ta clé `sk-...`.
3. La clé est stockée dans le trousseau sécurisé de l'éditeur (`SecretStorage`).
