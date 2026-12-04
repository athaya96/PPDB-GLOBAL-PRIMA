import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { initDatabase } from './server/db.ts';
import { registerApiRoutes } from './server/routes.ts';

dotenv.config();

async function startServer() {
  initDatabase();

  const app = express();
  const httpServer = http.createServer(app);
  const PORT = 3000;

  // Preserve raw body on webhook route for HMAC signature verification
  app.use('/api/webhooks/payment', express.raw({ type: 'application/json' }));
  app.use(express.json({ limit: '4mb' }));

  registerApiRoutes(app);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        allowedHosts: ['.run.app'],
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ message: 'Endpoint API tidak ditemukan.' });
        return;
      }
      const indexHtml = path.join(distPath, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build belum tersedia. Jalankan npm run build.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server PPDB SMK Global Prima berjalan pada port ${PORT}`);
  });
}

startServer();
