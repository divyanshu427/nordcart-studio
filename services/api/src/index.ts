import express from 'express';
import cors from 'cors';
import { migrate } from './migrate.js';
import { adminRouter } from './routes/admin.js';
import { storefrontRouter } from './routes/storefront.js';

const app = express();
const PORT = Number(process.env.PORT ?? 4000);

app.use(cors({ origin: ['http://localhost:5173', 'http://localhost:5174'] }));
app.use(express.json({ limit: '2mb' }));

app.use('/admin', adminRouter);
app.use('/storefront', storefrontRouter);

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

async function start() {
  try {
    await migrate();
    app.listen(PORT, () => {
      console.log(`[api] listening on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('[api] failed to start', err);
    process.exit(1);
  }
}

start();
