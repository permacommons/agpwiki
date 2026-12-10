import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import config from 'config';
import express, { type NextFunction, type Request, type Response } from 'express';

import { apiSecurityHeaders } from '../routes/security-headers.js';
import { isJsonParseError } from './http-errors.js';

export const createMcpHttpApp = (options: Parameters<typeof createMcpExpressApp>[0]) => {
  const app = express();
  // The OAuth challenge uses req.protocol behind a TLS-terminating proxy.
  app.set('trust proxy', config.get<boolean | string | number | string[]>('server.trustProxy'));
  app.disable('x-powered-by');
  app.use(apiSecurityHeaders);

  // The SDK validates Host and parses JSON during request dispatch.
  const sdkApp = createMcpExpressApp(options);
  sdkApp.disable('x-powered-by');
  app.use(sdkApp);
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (isJsonParseError(error)) {
      if (!res.headersSent) {
        res.status(400).json({
          jsonrpc: '2.0',
          error: { code: -32600, message: 'Invalid request: malformed JSON.' },
          id: null,
        });
      }
      return;
    }
    next(error);
  });
  return app;
};
