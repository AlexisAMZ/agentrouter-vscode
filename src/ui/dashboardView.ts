import * as vscode from "vscode";
import type { AgentRouterClient } from "../api/client";
import type { SupportedModel } from "../types";

export class AgentRouterDashboardProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "agentrouter.dashboard";
  private _view?: vscode.WebviewView;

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
          break;
        }
        case "changeModel": {
          await this.setActiveModel(data.model);
          this.postMessage({ type: "modelChanged", model: data.model });
          vscode.window.showInformationMessage(`AgentRouter : Modèle basculé sur ${data.model}`);
          break;
        }
        case "checkQuota": {
          this.postMessage({ type: "quotaChecking", model: data.model });
          const res = await this.client.checkQuota(data.model);
          this.postMessage({
            type: "quotaResult",
            model: data.model,
            available: res.available,
            message: res.message,
          });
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
        case "testPrompt": {
          await this.handleTestPrompt(data.prompt, data.model);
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
          vscode.window.showInformationMessage("Réponse copiée dans le presse-papiers.");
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

  private async handleTestPrompt(prompt: string, model: SupportedModel) {
    this.postMessage({ type: "promptStart" });
    const startTime = Date.now();
    try {
      const stream = this.client.streamChat({
        model,
        messages: [{ role: "user", content: prompt }],
      });
      for await (const chunk of stream) {
        this.postMessage({ type: "promptChunk", chunk });
      }
      const durationMs = Date.now() - startTime;
      this.postMessage({ type: "promptDone", durationMs });
    } catch (err: any) {
      this.postMessage({ type: "promptError", error: err.message || "Erreur de génération" });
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
  <title>AgentRouter Control Center</title>
  <style>
    :root {
      --ar-bg: var(--vscode-editor-background, #0a0c10);
      --ar-surface: var(--vscode-sideBar-background, #12161f);
      --ar-card: rgba(255, 255, 255, 0.035);
      --ar-card-hover: rgba(255, 255, 255, 0.06);
      --ar-border: var(--vscode-panel-border, rgba(255, 255, 255, 0.08));
      --ar-border-active: rgba(145, 70, 255, 0.4);
      --ar-accent: #9146ff;
      --ar-accent-gradient: linear-gradient(135deg, #9146ff 0%, #38bdf8 100%);
      --ar-accent-glow: 0 4px 20px rgba(145, 70, 255, 0.28);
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
      padding: 16px 14px;
      font-size: 13px;
      line-height: 1.5;
      letter-spacing: -0.01em;
      -webkit-font-smoothing: antialiased;
    }

    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 18px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--ar-border);
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .logo-badge {
      width: 30px;
      height: 30px;
      border-radius: 9px;
      background: var(--ar-accent-gradient);
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      color: #ffffff;
      font-size: 13px;
      box-shadow: var(--ar-accent-glow);
      user-select: none;
    }

    .title {
      font-size: 13.5px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: var(--ar-text);
    }

    .version-pill {
      font-size: 9.5px;
      font-weight: 600;
      color: #a78bfa;
      background: rgba(167, 139, 250, 0.12);
      padding: 1px 6px;
      border-radius: 999px;
      display: inline-block;
      margin-left: 4px;
    }

    .connection-badge {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--ar-text-muted);
      background: rgba(255, 255, 255, 0.03);
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--ar-border);
    }

    .status-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background-color: var(--ar-success);
      box-shadow: 0 0 8px var(--ar-success);
    }

    .section {
      background: var(--ar-card);
      border: 1px solid var(--ar-border);
      border-radius: 12px;
      padding: 14px;
      margin-bottom: 14px;
      backdrop-filter: blur(12px);
      transition: border-color 0.15s ease, background-color 0.15s ease;
    }

    .section:hover {
      border-color: rgba(255, 255, 255, 0.12);
      background-color: var(--ar-card-hover);
    }

    .section-title {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--ar-text-muted);
      margin-bottom: 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .select-wrapper {
      position: relative;
    }

    select, input[type="text"], input[type="password"], textarea {
      width: 100%;
      padding: 9px 12px;
      background: rgba(0, 0, 0, 0.35);
      border: 1px solid var(--ar-border);
      border-radius: 8px;
      color: var(--ar-text);
      font-family: inherit;
      font-size: 12.5px;
      outline: none;
      transition: all 0.15s ease;
    }

    select:focus, input:focus, textarea:focus {
      border-color: var(--ar-accent);
      box-shadow: 0 0 0 2px rgba(145, 70, 255, 0.2);
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      width: 100%;
      padding: 9px 14px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      border: none;
      transition: all 0.18s cubic-bezier(0.16, 1, 0.3, 1);
      user-select: none;
    }

    .btn-primary {
      background: var(--ar-accent-gradient);
      color: #ffffff;
      box-shadow: 0 4px 14px rgba(145, 70, 255, 0.32);
    }

    .btn-primary:hover:not(:disabled) {
      filter: brightness(1.08);
      transform: translateY(-1px);
      box-shadow: 0 6px 18px rgba(145, 70, 255, 0.45);
    }

    .btn-secondary {
      background: rgba(255, 255, 255, 0.06);
      color: var(--ar-text);
      border: 1px solid var(--ar-border);
    }

    .btn-secondary:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.1);
      border-color: rgba(255, 255, 255, 0.18);
    }

    .btn:active:not(:disabled) {
      transform: translateY(0);
    }

    .btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
      transform: none;
    }

    .pool-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 9px 0;
      border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    }

    .pool-item:last-child {
      border-bottom: none;
    }

    .pool-name {
      font-weight: 600;
      font-size: 12.5px;
      font-family: var(--font-mono);
      letter-spacing: -0.01em;
    }

    .pool-status {
      font-size: 10.5px;
      padding: 3px 8px;
      border-radius: 6px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    .status-ok { background: rgba(16, 185, 129, 0.12); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.25); }
    .status-warn { background: rgba(245, 158, 11, 0.12); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.25); }
    .status-err { background: rgba(239, 68, 68, 0.12); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.25); }

    .test-output-box {
      margin-top: 10px;
      display: none;
    }

    .test-output-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 6px;
      font-size: 11px;
      color: var(--ar-text-muted);
    }

    .test-output-actions {
      display: flex;
      gap: 8px;
    }

    .link-action {
      background: none;
      border: none;
      color: #a78bfa;
      font-size: 11px;
      cursor: pointer;
      text-decoration: underline;
      padding: 0;
    }

    .link-action:hover {
      color: #c4b5fd;
    }

    .test-output {
      padding: 11px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.45);
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.55;
      white-space: pre-wrap;
      max-height: 220px;
      overflow-y: auto;
      border: 1px solid var(--ar-border);
      color: var(--ar-text);
    }

    .toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-top: 10px;
      padding-top: 10px;
      border-top: 1px solid rgba(255, 255, 255, 0.05);
      cursor: pointer;
      user-select: none;
    }

    .switch {
      position: relative;
      display: inline-block;
      width: 36px;
      height: 20px;
    }

    .switch input {
      opacity: 0;
      width: 0;
      height: 0;
    }

    .slider {
      position: absolute;
      cursor: pointer;
      top: 0; left: 0; right: 0; bottom: 0;
      background-color: rgba(255, 255, 255, 0.15);
      transition: .2s;
      border-radius: 34px;
    }

    .slider:before {
      position: absolute;
      content: "";
      height: 14px;
      width: 14px;
      left: 3px;
      bottom: 3px;
      background-color: white;
      transition: .2s;
      border-radius: 50%;
    }

    input:checked + .slider {
      background: var(--ar-accent-gradient);
    }

    input:checked + .slider:before {
      transform: translateX(16px);
    }

    .refresh-icon {
      cursor: pointer;
      font-size: 13px;
      color: var(--ar-text-muted);
      transition: transform 0.35s cubic-bezier(0.16, 1, 0.3, 1), color 0.15s ease;
      display: inline-block;
    }

    .refresh-icon:hover {
      color: var(--ar-text);
      transform: rotate(180deg);
    }

    .footer-links {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 12px;
      margin-top: 16px;
      font-size: 11px;
      color: var(--ar-text-muted);
    }

    .footer-links a {
      color: var(--ar-text-muted);
      text-decoration: none;
      transition: color 0.15s ease;
    }

    .footer-links a:hover {
      color: var(--ar-text);
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <div class="logo-badge">AR</div>
      <div>
        <div class="title">AgentRouter <span class="version-pill">v1.0</span></div>
        <div style="font-size: 10px; color: var(--ar-text-muted);">Passerelle LLM Native IDE</div>
      </div>
    </div>
    <div class="connection-badge">
      <span class="status-dot"></span>
      <span id="connectionStatus">Actif</span>
    </div>
  </div>

  <!-- Active Model Selector -->
  <div class="section">
    <div class="section-title">Modèle Actif</div>
    <select id="modelSelector">
      <option value="gpt-6-astra">GPT 6 Astra (OpenAI Responses)</option>
      <option value="claude-opus-5">Claude Opus 5</option>
      <option value="claude-opus-4-8">Claude Opus 4.8</option>
      <option value="deepseek-v4-flash">DeepSeek V4 Flash</option>
      <option value="gpt-5.6-sol">GPT 5.6 Sol</option>
      <option value="glm-5.3">GLM 5.3</option>
    </select>
  </div>

  <!-- Real-Time Pool Health -->
  <div class="section">
    <div class="section-title">
      <span>Santé des Pools</span>
      <span class="refresh-icon" id="btnRefreshQuotas" title="Tester tous les quotas">↻</span>
    </div>
    <div class="pool-item">
      <div>
        <div class="pool-name">gpt-6-astra</div>
        <div style="font-size: 10px; color: var(--ar-text-muted);">Responses API (/v1/responses)</div>
      </div>
      <span class="pool-status status-ok" id="status-gpt-6-astra">Disponible</span>
    </div>
    <div class="pool-item">
      <div>
        <div class="pool-name">claude-opus-5</div>
        <div style="font-size: 10px; color: var(--ar-text-muted);">Chat Completions (/v1/chat/completions)</div>
      </div>
      <span class="pool-status status-ok" id="status-claude-opus-5">Disponible</span>
    </div>
    <div class="pool-item">
      <div>
        <div class="pool-name">deepseek-v4-flash</div>
        <div style="font-size: 10px; color: var(--ar-text-muted);">Secours illimité</div>
      </div>
      <span class="pool-status status-ok" id="status-deepseek-v4-flash">Actif</span>
    </div>

    <!-- Auto-fallback toggle -->
    <div class="toggle-row" id="toggleFallbackRow">
      <div>
        <div style="font-size: 11.5px; font-weight: 600;">Fallback automatique</div>
        <div style="font-size: 10px; color: var(--ar-text-muted);">Bascule sur DeepSeek si quota 402</div>
      </div>
      <label class="switch">
        <input type="checkbox" id="fallbackToggle" checked>
        <span class="slider"></span>
      </label>
    </div>
  </div>

  <!-- Daily Bonus Check-in -->
  <div class="section">
    <div class="section-title">Bonus Quotidien (+25 $)</div>
    <p style="font-size: 11.5px; color: var(--ar-text-muted); margin-bottom: 11px;">
      Crédite ton compte journalier directement depuis l'éditeur.
    </p>
    <button class="btn btn-primary" id="btnCheckIn">
      🎁 Réclamer mes +25 $
    </button>
  </div>

  <!-- Quick Prompt Sandbox -->
  <div class="section">
    <div class="section-title">Bac à Sable de Test</div>
    <textarea id="promptInput" rows="2" placeholder="Écris un prompt pour tester la latence et le streaming..."></textarea>
    <button class="btn btn-secondary" id="btnSendPrompt" style="margin-top: 8px;">
      ⚡ Lancer le test en streaming
    </button>
    <div class="test-output-box" id="testOutputBox">
      <div class="test-output-header">
        <span id="testDurationText">Réponse en direct</span>
        <div class="test-output-actions">
          <button class="link-action" id="btnCopyOutput">Copier</button>
          <button class="link-action" id="btnClearOutput">Effacer</button>
        </div>
      </div>
      <div class="test-output" id="testOutput"></div>
    </div>
  </div>

  <!-- API Key Setting -->
  <div class="section">
    <div class="section-title">Clé API AgentRouter</div>
    <input type="password" id="apiKeyInput" placeholder="sk-..." />
    <button class="btn btn-secondary" id="btnSaveKey" style="margin-top: 8px;">
      Enregistrer dans le trousseau sécurisé
    </button>
  </div>

  <div class="footer-links">
    <span>Open Source (MIT)</span>
    <span>·</span>
    <a href="https://github.com/alexisamz/agentrouter-vscode" target="_blank">GitHub</a>
    <span>·</span>
    <a href="https://agentrouter.org" target="_blank">Console</a>
  </div>

  <script>
    const vscode = acquireVsCodeApi();

    const modelSelector = document.getElementById("modelSelector");
    const btnRefreshQuotas = document.getElementById("btnRefreshQuotas");
    const btnCheckIn = document.getElementById("btnCheckIn");
    const promptInput = document.getElementById("promptInput");
    const btnSendPrompt = document.getElementById("btnSendPrompt");
    const testOutputBox = document.getElementById("testOutputBox");
    const testOutput = document.getElementById("testOutput");
    const testDurationText = document.getElementById("testDurationText");
    const btnCopyOutput = document.getElementById("btnCopyOutput");
    const btnClearOutput = document.getElementById("btnClearOutput");
    const apiKeyInput = document.getElementById("apiKeyInput");
    const btnSaveKey = document.getElementById("btnSaveKey");
    const fallbackToggle = document.getElementById("fallbackToggle");

    // Init
    vscode.postMessage({ type: "init" });

    modelSelector.addEventListener("change", (e) => {
      vscode.postMessage({ type: "changeModel", model: e.target.value });
    });

    btnRefreshQuotas.addEventListener("click", () => {
      vscode.postMessage({ type: "checkAllQuotas" });
    });

    btnCheckIn.addEventListener("click", () => {
      vscode.postMessage({ type: "checkIn" });
    });

    fallbackToggle.addEventListener("change", () => {
      vscode.postMessage({ type: "toggleFallback" });
    });

    btnSaveKey.addEventListener("click", () => {
      const key = apiKeyInput.value.trim();
      if (key) {
        vscode.postMessage({ type: "saveApiKey", apiKey: key });
      }
    });

    btnSendPrompt.addEventListener("click", () => {
      const text = promptInput.value.trim();
      if (!text) return;
      testOutputBox.style.display = "block";
      testOutput.textContent = "Connexion au modèle en cours...";
      testDurationText.textContent = "Streaming en cours...";
      btnSendPrompt.disabled = true;
      vscode.postMessage({
        type: "testPrompt",
        prompt: text,
        model: modelSelector.value
      });
    });

    btnCopyOutput.addEventListener("click", () => {
      const text = testOutput.textContent || "";
      if (text) {
        vscode.postMessage({ type: "copyToClipboard", text });
      }
    });

    btnClearOutput.addEventListener("click", () => {
      testOutput.textContent = "";
      testOutputBox.style.display = "none";
    });

    window.addEventListener("message", (event) => {
      const msg = event.data;
      switch (msg.type) {
        case "state": {
          if (msg.model) modelSelector.value = msg.model;
          if (msg.maskedKey) apiKeyInput.placeholder = msg.maskedKey;
          if (typeof msg.autoFallback === "boolean") {
            fallbackToggle.checked = msg.autoFallback;
          }
          break;
        }
        case "modelChanged": {
          modelSelector.value = msg.model;
          break;
        }
        case "fallbackChanged": {
          fallbackToggle.checked = msg.autoFallback;
          break;
        }
        case "allQuotasChecking": {
          document.querySelectorAll("[id^='status-']").forEach(el => {
            el.className = "pool-status status-warn";
            el.textContent = "Vérification...";
          });
          break;
        }
        case "allQuotasResult": {
          for (const [model, info] of Object.entries(msg.results)) {
            const el = document.getElementById("status-" + model);
            if (el) {
              if (info.available) {
                el.className = "pool-status status-ok";
                el.textContent = "Prêt (200 OK)";
              } else if (info.message.includes("402")) {
                el.className = "pool-status status-warn";
                el.textContent = "Quota 402";
              } else {
                el.className = "pool-status status-err";
                el.textContent = "Indisponible";
              }
            }
          }
          break;
        }
        case "checkInRunning": {
          btnCheckIn.disabled = true;
          btnCheckIn.textContent = "Validation en cours...";
          break;
        }
        case "checkInResult": {
          btnCheckIn.disabled = false;
          btnCheckIn.textContent = msg.success ? "✓ Bonus réclamé !" : "🎁 Réclamer mes +25 $";
          break;
        }
        case "apiKeySaved": {
          apiKeyInput.value = "";
          apiKeyInput.placeholder = "sk-... (enregistrée)";
          break;
        }
        case "promptStart": {
          testOutput.textContent = "";
          break;
        }
        case "promptChunk": {
          testOutput.textContent += msg.chunk;
          testOutput.scrollTop = testOutput.scrollHeight;
          break;
        }
        case "promptDone": {
          btnSendPrompt.disabled = false;
          testDurationText.textContent = "Terminé en " + msg.durationMs + " ms";
          break;
        }
        case "promptError": {
          testOutput.textContent += "\\n\\n[Erreur : " + msg.error + "]";
          btnSendPrompt.disabled = false;
          testDurationText.textContent = "Échec";
          break;
        }
      }
    });
  </script>
</body>
</html>`;
  }
}
