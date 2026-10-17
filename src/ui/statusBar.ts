import * as vscode from "vscode";
import type { AgentRouterClient } from "../api/client";
import type { SupportedModel } from "../types";

export class StatusBarManager {
  private statusBarItem: vscode.StatusBarItem;
  private currentModel: SupportedModel = "gpt-6-astra";

  constructor(
    private readonly client: AgentRouterClient,
    private readonly onModelChanged: (model: SupportedModel) => void
  ) {
    this.statusBarItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100
    );
    this.statusBarItem.command = "agentrouter.selectModel";
    this.updateStatus("idle");
    this.statusBarItem.show();
  }

  public setModel(model: SupportedModel) {
    this.currentModel = model;
    this.updateStatus("idle");
  }

  public getModel(): SupportedModel {
    return this.currentModel;
  }

  public updateStatus(state: "idle" | "busy" | "ok" | "warning" | "error", details?: string) {
    let icon = "$(hubot)";
    let text = `AgentRouter: ${this.currentModel}`;

    if (state === "busy") {
      icon = "$(sync~spin)";
      text = `AgentRouter: Génération...`;
    } else if (state === "ok") {
      icon = "$(check)";
    } else if (state === "warning") {
      icon = "$(warning)";
    } else if (state === "error") {
      icon = "$(error)";
    }

    this.statusBarItem.text = `${icon} ${text}`;
    this.statusBarItem.tooltip = details || `Modèle actif : ${this.currentModel} · Clique pour ouvrir le menu AgentRouter`;
  }

  public async showQuickMenu() {
    const config = vscode.workspace.getConfiguration("agentrouter");
    const autoFallback = config.get<boolean>("autoFallback", true);

    const items: (vscode.QuickPickItem & { action: string })[] = [
      {
        label: "$(sparkle) Changer de modèle actif",
        description: `Actuel : ${this.currentModel}`,
        action: "switch_model",
      },
      {
        label: "$(pulse) Vérifier les quotas en direct",
        description: "Teste la disponibilité immédiate des pools",
        action: "check_quotas",
      },
      {
        label: "$(gift) Réclamer le bonus quotidien (+25 $)",
        description: "Effectue le check-in journalier sur AgentRouter",
        action: "check_in",
      },
      {
        label: autoFallback ? "$(pass) Fallback auto actif" : "$(circle-slash) Fallback auto désactivé",
        description: "Bascule sur DeepSeek V4 Flash si le quota est épuisé",
        action: "toggle_fallback",
      },
      {
        label: "$(key) Définir la clé API",
        description: "Enregistre ta clé dans le coffre sécurisé de l'éditeur",
        action: "set_key",
      },
    ];

    const pick = await vscode.window.showQuickPick(items, {
      placeHolder: "AgentRouter : Menu de contrôle",
    });

    if (!pick) return;

    if (pick.action === "switch_model") {
      const models: SupportedModel[] = [
        "gpt-6-astra",
        "claude-opus-5",
        "claude-opus-4-8",
        "deepseek-v4-flash",
        "gpt-5.6-sol",
        "glm-5.3",
      ];
      const modelPick = await vscode.window.showQuickPick(models, {
        placeHolder: "Sélectionne le modèle pour les prochaines requêtes",
      });
      if (modelPick) {
        const chosen = modelPick as SupportedModel;
        this.setModel(chosen);
        this.onModelChanged(chosen);
        vscode.window.showInformationMessage(`AgentRouter : Modèle basculé sur ${chosen}`);
      }
    } else if (pick.action === "check_quotas") {
      this.updateStatus("busy", "Test des quotas en cours...");
      const res = await this.client.checkQuota(this.currentModel);
      if (res.available) {
        this.updateStatus("ok", res.message);
        vscode.window.showInformationMessage(`AgentRouter (${this.currentModel}) : ${res.message}`);
      } else {
        this.updateStatus("warning", res.message);
        vscode.window.showWarningMessage(`AgentRouter (${this.currentModel}) : ${res.message}`);
      }
    } else if (pick.action === "check_in") {
      const res = await this.client.checkIn();
      if (res.success) {
        vscode.window.showInformationMessage(res.message);
      } else {
        vscode.window.showWarningMessage(res.message);
      }
    } else if (pick.action === "toggle_fallback") {
      await config.update("autoFallback", !autoFallback, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(
        `AgentRouter : Fallback automatique ${!autoFallback ? "activé" : "désactivé"}.`
      );
    } else if (pick.action === "set_key") {
      vscode.commands.executeCommand("agentrouter.setApiKey");
    }
  }

  public dispose() {
    this.statusBarItem.dispose();
  }
}
