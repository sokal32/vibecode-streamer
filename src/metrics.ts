import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import { streams } from '../streams';

/*
 * Common labels:
 *   stream    preset name, or "custom" for any other URL
 *   endpoint  "live" | "vod"
 *   type      "master" | "variant"
 *
 * Every distinct set of labels is kept in memory for good, so nothing that a client can make up
 * (a URL, a variant number) may become a label.
 */

export const register = new Registry();

collectDefaultMetrics({ register });

/** `rejected`: the client asked for something invalid. `error`: the origin or we failed. */
export type RequestResult = 'success' | 'rejected' | 'error';

/** Incoming manifest requests. */
export const requestsTotal = new Counter({
  name: 'streamer_requests_total',
  help: 'Manifest requests by result: success, rejected (HTTP 400) or error (HTTP 500)',
  labelNames: ['stream', 'endpoint', 'type', 'result'] as const,
  registers: [register],
});

/** Time from receiving a manifest request to sending the answer. Most take about a millisecond. */
export const requestDuration = new Histogram({
  name: 'streamer_request_duration_seconds',
  help: 'Time to answer a manifest request, in seconds',
  labelNames: ['stream', 'endpoint', 'type'] as const,
  buckets: [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

/** Which qualities and tracks are watched. Presets only: the numbers mean nothing across custom streams. */
export const variantRequestsTotal = new Counter({
  name: 'streamer_variant_requests_total',
  help: 'Successful requests for each variant of the preset streams',
  labelNames: ['stream', 'endpoint', 'variant'] as const,
  registers: [register],
});

/**
 * Manifest downloads from the origin.
 * `status` is the HTTP status, or "invalid" (not a manifest), "blocked" (private address)
 * or "error" (no answer).
 */
export const upstreamFetchesTotal = new Counter({
  name: 'streamer_upstream_fetches_total',
  help: 'Manifest downloads from the origin by HTTP status, or invalid, blocked or error',
  labelNames: ['stream', 'type', 'status'] as const,
  registers: [register],
});

/** Time of a download, failed ones included. The longest bucket is the download timeout. */
export const upstreamFetchDuration = new Histogram({
  name: 'streamer_upstream_fetch_duration_seconds',
  help: 'Time to download a manifest from the origin, in seconds',
  labelNames: ['stream', 'type'] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

/** Joining a download already in progress is a hit too. */
export const cacheRequestsTotal = new Counter({
  name: 'streamer_cache_requests_total',
  help: 'Manifest cache lookups by result: hit or miss',
  labelNames: ['stream', 'type', 'result'] as const,
  registers: [register],
});

export const cacheEvictionsTotal = new Counter({
  name: 'streamer_cache_evictions_total',
  help: 'Manifests dropped from the full cache to make room for others',
  registers: [register],
});

export const cacheEntries = new Gauge({
  name: 'streamer_cache_entries',
  help: 'Manifests in the cache',
  registers: [register],
});

export const cacheMaxEntries = new Gauge({
  name: 'streamer_cache_max_entries',
  help: 'Manifests that fit in the cache',
  registers: [register],
});

// Prometheus can't see a counter's first step if it appears already at 1, so requests start at 0
for (const stream of [...Object.keys(streams), 'custom']) {
  for (const endpoint of ['live', 'vod']) {
    for (const type of ['master', 'variant']) {
      for (const result of ['success', 'rejected', 'error'] satisfies RequestResult[]) {
        requestsTotal.inc({ stream, endpoint, type, result }, 0);
      }
    }
  }
}
