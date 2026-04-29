import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { registerRoutes } from './registerRoutes';
import { paths } from './config';
import { JsonStoreError } from './stores';

function readBuildMeta(distIndex: string) {
  if (!fs.existsSync(distIndex)) {
    return { buildId: '', assets: [] as string[] };
  }
  const html = fs.readFileSync(distIndex, 'utf-8');
  const assets = Array.from(html.matchAll(/\/assets\/[^"' )]+/g)).map((match) => match[0]);
  return {
    buildId: crypto.createHash('sha1').update(html).digest('hex').slice(0, 12),
    assets,
  };
}

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use((error: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error?.type === 'entity.too.large') {
      res.status(413).json({ error: '提交的小说内容过大，请拆分后重试，或先存到小说库再制作。' });
      return;
    }
    if (error instanceof JsonStoreError) {
      res.status(500).json({ error: error.message, errorCode: 'store_corrupted' });
      return;
    }
    if (_req.path.startsWith('/api/')) {
      res.status(500).json({
        error: error instanceof Error && error.message ? error.message : '服务内部错误',
        errorCode: 'internal_error',
      });
      return;
    }
    next(error);
  });
  const distDir = path.join(paths.projectRoot, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  app.get('/api/app-build', (_req, res) => {
    res.json(readBuildMeta(distIndex));
  });
  registerRoutes(app);
  if (fs.existsSync(distIndex)) {
    app.use(
      express.static(distDir, {
        setHeaders(res) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        },
      }),
    );
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(distIndex);
    });
  }
  return app;
}
