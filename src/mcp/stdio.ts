import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { initializePostgreSQL } from '../db.js';
import { startPageViewJobs } from '../services/page-view-day-service.js';
import { getUserRoles } from '../services/roles.js';
import { AuthError, resolveAuthUserId } from './auth.js';
import { createMcpServer } from './core.js';

const resolveStdioRoles = async () => {
  if (!process.env.AGPWIKI_MCP_TOKEN) return [];
  const dal = await initializePostgreSQL();
  try {
    const userId = await resolveAuthUserId();
    return getUserRoles(dal, userId);
  } catch (error) {
    if (error instanceof AuthError) return [];
    throw error;
  }
};

const transport = new StdioServerTransport();
const { server } = createMcpServer({ userRoles: await resolveStdioRoles() });

await server.connect(transport);

// Agent reads are counted in memory and written by this process.
initializePostgreSQL()
  .then(dal => startPageViewJobs(dal))
  .catch(() => undefined);
