import * as vscode from "vscode";
import { AgentRouterClient } from "./api/client";
import { StatusBarManager } from "./ui/statusBar";
import { AgentRouterDashboardProvider } from "./ui/dashboardView";
import type { SupportedModel } from "./types";

const SECRET_KEY_NAME = "agentrouter.apiKey";

export async function activate(context: vscode.ExtensionContext) {
  // Client instance utilisant SecretStorage
  const client = new AgentRouterClient(async () => {
    return await context.secrets.get(SECRET_KEY_NAME);
  });

  // Modèle configuré
  const config = vscode.workspace.getConfiguration("agentrouter");
  let activeModel = config.get<SupportedModel>("defaultModel", "gpt-6-astra");

  // Fournisseur de la Webview latérale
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
      dashboardProvider,
      {
        webviewOptions: {
          retainContextWhenHidden: true,
        },
      }
    ),
    vscode.window.registerWebviewViewProvider(
      "agentrouter.dashboard.explorer",
      dashboardProvider,
      {
        webviewOptions: {
          retainContextWhenHidden: true,
        },
      }
    )
  );

  // Synchronisation dynamique du fichier actif et de la sélection avec l'assistant
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection(() => {
      dashboardProvider.sendActiveEditorContext();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      dashboardProvider.sendActiveEditorContext();
    })
  );

  // Barre d'état interactive
  const statusBar = new StatusBarManager(client, async (newModel) => {
    activeModel = newModel;
    await config.update("defaultModel", newModel, vscode.ConfigurationTarget.Global);
  });
  statusBar.setModel(activeModel);
  context.subscriptions.push(statusBar);

  // Commande: Ouvrir et focaliser le panneau latéral
  const focusSidebarCmd = vscode.commands.registerCommand("agentrouter.focusSidebar", async () => {
    await vscode.commands.executeCommand("agentrouter.dashboard.focus");
  });
  context.subscriptions.push(focusSidebarCmd);

  // Commande: Expliquer le code sélectionné
  const explainCodeCmd = vscode.commands.registerCommand("agentrouter.explainCode", async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const text = editor.document.getText(editor.selection);
    await vscode.commands.executeCommand("agentrouter.dashboard.focus");
    dashboardProvider.sendExternalPrompt(
      "Explique en détail le fonctionnement de ce code, son algorithme et ses points clés.",
      text
    );
  });
  context.subscriptions.push(explainCodeCmd);

  // Commande: Optimiser ou corriger le code sélectionné
  const fixCodeCmd = vscode.commands.registerCommand("agentrouter.fixCode", async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const text = editor.document.getText(editor.selection);
    await vscode.commands.executeCommand("agentrouter.dashboard.focus");
    dashboardProvider.sendExternalPrompt(
      "Analyse ce code, détecte les anomalies éventuelles et propose une version optimisée et corrigée.",
      text
    );
  });
  context.subscriptions.push(fixCodeCmd);

  // Commande: Définir la clé API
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

  // Commande: Réclamer le bonus quotidien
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

  // Commande: Vérifier les quotas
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

  // Commande: Sélectionner le modèle
  const selectModelCmd = vscode.commands.registerCommand("agentrouter.selectModel", async () => {
    await statusBar.showQuickMenu();
  });
  context.subscriptions.push(selectModelCmd);

  // Check-in automatique au démarrage
  const autoCheckIn = config.get<boolean>("autoCheckInOnStartup", true);
  if (autoCheckIn) {
    client.checkIn().then((res) => {
      if (res.success) {
        vscode.window.showInformationMessage(`AgentRouter : ${res.message}`);
      }
    }).catch(() => {});
  }

  // Aucune clé n'est fournie avec l'extension : chacun enregistre la sienne
  const existingKey = await context.secrets.get(SECRET_KEY_NAME);
  if (!existingKey) {
    const addKeyLabel = "Ajouter ma clé";
    vscode.window
      .showInformationMessage("AgentRouter : ajoute ta clé API pour commencer.", addKeyLabel)
      .then((choice) => {
        if (choice === addKeyLabel) {
          void vscode.commands.executeCommand("agentrouter.setApiKey");
        }
      });
  }
}

export function deactivate() {}
