import path from 'node:path';
import type { BackendName, BrowserBackend, BrowserTool, InnerUsage, ToolOutput } from './types.js';

/**
 * Stagehand v3 (local mode). The agent's LLM only sees four short tools and short results;
 * the page itself goes to Stagehand's own LLM inside act/extract/observe.
 * That inner cost is real, so it is reported through innerUsage() and counted in the run totals.
 *
 * With STAGEHAND_CACHE_DIR set (default .rpa-cache/stagehand), a repeated act() on an unchanged
 * page replays the cached selector with no inner LLM call.
 *
 * Model: Stagehand strips the provider prefix, so for OpenRouter use STAGEHAND_MODEL=openai/<openrouter id>,
 * e.g. openai/openai/gpt-4.1-mini. Any OpenAI-compatible endpoint works via STAGEHAND_BASE_URL.
 */
const TOOLS: BrowserTool[] = [
  tool('browser_navigate', 'Open a URL.', { url: { type: 'string' } }, ['url']),
  tool(
    'browser_act',
    'Do one action described in plain words, e.g. "click the Accept cookies button" or "type {{USERNAME}} into the email field".',
    { action: { type: 'string' } },
    ['action'],
  ),
  tool('browser_observe', 'List the actions available on the page that match an instruction, e.g. "find the pagination links".', {
    instruction: { type: 'string' },
  }, ['instruction']),
  tool('browser_extract', 'Extract data from the current page. Describe exactly what to extract; the result comes back as JSON.', {
    instruction: { type: 'string' },
  }, ['instruction']),
];

export class StagehandBackend implements BrowserBackend {
  readonly name: BackendName = 'stagehand';
  private sh: any;
  private secrets: Record<string, string> = {};

  /** Credentials are passed to Stagehand as variables, so its LLM only sees %username% / %password%. */
  setSecrets(creds: { username?: string; password?: string }, _startUrl?: string): void {
    if (creds.username) this.secrets.username = creds.username;
    if (creds.password) this.secrets.password = creds.password;
  }

  async start(): Promise<BrowserTool[]> {
    let mod: any;
    try {
      mod = await import('@browserbasehq/stagehand');
    } catch {
      throw new Error('Stagehand is not installed. Run: npm install @browserbasehq/stagehand@3 -w server');
    }
    const args = process.env.BROWSER_NO_SANDBOX === 'true' ? ['--no-sandbox'] : [];
    this.sh = new mod.Stagehand({
      env: 'LOCAL',
      verbose: 0,
      disablePino: true,
      cacheDir: process.env.STAGEHAND_CACHE_DIR || path.resolve('.rpa-cache/stagehand'),
      localBrowserLaunchOptions: {
        headless: process.env.HEADLESS !== 'false',
        executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined,
        ignoreHTTPSErrors: process.env.IGNORE_HTTPS_ERRORS === 'true',
        args,
      },
      model: {
        modelName: process.env.STAGEHAND_MODEL || 'openai/openai/gpt-4.1-mini',
        apiKey: process.env.STAGEHAND_API_KEY || process.env.OPENROUTER_API_KEY,
        baseURL: process.env.STAGEHAND_BASE_URL || process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
        openaiEndpointFormat: 'chat',
      },
    });
    await this.sh.init();
    return TOOLS;
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolOutput> {
    const s = (k: string) => String(args[k] ?? '');
    try {
      const page = this.sh.context.pages()[0];
      switch (name) {
        case 'browser_navigate':
          await page.goto(s('url'));
          return { text: `Opened ${s('url')}. Use browser_observe or browser_extract to read it.`, isError: false };
        case 'browser_act': {
          const action = s('action').replaceAll('{{USERNAME}}', '%username%').replaceAll('{{PASSWORD}}', '%password%');
          const r = await this.sh.act(action, { variables: this.secrets });
          return { text: r.success ? `Done: ${r.actionDescription || r.message}` : `Failed: ${r.message}`, isError: !r.success };
        }
        case 'browser_observe': {
          const found = (await this.sh.observe(s('instruction'))) as Array<{ description: string; method?: string }>;
          return { text: found.map((f, i) => `${i + 1}. ${f.description}${f.method ? ` (${f.method})` : ''}`).join('\n') || 'Nothing found.', isError: false };
        }
        case 'browser_extract':
          return { text: JSON.stringify(await this.sh.extract(s('instruction'))), isError: false };
        default:
          return { text: `Unknown tool ${name}`, isError: true };
      }
    } catch (err) {
      return { text: `Tool call failed: ${(err as Error).message}`, isError: true };
    }
  }

  async innerUsage(): Promise<InnerUsage> {
    const m = await this.sh?.metrics;
    return { promptTokens: m?.totalPromptTokens ?? 0, completionTokens: m?.totalCompletionTokens ?? 0, calls: 0 };
  }

  async close(): Promise<void> {
    await this.sh?.close().catch(() => {});
  }
}

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[] = []): BrowserTool {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}
