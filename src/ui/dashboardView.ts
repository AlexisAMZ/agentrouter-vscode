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
          vscode.window.showInformationMessage("Clé API AgentRouter enregistrée.");
          break;
        }
        case "copyToClipboard": {
          await vscode.env.clipboard.writeText(data.text);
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
  }

  private async handleChatMessage(messages: ChatMessage[], model: SupportedModel, includeActiveFile: boolean) {
    this.postMessage({ type: "streamStart" });
    const startTime = Date.now();
    this.abortController = new AbortController();

    const enrichedMessages: ChatMessage[] = [];
    const editor = vscode.window.activeTextEditor;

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

      const systemPrompt = `Tu es l'assistant de code d'Alexis AMZ dans son IDE (AgentRouter).
Tu as accès en temps réel au fichier ouvert et à l'état de l'éditeur.

CONTEXTE ACTIF :
- Projet : ${workspaceName}
- Fichier affiché : ${relativePath} (${doc.lineCount} lignes, langage: ${doc.languageId})
- Ligne curseur : ${cursorLine}
${selection.trim().length > 0 ? `- Sélection active :\n\`\`\`${doc.languageId}\n${selection}\n\`\`\`\n` : ""}
- Onglets ouverts : ${openTabs.join(", ")}

CONTENU DU FICHIER EN COURS (${relativePath}) :
\`\`\`${doc.languageId}
${fileContent}
\`\`\`

DIRECTIVES :
1. Réponds directement, factuellement et sans verbiage inutile en français.
2. Pas de monologue de réflexion interne, va droit à la réponse.
3. Rédige le code dans des blocs markdown avec le langage approprié.`;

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
        error: err.message || "Erreur de communication",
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
  <title>AgentRouter</title>
  <style>
    :root {
      --bg: var(--vscode-sideBar-background);
      --fg: var(--vscode-sideBar-foreground, var(--vscode-foreground));
      --fg-subtle: var(--vscode-descriptionForeground, #8b949e);
      --border: var(--vscode-sideBar-border, var(--vscode-panel-border, rgba(255, 255, 255, 0.08)));
      --input-bg: var(--vscode-input-background, #1e1e1e);
      --input-fg: var(--vscode-input-foreground, #cccccc);
      --input-border: var(--vscode-input-border, transparent);
      --focus-border: var(--vscode-focusBorder, #007fd4);
      --editor-bg: var(--vscode-editor-background, #1e1e1e);
      --hover-bg: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.08));
      --btn-bg: var(--vscode-button-background, #0e639c);
      --btn-fg: var(--vscode-button-foreground, #ffffff);
      --font-body: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      --font-mono: var(--vscode-editor-font-family, "SF Mono", Menlo, Consolas, monospace);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: var(--font-body);
      color: var(--fg);
      background-color: var(--bg);
      font-size: 13px;
      line-height: 1.45;
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
      -webkit-font-smoothing: antialiased;
    }

    /* En-tête sobre 34px façon VS Code natif */
    .toolbar {
      height: 35px;
      padding: 0 10px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-shrink: 0;
      background: var(--bg);
    }

    .model-select {
      background: transparent;
      border: 1px solid transparent;
      color: var(--fg);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 600;
      padding: 3px 6px;
      border-radius: 4px;
      outline: none;
      cursor: pointer;
      max-width: 170px;
      text-overflow: ellipsis;
      white-space: nowrap;
      overflow: hidden;
    }

    .model-select:hover, .model-select:focus {
      background: var(--hover-bg);
      border-color: var(--border);
    }

    .toolbar-actions {
      display: flex;
      align-items: center;
      gap: 2px;
    }

    .tool-btn {
      width: 26px;
      height: 26px;
      border-radius: 4px;
      border: none;
      background: transparent;
      color: var(--fg-subtle);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 0.1s ease, color 0.1s ease;
    }

    .tool-btn:hover {
      background: var(--hover-bg);
      color: var(--fg);
    }

    .tool-btn svg {
      width: 14px;
      height: 14px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.6;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    /* Tiroir compact d'état */
    .status-drawer {
      border-bottom: 1px solid var(--border);
      background: rgba(0, 0, 0, 0.15);
      padding: 8px 12px;
      font-size: 11px;
      display: none;
      flex-shrink: 0;
    }

    .drawer-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 3px 0;
      color: var(--fg-subtle);
    }

    .drawer-tag {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 5px;
      border-radius: 3px;
    }

    .tag-ok { color: #4ade80; }
    .tag-warn { color: #facc15; }

    /* Zone des messages de discussion */
    .message-stream {
      flex: 1;
      overflow-y: auto;
      padding: 12px 10px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .empty-state {
      margin: auto 0;
      text-align: center;
      padding: 16px 8px;
    }

    .empty-title {
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 4px;
    }

    .empty-sub {
      font-size: 11.5px;
      color: var(--fg-subtle);
      margin-bottom: 14px;
      line-height: 1.4;
    }

    .suggestions {
      display: flex;
      flex-direction: column;
      gap: 6px;
      text-align: left;
    }

    .suggestion-item {
      padding: 7px 10px;
      background: var(--hover-bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      color: var(--fg);
      font-size: 11.5px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      transition: border-color 0.1s ease;
    }

    .suggestion-item:hover {
      border-color: var(--focus-border);
    }

    .msg-block {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .msg-header {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
      color: var(--fg-subtle);
    }

    .user-pill {
      color: var(--fg);
    }

    .msg-content {
      font-size: 12.5px;
      line-height: 1.5;
      color: var(--fg);
      word-break: break-word;
    }

    .user-msg .msg-content {
      background: var(--hover-bg);
      padding: 8px 10px;
      border-radius: 6px;
    }

    .file-ref {
      font-size: 10px;
      color: var(--fg-subtle);
      background: rgba(255, 255, 255, 0.05);
      padding: 1px 5px;
      border-radius: 3px;
      margin-top: 3px;
      display: inline-block;
    }

    /* Blocs de code sobres */
    .code-container {
      margin: 8px 0;
      border: 1px solid var(--border);
      border-radius: 6px;
      overflow: hidden;
      background: var(--editor-bg);
    }

    .code-top {
      height: 26px;
      padding: 0 8px;
      background: rgba(255, 255, 255, 0.03);
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 10.5px;
      color: var(--fg-subtle);
    }

    .code-btns {
      display: flex;
      gap: 4px;
    }

    .code-btn {
      background: transparent;
      border: none;
      color: var(--fg-subtle);
      font-size: 10.5px;
      cursor: pointer;
      padding: 2px 4px;
      border-radius: 3px;
    }

    .code-btn:hover {
      background: var(--hover-bg);
      color: var(--fg);
    }

    pre code {
      display: block;
      padding: 8px 10px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.45;
      overflow-x: auto;
      color: var(--fg);
    }

    /* Curseur clignotant de frappe */
    .cursor-blink {
      display: inline-block;
      width: 6px;
      height: 13px;
      vertical-align: middle;
      background: var(--fg);
      margin-left: 2px;
      animation: blink 1s step-start infinite;
    }

    @keyframes blink { 50% { opacity: 0; } }

    /* Zone de saisie ancrée en bas */
    .input-dock {
      padding: 8px 10px 10px 10px;
      border-top: 1px solid var(--border);
      background: var(--bg);
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .context-pill {
      display: inline-flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11px;
      color: var(--fg-subtle);
      background: var(--hover-bg);
      padding: 3px 8px;
      border-radius: 4px;
      max-width: 100%;
    }

    .context-left {
      display: flex;
      align-items: center;
      gap: 5px;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    .active-dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: #4ade80;
      flex-shrink: 0;
    }

    .context-toggle-btn {
      background: transparent;
      border: none;
      color: var(--fg-subtle);
      cursor: pointer;
      font-size: 10px;
      padding: 0 2px;
    }

    .context-toggle-btn:hover {
      color: var(--fg);
    }

    .input-wrapper {
      position: relative;
      display: flex;
      align-items: flex-end;
      background: var(--input-bg);
      border: 1px solid var(--input-border);
      border-radius: 6px;
      padding: 5px 6px;
    }

    .input-wrapper:focus-within {
      border-color: var(--focus-border);
    }

    textarea.prompt-box {
      width: 100%;
      background: transparent;
      border: none;
      outline: none;
      color: var(--input-fg);
      font-family: inherit;
      font-size: 12.5px;
      line-height: 1.4;
      resize: none;
      max-height: 120px;
      padding: 2px;
    }

    .send-icon-btn {
      width: 24px;
      height: 24px;
      border-radius: 4px;
      background: transparent;
      border: none;
      color: var(--fg-subtle);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }

    .send-icon-btn:hover:not(:disabled) {
      color: var(--fg);
      background: var(--hover-bg);
    }

    .send-icon-btn:disabled {
      opacity: 0.3;
      cursor: not-allowed;
    }

    .send-icon-btn svg {
      width: 13px;
      height: 13px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
  </style>
</head>
<body>
  <!-- Barre d'outils supérieure épurée -->
  <div class="toolbar">
    <select class="model-select" id="modelSelect">
      <option value="gpt-6-astra">GPT 6 Astra</option>
      <option value="claude-opus-5">Claude Opus 5</option>
      <option value="claude-opus-4-8">Claude Opus 4.8</option>
      <option value="deepseek-v4-flash">DeepSeek V4 Flash</option>
      <option value="gpt-5.6-sol">GPT 5.6 Sol</option>
      <option value="glm-5.3">GLM 5.3</option>
    </select>
    <div class="toolbar-actions">
      <button class="tool-btn" id="btnToggleDrawer" title="Statut & Quotas">
        <svg viewBox="0 0 24 24"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
      </button>
      <button class="tool-btn" id="btnCheckIn" title="Bonus Quotidien (+25 $)">
        <svg viewBox="0 0 24 24"><polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/></svg>
      </button>
      <button class="tool-btn" id="btnKey" title="Clé API">
        <svg viewBox="0 0 24 24"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>
      </button>
      <button class="tool-btn" id="btnClear" title="Nouvelle discussion">
        <svg viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
      </button>
    </div>
  </div>

  <!-- Tiroir de diagnostic rétractable -->
  <div class="status-drawer" id="statusDrawer">
    <div class="drawer-row">
      <span>gpt-6-astra (/v1/responses)</span>
      <span class="drawer-tag tag-ok" id="status-gpt-6-astra">Disponible</span>
    </div>
    <div class="drawer-row">
      <span>claude-opus-5 (/v1/chat/completions)</span>
      <span class="drawer-tag tag-ok" id="status-claude-opus-5">Disponible</span>
    </div>
    <div class="drawer-row">
      <span>deepseek-v4-flash (Secours)</span>
      <span class="drawer-tag tag-ok" id="status-deepseek-v4-flash">Actif</span>
    </div>
    <div style="margin-top: 6px; display: flex; justify-content: flex-end;">
      <button class="code-btn" id="btnRefreshQuotas" style="font-size: 10px;">Actualiser les statuts</button>
    </div>
  </div>

  <!-- Fil des messages -->
  <div class="message-stream" id="messageStream">
    <div class="empty-state" id="emptyState">
      <div class="empty-title">AgentRouter</div>
      <div class="empty-sub">Posez une question sur le code ouvert devant vous.</div>
      <div class="suggestions">
        <div class="suggestion-item" data-prompt="Explique le code du fichier actif étape par étape">
          <span>Expliquer le fichier actif</span>
          <span style="color: var(--fg-subtle);">→</span>
        </div>
        <div class="suggestion-item" data-prompt="Analyse ce fichier, détecte les anomalies et optimise le code">
          <span>Optimiser et corriger le code</span>
          <span style="color: var(--fg-subtle);">→</span>
        </div>
        <div class="suggestion-item" data-prompt="Rédige des tests unitaires complets pour ce fichier">
          <span>Générer des tests unitaires</span>
          <span style="color: var(--fg-subtle);">→</span>
        </div>
      </div>
    </div>
  </div>

  <!-- Barre de saisie inférieure sobre -->
  <div class="input-dock">
    <div class="context-pill" id="contextPill" style="display: none;">
      <div class="context-left">
        <div class="active-dot"></div>
        <span id="contextText">Fichier actif</span>
      </div>
      <button class="context-toggle-btn" id="btnToggleContext" title="Activer ou désactiver l'envoi du code">Inclure</button>
    </div>
    <div class="input-wrapper">
      <textarea class="prompt-box" id="promptBox" rows="1" placeholder="Demander à AgentRouter..."></textarea>
      <button class="send-icon-btn" id="btnSend" title="Envoyer (Entrée)">
        <svg viewBox="0 0 24 24"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
      </button>
    </div>
  </div>

  <script>
    const vscode = acquireVsCodeApi();

    const modelSelect = document.getElementById("modelSelect");
    const btnToggleDrawer = document.getElementById("btnToggleDrawer");
    const statusDrawer = document.getElementById("statusDrawer");
    const btnRefreshQuotas = document.getElementById("btnRefreshQuotas");
    const btnCheckIn = document.getElementById("btnCheckIn");
    const btnKey = document.getElementById("btnKey");
    const btnClear = document.getElementById("btnClear");
    const messageStream = document.getElementById("messageStream");
    const emptyState = document.getElementById("emptyState");
    const contextPill = document.getElementById("contextPill");
    const contextText = document.getElementById("contextText");
    const btnToggleContext = document.getElementById("btnToggleContext");
    const promptBox = document.getElementById("promptBox");
    const btnSend = document.getElementById("btnSend");

    let isStreaming = false;
    let currentAssistantBlock = null;
    let currentRaw = "";
    let activeCtx = null;
    let includeActiveFile = true;
    let chatHistory = [];

    const FENCE = String.fromCharCode(96, 96, 96);

    // Initialisation
    vscode.postMessage({ type: "init" });

    btnToggleDrawer.addEventListener("click", () => {
      statusDrawer.style.display = statusDrawer.style.display === "block" ? "none" : "block";
    });

    btnRefreshQuotas.addEventListener("click", () => {
      vscode.postMessage({ type: "checkAllQuotas" });
    });

    btnCheckIn.addEventListener("click", () => {
      vscode.postMessage({ type: "checkIn" });
    });

    btnKey.addEventListener("click", () => {
      const key = prompt("Clé API AgentRouter (sk-...) :");
      if (key) {
        vscode.postMessage({ type: "saveApiKey", apiKey: key });
      }
    });

    btnToggleContext.addEventListener("click", () => {
      includeActiveFile = !includeActiveFile;
      btnToggleContext.textContent = includeActiveFile ? "Inclure" : "Ignorer";
      btnToggleContext.style.opacity = includeActiveFile ? "1" : "0.5";
    });

    btnClear.addEventListener("click", () => {
      chatHistory = [];
      messageStream.innerHTML = "";
      messageStream.appendChild(emptyState);
      emptyState.style.display = "block";
    });

    modelSelect.addEventListener("change", (e) => {
      vscode.postMessage({ type: "changeModel", model: e.target.value });
    });

    document.querySelectorAll(".suggestion-item").forEach(item => {
      item.addEventListener("click", () => {
        const prompt = item.getAttribute("data-prompt");
        if (prompt) submitMessage(prompt);
      });
    });

    promptBox.addEventListener("input", () => {
      promptBox.style.height = "auto";
      promptBox.style.height = Math.min(promptBox.scrollHeight, 120) + "px";
    });

    promptBox.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submitMessage();
      }
    });

    btnSend.addEventListener("click", () => {
      if (isStreaming) {
        vscode.postMessage({ type: "abortStream" });
      } else {
        submitMessage();
      }
    });

    function submitMessage(forced) {
      const text = (forced || promptBox.value).trim();
      if (!text || isStreaming) return;

      emptyState.style.display = "none";

      let fileTag = "";
      if (includeActiveFile && activeCtx && activeCtx.hasActiveFile) {
        fileTag = activeCtx.fileName;
        if (activeCtx.hasSelection) {
          fileTag += " (" + activeCtx.selectionLines + " lignes)";
        }
      }

      appendUserMsg(text, fileTag);
      chatHistory.push({ role: "user", content: text });

      promptBox.value = "";
      promptBox.style.height = "auto";

      currentAssistantBlock = appendAssistantMsg();
      currentRaw = "";

      isStreaming = true;
      btnSend.innerHTML = '<span style="font-size: 11px;">■</span>';

      vscode.postMessage({
        type: "chatMessage",
        messages: chatHistory,
        model: modelSelect.value,
        includeActiveFile: includeActiveFile
      });
    }

    function appendUserMsg(text, fileTag) {
      const block = document.createElement("div");
      block.className = "msg-block user-msg";

      const header = document.createElement("div");
      header.className = "msg-header";
      header.innerHTML = '<span class="user-pill">Vous</span>';
      if (fileTag) {
        header.innerHTML += '<span class="file-ref">' + fileTag + '</span>';
      }
      block.appendChild(header);

      const content = document.createElement("div");
      content.className = "msg-content";
      content.textContent = text;
      block.appendChild(content);

      messageStream.appendChild(block);
      messageStream.scrollTop = messageStream.scrollHeight;
    }

    function appendAssistantMsg() {
      const block = document.createElement("div");
      block.className = "msg-block assistant-msg";

      const header = document.createElement("div");
      header.className = "msg-header";
      header.textContent = modelSelect.options[modelSelect.selectedIndex].text;
      block.appendChild(header);

      const content = document.createElement("div");
      content.className = "msg-content";
      content.innerHTML = '<span class="cursor-blink"></span>';
      block.appendChild(content);

      messageStream.appendChild(block);
      messageStream.scrollTop = messageStream.scrollHeight;
      return content;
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

          const wrap = document.createElement("div");
          wrap.className = "code-container";

          const top = document.createElement("div");
          top.className = "code-top";
          top.innerHTML = "<span>" + lang + "</span>";

          const actions = document.createElement("div");
          actions.className = "code-btns";

          const btnInsert = document.createElement("button");
          btnInsert.className = "code-btn";
          btnInsert.textContent = "Insérer";
          btnInsert.onclick = () => vscode.postMessage({ type: "insertCode", code: codeContent, replace: false });

          const btnCopy = document.createElement("button");
          btnCopy.className = "code-btn";
          btnCopy.textContent = "Copier";
          btnCopy.onclick = () => {
            vscode.postMessage({ type: "copyToClipboard", text: codeContent });
            btnCopy.textContent = "Copié";
            setTimeout(() => { btnCopy.textContent = "Copier"; }, 1500);
          };

          actions.appendChild(btnInsert);
          actions.appendChild(btnCopy);
          top.appendChild(actions);

          const pre = document.createElement("pre");
          const codeEl = document.createElement("code");
          codeEl.textContent = codeContent;
          pre.appendChild(codeEl);

          wrap.appendChild(top);
          wrap.appendChild(pre);
          container.appendChild(wrap);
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
          activeCtx = msg;
          if (msg.hasActiveFile) {
            contextPill.style.display = "inline-flex";
            let label = msg.fileName;
            if (msg.hasSelection) {
              label += " (" + msg.selectionLines + " lignes)";
            } else {
              label += ":" + msg.cursorLine;
            }
            contextText.textContent = label;
          } else {
            contextPill.style.display = "none";
          }
          break;
        }
        case "streamStart": {
          break;
        }
        case "streamChunk": {
          currentRaw += msg.chunk;
          if (currentAssistantBlock) {
            currentAssistantBlock.innerHTML = "";
            currentAssistantBlock.appendChild(renderMarkdown(currentRaw));
            currentAssistantBlock.innerHTML += '<span class="cursor-blink"></span>';
            messageStream.scrollTop = messageStream.scrollHeight;
          }
          break;
        }
        case "streamDone": {
          isStreaming = false;
          btnSend.innerHTML = '<svg viewBox="0 0 24 24"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';
          if (currentAssistantBlock) {
            currentAssistantBlock.innerHTML = "";
            currentAssistantBlock.appendChild(renderMarkdown(currentRaw));
            chatHistory.push({ role: "assistant", content: currentRaw });
          }
          break;
        }
        case "streamError": {
          isStreaming = false;
          btnSend.innerHTML = '<svg viewBox="0 0 24 24"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
          if (currentAssistantBlock) {
            currentAssistantBlock.innerHTML += '<div style="color: var(--vscode-errorForeground, #f87171); margin-top: 4px;">Erreur : ' + msg.error + '</div>';
          }
          break;
        }
        case "allQuotasResult": {
          for (const [model, info] of Object.entries(msg.results)) {
            const el = document.getElementById("status-" + model);
            if (el) {
              if (info.available) {
                el.className = "drawer-tag tag-ok";
                el.textContent = "200 OK";
              } else if (info.message.includes("402")) {
                el.className = "drawer-tag tag-warn";
                el.textContent = "Quota 402";
              } else {
                el.className = "drawer-tag";
                el.style.color = "#f87171";
                el.textContent = "Erreur";
              }
            }
          }
          break;
        }
        case "checkInResult": {
          btnCheckIn.style.color = msg.success ? "#4ade80" : "inherit";
          break;
        }
        case "externalPrompt": {
          if (msg.prompt) {
            submitMessage(msg.prompt);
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
