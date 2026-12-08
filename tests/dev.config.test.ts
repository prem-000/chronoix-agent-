import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_API_PORT, DEFAULT_WEB_PORT, loadConfig } from '../src/config.js';
import { validateEnvConfig } from '../src/infrastructure/config/envConfig.js';
import {
  formatPortConflictError,
  isPortOccupied,
  loadDotEnv,
  parsePort,
} from '../scripts/dev.js';

describe('Local Development Server & Port Configuration', () => {
  it('uses 3000 for web default and 3001 for API default (never 8787)', () => {
    expect(DEFAULT_WEB_PORT).toBe(3000);
    expect(DEFAULT_API_PORT).toBe(3001);

    const prev = process.env.CHRONIX_PORT_API;
    delete process.env.CHRONIX_PORT_API;
    try {
      const runtimeCfg = loadConfig();
      expect(runtimeCfg.host).toBe('127.0.0.1');
      expect(runtimeCfg.port).toBe(3001);
      expect(runtimeCfg.port).not.toBe(8787);

      const envCfg = validateEnvConfig({});
      expect(envCfg.host).toBe('127.0.0.1');
      expect(envCfg.port).toBe(3001);
      expect(envCfg.port).not.toBe(8787);
    } finally {
      if (prev !== undefined) {
        process.env.CHRONIX_PORT_API = prev;
      }
    }
  });

  it('respects explicit CHRONIX_PORT_API configuration', () => {
    const envCfg = validateEnvConfig({ CHRONIX_PORT_API: '4123' });
    expect(envCfg.port).toBe(4123);

    expect(parsePort('4123', DEFAULT_API_PORT, 'CHRONIX_PORT_API')).toBe(4123);
    expect(() => parsePort('not-a-port', DEFAULT_API_PORT, 'CHRONIX_PORT_API')).toThrow();
    expect(() => parsePort('70000', DEFAULT_API_PORT, 'CHRONIX_PORT_API')).toThrow();
  });

  it('detects occupied ports without modifying or killing listeners', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      server.close();
      throw new Error('Expected TCP address');
    }

    try {
      expect(await isPortOccupied(addr.port)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    expect(await isPortOccupied(addr.port)).toBe(false);
  });

  it('formats actionable port conflict errors', () => {
    const msg = formatPortConflictError(3000, 'Chronoix dashboard', [
      { pid: 4321, name: 'node.exe' },
    ]);
    expect(msg).toContain('Port 3000 is already in use');
    expect(msg).toContain('node.exe (PID 4321)');
    expect(msg).toContain('did not terminate this process automatically');
  });

  it('loads .env values without overriding existing environment variables', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-env-'));
    const envPath = path.join(tmpDir, '.env');
    fs.writeFileSync(
      envPath,
      'CHRONIX_PORT_API=3005\nCHRONIX_PORT_WEB="3000"\n',
      'utf8',
    );
    try {
      const merged = loadDotEnv(envPath, { CHRONIX_PORT_API: '3009' });
      expect(merged.CHRONIX_PORT_API).toBe('3009');
      expect(merged.CHRONIX_PORT_WEB).toBe('3000');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
