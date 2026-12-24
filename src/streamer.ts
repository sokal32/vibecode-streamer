import { assertWindowSize, LoopedVod, type LiveWindow, type LiveWindowSize } from './looped-vod';
import { encodeM3U8, withAttribute, withoutTags, withTag, type M3U8Playlist, type MediaSegment } from './m3u8';
import { isRendition, ManifestLoader } from './manifest-loader';

type Query = Record<string, string | number | undefined>;

export type LiveOptions = {
  /** When the stream began, in epoch ms. */
  start?: number;
  /** The moment to render, in epoch ms. */
  now?: number;
  /** Window length as a number of segments… */
  windowSize?: number;
  /** …or in seconds. */
  windowDuration?: number;
};

/** Turns origin VOD playlists into the VOD and live playlists we serve. */
export class Streamer {
  private readonly defaultWindowSize = 3;

  /** Shared start for live requests without one, so that polling the same URL moves forward. */
  private readonly startedAt = Date.now();

  /** Prepared once per source playlist, and dropped together with it. */
  private readonly loops = new WeakMap<M3U8Playlist, LoopedVod>();

  constructor(private readonly loader = new ManifestLoader()) {}

  /** The source as a VOD, looped to reach `duration` seconds if it is shorter than that. */
  async makeVOD(stream?: string, variant?: number, duration?: number): Promise<string> {
    const manifest = await this.loader.load(stream, variant);

    if (manifest.type === 'master') {
      return this.buildMaster(manifest, 'vod', { stream, duration });
    }

    let segments = manifest.segments ?? [];
    if (duration && segments.length) {
      const vod = await this.loop(manifest, stream, variant);
      // A shorter duration never cuts the VOD
      if (duration > vod.loopDuration) segments = vod.getVod(0, duration);
    }

    return this.buildVOD(manifest, segments);
  }

  /** The source looped as a live stream, as seen at one moment. */
  async convertVODToLive(stream?: string, variant?: number, options: LiveOptions = {}): Promise<string> {
    const { start, now = Date.now(), windowSize, windowDuration } = options;

    if (windowSize !== undefined && windowDuration !== undefined) {
      throw new RangeError('Use either windowSize or windowDuration, not both');
    }

    const size: LiveWindowSize = windowDuration === undefined
      ? { segments: windowSize ?? this.defaultWindowSize }
      : { seconds: windowDuration };
    // Checked here too, so that a master manifest never leads to variants that fail
    assertWindowSize(size);

    const manifest = await this.loader.load(stream, variant);

    if (manifest.type === 'master') {
      return this.buildMaster(manifest, 'live', { stream, start: start ?? now, windowSize, windowDuration });
    }

    const vod = await this.loop(manifest, stream, variant);
    const live = vod.getLive(start ?? this.startedAt, now, size);

    return this.buildLive(manifest, live);
  }

  /** Points every variant and rendition back at us, carrying the request's parameters along. */
  private buildMaster(manifest: M3U8Playlist, endpoint: 'vod' | 'live', params: Query): string {
    let index = 0;
    const nextURL = () => `/${endpoint}.m3u8?${buildQuery({ variant: index++, ...params })}`;

    const variants = manifest.variants?.map(variant => ({ ...variant, uri: nextURL() }));
    const tags = manifest.tags.map(tag => (isRendition(tag) ? withAttribute(tag, 'URI', nextURL()) : tag));

    // I-frame playlists lead to the origin's original timeline, which only an unmodified VOD shares
    const keepsTimeline = endpoint === 'vod' && params.duration === undefined;

    return encodeM3U8({
      ...manifest,
      variants,
      tags: keepsTimeline ? tags : withoutTags(tags, 'EXT-X-I-FRAME-STREAM-INF'),
    });
  }

  private buildVOD(manifest: M3U8Playlist, segments: MediaSegment[]): string {
    let tags = withTag(manifest.tags, 'EXT-X-TARGETDURATION', targetDuration(manifest.segments));
    tags = withTag(tags, 'EXT-X-PLAYLIST-TYPE', 'VOD');
    tags = withTag(tags, 'EXT-X-ENDLIST');

    return encodeM3U8({ ...manifest, tags, segments });
  }

  private buildLive(manifest: M3U8Playlist, live: LiveWindow): string {
    let tags = withoutTags(manifest.tags, 'EXT-X-PLAYLIST-TYPE', 'EXT-X-ENDLIST');
    // Taken from the whole VOD: it must not change while the stream is live
    tags = withTag(tags, 'EXT-X-TARGETDURATION', targetDuration(manifest.segments));
    tags = withTag(tags, 'EXT-X-MEDIA-SEQUENCE', String(live.mediaSequence));
    tags = withTag(tags, 'EXT-X-DISCONTINUITY-SEQUENCE', String(live.discontinuitySequence));
    tags = withTag(tags, 'EXT-X-START', 'TIME-OFFSET=0.0');

    return encodeM3U8({ ...manifest, tags, segments: live.segments });
  }

  /** All tracks of a stream loop with the first variant, so that audio and video stay in sync. */
  private async loop(manifest: M3U8Playlist, stream?: string, variant?: number): Promise<LoopedVod> {
    const prepared = this.loops.get(manifest);
    if (prepared) return prepared;

    const reference = variant ? await this.loader.load(stream, 0) : manifest;
    const firstSequence = manifest.tags.find(tag => tag.name === 'EXT-X-MEDIA-SEQUENCE')?.value;
    const vod = new LoopedVod(manifest.segments ?? [], {
      firstSequence: Number(firstSequence ?? 0),
      loopDuration: reference.segments?.reduce((sum, { duration }) => sum + duration, 0),
    });

    this.loops.set(manifest, vod);
    return vod;
  }
}

function targetDuration(segments: MediaSegment[] = []): string {
  return String(Math.ceil(segments.reduce((max, { duration }) => Math.max(max, duration), 0)));
}

function buildQuery(params: Query): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) query.set(name, String(value));
  }
  return query.toString();
}
