import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const require = createRequire(import.meta.url);

/** The subset of Playwright MCP tools we expose to the LLM. Fewer tools = smaller prompts, better picks by small models. */
const ALLOWED_TOOLS = new Set([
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
]);

export interface BrowserTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** A Playwright MCP server running as a child process, one per agent run. */
export class BrowserSession {
  private client = new Client({ name: 'rpa-agent', version: '0.1.0' });
  private transport: StdioClientTransport;

  constructor() {
    const cli = path.join(path.dirname(require.resolve('@playwright/mcp/package.json')), 'cli.js');
    const args = [cli, '--isolated', '--image-responses', 'omit', '--output-dir', path.resolve('.playwright-mcp'), '--file-paths', 'absolute'];
    if (process.env.HEADLESS !== 'false') args.push('--headless');
    if (process.env.BROWSER_EXECUTABLE_PATH) args.push('--executable-path', process.env.BROWSER_EXECUTABLE_PATH);
    if (process.env.IGNORE_HTTPS_ERRORS === 'true') args.push('--ignore-https-errors');
    if (process.env.BROWSER_NO_SANDBOX === 'true') args.push('--no-sandbox');
    this.transport = new StdioClientTransport({ command: process.execPath, args, stderr: 'pipe' });
  }

  async start(): Promise<BrowserTool[]> {
    await this.client.connect(this.transport);
    const { tools } = await this.client.listTools();
    return tools
      .filter((t) => ALLOWED_TOOLS.has(t.name))
      .map((t) => ({ name: t.name, description: t.description ?? '', inputSchema: t.inputSchema as Record<string, unknown> }));
  }

  /** Calls a tool and flattens its text content. Never throws: errors are returned as text so the LLM can recover. */
  async call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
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
