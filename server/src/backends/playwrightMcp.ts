import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { BackendName, BrowserBackend, BrowserTool, ToolOutput } from './types.js';

const require = createRequire(import.meta.url);

/**
 * Which Playwright MCP tools the LLM sees. Every tool schema is re-sent on every LLM turn,
 * so the tool list is a fixed per-turn cost.
 *  - mcp-full:    everything the server exposes (the "20+ tools" baseline)
 *  - mcp-curated: what this agent shipped with
 *  - mcp-minimal: the four tools a read-only extraction needs
 */
const PROFILES: Record<'mcp-full' | 'mcp-curated' | 'mcp-minimal', Set<string> | null> = {
  'mcp-full': null,
  'mcp-curated': new Set([
    'browser_navigate',
    'browser_navigate_back',
    'browser_snapshot',
    'browser_find',
    'browser_click',
    'browser_type',
    'browser_fill_form',
    'browser_select_option',
    'browser_press_key',
    'browser_hover',
    'browser_wait_for',
    'browser_tabs',
    'browser_handle_dialog',
    'browser_evaluate',
  ]),
  'mcp-minimal': new Set(['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type']),
};

export type McpProfile = keyof typeof PROFILES;

/** A Playwright MCP server running as a child process, one per agent run. */
export class PlaywrightMcpBackend implements BrowserBackend {
  readonly name: BackendName;
  private client = new Client({ name: 'rpa-agent', version: '0.2.0' });
  private transport: StdioClientTransport;

  constructor(profile: McpProfile = 'mcp-curated') {
    this.name = profile;
    const cli = path.join(path.dirname(require.resolve('@playwright/mcp/package.json')), 'cli.js');
    const args = [cli, '--isolated', '--image-responses', 'omit', '--output-dir', path.resolve('.playwright-mcp'), '--file-paths', 'absolute'];
    if (process.env.HEADLESS !== 'false') args.push('--headless');
    if (process.env.BROWSER_EXECUTABLE_PATH) args.push('--executable-path', process.env.BROWSER_EXECUTABLE_PATH);
    if (process.env.IGNORE_HTTPS_ERRORS === 'true') args.push('--ignore-https-errors');
    if (process.env.BROWSER_NO_SANDBOX === 'true') args.push('--no-sandbox');
    // "none" stops snapshots being attached to every action result; the model calls browser_snapshot when it needs one.
    if (process.env.PW_SNAPSHOT_MODE) args.push('--snapshot-mode', process.env.PW_SNAPSHOT_MODE);
    this.transport = new StdioClientTransport({ command: process.execPath, args, stderr: 'pipe' });
  }

  async start(): Promise<BrowserTool[]> {
    await this.client.connect(this.transport);
    const { tools } = await this.client.listTools();
    const allowed = PROFILES[this.name as McpProfile];
    return tools
      .filter((t) => !allowed || allowed.has(t.name))
      .map((t) => ({ name: t.name, description: t.description ?? '', inputSchema: t.inputSchema as Record<string, unknown> }));
  }

  /** Calls a tool and flattens its text content. Never throws: errors are returned as text so the LLM can recover. */
  async call(name: string, args: Record<string, unknown>): Promise<ToolOutput> {
    try {
      const res = await this.client.callTool({ name, arguments: args });
      const content = (res.content ?? []) as Array<{ type: string; text?: string }>;
      const text = content
        .filter((c) => c.type === 'text' && c.text)
        .map((c) => c.text)
        .join('\n');
      return { text: (await inlineSnapshots(text)) || '(no output)', isError: Boolean(res.isError) };
    } catch (err) {
      return { text: `Tool call failed: ${(err as Error).message}`, isError: true };
    }
  }

  async close(): Promise<void> {
    try {
      await this.client.callTool({ name: 'browser_close', arguments: {} });
    } catch {
      // browser may already be gone
    }
    await this.client.close().catch(() => {});
  }
}

/**
 * Newer Playwright MCP versions write page snapshots after actions to a .yml file and only link it in the result.
 * The LLM cannot open files, so inline the snapshot content in place of the link.
 */
async function inlineSnapshots(text: string): Promise<string> {
  const links = [...text.matchAll(/\[Snapshot\]\(([^)]+\.yml)\)/g)];
  for (const [link, file] of links) {
    try {
      const yaml = await fs.readFile(file, 'utf8');
      text = text.replace(link, `\n\`\`\`yaml\n${yaml.trim()}\n\`\`\``);
    } catch {
      // leave the link as-is
    }
  }
  return text;
}
