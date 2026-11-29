/*
 * Drover EAP — Gemini tool-retrieval sidecar
 *
 * Registers a second Language Model Chat Provider that uses the Gemini
 * EAP `interactions.create` API with `tool_search` and `defer_loading`.
 *
 * Reference: Gemini API — Tool retrieval (EAP), 2026-08-21
 *
 *   Server-side (default when tool count >= TOOL_SEARCH_THRESHOLD):
 *     - { type: "tool_search" } in tools array
 *     - defer_loading: true on each deferred tool
 *     - Optional short_description for compact retrieval summary
 *     - Server resolves schemas; response includes tool_search_call and
 *       tool_search_result steps followed by function_call steps
 *
 *   Client-side:
 *     - { type: "tool_search", execution: "client", name, description, parameters }
 *     - Model emits function_call for the search tool
 *     - App returns matched schemas inline within function_result.result
 *     - previous_interaction_id links Turn 1 (search) → Turn 2 (execution)
 *
 *   Rules enforced here:
 *     - defer_loading: true ONLY when tool_search is present (else 400)
 *     - Server-side and client-side are mutually exclusive per request
 *     - Only interactions.create supports tool retrieval
 *     - previous_interaction_id links multi-turn context
 *
 *   Model: gemini-flash-tool-retrieval
 *   SDK:   @google/genai@2.16.0 (EAP preview build, not on public npm)
 */

import * as vscode from 'vscode';
import { GoogleGenAI } from '@google/genai';

const VENDOR = 'drover-eap';
const EAP_MODEL = 'gemini-flash-tool-retrieval';
const TOOL_SEARCH_THRESHOLD = 30;

interface ModelInfo {
  id: string;
  name: string;
  family: string;
  version: string;
  maxInput: number;
  maxOutput: number;
}

const MODELS: ModelInfo[] = [
  { id: EAP_MODEL,                name: 'Gemini Flash (Tool Retrieval)', family: 'gemini', version: 'tool-retrieval',       maxInput: 1048576, maxOutput: 65536 },
  { id: 'gemini-3.8-flash',       name: 'Gemini 3.8 Flash',              family: 'gemini', version: '3.8',             maxInput: 1048576, maxOutput: 65536 },
  { id: 'gemini-3.7-flash',       name: 'Gemini 3.7 Flash',              family: 'gemini', version: '3.7',             maxInput: 1048576, maxOutput: 65536 },
  { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro Preview',        family: 'gemini', version: '3.1',             maxInput: 1048576, maxOutput: 65536 },
  { id: 'gemini-3-pro-preview',   name: 'Gemini 3 Pro Preview',          family: 'gemini', version: '3.0',             maxInput: 1048576, maxOutput: 65536 },
  { id: 'gemini-2.5-pro',         name: 'Gemini 2.5 Pro',                family: 'gemini', version: '2.5',             maxInput: 1048576, maxOutput: 65536 },
  { id: 'gemini-2.5-flash',       name: 'Gemini 2.5 Flash',              family: 'gemini', version: '2.5',             maxInput: 1048576, maxOutput: 65536 },
];

const SEARCH_TOOL_NAME = 'drover_tool_search';

class EapProvider implements vscode.LanguageModelChatProvider {
  private client: GoogleGenAI | null = null;
  private lastInteractionId: string | null = null;

  private getClient(): GoogleGenAI {
    if (this.client) return this.client;

    const cfg = vscode.workspace.getConfiguration('drover');
    const key =
      (cfg.get<string>('google.apikey') || '').trim() ||
      (process.env.GEMINI_API_KEY || '').trim() ||
      (process.env.GOOGLE_API_KEY || '').trim();

    if (!key) {
      throw new Error(
        'Gemini API key not configured for Drover EAP. Set one of: drover.google.apikey (VS Code setting), GEMINI_API_KEY, or GOOGLE_API_KEY. Run "Drover: Add API Key" or add the key to your environment, then reload the window.'
      );
    }

    this.client = new GoogleGenAI({ apiKey: key });
    return this.client;
  }

  async provideLanguageModelChatInformation(
    _options: vscode.PrepareLanguageModelChatModelOptions,
    _token: vscode.CancellationToken
  ): Promise<vscode.LanguageModelChatInformation[]> {
    return MODELS.map((m) => ({
      id: m.id,
      name: m.name,
      family: m.family,
      version: m.version,
      maxInputTokens: m.maxInput,
      maxOutputTokens: m.maxOutput,
      capabilities: { toolCalling: true, imageInput: true },
    }));
  }

  async provideLanguageModelChatResponse(
    model: vscode.LanguageModelChatInformation,
    messages: readonly vscode.LanguageModelChatRequestMessage[],
    options: vscode.ProvideLanguageModelChatResponseOptions,
    progress: vscode.Progress<vscode.LanguageModelResponsePart2>,
    token: vscode.CancellationToken
  ): Promise<void> {
    const client = this.getClient() as any;

    const input = this.convertMessages(messages);
    const tools = this.convertTools(options.tools || []);

    const req: any = { model: model.id, input };
    if (tools.length > 0) req.tools = tools;
    if (this.lastInteractionId && model.id === EAP_MODEL) {
      req.previous_interaction_id = this.lastInteractionId;
    }

    const interactionsCreate = client.interactions?.create;

    // Preferred path: interactions.create (EAP tool retrieval).
    if (typeof interactionsCreate === 'function') {
      await this.runInteractions(
        client, model, req, tools, progress, token
      );
      return;
    }

    // Fallback: generateContentStream (no tool retrieval).
    if (client.models?.generateContentStream) {
      await this.runFallback(client, model, messages, progress, token);
      return;
    }

    throw new Error(
      'EAP SDK not present. Install google-genai-2.16.0.tgz (EAP preview build) from gs://gemini-api-eap-sdks/toolRetrieval/.'
    );
  }

  private async runInteractions(
    client: any,
    model: vscode.LanguageModelChatInformation,
    req: any,
    tools: any[],
    progress: vscode.Progress<vscode.LanguageModelResponsePart2>,
    token: vscode.CancellationToken
  ): Promise<void> {
    let interaction: any = await client.interactions.create(req);
    this.lastInteractionId = interaction.id || null;

    // Detect whether the server used client-side retrieval (emits a
    // function_call for our search tool). If so, run Turn 2 to return
    // retrieved schemas and get the actual tool call.
    const searchCall = interaction.steps?.find(
      (s: any) => s.type === 'function_call' && s.name === SEARCH_TOOL_NAME
    );

    if (searchCall) {
      await this.runClientSideTurn2(
        client, model, this.extractInput(req), searchCall, tools, progress, token
      );
      return;
    }

    // Server-side mode: report every step, including tool_search_*.
    for (const s of interaction.steps || []) {
      if (token.isCancellationRequested) return;

      if (s.type === 'function_call' && s.name && s.name !== SEARCH_TOOL_NAME) {
        progress.report(
          new vscode.LanguageModelToolCallPart(
            s.id || s.name,
            s.name,
            (s.arguments || {}) as object
          )
        );
      } else if (s.type === 'mcp_server_tool_call' && s.name) {
        progress.report(
          new vscode.LanguageModelToolCallPart(
            s.id || s.name,
            `${s.server_name || 'mcp'}:${s.name}`,
            (s.arguments || {}) as object
          )
        );
      } else if (s.type === 'text' && s.text) {
        progress.report(new vscode.LanguageModelTextPart(s.text));
      } else if (s.type === 'tool_search_call') {
        progress.report(new vscode.LanguageModelTextPart(
          `[tool_search_call] ${JSON.stringify(s.arguments || {})}`
        ));
      } else if (s.type === 'tool_search_result') {
        progress.report(new vscode.LanguageModelTextPart(
          `[tool_search_result] ${JSON.stringify(s.result || [])}`
        ));
      }
    }
  }

  private async runClientSideTurn2(
    client: any,
    model: vscode.LanguageModelChatInformation,
    input: any[],
    searchCall: any,
    tools: any[],
    progress: vscode.Progress<vscode.LanguageModelResponsePart2>,
    token: vscode.CancellationToken
  ): Promise<void> {
    // Turn 2: return all available tool schemas as the search result,
    // then let the model call the tool it actually wants.
    const retrievedSchemas = tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.inputSchema || { type: 'object', properties: {} },
    }));

    const turn2Req: any = {
      model: model.id,
      input: [
        ...input,
        {
          type: 'function_result',
          name: SEARCH_TOOL_NAME,
          callId: searchCall.id,
          result: retrievedSchemas,
        },
      ],
      previous_interaction_id: this.lastInteractionId,
      tools: tools.map((t) => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.inputSchema || { type: 'object', properties: {} },
      })),
    };

    const interaction2: any = await client.interactions.create(turn2Req);
    this.lastInteractionId = interaction2.id || null;

    for (const s of interaction2.steps || []) {
      if (token.isCancellationRequested) return;

      if (s.type === 'function_call' && s.name && s.name !== SEARCH_TOOL_NAME) {
        progress.report(
          new vscode.LanguageModelToolCallPart(
            s.id || s.name,
            s.name,
            (s.arguments || {}) as object
          )
        );
      } else if (s.type === 'mcp_server_tool_call' && s.name) {
        progress.report(
          new vscode.LanguageModelToolCallPart(
            s.id || s.name,
            `${s.server_name || 'mcp'}:${s.name}`,
            (s.arguments || {}) as object
          )
        );
      } else if (s.type === 'text' && s.text) {
        progress.report(new vscode.LanguageModelTextPart(s.text));
      } else if (s.type === 'tool_search_call') {
        progress.report(new vscode.LanguageModelTextPart(
          `[tool_search_call] ${JSON.stringify(s.arguments || {})}`
        ));
      } else if (s.type === 'tool_search_result') {
        progress.report(new vscode.LanguageModelTextPart(
          `[tool_search_result] ${JSON.stringify(s.result || [])}`
        ));
      }
    }
  }

  private async runFallback(
    client: any,
    model: vscode.LanguageModelChatInformation,
    messages: readonly vscode.LanguageModelChatRequestMessage[],
    progress: vscode.Progress<vscode.LanguageModelResponsePart2>,
    token: vscode.CancellationToken
  ): Promise<void> {
    const stream = await client.models.generateContentStream({
      model: model.id,
      contents: messages.map((m) => ({
        role: m.role === vscode.LanguageModelChatMessageRole.User ? 'user' : 'model',
        parts: m.content
          .filter((p): p is vscode.LanguageModelTextPart =>
            p instanceof vscode.LanguageModelTextPart
          )
          .map((p) => ({ text: p.value })),
      })),
    });

    for await (const chunk of stream) {
      if (token.isCancellationRequested) return;
      const text = (chunk as any).text;
      if (text) progress.report(new vscode.LanguageModelTextPart(text));
    }
  }

  async provideTokenCount(
    _model: vscode.LanguageModelChatInformation,
    text: string | vscode.LanguageModelChatRequestMessage,
    _token: vscode.CancellationToken
  ): Promise<number> {
    if (typeof text === 'string') return Math.ceil(text.length / 4);
    let total = 0;
    for (const part of text.content) {
      if (part instanceof vscode.LanguageModelTextPart) {
        total += Math.ceil(part.value.length / 4);
      }
    }
    return total;
  }

  private convertMessages(
    msgs: readonly vscode.LanguageModelChatRequestMessage[]
  ): any[] {
    const out: any[] = [];

    for (const m of msgs) {
      const role =
        m.role === vscode.LanguageModelChatMessageRole.User ? 'user' : 'model';
      const parts: any[] = [];

      for (const p of m.content) {
        if (p instanceof vscode.LanguageModelTextPart) {
          parts.push({ type: 'text', text: p.value });
        } else if (p instanceof vscode.LanguageModelToolCallPart) {
          parts.push({
            type: 'function_call',
            name: p.name,
            callId: p.callId,
            arguments: p.input,
          });
        } else if (p instanceof vscode.LanguageModelToolResultPart) {
          parts.push({
            type: 'function_result',
            name: p.name,
            callId: p.callId,
            result: p.content,
          });
        }
      }

      out.push({ role, parts });
    }

    return out;
  }

  private extractInput(req: any): any[] {
    return req.input || [];
  }

  /*
   * Converts VS Code tool declarations to Gemini tool format.
   *
   * Retrieval mode (controlled by drover.retrievalMode setting):
   *   "auto"   — tool count >= TOOL_SEARCH_THRESHOLD → server-side; else client-side
   *   "server" — always server-side (tool_search + defer_loading)
   *   "client" — always client-side (tool_search with execution: "client")
   *
   * Rule (spec): defer_loading without tool_search = 400 INVALID_ARGUMENT.
   * Server-side and client-side are mutually exclusive per request.
   */
  private convertTools(tools: readonly vscode.LanguageModelChatTool[]): any[] {
    if (!tools || tools.length === 0) return [];

    const cfg = vscode.workspace.getConfiguration('drover');
    const mode = (cfg.get<string>('retrievalMode') || 'auto').toLowerCase();

    let useSearch = false;
    let clientSide = false;

    if (mode === 'server') {
      useSearch = true;
      clientSide = false;
    } else if (mode === 'client') {
      useSearch = true;
      clientSide = true;
    } else {
      // auto: threshold-based, server-side when many tools
      useSearch = tools.length >= TOOL_SEARCH_THRESHOLD;
      clientSide = false;
    }

    const decls = tools.map((t) => {
      const decl: any = {
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.inputSchema || { type: 'object', properties: {} },
      };

      if (useSearch && !clientSide) {
        decl.defer_loading = true;
        const desc = (t.description || '').trim();
        decl.short_description = desc.length > 80 ? desc.slice(0, 77) + '...' : desc;
      }

      return decl;
    });

    if (clientSide) {
      const searchTool: any = {
        type: 'tool_search',
        execution: 'client',
        name: SEARCH_TOOL_NAME,
        description: 'Search the available tool registry for relevant tool schemas.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Tool name or purpose to search for.',
            },
            namespace: {
              type: 'string',
              description: 'Namespace filter (e.g. "billing", "auth").',
            },
            limit: {
              type: 'integer',
              description: 'Maximum number of tools to return.',
            },
          },
          required: ['query'],
        },
      };
      return [searchTool, ...decls];
    }

    return useSearch ? [{ type: 'tool_search' }, ...decls] : decls;
  }
}

let provider: EapProvider | null = null;

export function activate(ctx: vscode.ExtensionContext): void {
  provider = new EapProvider();
  ctx.subscriptions.push(
    vscode.lm.registerLanguageModelChatProvider(VENDOR, provider)
  );
}

export function deactivate(): void {
  provider = null;
}
