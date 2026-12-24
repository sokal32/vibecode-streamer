import { LoopedVod, MAX_SEGMENTS } from '../src/looped-vod';
import { createTag, type MediaSegment, type Tag } from '../src/m3u8';

const makeSegment = (uri: string, duration: number, tags: Tag[] = []): MediaSegment => ({
  uri,
  duration,
  tags,
});

const makeVod = (...durations: number[]) =>
  new LoopedVod(durations.map((duration, i) => makeSegment(`s${i}.ts`, duration)));

const uris = (segments: MediaSegment[]) => segments.map(segment => segment.uri.replace('.ts', ''));
const isDiscontinuity = (segment: MediaSegment) =>
  Boolean(segment.discontinuity) || segment.tags.some(tag => tag.name === 'EXT-X-DISCONTINUITY');
const discontinuityPositions = (segments: MediaSegment[]) =>
  segments.flatMap((segment, i) => (isDiscontinuity(segment) ? [i] : []));
const discontinuityTags = (segment: MediaSegment) =>
  segment.tags.filter(tag => tag.name === 'EXT-X-DISCONTINUITY');

const vod5 = () => makeVod(10, 10, 10, 10, 10);

describe('LoopedVod.indexAt', () => {
  it('finds the active segment in a loop and preserves absolute tape numbering', () => {
    const vod = vod5();
    expect(vod.indexAt(0)).toBe(0);
    expect(vod.indexAt(9.999)).toBe(0);
    expect(vod.indexAt(10)).toBe(1);
    expect(vod.indexAt(26)).toBe(2);
    expect(vod.indexAt(50)).toBe(5);
    expect(vod.indexAt(130)).toBe(13);
  });

  it('handles unequal segment lengths and a one-segment VOD', () => {
    const vod = makeVod(6, 4, 10);
    expect([5.9, 6, 10, 20].map(time => vod.indexAt(time))).toEqual([0, 1, 2, 3]);
    expect(makeVod(10).indexAt(25)).toBe(2);
  });

  it('tolerates times just before a boundary without skipping multiple short segments', () => {
    expect(vod5().indexAt(9.9999999)).toBe(1);
    expect(vod5().indexAt(49.9999999)).toBe(5);
    expect(makeVod(0.0000005, 0.0000005).indexAt(0)).toBe(0);
  });

  it('treats negative and non-finite times as the start of the tape', () => {
    const vod = vod5();
    for (const time of [-1, NaN, Infinity, -Infinity]) {
      expect(vod.indexAt(time)).toBe(0);
    }
  });

  it('rejects empty VODs, invalid segment durations, and unusable totals', () => {
    expect(() => new LoopedVod([])).toThrow(/no segments/);
    for (const duration of [-1, NaN, Infinity]) {
      expect(() => makeVod(duration)).toThrow(/Invalid segment duration/);
    }
    expect(() => makeVod(0, 0)).toThrow(/Invalid VOD duration/);
    expect(() => makeVod(Number.MAX_VALUE, Number.MAX_VALUE)).toThrow(/Invalid VOD duration/);
  });

  it('never makes an empty segment the active one', () => {
    const vod = makeVod(10, 0, 10, 0);
    expect([0, 10, 19, 20, 30].map(time => vod.indexAt(time))).toEqual([0, 2, 2, 4, 6]);
    expect(uris(vod.getVod())).toEqual(['s0', 's1', 's2', 's3']);
  });

  it('matches exact integer arithmetic at, just before and just after every boundary', () => {
    // Millisecond durations whose sums are inexact in floating point
    const sources = [
      [3339, 2315, 8074, 9915, 8667, 7516],
      [9756, 7625, 5306, 5779, 7057, 6370, 4966],
      [9009, 9009, 9009, 4504],
      [100, 200, 300],
    ];

    for (const durations of sources) {
      const vod = makeVod(...durations.map(ms => ms / 1000));
      const total = durations.reduce((sum, ms) => sum + ms, 0);

      for (const loop of [0, 1, 2, 77, 1152, 100_000]) {
        let start = loop * total;
        durations.forEach((duration, i) => {
          const index = loop * durations.length + i;
          expect(vod.indexAt(start / 1000)).toBe(index);
          expect(vod.indexAt((start + 1) / 1000)).toBe(index);
          if (index > 0) expect(vod.indexAt((start - 1) / 1000)).toBe(index - 1);
          start += duration;
        });
      }
    }
  });

  it('snapshots its input so cached starts cannot become stale', () => {
    const input = [makeSegment('original.ts', 10)];
    const vod = new LoopedVod(input);
    input[0].duration = 100;
    input[0].uri = 'mutated.ts';
    expect(uris(vod.getVod())).toEqual(['original']);
    expect(vod.indexAt(10)).toBe(1);
  });
});

describe('LoopedVod.getVod', () => {
  it('returns the VOD from the requested offset through the original loop end', () => {
    expect(uris(vod5().getVod())).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(uris(vod5().getVod(26))).toEqual(['s2', 's3', 's4']);
    expect(discontinuityPositions(vod5().getVod())).toEqual([]);
  });

  it('rounds output to whole segments and respects an exclusive duration endpoint', () => {
    expect(uris(vod5().getVod(0, 30))).toEqual(['s0', 's1', 's2']);
    expect(uris(vod5().getVod(0, 25))).toEqual(['s0', 's1', 's2']);
    expect(uris(vod5().getVod(0, 10))).toEqual(['s0']);
    expect(uris(vod5().getVod(0, 10 + 0.5e-6))).toEqual(['s0', 's1']);
    expect(uris(vod5().getVod(0, 50))).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(uris(makeVod(6, 4, 10).getVod(0, 10))).toEqual(['s0', 's1']);
  });

  it('loops as needed and marks each loop boundary once, but not the output start', () => {
    const result = vod5().getVod(0, 120);
    expect(uris(result)).toHaveLength(12);
    expect(uris(result).slice(4, 8)).toEqual(['s4', 's0', 's1', 's2']);
    expect(discontinuityPositions(result)).toEqual([5, 10]);
    expect(discontinuityTags(result[0])).toHaveLength(0);
    expect(discontinuityTags(result[5])).toHaveLength(1);
  });

  it('uses the requested offset when calculating how much duration to return', () => {
    const result = vod5().getVod(26, 30);
    expect(uris(result)).toEqual(['s2', 's3', 's4', 's0']);
    expect(discontinuityPositions(result)).toEqual([3]);
  });

  it('drops whole skipped loops without carrying a loop tag to the output start', () => {
    expect(uris(vod5().getVod(126))).toEqual(['s2', 's3', 's4']);
    const result = vod5().getVod(126, 30);
    expect(uris(result)).toEqual(['s2', 's3', 's4', 's0']);
    expect(discontinuityPositions(result)).toEqual([3]);
  });

  it('normalizes invalid skip values to zero and rejects invalid durations', () => {
    for (const skip of [-5, NaN, Infinity]) {
      expect(uris(vod5().getVod(skip, 20))).toEqual(['s0', 's1']);
    }
    for (const duration of [0, -1, NaN, Infinity]) {
      expect(() => vod5().getVod(0, duration)).toThrow();
    }
    expect(uris(vod5().getVod(0, 0.001))).toEqual(['s0']);
  });

  it('enforces the output segment limit at the boundary', () => {
    expect(makeVod(1).getVod(0, MAX_SEGMENTS)).toHaveLength(MAX_SEGMENTS);
    expect(() => makeVod(1).getVod(0, MAX_SEGMENTS + 1)).toThrow(/Too many segments/);
    expect(() => vod5().getVod(0, 1e9)).toThrow(/Too many segments/);
  });

  it('returns deep copies and does not mutate source tags', () => {
    const source = [makeSegment('s0.ts', 10, [createTag('EXT-X-KEY', undefined, { URI: 'key' })])];
    const vod = new LoopedVod(source);
    const result = vod.getVod(0, 20);
    result[0].uri = 'changed.ts';
    result[0].tags[0].attributes!.URI = 'changed';
    expect(vod.getVod()[0].uri).toBe('s0.ts');
    expect(vod.getVod()[0].tags[0].attributes!.URI).toBe('key');
    expect(discontinuityTags(result[1])).toHaveLength(1);
    expect(discontinuityTags(source[0])).toHaveLength(0);
  });

  it('does not duplicate a discontinuity already present on a loop-start segment', () => {
    const segments = [
      makeSegment('s0.ts', 10, [createTag('EXT-X-DISCONTINUITY')]),
      makeSegment('s1.ts', 10),
    ];
    const result = new LoopedVod(segments).getVod(0, 40);
    expect(discontinuityTags(result[2])).toHaveLength(1);
  });
});

describe('LoopedVod.getLive', () => {
  const at = (elapsedSeconds: number, windowSegments = 3, windowSeconds?: number, vod = vod5()) =>
    windowSeconds === undefined
      ? vod.getLive(0, elapsedSeconds * 1000, { segments: windowSegments })
      : vod.getLive(0, elapsedSeconds * 1000, { seconds: windowSeconds });

  it('starts at the active segment and slides only when that segment ends', () => {
    expect(uris(at(0).segments)).toEqual(['s0', 's1', 's2']);
    expect(discontinuityPositions(at(0).segments)).toEqual([]);
    expect(at(0).mediaSequence).toBe(0);
    expect(at(6).mediaSequence).toBe(0);
    expect(uris(at(10).segments)).toEqual(['s1', 's2', 's3']);
    expect(at(10).mediaSequence).toBe(1);
  });

  it('places a loop discontinuity on the new first-loop segment, never at stream start', () => {
    const before = at(40);
    expect(uris(before.segments)).toEqual(['s4', 's0', 's1']);
    expect(discontinuityPositions(before.segments)).toEqual([1]);
    expect(before.mediaSequence).toBe(4);
    expect(before.discontinuitySequence).toBe(0);

    const boundary = at(50);
    expect(discontinuityPositions(boundary.segments)).toEqual([0]);
    expect(boundary.mediaSequence).toBe(5);
    expect(boundary.discontinuitySequence).toBe(0);
    expect(discontinuityTags(boundary.segments[0])).toHaveLength(1);

    const after = at(60);
    expect(discontinuityPositions(after.segments)).toEqual([]);
    expect(after.mediaSequence).toBe(6);
    expect(after.discontinuitySequence).toBe(1);
  });

  it('counts source discontinuities as well as generated loop boundaries', () => {
    const vod = new LoopedVod([
      makeSegment('s0.ts', 10),
      makeSegment('s1.ts', 10, [createTag('EXT-X-DISCONTINUITY')]),
      makeSegment('s2.ts', 10),
    ]);
    const atSegment = (index: number) => vod.getLive(0, index * 10_000, { segments: 1 });

    expect(atSegment(1).discontinuitySequence).toBe(0);
    expect(atSegment(2).discontinuitySequence).toBe(1);
    expect(discontinuityTags(atSegment(3).segments[0])).toHaveLength(1);
    expect(atSegment(3).discontinuitySequence).toBe(1);
    expect(atSegment(4).discontinuitySequence).toBe(2);
    expect(atSegment(6).discontinuitySequence).toBe(3);
  });

  it('does not double-count a source discontinuity on the first segment of each loop', () => {
    const first = makeSegment('s0.ts', 10);
    first.discontinuity = true;
    const vod = new LoopedVod([
      first,
      makeSegment('s1.ts', 10),
    ]);
    const initial = vod.getLive(0, 0, { segments: 1 });
    expect(initial.discontinuitySequence).toBe(0);
    expect(discontinuityTags(initial.segments[0])).toHaveLength(1);
    expect(vod.getLive(0, 10_000, { segments: 1 }).discontinuitySequence).toBe(1);
    const nextLoop = vod.getLive(0, 20_000, { segments: 1 });
    expect(nextLoop.discontinuitySequence).toBe(1);
    expect(discontinuityTags(nextLoop.segments[0])).toHaveLength(1);
  });

  it('supports windows larger than one loop and one-segment VODs', () => {
    expect(discontinuityPositions(at(0, 7).segments)).toEqual([5]);
    const oneSegment = at(25, 2, undefined, makeVod(10));
    expect(oneSegment.mediaSequence).toBe(2);
    expect(discontinuityPositions(oneSegment.segments)).toEqual([0, 1]);
    expect(oneSegment.discontinuitySequence).toBe(1);
  });

  it('measures a duration window from the current time, including a segment just beyond its endpoint', () => {
    expect(uris(at(6, 3, 25).segments)).toEqual(['s0', 's1', 's2', 's3']);
    expect(uris(at(0, 3, 10).segments)).toEqual(['s0']);
    expect(uris(at(0, 3, 10 + 0.5e-6).segments)).toEqual(['s0', 's1']);
    const acrossLoop = at(46, 3, 20);
    expect(uris(acrossLoop.segments)).toEqual(['s4', 's0', 's1']);
    expect(discontinuityPositions(acrossLoop.segments)).toEqual([1]);
  });

  it('clamps a clock before stream start and non-finite clock values to the beginning', () => {
    expect(vod5().getLive(10_000, 0, { segments: 3 }).mediaSequence).toBe(0);
    expect(vod5().getLive(0, NaN, { segments: 3 }).mediaSequence).toBe(0);
    expect(vod5().getLive(0, Infinity, { segments: 3 }).mediaSequence).toBe(0);
  });

  it('rejects invalid window sizes and enforces the segment cap', () => {
    for (const count of [0, -1, 1.5, NaN, Infinity]) {
      expect(() => vod5().getLive(0, 0, { segments: count })).toThrow();
    }
    for (const duration of [-1, 0, NaN, Infinity]) {
      expect(() => vod5().getLive(0, 0, { seconds: duration })).toThrow();
    }
    expect(() => makeVod(1).getLive(0, 0, { segments: MAX_SEGMENTS + 1 })).toThrow(/Too many segments/);
    expect(() => vod5().getLive(0, 0, { seconds: Number.MAX_VALUE })).toThrow(/Too many segments/);
  });

  it('keeps media and discontinuity sequences consistent as the window advances', () => {
    for (const vod of [vod5(), makeVod(6, 4, 10), makeVod(10), makeVod(0.5, 0.5)]) {
      let previous = at(0, 3, undefined, vod);
      for (let quarterSecond = 1; quarterSecond <= 1200; quarterSecond++) {
        const current = at(quarterSecond / 4, 3, undefined, vod);
        expect(current.mediaSequence).toBeGreaterThanOrEqual(previous.mediaSequence);
        expect(current.discontinuitySequence).toBeGreaterThanOrEqual(previous.discontinuitySequence);

        const shifted = current.mediaSequence - previous.mediaSequence;
        if (shifted === 1) {
          expect(current.discontinuitySequence - previous.discontinuitySequence)
            .toBe(Number(isDiscontinuity(previous.segments[0])));
        } else if (shifted === 0) {
          expect(current.discontinuitySequence).toBe(previous.discontinuitySequence);
        }
        previous = current;
      }
    }
  });

  it('gives a segment the same discontinuity number in every playlist it appears in', () => {
    const withSourceDiscontinuity = new LoopedVod([
      makeSegment('s0.ts', 4),
      makeSegment('s1.ts', 4, [createTag('EXT-X-DISCONTINUITY')]),
      makeSegment('s2.ts', 4),
    ]);

    for (const vod of [vod5(), makeVod(6, 4, 10), makeVod(10), withSourceDiscontinuity]) {
      const seen = new Map<number, number>();

      for (let second = 0; second < 300; second++) {
        const live = at(second, 4, undefined, vod);
        let number = live.discontinuitySequence;

        live.segments.forEach((segment, i) => {
          number += discontinuityTags(segment).length;
          const sequence = live.mediaSequence + i;
          expect(number).toBe(seen.get(sequence) ?? number);
          seen.set(sequence, number);
        });
      }
    }
  });

  it('finds a position years into a stream right away', () => {
    const years = 20 * 365 * 24 * 3600;
    expect(at(years).mediaSequence).toBe(years / 10);
  });
});

describe('LoopedVod with a shared loop duration', () => {
  const track = (durations: number[], loopDuration: number) =>
    new LoopedVod(durations.map((duration, i) => makeSegment(`s${i}.ts`, duration)), { loopDuration });

  it('leaves out segments that start after the loop has ended', () => {
    const audio = track([4, 4, 0.3], 8);

    expect(uris(audio.getVod(0, 16))).toEqual(['s0', 's1', 's0', 's1']);
    expect(uris(audio.getLive(0, 4000, { segments: 3 }).segments)).toEqual(['s1', 's0', 's1']);
  });

  it('keeps a segment that only ends after the loop', () => {
    expect(uris(track([4, 4.3], 8).getVod(0, 16))).toEqual(['s0', 's1', 's0', 's1']);
  });
});
