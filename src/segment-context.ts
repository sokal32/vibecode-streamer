import { createTag, withoutTags, type MediaSegment, type Tag } from './m3u8';

/*
 * In a playlist, a segment can depend on the ones before it: an EXT-X-KEY or EXT-X-MAP stays
 * in force until replaced, a missing IV is derived from the sequence number, and a byte range
 * can continue the previous one. These helpers make a segment playable wherever it is moved.
 */

/**
 * Returns copies that no longer depend on their position in the playlist: IVs and byte ranges
 * are written out, and dates are dropped, as they describe when the source was recorded.
 */
export function pinSegments(segments: readonly MediaSegment[], firstSequence: number): MediaSegment[] {
  let previous: { uri: string; end: number } | undefined;

  return segments.map((source, i) => {
    const segment = structuredClone(source);

    if (segment.byteRange) {
      const [length, offset] = segment.byteRange.split('@').map(Number);
      const start = offset ?? (previous?.uri === segment.uri ? previous.end : 0);

      previous = { uri: segment.uri, end: start + length };
      segment.byteRange = `${length}@${start}`;
      segment.tags = segment.tags.map(tag =>
        tag.name === 'EXT-X-BYTERANGE' ? createTag(tag.name, segment.byteRange) : tag);
    }

    segment.tags = withoutTags(segment.tags, 'EXT-X-PROGRAM-DATE-TIME', 'EXT-X-DATERANGE');
    delete segment.programDateTime;
    delete segment.dateRange;

    if (needsIV(segment)) pinIV(segment, firstSequence + i);

    return segment;
  });
}

function needsIV({ key }: MediaSegment): boolean {
  return key !== undefined
    && key.method !== 'NONE'
    && !key.iv
    && (key.keyFormat ?? 'identity') === 'identity';
}

function pinIV(segment: MediaSegment, sequence: number): void {
  const iv = `0x${sequence.toString(16).padStart(32, '0')}`;
  const attributes = { ...segment.key!.attributes, IV: iv };
  const pinned = createTag('EXT-X-KEY', undefined, attributes);
  const own = segment.tags.findIndex(tag => tag.name === 'EXT-X-KEY' && keyFormat(tag) === 'identity');

  segment.key = { ...segment.key!, iv, attributes };
  if (own === -1) segment.tags.unshift(pinned);
  else segment.tags[own] = pinned;
}

/** The EXT-X-KEY and EXT-X-MAP tags set by earlier segments that the one at `position` relies on. */
export function tagsInForce(segments: readonly MediaSegment[], position: number): Tag[] {
  let keys: Tag[] = [];
  let map: { tag: Tag; keys: Tag[] } | undefined;

  for (const segment of segments.slice(0, position)) {
    for (const tag of segment.tags) {
      if (tag.name === 'EXT-X-KEY') keys = replaceKey(keys, tag);
      if (tag.name === 'EXT-X-MAP') map = { tag, keys };
    }
  }

  const own = segments[position].tags;
  const ownKeys = own.filter(tag => tag.name === 'EXT-X-KEY');
  const neededKeys = keys.filter(key => !ownKeys.some(tag => replaces(tag, key)));

  if (!map || own.some(tag => tag.name === 'EXT-X-MAP')) {
    return neededKeys.filter(key => !isNone(key));
  }

  // A map is decrypted with the keys declared before it, which may differ from the current ones
  return map.keys === keys
    ? [...keys, map.tag]
    : [...map.keys, map.tag, ...neededKeys];
}

function replaceKey(keys: Tag[], next: Tag): Tag[] {
  return [...keys.filter(key => !replaces(next, key)), next];
}

/** A key replaces earlier ones of the same format; METHOD=NONE and what follows it replace all. */
function replaces(next: Tag, previous: Tag): boolean {
  return isNone(next) || isNone(previous) || keyFormat(next) === keyFormat(previous);
}

function isNone(tag: Tag): boolean {
  return tag.attributes?.METHOD === 'NONE';
}

function keyFormat(tag: Tag): string {
  return tag.attributes?.KEYFORMAT ?? 'identity';
}
