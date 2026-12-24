/**
 * M3U8 Parser and Encoder Library
 * Supports both Master Playlists and Media Playlists
 * Preserves all attributes exactly as provided
 */

// ============================================================================
// Types
// ============================================================================

export interface M3U8Playlist {
  type: 'master' | 'media';
  version?: number;
  independentSegments?: boolean;
  tags: Tag[];
  segments?: MediaSegment[];
  variants?: Variant[];
}

export interface Tag {
  name: string;
  value?: string;
  attributes?: Record<string, string>;
  rawLine: string;
}

export interface MediaSegment {
  duration: number;
  title?: string;
  uri: string;
  byteRange?: string;
  discontinuity?: boolean;
  key?: EncryptionKey;
  map?: MediaInitSection;
  programDateTime?: string;
  dateRange?: DateRange;
  tags: Tag[];
}

export interface Variant {
  uri: string;
  bandwidth: number;
  averageBandwidth?: number;
  codecs?: string;
  resolution?: string;
  frameRate?: number;
  hdcpLevel?: string;
  audio?: string;
  video?: string;
  subtitles?: string;
  closedCaptions?: string;
  programId?: number;
  attributes: Record<string, string>;
  tags: Tag[];
}

export interface EncryptionKey {
  method: string;
  uri?: string;
  iv?: string;
  keyFormat?: string;
  keyFormatVersions?: string;
  attributes: Record<string, string>;
}

export interface MediaInitSection {
  uri: string;
  byteRange?: string;
  attributes: Record<string, string>;
}

export interface DateRange {
  id: string;
  classId?: string;
  startDate: string;
  endDate?: string;
  duration?: number;
  plannedDuration?: number;
  attributes: Record<string, string>;
}

// ============================================================================
// Parser
// ============================================================================

/** Tags that describe the whole media playlist, wherever they appear in it. */
const PLAYLIST_TAGS = new Set([
  'EXT-X-VERSION',
  'EXT-X-INDEPENDENT-SEGMENTS',
  'EXT-X-TARGETDURATION',
  'EXT-X-MEDIA-SEQUENCE',
  'EXT-X-DISCONTINUITY-SEQUENCE',
  'EXT-X-PLAYLIST-TYPE',
  'EXT-X-I-FRAMES-ONLY',
  'EXT-X-START',
  'EXT-X-DEFINE',
  'EXT-X-SERVER-CONTROL',
  'EXT-X-PART-INF',
  'EXT-X-ENDLIST',
]);

/** Tags that belong to the next segment even when they precede the first one. */
const SEGMENT_TAGS = new Set([
  'EXT-X-BYTERANGE',
  'EXT-X-DISCONTINUITY',
  'EXT-X-KEY',
  'EXT-X-MAP',
  'EXT-X-PROGRAM-DATE-TIME',
  'EXT-X-DATERANGE',
  'EXT-X-GAP',
  'EXT-X-BITRATE',
  'EXT-X-CUE-OUT',
  'EXT-X-CUE-OUT-CONT',
  'EXT-X-CUE-IN',
]);

type SegmentDraft = Partial<MediaSegment> & { tags: Tag[] };

export function parseM3U8(content: string): M3U8Playlist {
  const lines = content.split(/\r?\n/).map(line => line.trim()).filter(Boolean);

  if (!lines[0]?.startsWith('#EXTM3U')) {
    throw new Error('Invalid M3U8: must start with #EXTM3U');
  }

  const playlist: M3U8Playlist = { type: 'media', tags: [] };
  let segment: SegmentDraft = { tags: [] };
  let variant: Omit<Variant, 'uri'> | undefined;

  // These apply to every following segment until replaced
  let map: MediaInitSection | undefined;
  let key: EncryptionKey | undefined;

  for (const line of lines.slice(1)) {
    if (!line.startsWith('#')) {
      if (variant) {
        (playlist.variants ??= []).push({ ...variant, uri: line });
        variant = undefined;
      } else if (segment.duration !== undefined) {
        (playlist.segments ??= []).push({ ...segment, duration: segment.duration, uri: line, map, key });
        segment = { tags: [] };
      }
      continue;
    }

    const tag = parseTag(line);

    if (tag.name === 'EXT-X-STREAM-INF') {
      playlist.type = 'master';
      variant = parseVariant(tag);
    } else if (tag.name === 'EXT-X-MEDIA') {
      playlist.type = 'master';
      playlist.tags.push(tag);
    } else if (tag.name === 'EXTINF') {
      const [duration, ...title] = (tag.value ?? '').split(',');
      segment.duration = parseFloat(duration);
      segment.title = title.join(',') || undefined;
      segment.tags.push(tag);
    } else if (isSegmentTag(tag, playlist, segment)) {
      segment.tags.push(tag);

      if (tag.name === 'EXT-X-KEY') key = parseKey(tag);
      else if (tag.name === 'EXT-X-MAP') map = parseMap(tag);
      else if (tag.name === 'EXT-X-BYTERANGE') segment.byteRange = tag.value;
      else if (tag.name === 'EXT-X-DISCONTINUITY') segment.discontinuity = true;
      else if (tag.name === 'EXT-X-PROGRAM-DATE-TIME') segment.programDateTime = tag.value;
      else if (tag.name === 'EXT-X-DATERANGE') segment.dateRange = parseDateRange(tag);
    } else {
      if (tag.name === 'EXT-X-VERSION') playlist.version = parseInt(tag.value ?? '1', 10);
      if (tag.name === 'EXT-X-INDEPENDENT-SEGMENTS') playlist.independentSegments = true;
      playlist.tags.push(tag);
    }
  }

  // Tags after the last URI have no segment to belong to
  playlist.tags.push(...segment.tags.filter(tag => tag.name !== 'EXTINF'));

  return playlist;
}

function isSegmentTag(tag: Tag, playlist: M3U8Playlist, segment: SegmentDraft): boolean {
  if (SEGMENT_TAGS.has(tag.name)) return true;

  // An unknown tag stays where it was: in the header, or next to its segment
  const insideSegments = playlist.segments !== undefined || segment.duration !== undefined;
  return insideSegments && !PLAYLIST_TAGS.has(tag.name);
}

function parseVariant(tag: Tag): Omit<Variant, 'uri'> {
  const attributes = tag.attributes ?? {};
  const int = (value?: string) => (value ? parseInt(value, 10) : undefined);

  return {
    bandwidth: int(attributes.BANDWIDTH) ?? 0,
    averageBandwidth: int(attributes['AVERAGE-BANDWIDTH']),
    codecs: attributes.CODECS,
    resolution: attributes.RESOLUTION,
    frameRate: attributes['FRAME-RATE'] ? parseFloat(attributes['FRAME-RATE']) : undefined,
    hdcpLevel: attributes['HDCP-LEVEL'],
    audio: attributes.AUDIO,
    video: attributes.VIDEO,
    subtitles: attributes.SUBTITLES,
    closedCaptions: attributes['CLOSED-CAPTIONS'],
    programId: int(attributes['PROGRAM-ID']),
    attributes,
    tags: [tag],
  };
}

function parseKey({ attributes = {} }: Tag): EncryptionKey {
  return {
    method: attributes.METHOD || 'NONE',
    uri: attributes.URI,
    iv: attributes.IV,
    keyFormat: attributes.KEYFORMAT,
    keyFormatVersions: attributes.KEYFORMATVERSIONS,
    attributes,
  };
}

function parseMap({ attributes = {} }: Tag): MediaInitSection {
  return { uri: attributes.URI || '', byteRange: attributes.BYTERANGE, attributes };
}

function parseDateRange({ attributes = {} }: Tag): DateRange {
  return {
    id: attributes.ID || '',
    classId: attributes.CLASS,
    startDate: attributes['START-DATE'] || '',
    endDate: attributes['END-DATE'],
    duration: attributes.DURATION ? parseFloat(attributes.DURATION) : undefined,
    plannedDuration: attributes['PLANNED-DURATION'] ? parseFloat(attributes['PLANNED-DURATION']) : undefined,
    attributes,
  };
}

function parseTag(line: string): Tag {
  const colon = line.indexOf(':');
  if (colon === -1) {
    return { name: line.substring(1), rawLine: line };
  }

  const name = line.substring(1, colon);
  const value = line.substring(colon + 1);

  // An EXTINF title is free text, so "=" in it does not make an attribute list
  return name !== 'EXTINF' && /^\s*[A-Z0-9-]+=/i.test(value)
    ? { name, attributes: parseAttributes(value), rawLine: line }
    : { name, value, rawLine: line };
}

/** Matches NAME=value and NAME="quoted, value" pairs. */
const ATTRIBUTE = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;

function parseAttributes(list: string): Record<string, string> {
  return Object.fromEntries(
    Array.from(list.matchAll(ATTRIBUTE), ([, name, value]) => [
      name,
      value.startsWith('"') ? value.slice(1, -1) : value.trim(),
    ]),
  );
}

// ============================================================================
// Encoder
// ============================================================================

export function encodeM3U8(playlist: M3U8Playlist): string {
  const lines: string[] = ['#EXTM3U'];

  // Add playlist-level tags
  for (const tag of playlist.tags) {
    lines.push(tag.rawLine);
  }

  if (playlist.type === 'master' && playlist.variants) {
    // Encode master playlist
    for (const variant of playlist.variants) {
      for (const tag of variant.tags) {
        lines.push(tag.rawLine);
      }
      lines.push(variant.uri);
    }
  } else if (playlist.type === 'media' && playlist.segments) {
    // Encode media playlist
    for (const segment of playlist.segments) {
      for (const tag of segment.tags) {
        lines.push(tag.rawLine);
      }
      lines.push(segment.uri);
    }
  }

  return lines.join('\n');
}

// ============================================================================
// Creating and modifying tags
// ============================================================================

/** Attributes whose values HLS defines as quoted strings. */
const QUOTED_ATTRIBUTES = new Set([
  'URI', 'CODECS', 'AUDIO', 'VIDEO', 'SUBTITLES', 'CLOSED-CAPTIONS', 'NAME', 'GROUP-ID',
  'LANGUAGE', 'ASSOC-LANGUAGE', 'INSTREAM-ID', 'CHARACTERISTICS', 'CHANNELS', 'STABLE-VARIANT-ID',
  'BYTERANGE', 'KEYFORMAT', 'KEYFORMATVERSIONS', 'ID', 'CLASS', 'START-DATE', 'END-DATE',
]);

function encodeAttribute(name: string, value: string): string {
  const isEnum = name === 'CLOSED-CAPTIONS' && value === 'NONE';
  const quoted = !isEnum && (QUOTED_ATTRIBUTES.has(name) || /[,\s":]/.test(value));

  return quoted ? `${name}="${value}"` : `${name}=${value}`;
}

export function createTag(name: string, value?: string, attributes?: Record<string, string>): Tag {
  const content = attributes
    ? Object.entries(attributes).map(([key, val]) => encodeAttribute(key, val)).join(',')
    : value;

  return { name, value, attributes, rawLine: content === undefined ? `#${name}` : `#${name}:${content}` };
}

/** Returns a copy of the tag with one attribute set. The others keep their original text. */
export function withAttribute(tag: Tag, name: string, value: string): Tag {
  const encoded = encodeAttribute(name, value);
  const colon = tag.rawLine.indexOf(':');
  const list = colon === -1 ? '' : tag.rawLine.substring(colon + 1);

  let replaced = false;
  const updated = list.replace(ATTRIBUTE, (pair: string, key: string) => {
    if (key !== name) return pair;
    replaced = true;
    return encoded;
  });
  const content = replaced ? updated : [list, encoded].filter(Boolean).join(',');

  return {
    name: tag.name,
    attributes: { ...tag.attributes, [name]: value },
    rawLine: `#${tag.name}:${content}`,
  };
}

/** Returns a copy of the list where the named tag has this value, added at the end if missing. */
export function withTag(tags: Tag[], name: string, value?: string): Tag[] {
  const tag = createTag(name, value);

  return tags.some(t => t.name === name)
    ? tags.map(t => (t.name === name ? tag : t))
    : [...tags, tag];
}

export function withoutTags(tags: Tag[], ...names: string[]): Tag[] {
  return tags.filter(tag => !names.includes(tag.name));
}
