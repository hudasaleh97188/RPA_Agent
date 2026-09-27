/**
 * Run the agent from the terminal:
 *   npm run cli -w server -- <url> '<schema-or-example-json>' ["instructions"]
 */
import { runAgent } from './agent.js';

const [url, schema, instructions] = process.argv.slice(2);
if (!url || !schema) {
  console.error('Usage: npm run cli -w server -- <url> \'<schema-or-example-json>\' ["instructions"]');
  process.exit(1);
}

runAgent(
  {
    url,
    outputSchema: JSON.parse(schema),
    instructions,
    credentials: { username: process.env.RPA_USERNAME, password: process.env.RPA_PASSWORD },
  },
  (e) => {
    if (e.type === 'tool_call') console.error(`→ [${e.step}] ${e.name} ${JSON.stringify(e.args)}`);
    else if (e.type === 'tool_result' && e.isError) console.error(`  ✗ ${e.text.slice(0, 200)}`);
    else if (e.type === 'thought') console.error(`  💭 ${e.text.slice(0, 300)}`);
    else if (e.type === 'status') console.error(`… ${e.message}`);
  },
)
  .then((data) => console.log(JSON.stringify(data, null, 2)))
  .catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
