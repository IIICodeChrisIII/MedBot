import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { createApi } from './api';
import { ROOT } from '../engine/registry';

const PORT = Number(process.env.PORT ?? 5178);
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

const api = await createApi();
app.use('/api', api.router);

const dist = path.join(ROOT, 'dist');
const useVite = process.env.NODE_ENV !== 'production' || !existsSync(dist);
if (useVite) {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: path.join(ROOT, 'vite.config.ts'),
    server: { middlewareMode: true, hmr: { port: PORT + 1 } },
    appType: 'spa',
  });
  app.use(vite.middlewares);
} else {
  app.use(express.static(dist));
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.listen(PORT, () => {
  console.log(`\n  MedBot is ready: http://localhost:${PORT}\n`);
  console.log(`  text provider: ${api.llmInfo()}`);
  console.log(`  voice: ${api.realtimeInfo()}\n`);
});
