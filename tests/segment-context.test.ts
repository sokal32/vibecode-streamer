import { parseM3U8, type MediaSegment } from '../src/m3u8';
import { LoopedVod } from '../src/looped-vod';
import { pinSegments } from '../src/segment-context';
import { lines } from './helpers';

const parse = (...content: string[]) => parseM3U8(lines(...content)).segments!;
const raw = (segment: MediaSegment) => segment.tags.map(tag => tag.rawLine);
const keyOf = (segment: MediaSegment) => raw(segment).filter(line => line.startsWith('#EXT-X-KEY'));

const KEY_A = '#EXT-X-KEY:METHOD=AES-128,URI="a.key",IV=0x1';
const KEY_B = '#EXT-X-KEY:METHOD=AES-128,URI="b.key",IV=0x2';
const FAIRPLAY = '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://k",KEYFORMAT="com.apple.streamingkeydelivery"';
const NONE = '#EXT-X-KEY:METHOD=NONE';
const MAP = '#EXT-X-MAP:URI="init.mp4"';
const MAP_2 = '#EXT-X-MAP:URI="init2.mp4"';
const INF = '#EXTINF:10,';

/** Tags on the first segment of a live window that starts at the given segment. */
const headAt = (segments: MediaSegment[], index: number) =>
  raw(new LoopedVod(segments).getLive(0, index * 10_000, { segments: 1 }).segments[0]);

describe('a window that starts after the EXT-X-MAP or EXT-X-KEY tag', () => {
  it('repeats the init section and key in force', () => {
    const segments = parse(KEY_A, MAP, INF, '0', INF, '1', INF, '2');

    expect(headAt(segments, 0)).toEqual([KEY_A, MAP, INF]);
    expect(headAt(segments, 1)).toEqual([KEY_A, MAP, INF]);
    expect(headAt(segments, 2)).toEqual([KEY_A, MAP, INF]);
  });

  it('repeats them on the first segment only', () => {
    const vod = new LoopedVod(parse(KEY_A, MAP, INF, '0', INF, '1', INF, '2'));
    const { segments } = vod.getLive(0, 10_000, { segments: 2 });

    expect(raw(segments[1])).toEqual([INF]);
  });

  it('uses the latest init section, not an earlier one', () => {
    const segments = parse(MAP, INF, '0', '#EXT-X-DISCONTINUITY', MAP_2, INF, '1', INF, '2');

    expect(headAt(segments, 1)).toEqual(['#EXT-X-DISCONTINUITY', MAP_2, INF]);
    expect(headAt(segments, 2)).toEqual([MAP_2, INF]);
  });

  it('keeps an unencrypted init section ahead of the key', () => {
    const segments = parse(MAP, KEY_A, INF, '0', INF, '1');
    expect(headAt(segments, 1)).toEqual([MAP, KEY_A, INF]);
  });

  it('declares the key of the init section before it, and the current key after', () => {
    const segments = parse(KEY_A, MAP, INF, '0', KEY_B, INF, '1', INF, '2');

    expect(headAt(segments, 1)).toEqual([KEY_A, MAP, KEY_B, INF]);
    expect(headAt(segments, 2)).toEqual([KEY_A, MAP, KEY_B, INF]);
  });

  it('keeps keys of different formats, which apply together', () => {
    const segments = parse(KEY_A, FAIRPLAY, INF, '0', INF, '1');
    expect(headAt(segments, 1)).toEqual([KEY_A, FAIRPLAY, INF]);
  });

  it('drops keys once encryption is turned off', () => {
    const segments = parse(KEY_A, INF, '0', NONE, INF, '1', INF, '2');
    expect(headAt(segments, 2)).toEqual([INF]);
  });

  it('puts them after the discontinuity tag', () => {
    const segments = parse(MAP, INF, '0', '#EXT-X-DISCONTINUITY', INF, '1');
    expect(headAt(segments, 1)).toEqual(['#EXT-X-DISCONTINUITY', MAP, INF]);
  });
});

it('turns encryption off when a VOD that starts in the clear loops', () => {
  const segments = parse(INF, '0', KEY_A, INF, '1');
  const looped = new LoopedVod(segments).getVod(0, 40);

  expect(raw(looped[0])).toEqual([INF]);
  expect(raw(looped[2])).toEqual(['#EXT-X-DISCONTINUITY', NONE, INF]);
});

describe('pinSegments', () => {
  it('writes out IVs that players would otherwise derive from the media sequence number', () => {
    const segments = pinSegments(parse('#EXT-X-KEY:METHOD=AES-128,URI="k.key"', INF, '0', INF, '1'), 9);
    const key = (iv: string) => [`#EXT-X-KEY:METHOD=AES-128,URI="k.key",IV=0x${iv.padStart(32, '0')}`];

    expect(keyOf(segments[0])).toEqual(key('9'));
    expect(keyOf(segments[1])).toEqual(key('a'));
  });

  it('leaves explicit IVs, other key formats and clear segments alone', () => {
    for (const key of [KEY_A, FAIRPLAY, NONE]) {
      const segments = pinSegments(parse(key, INF, '0', INF, '1'), 5);
      expect(segments.map(keyOf)).toEqual([[key], []]);
    }
  });

  it('writes out byte range offsets that continue the previous segment', () => {
    const segments = pinSegments(parse(
      INF, '#EXT-X-BYTERANGE:100@50', 'a.ts',
      INF, '#EXT-X-BYTERANGE:200', 'a.ts',
      INF, '#EXT-X-BYTERANGE:300', 'a.ts',
      INF, '#EXT-X-BYTERANGE:10', 'b.ts',
    ), 0);

    expect(segments.map(segment => segment.byteRange)).toEqual(['100@50', '200@150', '300@350', '10@0']);
    expect(raw(segments[2])).toContain('#EXT-X-BYTERANGE:300@350');
  });

  it('drops dates, which would jump back with every loop', () => {
    const [segment] = pinSegments(parse(
      '#EXT-X-PROGRAM-DATE-TIME:2020-01-01T00:00:00Z',
      '#EXT-X-DATERANGE:ID="1",START-DATE="2020-01-01T00:00:00Z"',
      INF, '0',
    ), 0);

    expect(raw(segment)).toEqual([INF]);
    expect(segment.programDateTime).toBeUndefined();
    expect(segment.dateRange).toBeUndefined();
  });

  it('does not modify its input', () => {
    const source = parse('#EXT-X-KEY:METHOD=AES-128,URI="k.key"', INF, '#EXT-X-BYTERANGE:5', '0');
    const before = structuredClone(source);

    pinSegments(source, 3);
    expect(source).toEqual(before);
  });
});
