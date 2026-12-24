import * as fs from 'fs';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { createApp } from '../main';
import { register, variantRequestsTotal } from '../src/metrics';
import { streams } from '../streams';
import { lines, media, mockOrigin } from './helpers';

jest.mock('axios');

const STREAM = 'https://cdn.example.com/vod.m3u8';

describe('HTTP API', () => {
  let server: Server;
  let base: string;

  beforeAll(done => {
    server = createApp().listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });

  afterAll(done => {
    server.close(done);
  });

  beforeEach(() => {
    register.resetMetrics();
    mockOrigin({ [STREAM]: media(3) });
  });

  const get = (path: string, params: Record<string, string> = {}) =>
    fetch(`${base}${path}?${new URLSearchParams(params).toString()}`);

  it('serves playlists that a browser player on another origin can read', async () => {
    const response = await get('/live.m3u8', { stream: STREAM, start: '0', now: '10000', windowSize: '2' });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    const body = await response.text();
    expect(body).toContain('#EXT-X-MEDIA-SEQUENCE:1');
    expect(body.match(/#EXTINF/g)).toHaveLength(2);
  });

  it.each(['/live.m3u8', '/vod.m3u8'])('lets players on other origins ask for permission first: %s', async path => {
    const response = await fetch(base + path, {
      method: 'OPTIONS',
      headers: { 'Origin': 'https://player.example.com', 'Access-Control-Request-Headers': 'range' },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toContain('GET');
    expect(response.headers.get('access-control-allow-headers')).toContain('Range');
  });

  it('lets players on other origins read errors too', async () => {
    const response = await get('/live.m3u8', { stream: 'junk' });
    expect(response.status).toBe(400);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('serves the default preset when no stream is given', async () => {
    mockOrigin({ [streams.BigBuckBunny]: lines('#EXT-X-STREAM-INF:BANDWIDTH=1', 'v0.m3u8') });
    const response = await get('/live.m3u8');

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('/live.m3u8?variant=0&start=');
  });

  it('loops a VOD to the requested duration', async () => {
    const response = await get('/vod.m3u8', { stream: STREAM, duration: '45' });
    const body = await response.text();

    expect(body.match(/#EXTINF/g)).toHaveLength(5);
    expect(body).toContain('#EXT-X-ENDLIST');
  });

  it.each([
    ['/live.m3u8', 'windowSize', 'abc'],
    ['/live.m3u8', 'windowSize', '0'],
    ['/live.m3u8', 'windowSize', '1000000000'],
    ['/live.m3u8', 'windowDuration', '0'],
    ['/live.m3u8', 'start', 'yesterday'],
    ['/live.m3u8', 'variant', '-1'],
    ['/vod.m3u8', 'duration', 'Infinity'],
    ['/vod.m3u8', 'duration', '1e12'],
    ['/vod.m3u8', 'variant', '5'],
  ])('%s answers 400 to %s=%s', async (path, name, value) => {
    const response = await get(path, { stream: STREAM, [name]: value });
    expect(response.status).toBe(400);
  });

  it('answers 400 to a repeated parameter', async () => {
    const stream = encodeURIComponent(STREAM);
    expect((await fetch(`${base}/vod.m3u8?stream=${stream}&stream=${stream}`)).status).toBe(400);
    expect((await fetch(`${base}/vod.m3u8?stream=${stream}&duration=1&duration=2`)).status).toBe(400);
  });

  it('returns errors as plain text, so that input in them is never run as HTML', async () => {
    const response = await get('/vod.m3u8', { stream: '<script>alert(1)</script>' });

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('text/plain');
  });

  it('answers 500 when the origin fails', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const response = await get('/vod.m3u8', { stream: 'https://cdn.example.com/missing.m3u8' });

    expect(response.status).toBe(500);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('reports health and request metrics', async () => {
    expect((await get('/health')).status).toBe(200);

    await get('/vod.m3u8', { stream: STREAM });
    await get('/vod.m3u8', { stream: STREAM, variant: '9' });
    const metrics = await (await get('/metrics')).text();

    expect(metrics).toContain('streamer_requests_total{stream="custom",endpoint="vod",type="master",result="success"} 1');
    expect(metrics).toContain('streamer_requests_total{stream="custom",endpoint="vod",type="variant",result="rejected"} 1');
  });

  it('counts the variants of presets, but not of custom streams', async () => {
    mockOrigin({
      [streams.ARTEChina]: lines('#EXT-X-STREAM-INF:BANDWIDTH=1', 'v0.m3u8'),
      'https://test-streams.mux.dev/test_001/v0.m3u8': media(3),
      [STREAM]: lines('#EXT-X-STREAM-INF:BANDWIDTH=1', 'v0.m3u8'),
      'https://cdn.example.com/v0.m3u8': media(3),
    });
    await get('/live.m3u8', { stream: 'ARTEChina', variant: '0' });
    await get('/live.m3u8', { stream: STREAM, variant: '0' });

    expect((await variantRequestsTotal.get()).values).toEqual([
      { labels: { stream: 'ARTEChina', endpoint: 'live', variant: 0 }, value: 1 },
    ]);
  });

  it('exposes every metric that the Grafana dashboard asks for', async () => {
    const dashboard = fs.readFileSync('grafana/dashboards/streamer.json', 'utf-8');
    const exposed = await register.metrics();
    const used = new Set(dashboard.match(/\b(streamer|process|nodejs)_\w+/g));

    expect(used.size).toBeGreaterThan(0);
    for (const name of used) expect(exposed).toContain(`# TYPE ${name.replace(/_bucket$/, '')} `);
  });

  it('tells caches to check a live playlist every time', async () => {
    expect((await get('/live.m3u8', { stream: STREAM })).headers.get('cache-control')).toBe('no-cache');
    expect((await get('/vod.m3u8', { stream: STREAM })).headers.get('cache-control')).toBeNull();
  });

  it('does not collect a metric for every made-up stream or variant', async () => {
    const countSeries = async () => (await register.metrics()).split('\n').filter(line => line.startsWith('streamer_')).length;

    await get('/vod.m3u8', { stream: 'junk', variant: '1' });
    const before = await countSeries();
    for (let i = 0; i < 20; i++) await get('/vod.m3u8', { stream: `junk${i}`, variant: `${i}` });

    expect(await countSeries()).toBe(before);
  });
});
