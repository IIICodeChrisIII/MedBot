import express from 'express';
import { createApi } from './api';

/**
 * Vercel function: the same API as the local server, without Vite (Vercel serves the built frontend from dist/).
 * Bundled to api/index.js by `npm run build:api`.
 */
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
const api = await createApi();
app.use('/api', api.router);

export default app;
