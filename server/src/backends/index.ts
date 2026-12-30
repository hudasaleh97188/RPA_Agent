import { AgentBrowserBackend } from './agentBrowser.js';
import { PlaywrightMcpBackend } from './playwrightMcp.js';
import { StagehandBackend } from './stagehand.js';
import type { BackendName, BrowserBackend } from './types.js';

export * from './types.js';

export function createBackend(name: BackendName): BrowserBackend {
  switch (name) {
    case 'agent-browser':
      return new AgentBrowserBackend();
    case 'stagehand':
      return new StagehandBackend();
    default:
      return new PlaywrightMcpBackend(name);
  }
}
