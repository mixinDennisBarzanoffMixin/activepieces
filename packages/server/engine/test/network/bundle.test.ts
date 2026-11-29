import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import path from 'node:path';
import { Server } from 'socket.io';
import { expect, it } from 'vitest';

it('starts the built sandbox and connects without unresolved bundled imports', async () => {
  const server = createServer();
  const io = new Server(server, { path: '/worker/ws' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing test listener');
  const child = spawn(
    process.execPath,
    ['--no-node-snapshot', path.resolve('dist/packages/engine/main.js')],
    {
      env: {
        ...process.env,
        SANDBOX_ID: 'bundle-test',
        AP_SANDBOX_WS_PORT: String(address.port),
        AP_SANDBOX_WS_TOKEN: 'test',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    }
  );
  const errors: string[] = [];
  child.stderr.on('data', (data: Buffer) => errors.push(data.toString()));
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Sandbox did not connect: ${errors.join('')}`)),
        4000
      );
      io.once('connection', () => {
        clearTimeout(timer);
        resolve();
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Sandbox exited (${code}): ${errors.join('')}`));
      });
    });
    expect(errors.join('')).not.toContain('Cannot find module');
  } finally {
    child.kill('SIGKILL');
    await new Promise<void>((resolve) => io.close(() => resolve()));
  }
}, 5000);
