import { createTag, type MediaSegment } from './m3u8';
import { pinSegments, tagsInForce } from './segment-context';

/** Enough for 24 hours of 2-second segments. */
export const MAX_SEGMENTS = 50_000;

/** Absorbs floating-point error when a time lands on a segment boundary, in seconds. */
const EPSILON = 1e-6;

export type LiveWindowSize = { segments: number } | { seconds: number };

export type LoopOptions = {
  /** Media sequence number of the first source segment. */
  firstSequence?: number;
  /**
   * Seconds after which the VOD starts over; by default, its own duration. Tracks played
   * together must share one value, or their small length differences add up with every loop.
   */
  loopDuration?: number;
};

export type LiveWindow = {
  segments: MediaSegment[];
  mediaSequence: number;
  discontinuitySequence: number;
};

/**
 * A VOD repeated forever, seen as one endless tape of segments.
 *
 * Segment `index` on the tape is source segment `index % n` in loop `floor(index / n)`,
 * so any point in time is found directly, without stepping through what came before it.
 */
export class LoopedVod {
  private readonly segments: MediaSegment[];
  /** Start time of each segment within one loop. */
  private readonly starts: number[] = [];
  /** Number of source discontinuities before each segment within one loop. */
  private readonly discontinuitiesBefore: number[] = [];
  private readonly discontinuitiesPerLoop: number;
  /** Length of one loop in seconds. */
  readonly loopDuration: number;
  private readonly tolerance: number;

  constructor(source: readonly MediaSegment[], { firstSequence = 0, loopDuration }: LoopOptions = {}) {
    if (!source.length) throw new Error('VOD has no segments');
    if (loopDuration !== undefined) assertPositive(loopDuration, 'loop duration');

    const segments = withoutTail(source, loopDuration);

    let duration = 0;
    let discontinuities = 0;
    let shortest = Infinity;

    for (const segment of segments) {
      if (!Number.isFinite(segment.duration) || segment.duration < 0) {
        throw new Error(`Invalid segment duration: ${segment.duration}`);
      }

      this.starts.push(duration);
      this.discontinuitiesBefore.push(discontinuities);

      duration += segment.duration;
      discontinuities += Number(isDiscontinuous(segment));
      if (segment.duration > 0) shortest = Math.min(shortest, segment.duration);
    }

    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error(`Invalid VOD duration: ${duration}`);
    }

    this.segments = pinSegments(segments, firstSequence);
    this.loopDuration = loopDuration ?? duration;
    this.discontinuitiesPerLoop = discontinuities;
    this.tolerance = Math.min(EPSILON, shortest / 2);
  }

  /** Whole segments covering `duration` seconds from `skip`; by default, up to the end of the loop. */
  getVod(skip = 0, duration?: number): MediaSegment[] {
    if (duration !== undefined) assertPositive(duration, 'duration');

    const skipped = clampTime(skip) % this.loopDuration;
    const from = skipped >= this.loopDuration - this.tolerance ? 0 : skipped;
    const until = duration === undefined ? this.loopDuration : from + duration;

    return this.slice(this.indexAt(from), this.endIndexAt(until));
  }

  /** The playlist window at a moment in time. The first segment is the one playing at `nowMs`. */
  getLive(startMs: number, nowMs: number, size: LiveWindowSize): LiveWindow {
    assertWindowSize(size);

    const elapsed = clampTime((nowMs - startMs) / 1000);
    const first = this.indexAt(elapsed);
    const end = 'segments' in size
      ? first + size.segments
      : this.endIndexAt(elapsed + size.seconds);

    return {
      segments: this.slice(first, end),
      mediaSequence: first,
      discontinuitySequence: this.countDiscontinuitiesBefore(first),
    };
  }

  /** Tape index of the segment playing at a time. */
  indexAt(seconds: number): number {
    const time = clampTime(seconds);
    let loop = Math.floor(time / this.loopDuration);
    let offset = time - loop * this.loopDuration;

    if (offset >= this.loopDuration - this.tolerance) {
      loop++;
      offset = 0;
    }

    const started = countLeading(this.starts, start => start <= offset + this.tolerance);
    return loop * this.segments.length + started - 1;
  }

  /** Tape index just past the last segment that starts before a time. */
  private endIndexAt(seconds: number): number {
    const loop = Math.floor(seconds / this.loopDuration);
    const offset = seconds - loop * this.loopDuration;

    return loop * this.segments.length + countLeading(this.starts, start => start < offset);
  }

  /**
   * Discontinuity tags that have already left the window when it starts at `index`.
   * A tag on the segment at `index` itself is still in the playlist, so it doesn't count yet.
   */
  private countDiscontinuitiesBefore(index: number): number {
    const loop = Math.floor(index / this.segments.length);
    const position = index % this.segments.length;
    const fromSource = loop * this.discontinuitiesPerLoop + this.discontinuitiesBefore[position];

    // Loops whose first segment gets a tag from us rather than from the source
    const fromLooping = isDiscontinuous(this.segments[0])
      ? 0
      : Math.max(0, Math.floor((index - 1) / this.segments.length));

    return fromSource + fromLooping;
  }

  private slice(first: number, end: number): MediaSegment[] {
    const count = Math.max(1, end - first);
    assertSegmentCount(count);

    const result = Array.from({ length: count }, (_, i) => this.segmentAt(first + i));

    // Whatever the source declared earlier has to be repeated for a player that starts here
    const head = result[0];
    const inherited = tagsInForce(this.segments, first % this.segments.length);
    head.tags = insertAfterDiscontinuity(head, inherited);

    return result;
  }

  /** A copy of the segment at a tape index, marked if a new loop starts with it. */
  private segmentAt(index: number): MediaSegment {
    const position = index % this.segments.length;
    const segment = structuredClone(this.segments[position]);
    const isLoopStart = index > 0 && position === 0;

    if (isLoopStart && !isDiscontinuous(segment)) segment.discontinuity = true;
    if (segment.discontinuity && !hasDiscontinuityTag(segment)) {
      segment.tags.unshift(createTag('EXT-X-DISCONTINUITY'));
    }

    // The previous loop may end encrypted while the VOD starts in the clear
    const endsEncrypted = (this.segments.at(-1)?.key?.method ?? 'NONE') !== 'NONE';
    if (isLoopStart && !segment.key && endsEncrypted) {
      segment.tags = insertAfterDiscontinuity(segment, [createTag('EXT-X-KEY', undefined, { METHOD: 'NONE' })]);
    }

    return segment;
  }
}

/** Leaves out segments that start once the loop is over: they never play, but delay the next loop. */
function withoutTail(segments: readonly MediaSegment[], loopDuration = Infinity): readonly MediaSegment[] {
  let start = 0;
  const end = segments.findIndex(({ duration }, i) => {
    const isPastEnd = i > 0 && start >= loopDuration - EPSILON;
    start += duration;
    return isPastEnd;
  });

  return end === -1 ? segments : segments.slice(0, end);
}

function hasDiscontinuityTag(segment: MediaSegment): boolean {
  return segment.tags.some(tag => tag.name === 'EXT-X-DISCONTINUITY');
}

function isDiscontinuous(segment: MediaSegment): boolean {
  return Boolean(segment.discontinuity) || hasDiscontinuityTag(segment);
}

function insertAfterDiscontinuity({ tags }: MediaSegment, added: MediaSegment['tags']): MediaSegment['tags'] {
  const at = tags.findIndex(tag => tag.name === 'EXT-X-DISCONTINUITY') + 1;
  return [...tags.slice(0, at), ...added, ...tags.slice(at)];
}

/** Binary search: how many leading values satisfy a condition that never becomes true again. */
function countLeading(values: readonly number[], matches: (value: number) => boolean): number {
  let low = 0;
  let high = values.length;

  while (low < high) {
    const middle = (low + high) >>> 1;
    if (matches(values[middle])) low = middle + 1;
    else high = middle;
  }

  return low;
}

function clampTime(seconds: number): number {
  return Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
}

export function assertWindowSize(size: LiveWindowSize): void {
  if ('seconds' in size) {
    assertPositive(size.seconds, 'window duration');
  } else if (!Number.isInteger(size.segments) || size.segments < 1) {
    throw new RangeError(`Invalid window size: ${size.segments}`);
  } else {
    assertSegmentCount(size.segments);
  }
}

function assertSegmentCount(count: number): void {
  if (!(count <= MAX_SEGMENTS)) {
    throw new RangeError(`Too many segments: ${count} (limit ${MAX_SEGMENTS})`);
  }
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`Invalid ${name}: ${value}`);
}
