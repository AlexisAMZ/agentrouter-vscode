# Contribuer à AgentRouter pour VS Code & Cursor

Merci de ton intérêt pour ce projet open source !

## Prérequis

- Node.js 20+
- npm 10+
- Visual Studio Code ou Cursor

## Installation pour le développement

1. Clone le dépôt :
   ```bash
   git clone https://github.com/alexisamz/agentrouter-vscode.git
   cd agentrouter-vscode
   ```

2. Installe les dépendances :
   ```bash
   npm install
   ```

3. Lance le build en mode surveillance :
   ```bash
   npm run watch
   ```

4. Dans VS Code ou Cursor, appuie sur **F5** pour démarrer une nouvelle fenêtre d'hôte d'extension avec l'extension chargée en direct.

## Conventions de code

- TypeScript strict obligatoire.
- Respecter le routage hybride : `/v1/responses` pour `gpt-6-astra` et `/v1/chat/completions` pour les autres modèles.
- Toujours filtrer les événements `billing.summary`.
- Messages de commit rédigés en français au format Conventional Commits (`feat:`, `fix:`, `refactor:`, `chore:`).
