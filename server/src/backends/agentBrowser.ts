import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { BackendName, BrowserBackend, BrowserTool, ToolOutput } from './types.js';

const require = createRequire(import.meta.url);

/**
 * Vercel's agent-browser CLI behind a small tool set.
 * Token savings come from three places:
 *  - 7 short tool schemas instead of Playwright MCP's long ones,
 *  - `snapshot -i -c`: interactive elements only, empty wrappers removed,
 *  - `--delta` after actions: only what changed since the last snapshot is returned.
 * Content (tables, text) is read on demand with get_text / eval instead of riding along in every snapshot.
 */
const TOOLS: BrowserTool[] = [
  tool('browser_navigate', 'Open a URL. Returns the interactive elements of the page with refs like @e12.', {
    url: { type: 'string' },
  }, ['url']),
  tool(
    'browser_snapshot',
    'Get page state. Default: interactive elements only (small). Set selector (CSS, e.g. "table", "main") to read the content inside that element.',
    { selector: { type: 'string' } },
  ),
  tool('browser_click', 'Click an element by ref (e.g. "@e12"). Returns what changed on the page.', { ref: { type: 'string' } }, ['ref']),
  tool('browser_fill', 'Clear an input and type text into it.', { ref: { type: 'string' }, text: { type: 'string' } }, ['ref', 'text']),
  tool('browser_press', 'Press a key, e.g. "Enter".', { key: { type: 'string' } }, ['key']),
  tool('browser_select', 'Choose an option in a dropdown.', { ref: { type: 'string' }, value: { type: 'string' } }, ['ref', 'value']),
  tool(
    'browser_eval',
    'Run a JavaScript expression in the page and return its JSON result. Best way to pull tables or lists: return exactly the data you need.',
    { script: { type: 'string' } },
    ['script'],
  ),
];

export class AgentBrowserBackend implements BrowserBackend {
  readonly name: BackendName = 'agent-browser';
  private session = `rpa-${randomUUID().slice(0, 8)}`;
  private bin = path.join(path.dirname(require.resolve('agent-browser/package.json')), 'bin', 'agent-browser.js');

  async start(): Promise<BrowserTool[]> {
    return TOOLS;
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolOutput> {
    const s = (k: string) => String(args[k] ?? '');
    try {
      switch (name) {
        case 'browser_navigate':
          await this.run(['open', s('url')]);
          return ok(await this.run(['snapshot', '-i', '-c', '--full']));
        case 'browser_snapshot':
          return ok(await this.run(args.selector ? ['snapshot', '-c', '-s', s('selector')] : ['snapshot', '-i', '-c', '--full']));
        case 'browser_click':
          return ok(await this.actThenDelta(['click', ref(s('ref'))]));
        case 'browser_fill':
          return ok(await this.actThenDelta(['fill', ref(s('ref')), '--', s('text')]));
        case 'browser_press':
          return ok(await this.actThenDelta(['press', '--', s('key')]));
        case 'browser_select':
          return ok(await this.actThenDelta(['select', ref(s('ref')), '--', s('value')]));
        case 'browser_eval':
          return ok(compactJson(await this.run(['eval', s('script')])));
        default:
          return { text: `Unknown tool ${name}`, isError: true };
      }
    } catch (err) {
      return { text: `Tool call failed: ${(err as Error).message}`, isError: true };
    }
  }

  async close(): Promise<void> {
    await this.run(['close']).catch(() => {});
  }

  private async actThenDelta(cmd: string[]): Promise<string> {
    const out = await this.run(cmd);
    const delta = await this.run(['snapshot', '-i', '-c', '--delta']);
    return `${out.trim()}\n${delta.trim()}`;
  }

  /** No shell: arguments go straight to the binary, so page text or model output cannot inject commands. */
  private run(cmd: string[]): Promise<string> {
    const flags = ['--session', this.session];
    if (process.env.IGNORE_HTTPS_ERRORS === 'true') flags.push('--ignore-https-errors');
    if (process.env.HEADLESS === 'false') flags.push('--headed');
    const env = { ...process.env };
    if (process.env.BROWSER_EXECUTABLE_PATH) env.AGENT_BROWSER_EXECUTABLE_PATH = process.env.BROWSER_EXECUTABLE_PATH;
    if (process.env.BROWSER_NO_SANDBOX === 'true') env.AGENT_BROWSER_ARGS = [env.AGENT_BROWSER_ARGS, '--no-sandbox'].filter(Boolean).join(',');
    return new Promise((resolve, reject) => {
      execFile(process.execPath, [this.bin, ...flags, ...cmd], { env, timeout: 60_000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || stdout || err.message).trim().slice(0, 1000)));
        else resolve(stdout);
      });
    });
  }
}

/** agent-browser pretty-prints eval results; the indentation alone can double the tokens of a table. */
function compactJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text;
  }
}

function ref(r: string): string {
  const t = r.trim();
  return /^e\d+$/.test(t) ? `@${t}` : t;
}

function ok(text: string): ToolOutput {
  return { text: text.trim() || '(no output)', isError: false };
}

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[] = []): BrowserTool {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}
