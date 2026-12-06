import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { initDatabase, isPostgresMode } from './server/db.ts';
import { registerApiRoutes } from './server/routes.ts';
import { initStorage, isSupabaseStorageEnabled } from './server/storage.ts';

async function startServer() {
  await initDatabase();
  await initStorage();

  const app = express();
  const httpServer = http.createServer(app);
  const PORT = Number(process.env.PORT) || 3000;

  // Preserve raw body on webhook route for HMAC signature verification
  app.use('/api/webhooks/payment', express.raw({ type: 'application/json' }));
  app.use(express.json({ limit: '4mb' }));

  registerApiRoutes(app);

  let useViteDev = process.env.NODE_ENV !== 'production';
  if (useViteDev) {
    try {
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
    } catch {
      useViteDev = false;
    }
  }

  if (!useViteDev) {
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

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled Express error:', err);
    if (!res.headersSent) {
      res.status(500).json({ message: 'Terjadi kesalahan internal pada server.' });
    }
  });

  const server = httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Server PPDB SMK Global Prima berjalan pada port ${PORT} | DB: ${isPostgresMode ? 'PostgreSQL (Supabase)' : 'SQLite lokal'} | Storage: ${isSupabaseStorageEnabled() ? 'Supabase Storage' : 'Disk lokal'}`
    );
  });

  const shutdown = (signal: string) => {
    console.log(`Menerima sinyal ${signal}, menutup server dengan aman...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', reason);
});

startServer().catch((err) => {
  console.error('Gagal menjalankan server:', err);
  process.exit(1);
});
