import type { Request, Response } from 'express';

const sseClients = new Set<Response>();
let version = 0;

export function bumpTaskStream() {
  version += 1;
  const payload = `event: tasks\ndata: ${JSON.stringify({ version, ts: Date.now() })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

export function registerSseStreamRoute(
  getHasActiveWork: () => boolean,
) {
  return (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    res.write(`event: ready\ndata: {}\n\n`);
    sseClients.add(res);
    const ping = setInterval(() => {
      if (!getHasActiveWork()) return;
      res.write(`event: ping\ndata: {}\n\n`);
    }, 15_000);
    req.on('close', () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
  };
}
