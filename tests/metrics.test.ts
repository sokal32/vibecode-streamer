import axios from 'axios';
import { ManifestLoader } from '../src/manifest-loader';
import {
  cacheEntries, cacheEvictionsTotal, cacheMaxEntries, cacheRequestsTotal, register, upstreamFetchDuration, upstreamFetchesTotal,
} from '../src/metrics';
import { lines, media, mockOrigin } from './helpers';

jest.mock('axios');

const MASTER = 'https://example.com/master.m3u8';
const playlists = {
  [MASTER]: lines('#EXT-X-STREAM-INF:BANDWIDTH=1', 'v0.m3u8'),
  'https://example.com/v0.m3u8': media(2),
};

type Metric = { get(): Promise<{ values: { value: number; labels: object; metricName?: string }[] }> };

/** Non-zero values of a metric, as [labels, value] pairs. */
async function read(metric: Metric, name?: string) {
  const { values } = await metric.get();
  return values
    .filter(entry => entry.value !== 0 && (!name || entry.metricName === name))
    .map(({ labels, value }) => [labels, value]);
}

describe('origin metrics', () => {
  let loader: ManifestLoader;
  let get: ReturnType<typeof mockOrigin>;

  beforeEach(() => {
    register.resetMetrics();
    get = mockOrigin(playlists);
    jest.mocked(axios.isAxiosError).mockReturnValue(false);
    loader = new ManifestLoader();
  });

  it('count master and variant downloads separately', async () => {
    await loader.load(MASTER, 0);

    expect(await read(upstreamFetchesTotal)).toEqual([
      [{ stream: 'custom', type: 'master', status: '200' }, 1],
      [{ stream: 'custom', type: 'variant', status: '200' }, 1],
    ]);
    expect(await read(cacheEntries)).toEqual([[{}, 2]]);
  });

  it('use the names of presets', async () => {
    get.mockResolvedValue({ status: 200, data: playlists[MASTER] });
    await loader.load('ARTEChina');
    expect(await read(upstreamFetchesTotal)).toEqual([[{ stream: 'ARTEChina', type: 'master', status: '200' }, 1]]);
  });

  it('count every cache lookup as a hit or a miss', async () => {
    await loader.load(MASTER, 0);
    await loader.load(MASTER, 0);
    await loader.load(MASTER);

    expect(await read(cacheRequestsTotal)).toEqual(expect.arrayContaining([
      [{ stream: 'custom', type: 'variant', result: 'miss' }, 1],
      [{ stream: 'custom', type: 'master', result: 'miss' }, 1],
      [{ stream: 'custom', type: 'variant', result: 'hit' }, 1],
      [{ stream: 'custom', type: 'master', result: 'hit' }, 1],
    ]));
  });

  it('show how full the cache is and what it drops', async () => {
    loader = new ManifestLoader({ maxEntries: 1 });
    await loader.load(MASTER, 0);

    expect(await read(cacheMaxEntries)).toEqual([[{}, 1]]);
    expect(await read(cacheEntries)).toEqual([[{}, 1]]);
    expect(await read(cacheEvictionsTotal)).toEqual([[{}, 1]]);
  });

  it('tell unusable answers and blocked addresses from failures of the origin', async () => {
    get.mockResolvedValueOnce({ status: 200, data: '<html>' });
    await expect(loader.load(MASTER)).rejects.toThrow('Invalid manifest content');
    await expect(loader.load('http://127.0.0.1/a.m3u8')).rejects.toThrow('not allowed');

    expect(await read(upstreamFetchesTotal)).toEqual([
      [{ stream: 'custom', type: 'master', status: 'invalid' }, 1],
      [{ stream: 'custom', type: 'master', status: 'blocked' }, 1],
    ]);
  });

  it('record the HTTP status of a failure, or "error" without one', async () => {
    get.mockRejectedValueOnce(new Error('Network error'));
    await expect(loader.load(MASTER)).rejects.toThrow('Network error');

    jest.mocked(axios.isAxiosError).mockReturnValue(true);
    get.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { response: { status: 404 } }));
    await expect(loader.load(MASTER)).rejects.toThrow('Not Found');

    expect(await read(upstreamFetchesTotal)).toEqual([
      [{ stream: 'custom', type: 'master', status: 'error' }, 1],
      [{ stream: 'custom', type: 'master', status: '404' }, 1],
    ]);
    expect(await read(cacheEntries)).toEqual([]);
  });

  it('time every download, failed ones included', async () => {
    get.mockRejectedValueOnce(new Error('Network error'));
    await expect(loader.load(MASTER)).rejects.toThrow();
    await loader.load(MASTER);

    expect(await read(upstreamFetchDuration, 'streamer_upstream_fetch_duration_seconds_count'))
      .toEqual([[{ stream: 'custom', type: 'master' }, 2]]);
  });
});
