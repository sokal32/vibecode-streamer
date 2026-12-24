import axios from 'axios';

/** Serves playlists by URL in place of the network. Requires jest.mock('axios') in the test file. */
export function mockOrigin(playlists: Record<string, string>) {
  const get = jest.mocked(axios.get);

  get.mockReset();
  get.mockImplementation(async (url: string) => {
    if (!(url in playlists)) throw new Error(`Unexpected request: ${url}`);
    return { status: 200, data: playlists[url] };
  });

  return get;
}

export const lines = (...content: string[]) => ['#EXTM3U', ...content].join('\n');

/** A media playlist of `count` segments named s0.ts, s1.ts… */
export const media = (count: number, duration = 10) =>
  lines(...Array.from({ length: count }, (_, i) => `#EXTINF:${duration},\ns${i}.ts`));
