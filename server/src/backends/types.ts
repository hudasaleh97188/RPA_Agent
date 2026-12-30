export interface BrowserTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolOutput {
  text: string;
  isError: boolean;
}

/** Tokens spent by an LLM that runs inside the backend (Stagehand), on top of the agent's own LLM calls. */
export interface InnerUsage {
  promptTokens: number;
  completionTokens: number;
  calls: number;
}

/** A browser the agent can drive through tools. Each backend trades tool-schema size, page-state size and turns differently. */
export interface BrowserBackend {
  readonly name: BackendName;
  start(): Promise<BrowserTool[]>;
  call(name: string, args: Record<string, unknown>): Promise<ToolOutput>;
  close(): Promise<void>;
  /** Only backends with their own LLM (Stagehand) report this. */
  innerUsage?(): Promise<InnerUsage>;
  /** Backends that inject credentials themselves (Stagehand variables). Others get placeholders swapped by the agent. */
  setSecrets?(creds: { username?: string; password?: string; loginUrl?: string }, startUrl: string): void;
}

export const BACKENDS = ['mcp-full', 'mcp-curated', 'mcp-minimal', 'agent-browser', 'stagehand'] as const;
export type BackendName = (typeof BACKENDS)[number];

export function isBackendName(v: unknown): v is BackendName {
  return typeof v === 'string' && (BACKENDS as readonly string[]).includes(v);
}
