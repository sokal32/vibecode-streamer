import axios from 'axios';
import { ManifestLoader } from '../src/manifest-loader';
import { streams } from '../streams';
import { lines, media, mockOrigin } from './helpers';

jest.mock('axios');

const URL = 'https://cdn.example.com/show/master.m3u8';
const master = lines(
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",URI="audio/en.m3u8"',
  '#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="cc",INSTREAM-ID="CC1"',
  '#EXT-X-STREAM-INF:BANDWIDTH=2', 'high/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1', '/low.m3u8',
);
const origin = {
  [URL]: master,
  'https://cdn.example.com/show/high/index.m3u8': media(1),
  'https://cdn.example.com/low.m3u8': media(2),
  'https://cdn.example.com/show/audio/en.m3u8': media(3),
};

describe('finding playlists', () => {
  it('numbers variants first, then renditions that have a playlist', async () => {
    mockOrigin(origin);
    const loader = new ManifestLoader();
    const counts = [];
    for (const variant of [0, 1, 2]) {
      counts.push((await loader.load(URL, variant)).segments!.length);
    }
    expect(counts).toEqual([1, 2, 3]);
  });

  it('rejects an index that does not exist', async () => {
    mockOrigin(origin);
    const loader = new ManifestLoader();
    await expect(loader.load(URL, 3)).rejects.toThrow('out of range (max: 2)');
    await expect(loader.load(URL, 0.5)).rejects.toThrow(RangeError);
  });

  it('explains that a stream without a master playlist has no variants', async () => {
    mockOrigin({ [URL]: media(3) });
    await expect(new ManifestLoader().load(URL, 0)).rejects.toThrow('has no variants');
  });

  it('knows the presets and defaults to Big Buck Bunny', async () => {
    const get = mockOrigin({ [streams.BigBuckBunny]: master, [streams.ARTEChina]: master });
    const loader = new ManifestLoader();
    await loader.load();
    await loader.load('ARTEChina');
    expect(get.mock.calls.map(([url]) => url)).toEqual([streams.BigBuckBunny, streams.ARTEChina]);
  });

  it.each(['NoSuchPreset', 'constructor', 'file:///etc/passwd', 'https://'])('rejects %s without a request', async stream => {
    const get = mockOrigin({});
    await expect(new ManifestLoader().load(stream)).rejects.toThrow(/Unknown stream/);
    expect(get).not.toHaveBeenCalled();
  });

  it('rejects a response that is not a playlist', async () => {
    mockOrigin({ [URL]: '<html>Not found</html>' });
    await expect(new ManifestLoader().load(URL)).rejects.toThrow('Invalid manifest content');
  });
});

describe('absolute URIs', () => {
  it('resolves segments, keys and init sections against the playlist address', async () => {
    mockOrigin({
      [URL]: lines(
        '#EXT-X-KEY:METHOD=AES-128,URI="k.key",IV=0x1',
        '#EXT-X-MAP:URI="../init.mp4",BYTERANGE="718@0"',
        '#EXTINF:10,', 's0.m4s',
        '#EXTINF:10,', 'https://other.example.com/s1.m4s',
      ),
    });
    const [first, second] = (await new ManifestLoader().load(URL)).segments!;

    expect(first.uri).toBe('https://cdn.example.com/show/s0.m4s');
    expect(second.uri).toBe('https://other.example.com/s1.m4s');
    expect(second.key!.uri).toBe('https://cdn.example.com/show/k.key');
    expect(second.map!.uri).toBe('https://cdn.example.com/init.mp4');
    expect(first.tags.map(tag => tag.rawLine)).toEqual([
      '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/show/k.key",IV=0x1',
      '#EXT-X-MAP:URI="https://cdn.example.com/init.mp4",BYTERANGE="718@0"',
      '#EXTINF:10,',
    ]);
  });

  it('uses the final address after a redirect', async () => {
    jest.mocked(axios.get).mockReset().mockResolvedValue({
      status: 200,
      data: media(1),
      request: { res: { responseUrl: 'https://edge.example.net/x/index.m3u8' } },
    });
    const { segments } = await new ManifestLoader().load(URL);
    expect(segments![0].uri).toBe('https://edge.example.net/x/s0.ts');
  });
});

describe('caching', () => {
  it('downloads each playlist once', async () => {
    const get = mockOrigin(origin);
    const loader = new ManifestLoader();
    await loader.load(URL, 0);
    await loader.load(URL, 0);
    await loader.load(URL, 1);
    await loader.load(URL);
    expect(get).toHaveBeenCalledTimes(3); // master and two variants
  });

  it('shares one download between simultaneous requests', async () => {
    const get = mockOrigin(origin);
    const loader = new ManifestLoader();
    await Promise.all([loader.load(URL, 0), loader.load(URL, 0), loader.load(URL, 1), loader.load(URL)]);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('tries again after a failure', async () => {
    const get = mockOrigin(origin);
    get.mockRejectedValueOnce(new Error('Network error'));
    const loader = new ManifestLoader();

    await expect(loader.load(URL, 0)).rejects.toThrow('Network error');
    await expect(loader.load(URL, 0)).resolves.toMatchObject({ type: 'media' });
  });

  it('evicts the least recently used entry when full', async () => {
    const [a, b, c] = ['a', 'b', 'c'].map(name => `https://example.com/${name}.m3u8`);
    const get = mockOrigin({ [a]: master, [b]: master, [c]: master });
    const loader = new ManifestLoader({ maxEntries: 2 });

    for (const url of [a, b, a, c]) await loader.load(url); // b is the oldest when c arrives
    expect(get).toHaveBeenCalledTimes(3);
    await loader.load(a);
    expect(get).toHaveBeenCalledTimes(3);
    await loader.load(b);
    expect(get).toHaveBeenCalledTimes(4);
  });
});
