import axios from 'axios';
import { DEFAULT_STREAM, streamLabel, streams } from '../streams';
import { parseM3U8, withAttribute, type M3U8Playlist, type MediaSegment, type Tag } from './m3u8';
import {
  cacheEntries, cacheEvictionsTotal, cacheMaxEntries, cacheRequestsTotal, upstreamFetchDuration, upstreamFetchesTotal,
} from './metrics';
import { assertPublicHost, PrivateOriginError, publicOnly } from './origin-guard';

type PlaylistType = 'master' | 'variant';

export type LoaderOptions = {
  /** Playlists kept in memory. */
  maxEntries?: number;
  /** Allow streams from the local machine and network, for development. */
  allowPrivateOrigins?: boolean;
};

const REQUEST_LIMITS = { timeout: 10_000, maxContentLength: 20_000_000 };

/**
 * Downloads origin playlists, makes their URIs absolute and keeps them in memory.
 * Returned playlists are shared between requests: treat them as read-only.
 */
export class ManifestLoader {
  /** Holds promises, so that simultaneous requests for a playlist share one download. */
  private readonly cache = new Map<string, Promise<M3U8Playlist>>();

  private readonly maxEntries: number;
  private readonly allowPrivateOrigins: boolean;

  constructor({ maxEntries = 500, allowPrivateOrigins = false }: LoaderOptions = {}) {
    this.maxEntries = maxEntries;
    this.allowPrivateOrigins = allowPrivateOrigins;
    cacheMaxEntries.set(maxEntries);
  }

  /**
   * @param stream preset name or playlist URL
   * @param variant index among the master's variants, followed by its media renditions;
   *                leave out to load the playlist at the stream URL itself
   */
  async load(stream = DEFAULT_STREAM, variant?: number): Promise<M3U8Playlist> {
    const url = resolveStreamURL(stream);
    const label = streamLabel(stream);
    const loadMaster = () =>
      this.remember(cacheKey(url), { stream: label, type: 'master' }, () => this.download(url, label, 'master'));

    if (variant === undefined) return loadMaster();

    return this.remember(cacheKey(url, variant), { stream: label, type: 'variant' }, async () =>
      this.download(findVariantURL(await loadMaster(), variant), label, 'variant'));
  }

  /** Reuses or creates an entry, and marks it as the most recently used. */
  private async remember(
    key: string,
    labels: { stream: string; type: PlaylistType },
    create: () => Promise<M3U8Playlist>,
  ): Promise<M3U8Playlist> {
    const cached = this.cache.get(key);
    const entry = cached ?? create();
    cacheRequestsTotal.inc({ ...labels, result: cached ? 'hit' : 'miss' });

    this.cache.delete(key);
    this.cache.set(key, entry);
    if (this.cache.size > this.maxEntries) {
      this.cache.delete(this.cache.keys().next().value!);
      cacheEvictionsTotal.inc();
    }

    try {
      return await entry;
    } catch (error) {
      // Let the next request try again
      if (this.cache.get(key) === entry) this.cache.delete(key);
      throw error;
    } finally {
      cacheEntries.set(this.cache.size);
    }
  }

  private async download(url: string, label: string, type: PlaylistType): Promise<M3U8Playlist> {
    const stopTimer = upstreamFetchDuration.startTimer({ stream: label, type });
    let status = 'error';

    try {
      if (!this.allowPrivateOrigins) assertPublicHost(new URL(url).hostname);

      const response = await axios.get<string>(url, {
        ...REQUEST_LIMITS,
        ...(this.allowPrivateOrigins ? {} : publicOnly),
        responseType: 'text',
      });

      status = 'invalid';
      if (!response.data?.includes('#EXTM3U')) {
        throw new Error('Invalid manifest content');
      }

      // After a redirect, relative URIs are resolved against the final address
      const request = response.request as { res?: { responseUrl?: string } } | undefined;
      const playlist = withAbsoluteURIs(parseM3U8(response.data), request?.res?.responseUrl ?? url);
      status = String(response.status);

      return playlist;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response) status = String(error.response.status);

      // Axios wraps what our own check has thrown while connecting
      const reason = axios.isAxiosError(error) ? error.cause : error;
      if (reason instanceof PrivateOriginError) {
        status = 'blocked';
        throw reason;
      }
      throw error;
    } finally {
      upstreamFetchesTotal.inc({ stream: label, type, status });
      stopTimer();
    }
  }
}

function cacheKey(url: string, variant?: number): string {
  return `${variant ?? 'master'} ${url}`;
}

function resolveStreamURL(stream: string): string {
  if (Object.hasOwn(streams, stream)) return streams[stream];
  if (/^https?:\/\//i.test(stream) && URL.canParse(stream)) return stream;

  throw new RangeError(`Unknown stream: ${stream}`);
}

function findVariantURL(master: M3U8Playlist, variant: number): string {
  const urls = [
    ...(master.variants ?? []).map(({ uri }) => uri),
    ...master.tags.filter(isRendition).map(tag => tag.attributes!.URI),
  ];

  if (!urls.length) {
    throw new RangeError('The stream has no variants: leave out the variant parameter');
  }
  if (urls[variant] === undefined) {
    throw new RangeError(`Requested variant index is out of range (max: ${urls.length - 1})`);
  }

  return urls[variant];
}

/** An audio, subtitle or video track with a playlist of its own. */
export function isRendition(tag: Tag): boolean {
  return tag.name === 'EXT-X-MEDIA' && Boolean(tag.attributes?.URI);
}

function withAbsoluteURIs(playlist: M3U8Playlist, base: string): M3U8Playlist {
  const absolute = (uri: string) => new URL(uri, base).toString();
  const absoluteTag = (tag: Tag) =>
    tag.attributes?.URI ? withAttribute(tag, 'URI', absolute(tag.attributes.URI)) : tag;
  const absoluteResource = <T extends { uri?: string; attributes: Record<string, string> }>(resource?: T) =>
    resource?.uri
      ? { ...resource, uri: absolute(resource.uri), attributes: { ...resource.attributes, URI: absolute(resource.uri) } }
      : resource;

  const absoluteSegment = (segment: MediaSegment): MediaSegment => ({
    ...segment,
    uri: absolute(segment.uri),
    key: absoluteResource(segment.key),
    map: absoluteResource(segment.map),
    tags: segment.tags.map(absoluteTag),
  });

  return {
    ...playlist,
    tags: playlist.tags.map(absoluteTag),
    variants: playlist.variants?.map(variant => ({ ...variant, uri: absolute(variant.uri) })),
    segments: playlist.segments?.map(absoluteSegment),
  };
}
