# HLS VOD-to-Live Stream Converter

[![Tests](https://github.com/sokal32/vibecode-streamer/actions/workflows/tests.yml/badge.svg)](https://github.com/sokal32/vibecode-streamer/actions/workflows/tests.yml)

**[Documentation and live demo](https://sokal32.github.io/vibecode-streamer/)**

> **Note:** This project is a collaborative effort between human creativity and AI assistance. The majority of the codebase was generated and refined through neural network collaboration, demonstrating the potential of human-AI pair programming.

Turns any HLS video into a live stream that never ends. Give it the URL of a VOD (Video on Demand) playlist, and it answers with a live one: the video plays as if it were on air, and starts over when it ends.

Use it to test players, ad insertion or monitoring against a live stream without running an encoder. It only rewrites M3U8 playlists: players download the video straight from its origin, so the server stays light.

## Quick Start

```bash
git clone https://github.com/sokal32/vibecode-streamer.git
cd vibecode-streamer
npm install
npm run dev
```

Then open one of these in an HLS player, such as Safari or VLC:

```
http://localhost:3000/live.m3u8?stream=BigBuckBunny
http://localhost:3000/live.m3u8?stream=https://example.com/your/master.m3u8
```

Or use the [test players](#test-players), which show what happens during playback.

## Features

- **VOD-to-Live Conversion**: Transforms static VOD manifests into live streaming playlists
- **Multi-Variant Support**: Handles master playlists with multiple quality variants and separate audio and subtitle tracks, kept in sync
- **Sliding Window**: Implements proper HLS sliding window mechanism for live streams
- **Discontinuity Handling**: Correctly manages discontinuity tags when looping content
- **fMP4 and Encryption**: Repeats `EXT-X-MAP` and `EXT-X-KEY` as the window moves, and writes out implicit IVs and byte ranges, so segments stay playable in any position
- **Duration Control**: Loop VOD content to reach a longer duration
- **Manifest Caching**: Keeps up to 500 recently used manifests in memory and shares simultaneous downloads
- **CORS Enabled**: Supports cross-origin requests for web players
- **Monitoring**: Exposes Prometheus metrics and comes with a Grafana dashboard
- **Test Players**: Two web pages that play the live and VOD streams with live charts and an event log

## Test Players

[![The live and VOD test players, each with the video, playback statistics, charts and an event log](docs/test-players.jpg)](docs/test-players.jpg)

Two pages in [players/](players/) play the streams and show what the player is doing. There is nothing to build: start the server with `npm run dev`, then open a page from disk in your browser.

| Page | Plays | What you can change |
|------|-------|---------------------|
| [`players/live.html`](players/live.html) | `/live.m3u8` | The playlist window, in segments or seconds. Skip ahead, or go to 15 s before the next loop |
| [`players/vod.html`](players/vod.html) | `/vod.m3u8` | The duration, up to any number of loops. Seek on a timeline that marks where each loop starts |

Both offer the [test streams](#test-streams) and any other playlist URL, and show:

- **Charts** of the last two minutes: audio and video buffer, bitrate and bandwidth, and the delay behind live or the segment load time. Loops, seeks and stalls are marked
- **Statistics**: the current loop and position, playlist window, quality, dropped frames and stalls
- **A log** of playlists, segments, quality changes, loops and errors, which can be filtered and copied

> **Note:** The players load [hls.js](https://github.com/video-dev/hls.js) from a CDN, so they need an internet connection. They expect the server at `http://localhost:3000`; to use another address, change `SERVER` in the page. Chrome pauses the muted video while its tab is in the background, and the live player then returns to live.

<sub>The screenshot shows [Big Buck Bunny](https://peach.blender.org/), © Blender Foundation, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).</sub>

## Test Streams

All test streams used in this repository are sourced from the [Mux test streams page](https://test-streams.mux.dev/). The following pre-configured streams are available:

- **BigBuckBunny** - Standard test stream
- **ARTEChina** - Alternative test content
- **DKTurntable** - PTS shifted by 2.3s
- **TearsOfSteal** - Includes IMSC Captions

## Prerequisites

- Node.js >= 22.13

## Development

Start the development server with auto-reload:

```bash
npm run dev
```

The server will start on http://localhost:3000. To change the port or other [settings](#environment-variables), copy `.env.example` to `.env` and edit it.

### Checks

```bash
npm test           # Jest
npm run lint       # ESLint
npm run typecheck  # TypeScript, tests included
npm run check      # All of the above, and the build
```

CI runs them on Node 22, 24 and 26.

### Docker (development)

The default `docker-compose.yaml` is configured for local development. It mounts the current directory into the container and runs `npm run dev` with hot-reload, alongside Prometheus and Grafana for metrics:

```bash
docker compose up
```

| Service    | URL                        |
|------------|----------------------------|
| Streamer   | http://localhost:3000      |
| Prometheus | http://localhost:9090      |
| Grafana    | http://localhost:3001      |

Grafana default credentials: `admin` / `admin`.

Grafana opens with a ready-made **Streamer** dashboard: status, traffic, errors and latency at the top, then requests, origin and cache, and the Node.js process. It can be filtered by stream and endpoint.

![Grafana dashboard with request rates, errors, latency and cache hit ratio](docs/grafana-dashboard.jpg)

## Production

Build the application:

```bash
npm run build
```

Start the production server:

```bash
npm start
```

### Docker (production)

`docker-compose-prod.yaml` builds the app from the `Dockerfile` and runs a single optimised container (no Prometheus/Grafana):

```bash
docker compose -f docker-compose-prod.yaml up --build -d
```

The container reports its health to Docker through [`/health`](#get-health).

## API Endpoints

### GET `/vod.m3u8`

Generate or manipulate a VOD (Video on Demand) manifest.

**Query Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `stream` | string | No | Stream identifier (e.g., "BigBuckBunny") or full URL to HLS manifest, [URL-encoded](#custom-stream-urls) if it has parameters of its own. Defaults to `BigBuckBunny` |
| `variant` | number | No | Index of the variant, counting `EXT-X-STREAM-INF` variants first and then `EXT-X-MEDIA` renditions. If omitted, returns master manifest |
| `duration` | number | No | Target duration in seconds. A shorter VOD is looped to reach it, in whole segments; a longer one is returned as is, never cut |

**Examples:**

```bash
# Get master manifest for BigBuckBunny
curl "http://localhost:3000/vod.m3u8?stream=BigBuckBunny"

# Get specific variant (variant 0) for BigBuckBunny
curl "http://localhost:3000/vod.m3u8?stream=BigBuckBunny&variant=0"

# Get at least 20 minutes of video (Big Buck Bunny is shorter, so it loops)
curl "http://localhost:3000/vod.m3u8?stream=BigBuckBunny&variant=0&duration=1200"

# Use custom stream URL
curl "http://localhost:3000/vod.m3u8?stream=https://example.com/vod/master.m3u8"
```

**Response:**
- Content-Type: `application/vnd.apple.mpegurl`
- Body: the master manifest, with its links pointing back to this server; or a variant with the `EXT-X-ENDLIST` tag (VOD)

---

### GET `/live.m3u8`

Convert a VOD stream to live streaming format with sliding window behavior.

**Query Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `stream` | string | No | Stream identifier (e.g., "BigBuckBunny") or full URL to HLS manifest, [URL-encoded](#custom-stream-urls) if it has parameters of its own. Defaults to `BigBuckBunny` |
| `variant` | number | No | Index of the variant, counting `EXT-X-STREAM-INF` variants first and then `EXT-X-MEDIA` renditions. If omitted, returns master manifest |
| `start` | number | No | Stream start timestamp in milliseconds (epoch). A master manifest defaults to the current time and passes it on to its variants; a variant requested directly defaults to the time the server started |
| `now` | number | No | Current timestamp in milliseconds (epoch). Defaults to current time |
| `windowSize` | number | No | Number of segments in the sliding window (default: 3). Can be longer than the VOD, which then repeats within the window |
| `windowDuration` | number | No | Sliding window in seconds, counted from the current position, as an alternative to `windowSize`. Using both is an error |

**Examples:**

```bash
# Get live master manifest
curl "http://localhost:3000/live.m3u8?stream=BigBuckBunny"

# Get live variant with default sliding window
curl "http://localhost:3000/live.m3u8?stream=BigBuckBunny&variant=0"

# Simulate live stream that started 5 minutes ago
START_TIME=$(($(date +%s) * 1000 - 300000))
curl "http://localhost:3000/live.m3u8?stream=BigBuckBunny&variant=0&start=${START_TIME}"

# Custom window size (5 segments instead of default 3)
curl "http://localhost:3000/live.m3u8?stream=BigBuckBunny&variant=0&windowSize=5"

# Window of at least 30 seconds instead of a number of segments
curl "http://localhost:3000/live.m3u8?stream=BigBuckBunny&variant=0&windowDuration=30"

# Custom stream URL in live mode
curl "http://localhost:3000/live.m3u8?stream=https://example.com/vod/master.m3u8&variant=0"
```

**Response:**
- Content-Type: `application/vnd.apple.mpegurl`
- Cache-Control: `no-cache`
- Body: the master manifest, with its links pointing back to this server; or a variant with the `EXT-X-MEDIA-SEQUENCE` and `EXT-X-DISCONTINUITY-SEQUENCE` tags (Live)

**Live Stream Behavior:**

The live endpoint simulates a live stream by:
1. Calculating elapsed time since `start` timestamp
2. Creating a sliding window of segments from the VOD content
3. Looping the VOD content with proper discontinuity markers
4. Updating `EXT-X-MEDIA-SEQUENCE` to reflect the current position
5. Omitting `EXT-X-ENDLIST` tag to indicate ongoing stream

All variants and renditions loop with the length of the first variant. Audio is rarely exactly as long as video, and looping each by its own length would pull them apart a little more every time. Segments that start after that length are left out.

`EXT-X-PROGRAM-DATE-TIME` and `EXT-X-DATERANGE` from the source are left out, since they would jump back with every loop.

---

### Errors

Both manifest endpoints answer errors in plain text: `400` when a parameter is invalid, the stream is unknown or [not allowed](#custom-stream-urls), the variant doesn't exist, or the result would exceed 50,000 segments; `500` when the origin fails or sends something unusable.

---

### GET `/health`

Health check endpoint for monitoring and load balancers.

**Response:**
- Status: 200 OK

**Example:**

```bash
curl "http://localhost:3000/health"
```

---

### GET `/metrics`

Prometheus metrics endpoint. Returns all metrics in the standard Prometheus text exposition format.

**Response:**
- Content-Type: `text/plain; version=0.0.4; charset=utf-8`
- Body: Prometheus text format metrics

**Example:**

```bash
curl "http://localhost:3000/metrics"
```

#### Exposed Metrics

The `stream` label is the preset name, or `custom` for any other URL. `endpoint` is `live` or `vod`, and `type` is `master` or `variant`.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `streamer_requests_total` | Counter | `stream`, `endpoint`, `type`, `result` | Manifest requests. `result`: `success`, `rejected` (invalid request, `400`) or `error` (the origin or the streamer failed, `500`) |
| `streamer_request_duration_seconds` | Histogram | `stream`, `endpoint`, `type` | Time to answer a manifest request. Buckets: 0.5ms–10s |
| `streamer_variant_requests_total` | Counter | `stream`, `endpoint`, `variant` | Successful requests for each variant, by its number. Presets only |
| `streamer_upstream_fetches_total` | Counter | `stream`, `type`, `status` | Manifest downloads from the origin. `status`: the HTTP status (e.g. `200`, `404`), `invalid` (not a manifest), `blocked` (private address) or `error` (no answer) |
| `streamer_upstream_fetch_duration_seconds` | Histogram | `stream`, `type` | Time to download a manifest from the origin. Buckets: 10ms–10s |
| `streamer_cache_requests_total` | Counter | `stream`, `type`, `result` | Manifest cache lookups. `result`: `hit` or `miss` |
| `streamer_cache_evictions_total` | Counter | — | Manifests dropped from the full cache to make room for others |
| `streamer_cache_entries` | Gauge | — | Manifests in the cache |
| `streamer_cache_max_entries` | Gauge | — | Manifests that fit in the cache |

In addition to the custom metrics above, the standard [Node.js default metrics](https://github.com/siimon/prom-client#default-metrics) (event loop lag, GC, heap, etc.) are collected automatically.

## Usage Examples

Give players the master manifest, without `variant`: a single variant has no sound when the audio is a separate track.

### Using with Video.js

```html
<!DOCTYPE html>
<html>
<head>
  <link href="https://vjs.zencdn.net/8.10.0/video-js.css" rel="stylesheet" />
</head>
<body>
  <video id="my-video" class="video-js" controls preload="auto" width="640" height="264">
    <source src="http://localhost:3000/live.m3u8?stream=BigBuckBunny" type="application/x-mpegURL">
  </video>

  <script src="https://vjs.zencdn.net/8.10.0/video.min.js"></script>
  <script>
    var player = videojs('my-video');
  </script>
</body>
</html>
```

> **Note:** If the page itself is served over HTTPS, the browser may block a stream over plain HTTP. See [SSL configuration](#ssl-configuration).

### Using with FFmpeg

```bash
# Play live stream
ffplay "http://localhost:3000/live.m3u8?stream=BigBuckBunny"

# Record a minute of the live stream (it never ends by itself)
ffmpeg -i "http://localhost:3000/live.m3u8?stream=BigBuckBunny" \
  -t 60 -c copy output.mp4
```

> **Note:** When audio is a separate track, FFmpeg and ffplay lose the sound once the VOD loops: they read the track with the lowest timestamp first, and the restarted video always wins. Browser players handle this correctly.

## How It Works

### VOD Mode

1. Fetches the master manifest from the source URL
2. Optionally fetches a specific variant manifest
3. If `duration` is longer than the VOD, loops segments to reach it
4. Adds VOD-specific tags (`EXT-X-PLAYLIST-TYPE:VOD`, `EXT-X-ENDLIST`)
5. Returns the processed manifest, with absolute segment URLs: players download the video straight from the origin

### Live Mode

1. Fetches the VOD manifest from the source
2. Calculates elapsed time since the `start` timestamp
3. Finds the segment playing at that time directly, however long the stream has been running
4. Adds discontinuity tags when looping back to the beginning
5. Sets proper `EXT-X-MEDIA-SEQUENCE` and `EXT-X-DISCONTINUITY-SEQUENCE`
6. Removes VOD-specific tags to indicate live streaming
7. Returns a live manifest that updates over time

## Architecture

### Project Structure

```
vibecode-streamer/
├── main.ts                  # Express server: routes, parameters, errors
├── streams.ts               # Predefined test streams
├── players/                 # Test players: live.html and vod.html
├── src/
│   ├── streamer.ts          # Streamer: builds the VOD and live manifests
│   ├── looped-vod.ts        # LoopedVod: which segments play when
│   ├── manifest-loader.ts   # ManifestLoader: download and cache
│   ├── segment-context.ts   # Makes segments independent of their position
│   ├── origin-guard.ts      # Keeps downloads away from private addresses
│   ├── m3u8.ts              # M3U8 parser and encoder
│   └── metrics.ts           # Prometheus metrics
└── tests/
```

### Key Components

```
main.ts ──► Streamer ──┬──► ManifestLoader ──► origin
                       └──► LoopedVod
```

- **Streamer** ([src/streamer.ts](src/streamer.ts)) - Combines the other two: loads a manifest, asks for the segments, and writes the master, VOD or live manifest
- **LoopedVod** ([src/looped-vod.ts](src/looped-vod.ts)) - The VOD as an endless tape. Pure calculation without network, clock or HTTP: a time goes in; segments and sequence numbers come out
- **ManifestLoader** ([src/manifest-loader.ts](src/manifest-loader.ts)) - Finds variants, downloads manifests, makes their URIs absolute and caches them
- **M3U8 Parser** ([src/m3u8.ts](src/m3u8.ts)) - Parses and encodes manifests, keeping the original text of every tag it doesn't change

### Custom Stream URLs

`stream` accepts any public HLS URL, not only the presets: a master playlist, or a media playlist on its own. If the URL has parameters, encode it, or everything after its first `&` will be lost:

```bash
curl -G "http://localhost:3000/live.m3u8" --data-urlencode "stream=https://example.com/master.m3u8?token=a&expires=b"
```

The server refuses private addresses (localhost, the local network, cloud metadata), including names and redirects that lead there, so nobody can use it to reach what only the server can. It returns playlists only, never other content.

To test with a stream on your own machine, set `ALLOW_PRIVATE_ORIGINS=1`.

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | Server port | `3000` |
| `SSL` | Any non-empty value enables HTTPS; leave empty to disable | _(empty)_ |
| `SSL_KEY_PATH` | Path to the private key file | `cert/key.pem` |
| `SSL_CERT_PATH` | Path to the certificate file | `cert/cert.pem` |
| `SSL_PASSPHRASE` | Passphrase for the private key (if set during generation) | _(none)_ |
| `ALLOW_PRIVATE_ORIGINS` | Any non-empty value allows streams from localhost and the local network. For development only | _(empty)_ |

### SSL Configuration

Playing from a page on `http://localhost` works without SSL. A page served over HTTPS needs the stream over HTTPS too. In production, TLS is typically terminated at a reverse proxy (e.g. nginx with Let's Encrypt), which is why the Docker Compose setup runs with `SSL=` (disabled).

To use HTTPS in **local development**, generate a self-signed certificate:

```bash
mkdir -p cert && openssl req -x509 -newkey rsa:4096 -nodes -subj "/CN=localhost" \
  -keyout cert/key.pem -out cert/cert.pem -sha256 -days 365
```

Then enable SSL in your `.env`:

```env
SSL=1
# Optional — override defaults:
# SSL_KEY_PATH=cert/key.pem
# SSL_CERT_PATH=cert/cert.pem
# SSL_PASSPHRASE=your-passphrase   (only for an encrypted key)
```

The browser will warn about a self-signed certificate: open https://localhost:3000/health once and accept it.

## Limitations

- Caching is in-memory only (will not persist across restarts), and entries don't expire: a source that changes is not downloaded again while cached
- Video.js can skip or pause where the VOD loops if the audio is a separate fMP4 track that ends later than the video. hls.js plays such streams correctly
- No authentication or rate limiting included: on a public server, add them in a reverse proxy
- `/metrics` is open to anyone who can reach the server: on a public one, block it in the reverse proxy

## Contributing

This project demonstrates AI-assisted development. Contributions are welcome to enhance functionality, add features, or improve documentation.

## License

[MIT](LICENSE)

## Credits

- Test streams provided by [Mux](https://mux.com/) - https://test-streams.mux.dev/
- Developed through collaborative effort between human direction and AI code generation (Claude)
