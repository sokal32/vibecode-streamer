import dns from 'dns';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { ManifestLoader } from '../src/manifest-loader';
import { assertPublicHost, lookupPublic, PrivateOriginError, publicOnly } from '../src/origin-guard';
import { media } from './helpers';

describe('assertPublicHost', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '255.255.255.255', '[::1]', '[::]', '[fd00::1]', '[fe80::1]',
    '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[64:ff9b::a00:1]',
  ])('rejects %s', host => {
    expect(() => assertPublicHost(host)).toThrow(PrivateOriginError);
  });

  it.each(['1.1.1.1', '172.32.0.1', '192.169.0.1', '[2606:4700::1111]', 'example.com'])('accepts %s', host => {
    expect(() => assertPublicHost(host)).not.toThrow();
  });

  it('recognizes addresses written in unusual ways', () => {
    for (const url of ['http://2130706433/', 'http://0x7f.1/', 'http://127.1/', 'http://017700000001/']) {
      expect(() => assertPublicHost(new URL(url).hostname)).toThrow(PrivateOriginError);
    }
  });
});

describe('lookupPublic', () => {
  const PUBLIC = { address: '93.184.215.14', family: 4 };
  const PRIVATE = { address: '10.0.0.5', family: 4 };

  /** Looks a name up with a stubbed DNS answer. */
  const lookup = (...answer: dns.LookupAddress[]) => {
    const stub = (_host: string, _options: object, callback: (error: null, found: dns.LookupAddress[]) => void) =>
      callback(null, answer);
    jest.spyOn(dns, 'lookup').mockImplementation(stub as never);

    return new Promise((resolve, reject) => {
      lookupPublic('cdn.example.com', { all: true }, (error, found) => (error ? reject(error) : resolve(found)));
    });
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('passes public addresses on', async () => {
    await expect(lookup(PUBLIC)).resolves.toEqual([PUBLIC]);
  });

  it('refuses a name if any of its addresses is private', async () => {
    await expect(lookup(PUBLIC, PRIVATE)).rejects.toThrow(PrivateOriginError);
  });
});

describe('downloading from a real server on this machine', () => {
  let server: http.Server;
  let port: number;
  let requests: number;

  beforeAll(done => {
    server = http.createServer((_req, res) => {
      requests++;
      res.end(media(2));
    }).listen(0, () => {
      port = (server.address() as AddressInfo).port;
      done();
    });
  });

  beforeEach(() => {
    requests = 0;
  });

  afterAll(done => {
    server.close(done);
    server.closeAllConnections();
  });

  it.each(['127.0.0.1', 'localhost'])('is refused for %s before anything is sent', async host => {
    await expect(new ManifestLoader().load(`http://${host}:${port}/v.m3u8`)).rejects.toThrow(PrivateOriginError);
    expect(requests).toBe(0);
  });

  it('is refused when a public address redirects there', () => {
    expect(() => publicOnly.beforeRedirect({ hostname: '127.0.0.1' })).toThrow(PrivateOriginError);
  });

  it.each(['127.0.0.1', 'localhost'])('works for %s when allowed', async host => {
    const loader = new ManifestLoader({ allowPrivateOrigins: true });
    const { segments } = await loader.load(`http://${host}:${port}/dir/v.m3u8`);
    expect(segments![0].uri).toBe(`http://${host}:${port}/dir/s0.ts`);
  });
});
