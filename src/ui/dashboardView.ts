import * as vscode from "vscode";
import type { AgentRouterClient } from "../api/client";
import type { ChatMessage, SupportedModel } from "../types";

export class AgentRouterDashboardProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "agentrouter.dashboard";
  private _view?: vscode.WebviewView;
  private abortController?: AbortController;

  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly client: AgentRouterClient,
    private readonly getActiveModel: () => SupportedModel,
    private readonly setActiveModel: (model: SupportedModel) => Promise<void>,
    private readonly getApiKey: () => Promise<string | undefined>,
    private readonly setApiKey: (key: string) => Promise<void>
  ) {}

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ) {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (data) => {
      switch (data.type) {
        case "init": {
          await this.sendInitialState();
          this.sendActiveEditorContext();
          break;
        }
        case "changeModel": {
          await this.setActiveModel(data.model);
          this.postMessage({ type: "modelChanged", model: data.model });
          vscode.window.showInformationMessage(`AgentRouter : Modèle basculé sur ${data.model}`);
          break;
        }
        case "checkAllQuotas": {
          this.postMessage({ type: "allQuotasChecking" });
          const models: SupportedModel[] = ["gpt-6-astra", "claude-opus-5", "deepseek-v4-flash"];
          const results: Record<string, { available: boolean; message: string }> = {};
          for (const m of models) {
            results[m] = await this.client.checkQuota(m);
          }
          this.postMessage({ type: "allQuotasResult", results });
          break;
        }
        case "checkIn": {
          this.postMessage({ type: "checkInRunning" });
          const res = await this.client.checkIn();
          this.postMessage({ type: "checkInResult", success: res.success, message: res.message });
          if (res.success) {
            vscode.window.showInformationMessage(res.message);
          } else {
            vscode.window.showWarningMessage(res.message);
          }
          break;
        }
        case "saveApiKey": {
          await this.setApiKey(data.apiKey);
          this.postMessage({ type: "apiKeySaved" });
          vscode.window.showInformationMessage("Clé API AgentRouter mise à jour.");
          break;
        }
        case "toggleFallback": {
          const config = vscode.workspace.getConfiguration("agentrouter");
          const current = config.get<boolean>("autoFallback", true);
          await config.update("autoFallback", !current, vscode.ConfigurationTarget.Global);
          this.postMessage({ type: "fallbackChanged", autoFallback: !current });
          vscode.window.showInformationMessage(
            `AgentRouter : Auto-fallback ${!current ? "activé" : "désactivé"}`
          );
          break;
        }
        case "copyToClipboard": {
          await vscode.env.clipboard.writeText(data.text);
          vscode.window.showInformationMessage("Copié dans le presse-papiers.");
          break;
        }
        case "insertCode": {
          await this.handleInsertCode(data.code, data.replace);
          break;
        }
        case "chatMessage": {
          await this.handleChatMessage(data.messages, data.model, data.includeActiveFile ?? true);
          break;
        }
        case "abortStream": {
          if (this.abortController) {
            this.abortController.abort();
            this.abortController = undefined;
          }
          break;
        }
      }
    });
  }

  public async sendInitialState() {
    const key = await this.getApiKey();
    const model = this.getActiveModel();
    const config = vscode.workspace.getConfiguration("agentrouter");
    const autoFallback = config.get<boolean>("autoFallback", true);

    this.postMessage({
      type: "state",
      hasKey: Boolean(key && key.length > 0),
      maskedKey: key ? `${key.slice(0, 7)}...${key.slice(-4)}` : "",
      model,
      autoFallback,
    });
  }

  public sendActiveEditorContext() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !editor.document || editor.document.isUntitled) {
      this.postMessage({ type: "contextUpdate", hasActiveFile: false });
      return;
    }

    const doc = editor.document;
    const relativePath = vscode.workspace.asRelativePath(doc.uri);
    const selection = editor.selection;
    const selectedText = doc.getText(selection);
    const cursorLine = selection.active.line + 1;
    const lineCount = doc.lineCount;

    this.postMessage({
      type: "contextUpdate",
      hasActiveFile: true,
      fileName: relativePath,
      language: doc.languageId,
      lineCount,
      cursorLine,
      hasSelection: selectedText.trim().length > 0,
      selectionLines: selectedText.trim().length > 0 ? (selection.end.line - selection.start.line + 1) : 0,
    });
  }

  public sendExternalPrompt(prompt: string, contextCode?: string) {
    this.postMessage({
      type: "externalPrompt",
      prompt,
      contextCode,
    });
  }

  private async handleInsertCode(code: string, replace = false) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage("Aucun fichier ouvert pour insérer le code.");
      return;
    }

    await editor.edit((editBuilder) => {
      if (replace && !editor.selection.isEmpty) {
        editBuilder.replace(editor.selection, code);
      } else {
        editBuilder.insert(editor.selection.active, code);
      }
    });
    vscode.window.showInformationMessage("Code inséré dans le fichier actif.");
  }

  private async handleChatMessage(messages: ChatMessage[], model: SupportedModel, includeActiveFile: boolean) {
    this.postMessage({ type: "streamStart" });
    const startTime = Date.now();
    this.abortController = new AbortController();

    const enrichedMessages: ChatMessage[] = [];
    const editor = vscode.window.activeTextEditor;

    // Injection automatique du contexte de l'éditeur (comme Claude Code / Copilot)
    if (includeActiveFile && editor && editor.document && !editor.document.isUntitled) {
      const doc = editor.document;
      const relativePath = vscode.workspace.asRelativePath(doc.uri);
      const cursorLine = editor.selection.active.line + 1;
      const selection = doc.getText(editor.selection);
      const workspaceName = vscode.workspace.name || "projet";

      let fileContent = doc.getText();
      if (doc.lineCount > 2500) {
        fileContent = fileContent.split("\n").slice(0, 2500).join("\n") + "\n// ... (fichier tronqué à 2500 lignes)";
      }

      const openTabs = vscode.workspace.textDocuments
        .map((d) => vscode.workspace.asRelativePath(d.uri))
        .filter((p) => !p.startsWith(".") && !p.includes("git/") && !p.includes("node_modules/"))
        .slice(0, 10);

      const systemPrompt = `Tu es l'assistant de code d'Alexis AMZ dans son IDE (AgentRouter AI).
Tu as accès en temps réel au fichier ouvert et à l'état de l'éditeur.

CONTEXTE ACTIF DE L'ÉDITEUR :
- Projet / Workspace : ${workspaceName}
- Fichier actuellement affiché : ${relativePath} (${doc.lineCount} lignes, langage: ${doc.languageId})
- Ligne du curseur : ${cursorLine}
${selection.trim().length > 0 ? `- Sélection de code active :\n\`\`\`${doc.languageId}\n${selection}\n\`\`\`\n` : ""}
- Onglets ouverts dans l'IDE : ${openTabs.join(", ")}

CONTENU INTÉGRAL DU FICHIER EN COURS DE LECTURE (${relativePath}) :
\`\`\`${doc.languageId}
${fileContent}
\`\`\`

DIRECTIVES :
1. Analyse directement le code ci-dessus pour répondre aux questions d'Alexis.
2. Réponds en français avec concision et précision.
3. Rédige tout code dans des blocs markdown syntaxés pour permettre une insertion directe.`;

      enrichedMessages.push({ role: "system", content: systemPrompt });
    }

    enrichedMessages.push(...messages);

    try {
      const stream = this.client.streamChat({
        model,
        messages: enrichedMessages,
      });

      for await (const chunk of stream) {
        if (this.abortController?.signal.aborted) {
          break;
        }
        this.postMessage({ type: "streamChunk", chunk });
      }

      const durationMs = Date.now() - startTime;
      this.postMessage({ type: "streamDone", durationMs });
    } catch (err: any) {
      this.postMessage({
        type: "streamError",
        error: err.message || "Erreur lors de la communication avec AgentRouter",
      });
    } finally {
      this.abortController = undefined;
    }
  }

  private postMessage(message: unknown) {
    this._view?.webview.postMessage(message);
  }

  private _getHtmlForWebview(_webview: vscode.Webview): string {
    return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>AgentRouter Assistant</title>
  <style>
    :root {
      --ar-bg: var(--vscode-sideBar-background, #0c0e14);
      --ar-surface: rgba(255, 255, 255, 0.04);
      --ar-surface-hover: rgba(255, 255, 255, 0.07);
      --ar-border: var(--vscode-sideBar-border, rgba(255, 255, 255, 0.08));
      --ar-accent: #9146ff;
      --ar-accent-gradient: linear-gradient(135deg, #9146ff 0%, #38bdf8 100%);
      --ar-accent-glow: 0 4px 16px rgba(145, 70, 255, 0.35);
      --ar-success: #10b981;
      --ar-warning: #f59e0b;
      --ar-danger: #ef4444;
      --ar-text: var(--vscode-foreground, #f0f6fc);
      --ar-text-muted: var(--vscode-descriptionForeground, #94a3b8);
      --font-body: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      --font-mono: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, "Geist Mono", Menlo, Consolas, monospace);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: var(--font-body);
      color: var(--ar-text);
      background-color: var(--ar-bg);
      font-size: 12.5px;
      line-height: 1.5;
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
      -webkit-font-smoothing: antialiased;
    }

    /* En-tête principal */
    .header {
      padding: 10px 12px;
      border-bottom: 1px solid var(--ar-border);
      background: var(--ar-bg);
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .header-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .logo {
      width: 24px;
      height: 24px;
      border-radius: 7px;
      background: var(--ar-accent-gradient);
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      color: #fff;
      font-size: 11px;
      box-shadow: var(--ar-accent-glow);
    }

    .brand-title {
      font-weight: 700;
      font-size: 13px;
      letter-spacing: -0.01em;
    }

    .header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .action-btn {
      background: var(--ar-surface);
      border: 1px solid var(--ar-border);
      color: var(--ar-text-muted);
      cursor: pointer;
      padding: 4px 7px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      transition: all 0.15s ease;
    }

    .action-btn:hover {
      background: var(--ar-surface-hover);
      color: var(--ar-text);
      border-color: rgba(255, 255, 255, 0.16);
    }

    .model-selector {
      width: 100%;
      padding: 6px 8px;
      background: rgba(0, 0, 0, 0.3);
      border: 1px solid var(--ar-border);
      border-radius: 6px;
      color: var(--ar-text);
      font-size: 11.5px;
      font-weight: 500;
      outline: none;
      cursor: pointer;
    }

    .model-selector:focus {
      border-color: var(--ar-accent);
    }

    /* Bandeau d'état du contexte actif (Live File Peek) */
    .context-bar {
      padding: 6px 12px;
      background: rgba(145, 70, 255, 0.08);
      border-bottom: 1px solid rgba(145, 70, 255, 0.2);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: #c4b5fd;
      flex-shrink: 0;
    }

    .context-info {
      display: flex;
      align-items: center;
      gap: 6px;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    .context-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #10b981;
      box-shadow: 0 0 6px #10b981;
      flex-shrink: 0;
    }

    .toggle-chip {
      background: rgba(255, 255, 255, 0.08);
      border: none;
      color: #e2e8f0;
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 4px;
      cursor: pointer;
    }

    .toggle-chip:hover {
      background: rgba(255, 255, 255, 0.15);
    }

    /* Tiroir déroulant des quotas */
    .pools-panel {
      background: rgba(0, 0, 0, 0.25);
      border-bottom: 1px solid var(--ar-border);
      padding: 10px 12px;
      font-size: 11px;
      display: none;
      flex-shrink: 0;
    }

    .pool-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 0;
    }

    .pool-badge {
      font-size: 9.5px;
      padding: 2px 6px;
      border-radius: 4px;
      font-weight: 600;
    }

    .badge-ok { background: rgba(16, 185, 129, 0.15); color: #34d399; }
    .badge-warn { background: rgba(245, 158, 11, 0.15); color: #fbbf24; }
    .badge-err { background: rgba(239, 68, 68, 0.15); color: #f87171; }

    /* Zone de discussion */
    .chat-view {
      flex: 1;
      overflow-y: auto;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .welcome-card {
      background: var(--ar-surface);
      border: 1px solid var(--ar-border);
      border-radius: 10px;
      padding: 16px 14px;
      text-align: center;
      margin: auto 0;
    }

    .welcome-title {
      font-size: 13.5px;
      font-weight: 700;
      margin-bottom: 6px;
    }

    .welcome-desc {
      font-size: 11.5px;
      color: var(--ar-text-muted);
      margin-bottom: 14px;
    }

    .prompt-suggestions {
      display: flex;
      flex-direction: column;
      gap: 6px;
      text-align: left;
    }

    .suggestion-btn {
      background: rgba(255, 255, 255, 0.03);
      border: 1px solid var(--ar-border);
      border-radius: 7px;
      padding: 8px 10px;
      font-size: 11.5px;
      color: var(--ar-text);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      transition: all 0.15s ease;
    }

    .suggestion-btn:hover {
      background: rgba(145, 70, 255, 0.12);
      border-color: rgba(145, 70, 255, 0.35);
      transform: translateX(2px);
    }

    .message-container {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .message-container.user {
      align-items: flex-end;
    }

    .message-container.assistant {
      align-items: flex-start;
    }

    .bubble {
      max-width: 95%;
      border-radius: 10px;
      padding: 9px 12px;
      font-size: 12px;
      line-height: 1.55;
      word-break: break-word;
    }

    .user .bubble {
      background: var(--ar-accent-gradient);
      color: #ffffff;
      border-bottom-right-radius: 2px;
      box-shadow: 0 2px 8px rgba(145, 70, 255, 0.25);
    }

    .assistant .bubble {
      background: var(--ar-surface);
      border: 1px solid var(--ar-border);
      color: var(--ar-text);
      border-bottom-left-radius: 2px;
      width: 100%;
    }

    .active-file-tag {
      font-size: 10px;
      color: #c4b5fd;
      background: rgba(145, 70, 255, 0.12);
      border: 1px solid rgba(145, 70, 255, 0.25);
      padding: 2px 6px;
      border-radius: 4px;
      margin-bottom: 4px;
      display: inline-block;
    }

    /* Blocs de code dans les réponses */
    .code-wrapper {
      margin: 8px 0;
      background: #090a0f;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 8px;
      overflow: hidden;
    }

    .code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 5px 10px;
      background: rgba(255, 255, 255, 0.04);
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      font-size: 10.5px;
      color: var(--ar-text-muted);
    }

    .code-actions {
      display: flex;
      gap: 6px;
    }

    .code-action-btn {
      background: transparent;
      border: none;
      color: #a78bfa;
      font-size: 10.5px;
      cursor: pointer;
      padding: 2px 4px;
      border-radius: 4px;
    }

    .code-action-btn:hover {
      background: rgba(167, 139, 250, 0.15);
      color: #fff;
    }

    pre code {
      display: block;
      padding: 10px;
      font-family: var(--font-mono);
      font-size: 11px;
      line-height: 1.5;
      overflow-x: auto;
      color: #e2e8f0;
    }

    /* Indicateur de chargement (typing dots) */
    .typing-indicator {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 0;
    }

    .typing-dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--ar-accent);
      animation: pulse 1.4s infinite ease-in-out both;
    }

    .typing-dot:nth-child(1) { animation-delay: -0.32s; }
    .typing-dot:nth-child(2) { animation-delay: -0.16s; }

    @keyframes pulse {
      0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; }
      40% { transform: scale(1.1); opacity: 1; }
    }

    /* Barre de saisie inférieure */
    .footer {
      padding: 10px 12px 14px 12px;
      background: var(--ar-bg);
      border-top: 1px solid var(--ar-border);
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .input-box {
      position: relative;
      display: flex;
      align-items: flex-end;
      background: rgba(0, 0, 0, 0.35);
      border: 1px solid var(--ar-border);
      border-radius: 10px;
      padding: 6px 8px;
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .input-box:focus-within {
      border-color: var(--ar-accent);
      box-shadow: 0 0 0 2px rgba(145, 70, 255, 0.2);
    }

    textarea.chat-textarea {
      width: 100%;
      background: transparent;
      border: none;
      outline: none;
      color: var(--ar-text);
      font-family: inherit;
      font-size: 12.5px;
      line-height: 1.45;
      resize: none;
      max-height: 140px;
      padding: 2px 4px;
    }

    .send-button {
      width: 28px;
      height: 28px;
      border-radius: 7px;
      background: var(--ar-accent-gradient);
      color: #fff;
      border: none;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      margin-left: 6px;
      transition: transform 0.15s ease, opacity 0.15s ease;
    }

    .send-button:hover:not(:disabled) {
      transform: scale(1.05);
    }

    .send-button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .stop-button {
      background: var(--ar-danger) !important;
    }
  </style>
</head>
<body>
  <!-- Header -->
  <div class="header">
    <div class="header-top">
      <div class="brand">
        <div class="logo">AR</div>
        <div class="brand-title">AgentRouter</div>
      </div>
      <div class="header-actions">
        <button class="action-btn" id="btnTogglePools" title="Santé des Pools">⚡ Pools</button>
        <button class="action-btn" id="btnCheckIn" title="Bonus Quotidien (+25 $)">🎁 +25$</button>
        <button class="action-btn" id="btnClear" title="Réinitialiser la discussion">🧹</button>
      </div>
    </div>
    <select class="model-selector" id="modelSelect">
      <option value="gpt-6-astra">GPT 6 Astra (OpenAI Responses)</option>
      <option value="claude-opus-5">Claude Opus 5</option>
      <option value="claude-opus-4-8">Claude Opus 4.8</option>
      <option value="deepseek-v4-flash">DeepSeek V4 Flash</option>
      <option value="gpt-5.6-sol">GPT 5.6 Sol</option>
      <option value="glm-5.3">GLM 5.3</option>
    </select>
  </div>

  <!-- Bandeau Live Context -->
  <div class="context-bar" id="contextBar" style="display: none;">
    <div class="context-info">
      <div class="context-dot"></div>
      <span id="contextLabel">Fichier actif : Aucun</span>
    </div>
    <button class="toggle-chip" id="btnToggleContext" title="Activer ou désactiver l'envoi automatique du code">Actif</button>
  </div>

  <!-- Tiroir des pools -->
  <div class="pools-panel" id="poolsPanel">
    <div style="font-weight: 700; margin-bottom: 6px; color: var(--ar-text-muted);">État des Pools en temps réel</div>
    <div class="pool-row">
      <span>gpt-6-astra (/v1/responses)</span>
      <span class="pool-badge badge-ok" id="status-gpt-6-astra">Disponible</span>
    </div>
    <div class="pool-row">
      <span>claude-opus-5 (/v1/chat/completions)</span>
      <span class="pool-badge badge-ok" id="status-claude-opus-5">Disponible</span>
    </div>
    <div class="pool-row">
      <span>deepseek-v4-flash (Secours)</span>
      <span class="pool-badge badge-ok" id="status-deepseek-v4-flash">Actif</span>
    </div>
    <div style="margin-top: 8px; display: flex; gap: 6px;">
      <button class="action-btn" id="btnRefreshQuotas" style="flex: 1;">↻ Actualiser</button>
      <button class="action-btn" id="btnUpdateKey" style="flex: 1;">🔑 Modifier la clé</button>
    </div>
  </div>

  <!-- Zone de conversation -->
  <div class="chat-view" id="chatView">
    <div class="welcome-card" id="welcomeCard">
      <div class="welcome-title">AgentRouter Assistant</div>
      <div class="welcome-desc">L'IA connectée à votre éditeur : elle lit votre code actif et répond en direct.</div>
      <div class="prompt-suggestions">
        <button class="suggestion-btn" data-prompt="Explique le code du fichier actif étape par étape">
          💡 Expliquer le fichier actif
        </button>
        <button class="suggestion-btn" data-prompt="Analyse ce fichier, détecte les anomalies et optimise les performances">
          🚀 Optimiser et corriger ce code
        </button>
        <button class="suggestion-btn" data-prompt="Rédige des tests unitaires complets pour ce code">
          🧪 Générer des tests unitaires
        </button>
      </div>
    </div>
  </div>

  <!-- Barre de saisie -->
  <div class="footer">
    <div class="input-box">
      <textarea class="chat-textarea" id="chatTextarea" rows="1" placeholder="Demander à AgentRouter... (Entrée pour envoyer)"></textarea>
      <button class="send-button" id="btnSend" title="Envoyer">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <line x1="22" y1="2" x2="11" y2="13"></line>
          <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
        </svg>
      </button>
    </div>
  </div>

  <script>
    const vscode = acquireVsCodeApi();

    const modelSelect = document.getElementById("modelSelect");
    const btnTogglePools = document.getElementById("btnTogglePools");
    const poolsPanel = document.getElementById("poolsPanel");
    const btnRefreshQuotas = document.getElementById("btnRefreshQuotas");
    const btnCheckIn = document.getElementById("btnCheckIn");
    const btnClear = document.getElementById("btnClear");
    const btnUpdateKey = document.getElementById("btnUpdateKey");
    const chatView = document.getElementById("chatView");
    const welcomeCard = document.getElementById("welcomeCard");
    const contextBar = document.getElementById("contextBar");
    const contextLabel = document.getElementById("contextLabel");
    const btnToggleContext = document.getElementById("btnToggleContext");
    const chatTextarea = document.getElementById("chatTextarea");
    const btnSend = document.getElementById("btnSend");

    let isStreaming = false;
    let currentBubble = null;
    let currentRawText = "";
    let activeContext = null;
    let includeActiveFile = true;
    let conversation = [];

    const FENCE = String.fromCharCode(96, 96, 96);

    // Initialisation
    vscode.postMessage({ type: "init" });

    btnTogglePools.addEventListener("click", () => {
      poolsPanel.style.display = poolsPanel.style.display === "block" ? "none" : "block";
    });

    btnRefreshQuotas.addEventListener("click", () => {
      vscode.postMessage({ type: "checkAllQuotas" });
    });

    btnCheckIn.addEventListener("click", () => {
      vscode.postMessage({ type: "checkIn" });
    });

    btnToggleContext.addEventListener("click", () => {
      includeActiveFile = !includeActiveFile;
      btnToggleContext.textContent = includeActiveFile ? "Actif" : "Ignoré";
      btnToggleContext.style.opacity = includeActiveFile ? "1" : "0.5";
    });

    btnUpdateKey.addEventListener("click", () => {
      const key = prompt("Entrez votre clé API AgentRouter (sk-...) :");
      if (key) {
        vscode.postMessage({ type: "saveApiKey", apiKey: key });
      }
    });

    btnClear.addEventListener("click", () => {
      conversation = [];
      chatView.innerHTML = "";
      chatView.appendChild(welcomeCard);
      welcomeCard.style.display = "block";
    });

    modelSelect.addEventListener("change", (e) => {
      vscode.postMessage({ type: "changeModel", model: e.target.value });
    });

    document.querySelectorAll(".suggestion-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const prompt = btn.getAttribute("data-prompt");
        if (prompt) sendMessage(prompt);
      });
    });

    chatTextarea.addEventListener("input", () => {
      chatTextarea.style.height = "auto";
      chatTextarea.style.height = Math.min(chatTextarea.scrollHeight, 140) + "px";
    });

    chatTextarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });

    btnSend.addEventListener("click", () => {
      if (isStreaming) {
        vscode.postMessage({ type: "abortStream" });
      } else {
        sendMessage();
      }
    });

    function sendMessage(forcedText) {
      const text = (forcedText || chatTextarea.value).trim();
      if (!text || isStreaming) return;

      welcomeCard.style.display = "none";

      let fileTag = "";
      if (includeActiveFile && activeContext && activeContext.hasActiveFile) {
        fileTag = activeContext.fileName;
        if (activeContext.hasSelection) {
          fileTag += " (L. " + activeContext.selectionLines + " sél.)";
        }
      }

      appendMessage("user", text, fileTag);
      conversation.push({ role: "user", content: text });

      chatTextarea.value = "";
      chatTextarea.style.height = "auto";

      // Bulle assistant avec indicateur d'attente
      currentBubble = appendMessage("assistant", "");
      currentBubble.innerHTML = '<div class="typing-indicator"><div class="typing-dot"></div><div class="typing-dot"></div><div class="typing-dot"></div></div>';
      currentRawText = "";

      isStreaming = true;
      btnSend.classList.add("stop-button");
      btnSend.innerHTML = "■";

      vscode.postMessage({
        type: "chatMessage",
        messages: conversation,
        model: modelSelect.value,
        includeActiveFile: includeActiveFile
      });
    }

    function appendMessage(role, initialText, fileTag) {
      const container = document.createElement("div");
      container.className = "message-container " + role;

      if (fileTag) {
        const tag = document.createElement("span");
        tag.className = "active-file-tag";
        tag.textContent = "📄 " + fileTag;
        container.appendChild(tag);
      }

      const bubble = document.createElement("div");
      bubble.className = "bubble";
      bubble.textContent = initialText;
      container.appendChild(bubble);

      chatView.appendChild(container);
      chatView.scrollTop = chatView.scrollHeight;
      return bubble;
    }

    function renderMarkdown(text) {
      const regex = new RegExp("(" + FENCE + "[\\\\s\\\\S]*?" + FENCE + ")", "g");
      const parts = text.split(regex);
      const container = document.createElement("div");

      parts.forEach(part => {
        if (part.startsWith(FENCE) && part.endsWith(FENCE)) {
          const lines = part.slice(3, -3).trim().split("\\n");
          let lang = lines[0].trim();
          let codeContent = lines.slice(1).join("\\n");
          if (!lang || lang.includes(" ")) {
            codeContent = part.slice(3, -3).trim();
            lang = "code";
          }

          const wrapper = document.createElement("div");
          wrapper.className = "code-wrapper";

          const header = document.createElement("div");
          header.className = "code-header";
          header.innerHTML = "<span>" + lang + "</span>";

          const actions = document.createElement("div");
          actions.className = "code-actions";

          const btnInsert = document.createElement("button");
          btnInsert.className = "code-action-btn";
          btnInsert.textContent = "Insérer au curseur";
          btnInsert.onclick = () => vscode.postMessage({ type: "insertCode", code: codeContent, replace: false });

          const btnCopy = document.createElement("button");
          btnCopy.className = "code-action-btn";
          btnCopy.textContent = "Copier";
          btnCopy.onclick = () => vscode.postMessage({ type: "copyToClipboard", text: codeContent });

          actions.appendChild(btnInsert);
          actions.appendChild(btnCopy);
          header.appendChild(actions);

          const pre = document.createElement("pre");
          const codeEl = document.createElement("code");
          codeEl.textContent = codeContent;
          pre.appendChild(codeEl);

          wrapper.appendChild(header);
          wrapper.appendChild(pre);
          container.appendChild(wrapper);
        } else {
          const p = document.createElement("p");
          p.style.whiteSpace = "pre-wrap";
          p.textContent = part;
          container.appendChild(p);
        }
      });

      return container;
    }

    window.addEventListener("message", (event) => {
      const msg = event.data;
      switch (msg.type) {
        case "state": {
          if (msg.model) modelSelect.value = msg.model;
          break;
        }
        case "contextUpdate": {
          activeContext = msg;
          if (msg.hasActiveFile) {
            contextBar.style.display = "flex";
            let label = "👁️ " + msg.fileName;
            if (msg.hasSelection) {
              label += " (" + msg.selectionLines + " lignes sél.)";
            } else {
              label += " (L. " + msg.cursorLine + ")";
            }
            contextLabel.textContent = label;
          } else {
            contextBar.style.display = "none";
          }
          break;
        }
        case "streamStart": {
          break;
        }
        case "streamChunk": {
          currentRawText += msg.chunk;
          if (currentBubble) {
            currentBubble.innerHTML = "";
            currentBubble.appendChild(renderMarkdown(currentRawText));
            chatView.scrollTop = chatView.scrollHeight;
          }
          break;
        }
        case "streamDone": {
          isStreaming = false;
          btnSend.classList.remove("stop-button");
          btnSend.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
          if (currentRawText) {
            conversation.push({ role: "assistant", content: currentRawText });
          }
          break;
        }
        case "streamError": {
          isStreaming = false;
          btnSend.classList.remove("stop-button");
          btnSend.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
          if (currentBubble) {
            currentBubble.innerHTML += "<div style='color: var(--ar-danger); margin-top: 6px; font-weight: 600;'>[Erreur : " + msg.error + "]</div>";
          }
          break;
        }
        case "allQuotasResult": {
          for (const [model, info] of Object.entries(msg.results)) {
            const el = document.getElementById("status-" + model);
            if (el) {
              if (info.available) {
                el.className = "pool-badge badge-ok";
                el.textContent = "200 OK";
              } else if (info.message.includes("402")) {
                el.className = "pool-badge badge-warn";
                el.textContent = "Quota 402";
              } else {
                el.className = "pool-badge badge-err";
                el.textContent = "Erreur";
              }
            }
          }
          break;
        }
        case "checkInResult": {
          btnCheckIn.textContent = msg.success ? "✓ Fait" : "🎁 +25$";
          break;
        }
        case "externalPrompt": {
          if (msg.prompt) {
            sendMessage(msg.prompt);
          }
          break;
        }
      }
    });
  </script>
</body>
</html>`;
  }
}
