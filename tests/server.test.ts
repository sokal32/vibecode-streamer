import { spawn } from 'child_process';
import { once } from 'events';
import { createServer, type AddressInfo } from 'net';

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

describe('the server process', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('answers on PORT and stops cleanly on %s', async signal => {
    const port = await freePort();
    const server = spawn(process.execPath, ['--import', 'tsx', 'main.ts'], {
      env: { ...process.env, PORT: String(port), SSL: '' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });

    try {
      const [output] = await once(server.stdout, 'data') as [Buffer];
      expect(output.toString()).toContain(`running on port ${port}`);
      expect((await fetch(`http://localhost:${port}/health`)).status).toBe(200);

      server.kill(signal);
      expect(await once(server, 'exit')).toEqual([0, null]);
    } finally {
      server.kill('SIGKILL');
    }
  }, 20_000);
});
