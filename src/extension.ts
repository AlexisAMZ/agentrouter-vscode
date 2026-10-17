import * as vscode from "vscode";
import { AgentRouterClient } from "./api/client";
import { StatusBarManager } from "./ui/statusBar";
import { AgentRouterDashboardProvider } from "./ui/dashboardView";
import type { SupportedModel } from "./types";

const SECRET_KEY_NAME = "agentrouter.apiKey";

export async function activate(context: vscode.ExtensionContext) {
  // Client instance using secure SecretStorage
  const client = new AgentRouterClient(async () => {
    return await context.secrets.get(SECRET_KEY_NAME);
  });

  // Default model from settings
  const config = vscode.workspace.getConfiguration("agentrouter");
  let activeModel = config.get<SupportedModel>("defaultModel", "gpt-6-astra");

  // Dashboard Webview Provider (Sidebar Control Center)
  const dashboardProvider = new AgentRouterDashboardProvider(
    context.extensionUri,
    client,
    () => activeModel,
    async (newModel) => {
      activeModel = newModel;
      statusBar.setModel(newModel);
      await config.update("defaultModel", newModel, vscode.ConfigurationTarget.Global);
    },
    async () => await context.secrets.get(SECRET_KEY_NAME),
    async (key) => {
      if (key) {
        await context.secrets.store(SECRET_KEY_NAME, key);
      } else {
        await context.secrets.delete(SECRET_KEY_NAME);
      }
    }
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      AgentRouterDashboardProvider.viewType,
      dashboardProvider
    )
  );

  // Status Bar Manager
  const statusBar = new StatusBarManager(client, async (newModel) => {
    activeModel = newModel;
    await config.update("defaultModel", newModel, vscode.ConfigurationTarget.Global);
  });
  statusBar.setModel(activeModel);
  context.subscriptions.push(statusBar);

  // Command: Set API Key
  const setApiKeyCmd = vscode.commands.registerCommand("agentrouter.setApiKey", async () => {
    const key = await vscode.window.showInputBox({
      title: "AgentRouter : Clé API",
      prompt: "Entre ta clé API AgentRouter (commençant par sk-...)",
      password: true,
      ignoreFocusOut: true,
    });

    if (key !== undefined) {
      if (key.trim().length > 0) {
        await context.secrets.store(SECRET_KEY_NAME, key.trim());
        vscode.window.showInformationMessage("Clé API AgentRouter enregistrée dans le trousseau sécurisé.");
        statusBar.updateStatus("idle");
      } else {
        await context.secrets.delete(SECRET_KEY_NAME);
        vscode.window.showWarningMessage("Clé API AgentRouter effacée.");
      }
    }
  });
  context.subscriptions.push(setApiKeyCmd);

  // Command: Check-In
  const checkInCmd = vscode.commands.registerCommand("agentrouter.checkIn", async () => {
    statusBar.updateStatus("busy", "Réclamation du bonus en cours...");
    const res = await client.checkIn();
    if (res.success) {
      statusBar.updateStatus("ok", res.message);
      vscode.window.showInformationMessage(res.message);
    } else {
      statusBar.updateStatus("idle");
      vscode.window.showWarningMessage(res.message);
    }
  });
  context.subscriptions.push(checkInCmd);

  // Command: Check Quotas
  const checkQuotasCmd = vscode.commands.registerCommand("agentrouter.checkQuotas", async () => {
    statusBar.updateStatus("busy", "Test des quotas...");
    const res = await client.checkQuota(activeModel);
    if (res.available) {
      statusBar.updateStatus("ok", res.message);
      vscode.window.showInformationMessage(`AgentRouter (${activeModel}) : ${res.message}`);
    } else {
      statusBar.updateStatus("warning", res.message);
      vscode.window.showWarningMessage(`AgentRouter (${activeModel}) : ${res.message}`);
    }
  });
  context.subscriptions.push(checkQuotasCmd);

  // Command: Select Model
  const selectModelCmd = vscode.commands.registerCommand("agentrouter.selectModel", async () => {
    await statusBar.showQuickMenu();
  });
  context.subscriptions.push(selectModelCmd);

  // Check-in automatique au démarrage si activé
  const autoCheckIn = config.get<boolean>("autoCheckInOnStartup", true);
  if (autoCheckIn) {
    client.checkIn().then((res) => {
      if (res.success) {
        vscode.window.showInformationMessage(`AgentRouter : ${res.message}`);
      }
    }).catch(() => {
      // Échec silencieux au démarrage si pas de réseau
    });
  }

  // Vérification initiale de la clé
  const existingKey = await context.secrets.get(SECRET_KEY_NAME);
  if (!existingKey) {
    vscode.window
      .showInformationMessage(
        "Bienvenue sur AgentRouter ! Configure ta clé API pour commencer.",
        "Définir la clé"
      )
      .then((action) => {
        if (action === "Définir la clé") {
          vscode.commands.executeCommand("agentrouter.setApiKey");
        }
      });
  }
}

export function deactivate() {}
