import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import dotenv from 'dotenv';
import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { ManifestLoader } from './src/manifest-loader';
import { register, requestDuration, requestsTotal, variantRequestsTotal } from './src/metrics';
import { Streamer } from './src/streamer';
import { DEFAULT_STREAM, isPreset, streamLabel } from './streams';

export function createApp(streamer = new Streamer()): Express {
  const app = express();

  // Players on other origins may ask for permission first; Chromecast always does
  app.options(['/live.m3u8', '/vod.m3u8'], (_req, res) => {
    allowOtherOrigins(res);
    res.set('Access-Control-Allow-Methods', 'GET, HEAD');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Accept-Encoding, Range');
    res.sendStatus(204);
  });

  app.get('/live.m3u8', manifestHandler('live', (req, stream, variant) =>
    streamer.convertVODToLive(stream, variant, {
      start: numberParam(req, 'start'),
      now: numberParam(req, 'now'),
      windowSize: numberParam(req, 'windowSize'),
      windowDuration: numberParam(req, 'windowDuration'),
    })));

  app.get('/vod.m3u8', manifestHandler('vod', (req, stream, variant) =>
    streamer.makeVOD(stream, variant, numberParam(req, 'duration'))));

  app.get('/health', (_req, res) => {
    res.sendStatus(200);
  });

  app.get('/metrics', async (_req, res) => {
    res.set('Content-Type', register.contentType);
    res.send(await register.metrics());
  });

  return app;
}

type BuildManifest = (req: Request, stream?: string, variant?: number) => Promise<string>;

/** What both playlist endpoints share: common parameters, response headers, errors and metrics. */
function manifestHandler(endpoint: 'live' | 'vod', build: BuildManifest): RequestHandler {
  return async (req, res) => {
    const stream = stringParam(req, 'stream');
    const type = stringParam(req, 'variant') ? 'variant' : 'master';
    const labels = { stream: streamLabel(stream), endpoint, type };
    const stopTimer = requestDuration.startTimer(labels);

    allowOtherOrigins(res);

    try {
      const variant = numberParam(req, 'variant');
      const manifest = await build(req, stream, variant);

      // Counted only once the variant is known to exist, or made-up numbers would pile up as labels
      if (variant !== undefined && isPreset(stream ?? DEFAULT_STREAM)) {
        variantRequestsTotal.inc({ stream: labels.stream, endpoint, variant });
      }

      // A live playlist is outdated within seconds
      if (endpoint === 'live') res.set('Cache-Control', 'no-cache');
      // A Buffer keeps Express from adding a charset to the content type
      res.set('Content-Type', 'application/vnd.apple.mpegurl');
      res.send(Buffer.from(manifest, 'utf-8'));
      requestsTotal.inc({ ...labels, result: 'success' });
    } catch (error) {
      // RangeError means that the request asked for something that doesn't exist or isn't allowed
      const isBadRequest = error instanceof RangeError;
      if (!isBadRequest) console.error(`Error processing ${endpoint} request:`, error);

      res.status(isBadRequest ? 400 : 500).type('text/plain').send((error as Error).message);
      requestsTotal.inc({ ...labels, result: isBadRequest ? 'rejected' : 'error' });
    } finally {
      stopTimer();
    }
  };
}

function allowOtherOrigins(res: Response): void {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range');
}

function stringParam(req: Request, name: string): string | undefined {
  const raw = req.query[name];
  // Express makes an array of a repeated parameter. As text, it fails the checks that follow.
  return typeof raw === 'string' || raw === undefined ? raw || undefined : JSON.stringify(raw);
}

function numberParam(req: Request, name: string): number | undefined {
  const raw = stringParam(req, name);
  if (raw === undefined) return undefined;

  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`Invalid ${name}: ${raw}`);

  return value;
}

function startServer(): void {
  dotenv.config({ quiet: true });

  const { PORT, SSL, SSL_KEY_PATH, SSL_CERT_PATH, SSL_PASSPHRASE, ALLOW_PRIVATE_ORIGINS } = process.env;
  const port = Number(PORT || 3000);
  const loader = new ManifestLoader({ allowPrivateOrigins: Boolean(ALLOW_PRIVATE_ORIGINS) });
  const app = createApp(new Streamer(loader));

  const server = SSL
    ? https.createServer({
      key: fs.readFileSync(SSL_KEY_PATH || 'cert/key.pem'),
      cert: fs.readFileSync(SSL_CERT_PATH || 'cert/cert.pem'),
      passphrase: SSL_PASSPHRASE || undefined,
    }, app)
    : http.createServer(app);

  server.listen(port, () => console.log(`HLS VOD-to-Live stream converter is running on port ${port}`));

  // Node ignores these as the main process of a container, so "docker stop" and Ctrl+C would hang
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => server.close());
}

if (require.main === module) startServer();
