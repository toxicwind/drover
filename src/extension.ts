import * as vscode from "vscode";
import { AcpClient } from "./extension/acp-client";

export function activate(ctx: vscode.ExtensionContext): void {
  const client = new AcpClient();
  ctx.subscriptions.push(
    vscode.commands.registerCommand("drover.acpPrompt", async (uri?: vscode.Uri) => {
      const prompt = await vscode.window.showInputBox({ prompt: "ACP prompt (URL or JSON action)" });
      if (!prompt) return;
      const cwd = uri?.fsPath || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const res = await client.run(prompt, cwd);
      vscode.window.showInformationMessage(`drover: ${res}`);
    })
  );
}

export function deactivate(): void {}