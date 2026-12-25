/**
 * What the tests of a shared scan have in common: one local server that plays
 * the npm registry `npm pack` downloads a package from and the trust registry
 * ai-trust sends to, the package it serves, the environment a run of the
 * built `dist/index.js` gets, and the run itself. Kept here and not under
 * src, whose files other than tests are built into the published dist.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

/** One request, as the server received it. */
export interface RecordedRequest {
  /** The cell whose registry URL the request was sent to, `c<n>`; undefined for any other address. */
  cell: string | undefined;
  /** True for a download of the served package from the npm registry. */
  download: boolean;
  method: string;
  /** The address as received: path, cell prefix and query. */
  url: string;
  /** The path without the cell prefix. */
  path: string;
  query: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface ServedPackage {
  name: string;
  version: string;
  tarballName: string;
  tarball: Buffer;
}

export interface LocalRegistry {
  baseUrl: string;
  /** Every request received so far, in order. */
  requests: RecordedRequest[];
  /** The package the npm registry has. Nothing is served until it is set. */
  serve(pkg: ServedPackage): void;
  close(): Promise<void>;
}

/** The path a cell's usage events are sent to, after its prefix. */
export const USAGE_EVENT_PATH = '/usage-event';

/**
 * Start the server on 127.0.0.1. The trust registry has no data for the
 * package, so `check` and `audit --scan-missing` scan it, and it accepts what
 * a shared scan sends. Each cell has a path prefix: /<cell>/api/v1/...
 */
export async function startLocalRegistry(): Promise<LocalRegistry> {
  const requests: RecordedRequest[] = [];
  let pkg: ServedPackage | undefined;
  let baseUrl = '';

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const method = req.method ?? '';
      const raw = req.url ?? '/';
      const url = new URL(raw, 'http://127.0.0.1');
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const packument = pkg && method === 'GET' && url.pathname === `/${pkg.name}`;
      const tarball =
        pkg && method === 'GET' && url.pathname === `/${pkg.name}/-/${pkg.tarballName}`;
      const match = /^\/(c\d+)(\/.*)$/.exec(url.pathname);
      const path = match ? match[2] : url.pathname;
      requests.push({
        cell: match?.[1],
        download: Boolean(packument || tarball),
        method,
        url: raw,
        path,
        query: url.search,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });

      // npm registry: packument and tarball.
      if (pkg && packument) {
        const { name, version } = pkg;
        const integrity = `sha512-${createHash('sha512').update(pkg.tarball).digest('base64')}`;
        const dist = { tarball: `${baseUrl}/${name}/-/${pkg.tarballName}`, integrity };
        return send(200, {
          name,
          'dist-tags': { latest: version },
          versions: { [version]: { name, version, dist } },
        });
      }
      if (pkg && tarball) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        return res.end(pkg.tarball);
      }
      // Trust registry.
      if (method === 'GET' && path === '/api/v1/trust/query') {
        return send(404, { error: 'package not found' });
      }
      if (method === 'POST' && path === '/api/v1/trust/batch') {
        return send(200, { results: [{ name: pkg?.name, packageId: null }], total: 1 });
      }
      if (method === 'POST' && path === '/api/v1/contribute') return send(200, {});
      if (method === 'POST' && path === '/api/v1/trust/publish') return send(200, { accepted: true });
      if (method === 'POST' && path === USAGE_EVENT_PATH) return send(200, {});
      return send(404, { error: 'not found' });
    });
  });

  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    baseUrl,
    requests,
    serve: (served) => {
      pkg = served;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

/**
 * The environment of a run, an allow-list: no host config, no consent file,
 * no usage telemetry; npm reads the local registry and keeps its cache in the
 * run's home.
 */
export function runEnv(home: string, npmRegistry: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    NO_COLOR: '1',
    OPENA2A_TELEMETRY: 'off',
    npm_config_registry: npmRegistry,
    npm_config_cache: join(home, '.npm'),
    npm_config_update_notifier: 'false',
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  return env;
}

/** Pack the package in `source` with `npm pack`, into the new directory `destination`. */
export function packPackage(
  source: string,
  destination: string,
  env: NodeJS.ProcessEnv,
): ServedPackage {
  const manifest = readFileSync(join(source, 'package.json'), 'utf8');
  const { name, version } = JSON.parse(manifest) as { name: string; version: string };
  mkdirSync(destination);
  execFileSync('npm', ['pack', '--pack-destination', destination], {
    cwd: source,
    env,
    stdio: 'pipe',
  });
  const tarballName = readdirSync(destination).find((f) => f.endsWith('.tgz')) ?? '';
  return { name, version, tarballName, tarball: readFileSync(join(destination, tarballName)) };
}

/**
 * Run Node.js with `args` in `cwd` and return what it printed. stdin is a
 * pipe that holds `y`, the answer to a prompt, read only when one asks.
 */
export function runNode(
  args: string[],
  { cwd, env }: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', () => done({ stdout, stderr }));
    child.stdin.end('y\n');
  });
}
