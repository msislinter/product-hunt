import { serve } from '@hono/node-server';
import { ensureEnvLoaded } from '@product-hunt/core';
import { closeDb } from '@product-hunt/db';
import { pathToFileURL } from 'node:url';
import { app, createApp, type AppType, type CreateAppOptions } from './app.js';

export { app, createApp, type AppType, type CreateAppOptions };
export { createApiSourceRegistry } from './registry.js';

export function startApiServer(port = Number(process.env.API_PORT ?? 3001)) {
  ensureEnvLoaded();
  const server = serve(
    {
      fetch: app.fetch,
      port,
    },
    (info) => {
      console.log(
        `[api] Product Hunt API listening on http://localhost:${info.port}`,
      );
    },
  );

  const shutdown = async (signal: string) => {
    console.log(`[api] Received ${signal}, shutting down...`);
    server.close();
    await closeDb().catch(() => undefined);
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  return server;
}

const isEntrypoint =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  startApiServer();
}
