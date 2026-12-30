import { createPool, migrate } from './db/index.js';
import { seed } from './seed.js';

const pool = createPool();
await migrate(pool);
console.log((await seed(pool)) ? 'Loaded sample data.' : 'Database already has data; nothing loaded.');
await pool.end();
