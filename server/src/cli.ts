/**
 * Run the agent from the terminal:
 *   npm run cli -w server -- <url> '<schema-or-example-json>' ["instructions"] [--backend agent-browser] [--no-replay] [--checks '[{"path":"filters.region","equals":"GCC"}]']
 * Backends: mcp-full | mcp-curated | mcp-minimal | agent-browser | stagehand
 */
import { runAgent, resolveBackend } from './agent.js';
import { BACKENDS } from './backends/index.js';

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv.splice(i, 2)[1] : undefined;
};
const backendArg = flag('--backend');
const checksArg = flag('--checks');
const noReplay = argv.includes('--no-replay') && Boolean(argv.splice(argv.indexOf('--no-replay'), 1));
const [url, schema, instructions] = argv;

if (!url || !schema || (backendArg && !(BACKENDS as readonly string[]).includes(backendArg))) {
  console.error(`Usage: npm run cli -w server -- <url> '<schema-or-example-json>' ["instructions"] [--backend ${BACKENDS.join('|')}] [--no-replay] [--checks '<json>']`);
  process.exit(1);
}

runAgent(
  {
    url,
    outputSchema: JSON.parse(schema),
    instructions,
    backend: resolveBackend(backendArg),
    replay: noReplay ? false : undefined,
    checks: checksArg ? JSON.parse(checksArg) : undefined,
    credentials: { username: process.env.RPA_USERNAME, password: process.env.RPA_PASSWORD },
  },
  (e) => {
    if (e.type === 'tool_call') console.error(`→ [${e.step}] ${e.name} ${JSON.stringify(e.args)}`);
    else if (e.type === 'tool_result' && e.isError) console.error(`  ✗ ${e.text.slice(0, 200)}`);
    else if (e.type === 'thought') console.error(`  💭 ${e.text.slice(0, 300)}`);
    else if (e.type === 'status') console.error(`… ${e.message}`);
    else if (e.type === 'usage') console.error(`  tokens: ${e.promptTokens} in / ${e.completionTokens} out`);
    else if (e.type === 'result') {
      const u = e.usage;
      console.error(
        `\n== ${u.backend}${u.replayed ? ' (replayed, no LLM)' : ''}: ${u.llmCalls} LLM calls, ` +
          `${u.promptTokens.toLocaleString()} prompt + ${u.completionTokens.toLocaleString()} completion tokens` +
          (u.innerPromptTokens ? `, + ${(u.innerPromptTokens + u.innerCompletionTokens).toLocaleString()} inside Stagehand` : '') +
          (u.cost !== undefined ? `, $${u.cost.toFixed(4)}` : ''),
      );
    }
  },
)
  .then((data) => console.log(JSON.stringify(data, null, 2)))
  .catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
