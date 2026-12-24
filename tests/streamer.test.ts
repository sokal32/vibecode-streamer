import { parseM3U8 } from '../src/m3u8';
import { Streamer } from '../src/streamer';
import { lines, media, mockOrigin } from './helpers';

jest.mock('axios');

const MASTER = 'https://cdn.example.com/master.m3u8';
const VARIANT = 'https://cdn.example.com/v0.m3u8';
const master = lines('#EXT-X-STREAM-INF:BANDWIDTH=1', 'v0.m3u8');

const uris = (manifest: string) =>
  (parseM3U8(manifest).segments ?? []).map(segment => segment.uri.replace('https://cdn.example.com/', ''));
const tagValue = (manifest: string, name: string) =>
  parseM3U8(manifest).tags.find(tag => tag.name === name)?.value;

describe('master playlist', () => {
  const source = lines(
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",CHANNELS="2",URI="en.m3u8"',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="iframes.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2', 'v0.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1', 'v1.m3u8',
  );
  let streamer: Streamer;

  beforeEach(() => {
    mockOrigin({ [MASTER]: source });
    streamer = new Streamer();
  });

  it('passes the live parameters on to every variant and rendition', async () => {
    const result = await streamer.convertVODToLive(MASTER, undefined, { start: 1000, now: 5000, windowSize: 7 });
    const query = `stream=${encodeURIComponent(MASTER)}&start=1000&windowSize=7`;

    expect(parseM3U8(result).variants!.map(variant => variant.uri)).toEqual([
      `/live.m3u8?variant=0&${query}`,
      `/live.m3u8?variant=1&${query}`,
    ]);
    expect(result).toContain(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",CHANNELS="2",URI="/live.m3u8?variant=2&${query}"`,
    );
  });

  it('starts the broadcast now unless told otherwise', async () => {
    expect(await streamer.convertVODToLive(MASTER, undefined, { now: 5000 })).toContain('start=5000');
    expect(await streamer.convertVODToLive(MASTER, undefined, { start: 0, now: 5000 })).toContain('start=0');
  });

  it('rejects an invalid window before any variant is requested', async () => {
    await expect(streamer.convertVODToLive(MASTER, undefined, { windowSize: 0 })).rejects.toThrow(RangeError);
    await expect(streamer.convertVODToLive(MASTER, undefined, { windowSize: 50_001 })).rejects.toThrow('Too many segments');
    await expect(streamer.convertVODToLive(MASTER, undefined, { windowDuration: 0 })).rejects.toThrow(RangeError);
  });

  it('offers I-frame playlists only when the timeline is the original one', async () => {
    expect(await streamer.makeVOD(MASTER)).toContain('URI="https://cdn.example.com/iframes.m3u8"');
    expect(await streamer.makeVOD(MASTER, undefined, 60)).not.toContain('I-FRAME');
    expect(await streamer.convertVODToLive(MASTER)).not.toContain('I-FRAME');
  });
});

describe('live playlist', () => {
  it('shows three segments unless told otherwise', async () => {
    mockOrigin({ [MASTER]: master, [VARIANT]: media(8) });
    const streamer = new Streamer();

    expect(uris(await streamer.convertVODToLive(MASTER, 0, { start: 0, now: 15_000 }))).toEqual(['s1.ts', 's2.ts', 's3.ts']);
    expect(uris(await streamer.convertVODToLive(MASTER, 0, { start: 0, now: 0, windowSize: 5 }))).toHaveLength(5);
  });

  it('repeats a VOD that is shorter than the window', async () => {
    mockOrigin({ [MASTER]: master, [VARIANT]: media(2) });
    const result = await new Streamer().convertVODToLive(MASTER, 0, { start: 0, now: 65_000, windowSize: 5 });

    expect(uris(result)).toEqual(['s0.ts', 's1.ts', 's0.ts', 's1.ts', 's0.ts']);
    expect(tagValue(result, 'EXT-X-MEDIA-SEQUENCE')).toBe('6');
    expect(tagValue(result, 'EXT-X-DISCONTINUITY-SEQUENCE')).toBe('2');
  });

  it('moves forward when polled without a start', async () => {
    mockOrigin({ [MASTER]: master, [VARIANT]: media(5) });
    const streamer = new Streamer();
    const now = Date.now();

    const early = await streamer.convertVODToLive(MASTER, 0, { now: now + 5_000 });
    const later = await streamer.convertVODToLive(MASTER, 0, { now: now + 25_000 });

    expect(uris(early)).toEqual(['s0.ts', 's1.ts', 's2.ts']);
    expect(uris(later)).toEqual(['s2.ts', 's3.ts', 's4.ts']);
  });

  it('keeps one target duration while the window slides', async () => {
    mockOrigin({ [MASTER]: master, [VARIANT]: lines('#EXTINF:4,', 'a', '#EXTINF:4,', 'b', '#EXTINF:9.5,', 'c') });
    const streamer = new Streamer();

    for (const now of [0, 4_000, 8_000, 18_000]) {
      const result = await streamer.convertVODToLive(MASTER, 0, { start: 0, now, windowSize: 1 });
      expect(tagValue(result, 'EXT-X-TARGETDURATION')).toBe('10');
    }
  });

  it('continues seamlessly from one loop to the next', async () => {
    mockOrigin({ [MASTER]: master, [VARIANT]: media(3) });
    const result = await new Streamer().convertVODToLive(MASTER, 0, { start: 0, now: 25_000 });

    expect(result).toBe(lines(
      '#EXT-X-TARGETDURATION:10',
      '#EXT-X-MEDIA-SEQUENCE:2',
      '#EXT-X-DISCONTINUITY-SEQUENCE:0',
      '#EXT-X-START:TIME-OFFSET=0.0',
      '#EXTINF:10,', 'https://cdn.example.com/s2.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:10,', 'https://cdn.example.com/s0.ts',
      '#EXTINF:10,', 'https://cdn.example.com/s1.ts',
    ));
  });

  it('stays playable for encrypted fMP4 after the first segment is gone', async () => {
    mockOrigin({
      [MASTER]: master,
      [VARIANT]: lines(
        '#EXT-X-MAP:URI="init.mp4"',
        '#EXT-X-KEY:METHOD=AES-128,URI="k.key"',
        '#EXTINF:10,', 's0.m4s', '#EXTINF:10,', 's1.m4s', '#EXTINF:10,', 's2.m4s',
      ),
    });
    // In the second loop, s1 is number 4 on air but was encrypted as number 1
    const result = await new Streamer().convertVODToLive(MASTER, 0, { start: 0, now: 40_000, windowSize: 1 });

    expect(result.split('\n').slice(-4)).toEqual([
      '#EXT-X-MAP:URI="https://cdn.example.com/init.mp4"',
      '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/k.key",IV=0x00000000000000000000000000000001',
      '#EXTINF:10,',
      'https://cdn.example.com/s1.m4s',
    ]);
  });

  it('counts discontinuities that come from the source', async () => {
    mockOrigin({
      [MASTER]: master,
      [VARIANT]: lines('#EXTINF:10,', 'a', '#EXT-X-DISCONTINUITY', '#EXTINF:10,', 'b', '#EXTINF:10,', 'c'),
    });
    const result = await new Streamer().convertVODToLive(MASTER, 0, { start: 0, now: 25_000, windowSize: 1 });
    expect(tagValue(result, 'EXT-X-DISCONTINUITY-SEQUENCE')).toBe('1');
  });

  it('works for a source without a master playlist', async () => {
    mockOrigin({ [VARIANT]: media(3) });
    const result = await new Streamer().convertVODToLive(VARIANT, undefined, { start: 0, now: 10_000 });

    expect(uris(result)).toEqual(['s1.ts', 's2.ts', 's0.ts']);
    expect(result).not.toContain('ENDLIST');
  });
});

describe('tracks of slightly different length', () => {
  // Audio is rarely exactly as long as video: here 30.08 s and 29.9 s against 30 s
  const source = lines(
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="longer",URI="longer.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="shorter",URI="shorter.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"', 'v0.m3u8',
  );
  const track = (last: number) => lines('#EXTINF:10,', 's0.ts', '#EXTINF:10,', 's1.ts', `#EXTINF:${last},`, 's2.ts');
  let streamer: Streamer;

  beforeEach(() => {
    mockOrigin({
      [MASTER]: source,
      [VARIANT]: track(10),
      'https://cdn.example.com/longer.m3u8': track(10.08),
      'https://cdn.example.com/shorter.m3u8': track(9.9),
    });
    streamer = new Streamer();
  });

  it('stay together however long the stream has been running', async () => {
    for (const loops of [0, 1, 1000, 1_000_000]) {
      for (const [offset, segment] of [[5, 's0.ts'], [15, 's1.ts'], [25, 's2.ts'], [29.95, 's2.ts']] as const) {
        const now = (loops * 30 + offset) * 1000;
        const tracks = await Promise.all([0, 1, 2].map(variant =>
          streamer.convertVODToLive(MASTER, variant, { start: 0, now })));

        expect(tracks.map(manifest => uris(manifest)[0])).toEqual([segment, segment, segment]);
        expect(new Set(tracks.map(manifest => tagValue(manifest, 'EXT-X-MEDIA-SEQUENCE'))).size).toBe(1);
        expect(new Set(tracks.map(manifest => tagValue(manifest, 'EXT-X-DISCONTINUITY-SEQUENCE'))).size).toBe(1);
      }
    }
  });

  it('repeat the same number of times in an extended VOD', async () => {
    const tracks = await Promise.all([0, 1, 2].map(variant => streamer.makeVOD(MASTER, variant, 3000)));
    expect(tracks.map(manifest => uris(manifest).length)).toEqual([300, 300, 300]);
  });
});

describe('live window in seconds', () => {
  let streamer: Streamer;

  beforeEach(() => {
    mockOrigin({ [MASTER]: master, [VARIANT]: media(3) });
    streamer = new Streamer();
  });

  const live = (now: number, seconds: number) =>
    streamer.convertVODToLive(MASTER, 0, { start: 0, now, windowDuration: seconds });

  it('covers the time from now on with whole segments', async () => {
    expect(uris(await live(0, 20))).toEqual(['s0.ts', 's1.ts']);
    expect(uris(await live(5_000, 20))).toEqual(['s0.ts', 's1.ts', 's2.ts']);
  });

  it('goes back to the first segment at the end of the VOD', async () => {
    const result = await live(25_000, 20);

    expect(uris(result)).toEqual(['s2.ts', 's0.ts', 's1.ts']);
    expect(parseM3U8(result).segments!.map(segment => segment.discontinuity)).toEqual([undefined, true, undefined]);
  });

  it('is passed on by the master playlist', async () => {
    expect(await streamer.convertVODToLive(MASTER, undefined, { start: 0, now: 0, windowDuration: 30 })).toContain('windowDuration=30');
  });

  it('cannot be combined with a number of segments', async () => {
    await expect(streamer.convertVODToLive(MASTER, 0, { start: 0, now: 0, windowSize: 3, windowDuration: 30 })).rejects.toThrow(RangeError);
  });
});

describe('VOD playlist', () => {
  it('keeps the source as it is, with absolute URIs and the tags of a VOD', async () => {
    mockOrigin({ [MASTER]: master, [VARIANT]: lines('#EXT-X-VERSION:3', '#EXTINF:9.009,Title', 's0.ts') });

    expect(await new Streamer().makeVOD(MASTER, 0)).toBe(lines(
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:10',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXT-X-ENDLIST',
      '#EXTINF:9.009,Title', 'https://cdn.example.com/s0.ts',
    ));
  });

  it('marks every repetition with a discontinuity', async () => {
    mockOrigin({ [MASTER]: master, [VARIANT]: media(2) });
    const { segments } = parseM3U8(await new Streamer().makeVOD(MASTER, 0, 50));
    expect(segments!.map(segment => Boolean(segment.discontinuity))).toEqual([false, false, true, false, true]);
  });

  it.each([
    [undefined, 3],
    [1, 3],
    [29, 3],
    [30, 3],
    [31, 4],
    [60, 6],
    [95, 10],
  ])('%s seconds of a 30-second VOD gives %i segments', async (duration, count) => {
    mockOrigin({ [MASTER]: master, [VARIANT]: media(3) });
    expect(uris(await new Streamer().makeVOD(MASTER, 0, duration))).toHaveLength(count);
  });
});

it('reports a playlist without segments instead of serving an empty stream', async () => {
  mockOrigin({ [MASTER]: master, [VARIANT]: lines('#EXT-X-TARGETDURATION:10', '#EXT-X-ENDLIST') });
  await expect(new Streamer().convertVODToLive(MASTER, 0)).rejects.toThrow('VOD has no segments');
});

it('describes a live stream that a player can follow from the first loop into the second', async () => {
  mockOrigin({ [MASTER]: master, [VARIANT]: media(4) });
  const streamer = new Streamer();
  const seen = new Map<number, string>();

  // Poll like a player, every half segment for three loops
  for (let now = 0; now < 120_000; now += 5_000) {
    const manifest = await streamer.convertVODToLive(MASTER, 0, { start: 0, now });
    const first = Number(tagValue(manifest, 'EXT-X-MEDIA-SEQUENCE'));

    uris(manifest).forEach((uri, i) => {
      // A number, once given to a segment, always means that segment
      expect(seen.get(first + i) ?? uri).toBe(uri);
      seen.set(first + i, uri);
    });
  }

  expect([...seen.keys()]).toEqual(Array.from({ length: 14 }, (_, i) => i));
  expect([...seen.values()].slice(2, 7)).toEqual(['s2.ts', 's3.ts', 's0.ts', 's1.ts', 's2.ts']);
});

it('fetches the master playlist first when only a variant is requested', async () => {
  const get = mockOrigin({ [MASTER]: master, [VARIANT]: media(3) });
  await new Streamer().convertVODToLive(MASTER, 0, { start: 0, now: 0 });
  expect(get.mock.calls.map(([url]) => url)).toEqual([MASTER, VARIANT]);
});

it('does not let one request affect the cached playlist of the next', async () => {
  mockOrigin({ [MASTER]: master, [VARIANT]: media(3) });
  const streamer = new Streamer();
  const vod = await streamer.makeVOD(MASTER, 0);

  await streamer.convertVODToLive(MASTER, 0, { start: 0, now: 65_000 });
  await streamer.makeVOD(MASTER, 0, 95);
  await streamer.convertVODToLive(MASTER);

  expect(await streamer.makeVOD(MASTER, 0)).toBe(vod);
});
