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
          this.sendActiveEditorSelection();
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
          vscode.window.showInformationMessage("Code copié dans le presse-papiers.");
          break;
        }
        case "insertCode": {
          await this.handleInsertCode(data.code, data.replace);
          break;
        }
        case "chatMessage": {
          await this.handleChatMessage(data.messages, data.model);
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

  public sendActiveEditorSelection() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      this.postMessage({ type: "selectionUpdate", hasSelection: false });
      return;
    }

    const selection = editor.selection;
    const selectedText = editor.document.getText(selection);
    const fileName = editor.document.fileName.split("/").pop() || "fichier";

    if (selectedText.trim().length > 0) {
      const lineCount = selection.end.line - selection.start.line + 1;
      this.postMessage({
        type: "selectionUpdate",
        hasSelection: true,
        fileName,
        lineCount,
        text: selectedText,
      });
    } else {
      this.postMessage({
        type: "selectionUpdate",
        hasSelection: false,
        fileName,
      });
    }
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
    vscode.window.showInformationMessage("Code inséré avec succès.");
  }

  private async handleChatMessage(messages: ChatMessage[], model: SupportedModel) {
    this.postMessage({ type: "streamStart" });
    const startTime = Date.now();
    this.abortController = new AbortController();

    try {
      const stream = this.client.streamChat({
        model,
        messages,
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
        error: err.message || "Erreur de communication avec AgentRouter",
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
      --ar-bg: var(--vscode-sideBar-background, #11141a);
      --ar-card: rgba(255, 255, 255, 0.04);
      --ar-card-hover: rgba(255, 255, 255, 0.07);
      --ar-border: var(--vscode-sideBar-border, rgba(255, 255, 255, 0.08));
      --ar-accent: #9146ff;
      --ar-accent-gradient: linear-gradient(135deg, #9146ff 0%, #38bdf8 100%);
      --ar-accent-glow: 0 4px 18px rgba(145, 70, 255, 0.35);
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
      user-select: text;
    }

    /* Top Sticky Header */
    .top-bar {
      padding: 10px 12px;
      border-bottom: 1px solid var(--ar-border);
      background: var(--ar-bg);
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .top-bar-main {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .logo-badge {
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

    .brand-text {
      font-weight: 700;
      font-size: 13px;
      letter-spacing: -0.02em;
    }

    .header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .icon-btn {
      background: transparent;
      border: 1px solid transparent;
      color: var(--ar-text-muted);
      cursor: pointer;
      padding: 4px 6px;
      border-radius: 6px;
      font-size: 12px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
    }

    .icon-btn:hover {
      background: var(--ar-card-hover);
      color: var(--ar-text);
      border-color: var(--ar-border);
    }

    .model-strip {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    select.model-select {
      flex: 1;
      padding: 5px 8px;
      background: rgba(0, 0, 0, 0.28);
      border: 1px solid var(--ar-border);
      border-radius: 6px;
      color: var(--ar-text);
      font-size: 11.5px;
      font-weight: 500;
      outline: none;
    }

    select.model-select:focus {
      border-color: var(--ar-accent);
    }

    /* Collapsible Pools Drawer */
    .pools-drawer {
      background: rgba(0, 0, 0, 0.22);
      border-bottom: 1px solid var(--ar-border);
      padding: 10px 12px;
      font-size: 11.5px;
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
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 4px;
      font-weight: 600;
    }

    .badge-ok { background: rgba(16, 185, 129, 0.15); color: #34d399; }
    .badge-warn { background: rgba(245, 158, 11, 0.15); color: #fbbf24; }
    .badge-err { background: rgba(239, 68, 68, 0.15); color: #f87171; }

    /* Chat Messages Area */
    .chat-container {
      flex: 1;
      overflow-y: auto;
      padding: 14px 12px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .welcome-card {
      background: var(--ar-card);
      border: 1px solid var(--ar-border);
      border-radius: 10px;
      padding: 14px;
      text-align: center;
      margin: auto 0;
    }

    .welcome-title {
      font-size: 13.5px;
      font-weight: 700;
      margin-bottom: 6px;
      color: var(--ar-text);
    }

    .welcome-subtitle {
      font-size: 11.5px;
      color: var(--ar-text-muted);
      margin-bottom: 14px;
    }

    .quick-chips {
      display: flex;
      flex-direction: column;
      gap: 6px;
      text-align: left;
    }

    .chip-btn {
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid var(--ar-border);
      border-radius: 8px;
      padding: 8px 10px;
      font-size: 11.5px;
      color: var(--ar-text);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      transition: all 0.15s ease;
    }

    .chip-btn:hover {
      background: rgba(145, 70, 255, 0.12);
      border-color: rgba(145, 70, 255, 0.35);
      transform: translateX(2px);
    }

    .message-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .message-row.user {
      align-items: flex-end;
    }

    .message-row.assistant {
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
      color: #fff;
      border-bottom-right-radius: 2px;
      box-shadow: 0 2px 10px rgba(145, 70, 255, 0.25);
    }

    .assistant .bubble {
      background: var(--ar-card);
      border: 1px solid var(--ar-border);
      color: var(--ar-text);
      border-bottom-left-radius: 2px;
      width: 100%;
    }

    .context-tag {
      font-size: 10px;
      color: #cbd5e1;
      background: rgba(0, 0, 0, 0.25);
      padding: 2px 6px;
      border-radius: 4px;
      margin-bottom: 6px;
      display: inline-block;
    }

    /* Code block inside bubbles */
    .code-block-wrapper {
      margin: 8px 0;
      background: #090b0e;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 8px;
      overflow: hidden;
    }

    .code-block-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 10px;
      background: rgba(255, 255, 255, 0.04);
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      font-size: 10.5px;
      color: var(--ar-text-muted);
    }

    .code-block-actions {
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

    /* Bottom Input Bar */
    .bottom-bar {
      padding: 10px 12px 14px 12px;
      background: var(--ar-bg);
      border-top: 1px solid var(--ar-border);
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .selection-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: rgba(145, 70, 255, 0.12);
      border: 1px solid rgba(145, 70, 255, 0.28);
      color: #c4b5fd;
      font-size: 10.5px;
      padding: 3px 8px;
      border-radius: 6px;
      cursor: pointer;
      max-width: 100%;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      user-select: none;
    }

    .selection-chip:hover {
      background: rgba(145, 70, 255, 0.2);
    }

    .input-box-wrapper {
      position: relative;
      display: flex;
      align-items: flex-end;
      background: rgba(0, 0, 0, 0.35);
      border: 1px solid var(--ar-border);
      border-radius: 10px;
      padding: 6px 8px;
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .input-box-wrapper:focus-within {
      border-color: var(--ar-accent);
      box-shadow: 0 0 0 2px rgba(145, 70, 255, 0.2);
    }

    textarea.chat-input {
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

    .send-btn {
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

    .send-btn:hover:not(:disabled) {
      transform: scale(1.05);
    }

    .send-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .stop-btn {
      background: var(--ar-danger);
    }
  </style>
</head>
<body>
  <!-- Top Bar -->
  <div class="top-bar">
    <div class="top-bar-main">
      <div class="brand">
        <div class="logo-badge">AR</div>
        <div>
          <div class="brand-text">AgentRouter</div>
        </div>
      </div>
      <div class="header-actions">
        <button class="icon-btn" id="btnTogglePools" title="Santé des Pools & Bonus">⚡ Pools</button>
        <button class="icon-btn" id="btnCheckIn" title="Bonus quotidien (+25 $)">🎁 +25$</button>
        <button class="icon-btn" id="btnClearChat" title="Nouvelle discussion">🧹</button>
      </div>
    </div>
    <div class="model-strip">
      <select class="model-select" id="modelSelect">
        <option value="gpt-6-astra">GPT 6 Astra (OpenAI Responses)</option>
        <option value="claude-opus-5">Claude Opus 5</option>
        <option value="claude-opus-4-8">Claude Opus 4.8</option>
        <option value="deepseek-v4-flash">DeepSeek V4 Flash</option>
        <option value="gpt-5.6-sol">GPT 5.6 Sol</option>
        <option value="glm-5.3">GLM 5.3</option>
      </select>
    </div>
  </div>

  <!-- Collapsible Pools & Quotas Drawer -->
  <div class="pools-drawer" id="poolsDrawer">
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
      <button class="icon-btn" id="btnRefreshQuotas" style="flex: 1; border: 1px solid var(--ar-border);">↻ Actualiser</button>
      <button class="icon-btn" id="btnSettingsKey" style="flex: 1; border: 1px solid var(--ar-border);">🔑 Clé API</button>
    </div>
  </div>

  <!-- Chat History -->
  <div class="chat-container" id="chatContainer">
    <div class="welcome-card" id="welcomeCard">
      <div class="welcome-title">Bienvenue sur AgentRouter</div>
      <div class="welcome-subtitle">Modèles haute performance connectés directement à ton éditeur.</div>
      <div class="quick-chips">
        <button class="chip-btn" data-prompt="Explique pas à pas ce fichier ou ce bloc de code">
          💡 Expliquer le code actuel
        </button>
        <button class="chip-btn" data-prompt="Trouve les bugs, cas limites et optimise les performances de ce code">
          🚀 Optimiser et débugger
        </button>
        <button class="chip-btn" data-prompt="Rédige des tests unitaires complets et robustes pour ce code">
          🧪 Générer des tests unitaires
        </button>
      </div>
    </div>
  </div>

  <!-- Bottom Input Bar -->
  <div class="bottom-bar">
    <div class="selection-chip" id="selectionChip" style="display: none;">
      <span>📄</span>
      <span id="selectionTextLabel">Sélection active (0 lignes)</span>
    </div>
    <div class="input-box-wrapper">
      <textarea class="chat-input" id="chatInput" rows="1" placeholder="Demander à AgentRouter... (Entrée pour envoyer)"></textarea>
      <button class="send-btn" id="btnSend" title="Envoyer">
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
    const poolsDrawer = document.getElementById("poolsDrawer");
    const btnRefreshQuotas = document.getElementById("btnRefreshQuotas");
    const btnCheckIn = document.getElementById("btnCheckIn");
    const btnClearChat = document.getElementById("btnClearChat");
    const btnSettingsKey = document.getElementById("btnSettingsKey");
    const chatContainer = document.getElementById("chatContainer");
    const welcomeCard = document.getElementById("welcomeCard");
    const selectionChip = document.getElementById("selectionChip");
    const selectionTextLabel = document.getElementById("selectionTextLabel");
    const chatInput = document.getElementById("chatInput");
    const btnSend = document.getElementById("btnSend");

    let isStreaming = false;
    let currentAssistantBubble = null;
    let currentRawResponse = "";
    let activeSelection = null;
    let conversationHistory = [];

    // Init
    vscode.postMessage({ type: "init" });

    // Events
    btnTogglePools.addEventListener("click", () => {
      poolsDrawer.style.display = poolsDrawer.style.display === "block" ? "none" : "block";
    });

    btnRefreshQuotas.addEventListener("click", () => {
      vscode.postMessage({ type: "checkAllQuotas" });
    });

    btnCheckIn.addEventListener("click", () => {
      vscode.postMessage({ type: "checkIn" });
    });

    btnSettingsKey.addEventListener("click", () => {
      const key = prompt("Entre ta clé API AgentRouter (sk-...) :");
      if (key) {
        vscode.postMessage({ type: "saveApiKey", apiKey: key });
      }
    });

    btnClearChat.addEventListener("click", () => {
      conversationHistory = [];
      chatContainer.innerHTML = "";
      chatContainer.appendChild(welcomeCard);
      welcomeCard.style.display = "block";
    });

    modelSelect.addEventListener("change", (e) => {
      vscode.postMessage({ type: "changeModel", model: e.target.value });
    });

    document.querySelectorAll(".chip-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const prompt = btn.getAttribute("data-prompt");
        if (prompt) {
          sendUserMessage(prompt);
        }
      });
    });

    chatInput.addEventListener("input", () => {
      chatInput.style.height = "auto";
      chatInput.style.height = Math.min(chatInput.scrollHeight, 140) + "px";
    });

    chatInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendUserMessage();
      }
    });

    btnSend.addEventListener("click", () => {
      if (isStreaming) {
        vscode.postMessage({ type: "abortStream" });
      } else {
        sendUserMessage();
      }
    });

    const FENCE = String.fromCharCode(96, 96, 96);

    function sendUserMessage(forcedText) {
      const text = (forcedText || chatInput.value).trim();
      if (!text || isStreaming) return;

      welcomeCard.style.display = "none";

      let promptWithContext = text;
      let contextNote = "";
      if (activeSelection && activeSelection.hasSelection && activeSelection.text) {
        promptWithContext = text + "\\n\\n" + FENCE + "\\n// " + activeSelection.fileName + " (lignes sélectionnées)\\n" + activeSelection.text + "\\n" + FENCE;
        contextNote = activeSelection.fileName + " (" + activeSelection.lineCount + " lignes)";
      }

      appendMessageRow("user", text, contextNote);
      conversationHistory.push({ role: "user", content: promptWithContext });

      chatInput.value = "";
      chatInput.style.height = "auto";

      currentAssistantBubble = appendMessageRow("assistant", "");
      currentRawResponse = "";

      isStreaming = true;
      btnSend.classList.add("stop-btn");
      btnSend.innerHTML = "■";

      vscode.postMessage({
        type: "chatMessage",
        messages: conversationHistory,
        model: modelSelect.value
      });
    }

    function appendMessageRow(role, initialText, contextNote) {
      const row = document.createElement("div");
      row.className = "message-row " + role;

      if (contextNote) {
        const tag = document.createElement("span");
        tag.className = "context-tag";
        tag.textContent = "📄 " + contextNote;
        row.appendChild(tag);
      }

      const bubble = document.createElement("div");
      bubble.className = "bubble";
      bubble.textContent = initialText;
      row.appendChild(bubble);

      chatContainer.appendChild(row);
      chatContainer.scrollTop = chatContainer.scrollHeight;
      return bubble;
    }

    function formatMarkdown(text) {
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

          const block = document.createElement("div");
          block.className = "code-block-wrapper";

          const header = document.createElement("div");
          header.className = "code-block-header";
          header.innerHTML = "<span>" + lang + "</span>";

          const actions = document.createElement("div");
          actions.className = "code-block-actions";

          const btnInsert = document.createElement("button");
          btnInsert.className = "code-action-btn";
          btnInsert.textContent = "Insérer";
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

          block.appendChild(header);
          block.appendChild(pre);
          container.appendChild(block);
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
        case "selectionUpdate": {
          activeSelection = msg;
          if (msg.hasSelection) {
            selectionChip.style.display = "inline-flex";
            selectionTextLabel.textContent = msg.fileName + " (" + msg.lineCount + " lignes sélectionnées)";
          } else {
            selectionChip.style.display = "none";
          }
          break;
        }
        case "streamStart": {
          break;
        }
        case "streamChunk": {
          currentRawResponse += msg.chunk;
          if (currentAssistantBubble) {
            currentAssistantBubble.innerHTML = "";
            currentAssistantBubble.appendChild(formatMarkdown(currentRawResponse));
            chatContainer.scrollTop = chatContainer.scrollHeight;
          }
          break;
        }
        case "streamDone": {
          isStreaming = false;
          btnSend.classList.remove("stop-btn");
          btnSend.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
          if (currentRawResponse) {
            conversationHistory.push({ role: "assistant", content: currentRawResponse });
          }
          break;
        }
        case "streamError": {
          isStreaming = false;
          btnSend.classList.remove("stop-btn");
          btnSend.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
          if (currentAssistantBubble) {
            currentAssistantBubble.innerHTML += "<div style='color: var(--ar-danger); margin-top: 6px;'>[Erreur : " + msg.error + "]</div>";
          }
          break;
        }
        case "allQuotasChecking": {
          document.querySelectorAll("[id^='status-']").forEach(el => {
            el.className = "pool-badge badge-warn";
            el.textContent = "Test...";
          });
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
            if (msg.contextCode) {
              activeSelection = {
                hasSelection: true,
                fileName: "sélection",
                lineCount: msg.contextCode.split("\\n").length,
                text: msg.contextCode
              };
            }
            sendUserMessage(msg.prompt);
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
