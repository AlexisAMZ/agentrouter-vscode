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
    try {
      const stream = this.client.streamChat({
        model,
        messages: [{ role: "user", content: prompt }],
      });
      for await (const chunk of stream) {
        this.postMessage({ type: "promptChunk", chunk });
      }
      this.postMessage({ type: "promptDone" });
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
      --ar-bg: var(--vscode-editor-background, #0d1117);
      --ar-surface: var(--vscode-sideBar-background, #161b22);
      --ar-card: rgba(255, 255, 255, 0.04);
      --ar-border: var(--vscode-panel-border, rgba(255, 255, 255, 0.1));
      --ar-accent: #9146ff;
      --ar-accent-gradient: linear-gradient(135deg, #9146ff 0%, #38bdf8 100%);
      --ar-lcd: #c6d4a0;
      --ar-success: #22c55e;
      --ar-warning: #f59e0b;
      --ar-danger: #ef4444;
      --ar-text: var(--vscode-foreground, #f0f6fc);
      --ar-text-muted: var(--vscode-descriptionForeground, #8b949e);
      --font-body: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: var(--font-body);
      color: var(--ar-text);
      background-color: var(--ar-bg);
      padding: 16px;
      font-size: 13px;
      line-height: 1.5;
    }

    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 20px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--ar-border);
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .logo-badge {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: var(--ar-accent-gradient);
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 900;
      color: #fff;
      font-size: 14px;
      box-shadow: 0 4px 12px rgba(145, 70, 255, 0.4);
    }

    .title {
      font-size: 14px;
      font-weight: 700;
      letter-spacing: -0.3px;
    }

    .status-dot {
      display: inline-block;
      width: 8px;
      height: 8px;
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
      backdrop-filter: blur(10px);
    }

    .section-title {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.8px;
      color: var(--ar-text-muted);
      margin-bottom: 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    select, input[type="text"], input[type="password"], textarea {
      width: 100%;
      padding: 8px 10px;
      background: rgba(0, 0, 0, 0.25);
      border: 1px solid var(--ar-border);
      border-radius: 8px;
      color: var(--ar-text);
      font-family: inherit;
      font-size: 12px;
      outline: none;
      transition: border-color 0.15s ease;
    }

    select:focus, input:focus, textarea:focus {
      border-color: var(--ar-accent);
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      width: 100%;
      padding: 9px 12px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      border: none;
      transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
    }

    .btn-primary {
      background: var(--ar-accent-gradient);
      color: #fff;
      box-shadow: 0 4px 14px rgba(145, 70, 255, 0.3);
    }

    .btn-primary:hover {
      opacity: 0.95;
      transform: translateY(-1px);
    }

    .btn-secondary {
      background: rgba(255, 255, 255, 0.08);
      color: var(--ar-text);
      border: 1px solid var(--ar-border);
      margin-top: 8px;
    }

    .btn-secondary:hover {
      background: rgba(255, 255, 255, 0.12);
    }

    .btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
      transform: none;
    }

    .pool-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 0;
      border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    }

    .pool-item:last-child {
      border-bottom: none;
    }

    .pool-name {
      font-weight: 600;
      font-size: 12px;
    }

    .pool-status {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 6px;
      font-weight: 600;
    }

    .status-ok { background: rgba(34, 197, 94, 0.15); color: #4ade80; }
    .status-warn { background: rgba(245, 158, 11, 0.15); color: #fbbf24; }
    .status-err { background: rgba(239, 68, 68, 0.15); color: #f87171; }

    .test-output {
      margin-top: 10px;
      padding: 10px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.35);
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      white-space: pre-wrap;
      max-height: 180px;
      overflow-y: auto;
      border: 1px solid var(--ar-border);
      display: none;
    }

    .refresh-icon {
      cursor: pointer;
      font-size: 12px;
      color: var(--ar-text-muted);
      transition: transform 0.3s ease;
    }

    .refresh-icon:hover {
      color: var(--ar-text);
      transform: rotate(180deg);
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <div class="logo-badge">AR</div>
      <div>
        <div class="title">AgentRouter</div>
        <div style="font-size: 10px; color: var(--ar-text-muted);">Contrôle & Quotas</div>
      </div>
    </div>
    <div style="display: flex; align-items: center; gap: 6px;">
      <span class="status-dot"></span>
      <span style="font-size: 11px; color: var(--ar-text-muted);" id="connectionStatus">Connecté</span>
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
      <span class="refresh-icon" id="btnRefreshQuotas" title="Actualiser les quotas">↻</span>
    </div>
    <div class="pool-item">
      <div>
        <div class="pool-name">gpt-6-astra</div>
        <div style="font-size: 10px; color: var(--ar-text-muted);">Responses API</div>
      </div>
      <span class="pool-status status-ok" id="status-gpt-6-astra">Vérifié</span>
    </div>
    <div class="pool-item">
      <div>
        <div class="pool-name">claude-opus-5</div>
        <div style="font-size: 10px; color: var(--ar-text-muted);">Chat Completions</div>
      </div>
      <span class="pool-status status-ok" id="status-claude-opus-5">En attente</span>
    </div>
    <div class="pool-item">
      <div>
        <div class="pool-name">deepseek-v4-flash</div>
        <div style="font-size: 10px; color: var(--ar-text-muted);">Secours permanent</div>
      </div>
      <span class="pool-status status-ok" id="status-deepseek-v4-flash">Actif</span>
    </div>
  </div>

  <!-- Daily Bonus Check-in -->
  <div class="section">
    <div class="section-title">Bonus Quotidien</div>
    <p style="font-size: 11px; color: var(--ar-text-muted); margin-bottom: 10px;">
      Réclame tes 25 $ de crédits journaliers en un clic.
    </p>
    <button class="btn btn-primary" id="btnCheckIn">
      🎁 Réclamer mes +25 $
    </button>
  </div>

  <!-- Quick Prompt Sandbox -->
  <div class="section">
    <div class="section-title">Test Direct du Modèle</div>
    <textarea id="promptInput" rows="2" placeholder="Écris un prompt pour tester la réponse..."></textarea>
    <button class="btn btn-secondary" id="btnSendPrompt" style="margin-top: 8px;">
      ⚡ Envoyer le test
    </button>
    <div class="test-output" id="testOutput"></div>
  </div>

  <!-- API Key Setting -->
  <div class="section">
    <div class="section-title">Clé API AgentRouter</div>
    <input type="password" id="apiKeyInput" placeholder="sk-..." />
    <button class="btn btn-secondary" id="btnSaveKey" style="margin-top: 8px;">
      Enregistrer la clé
    </button>
  </div>

  <script>
    const vscode = acquireVsCodeApi();

    const modelSelector = document.getElementById("modelSelector");
    const btnRefreshQuotas = document.getElementById("btnRefreshQuotas");
    const btnCheckIn = document.getElementById("btnCheckIn");
    const promptInput = document.getElementById("promptInput");
    const btnSendPrompt = document.getElementById("btnSendPrompt");
    const testOutput = document.getElementById("testOutput");
    const apiKeyInput = document.getElementById("apiKeyInput");
    const btnSaveKey = document.getElementById("btnSaveKey");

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

    btnSaveKey.addEventListener("click", () => {
      const key = apiKeyInput.value.trim();
      if (key) {
        vscode.postMessage({ type: "saveApiKey", apiKey: key });
      }
    });

    btnSendPrompt.addEventListener("click", () => {
      const text = promptInput.value.trim();
      if (!text) return;
      testOutput.style.display = "block";
      testOutput.textContent = "Connexion au modèle en cours...";
      btnSendPrompt.disabled = true;
      vscode.postMessage({
        type: "testPrompt",
        prompt: text,
        model: modelSelector.value
      });
    });

    window.addEventListener("message", (event) => {
      const msg = event.data;
      switch (msg.type) {
        case "state": {
          if (msg.model) modelSelector.value = msg.model;
          if (msg.maskedKey) apiKeyInput.placeholder = msg.maskedKey;
          break;
        }
        case "modelChanged": {
          modelSelector.value = msg.model;
          break;
        }
        case "allQuotasChecking": {
          document.querySelectorAll("[id^='status-']").forEach(el => {
            el.className = "pool-status status-warn";
            el.textContent = "Test...";
          });
          break;
        }
        case "allQuotasResult": {
          for (const [model, info] of Object.entries(msg.results)) {
            const el = document.getElementById("status-" + model);
            if (el) {
              if (info.available) {
                el.className = "pool-status status-ok";
                el.textContent = "Prêt (200)";
              } else if (info.message.includes("402")) {
                el.className = "pool-status status-warn";
                el.textContent = "Épuisé (402)";
              } else {
                el.className = "pool-status status-err";
                el.textContent = "Erreur";
              }
            }
          }
          break;
        }
        case "checkInRunning": {
          btnCheckIn.disabled = true;
          btnCheckIn.textContent = "Validation...";
          break;
        }
        case "checkInResult": {
          btnCheckIn.disabled = false;
          btnCheckIn.textContent = msg.success ? "✓ Bonus réclamé !" : "🎁 Réclamer mes +25 $";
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
          break;
        }
        case "promptError": {
          testOutput.textContent += "\\n\\n[Erreur : " + msg.error + "]";
          btnSendPrompt.disabled = false;
          break;
        }
      }
    });
  </script>
</body>
</html>`;
  }
}
