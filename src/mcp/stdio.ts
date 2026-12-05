import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { initializePostgreSQL } from '../db.js';
import { startPageViewJobs } from '../services/page-view-day-service.js';
import { createMcpServer } from './core.js';

const transport = new StdioServerTransport();

const { server } = createMcpServer();

await server.connect(transport);

// Agent reads are counted in memory and written by this process.
initializePostgreSQL()
  .then(dal => startPageViewJobs(dal, { closeDays: false }))
  .catch(() => undefined);
