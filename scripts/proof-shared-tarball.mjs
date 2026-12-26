#!/usr/bin/env node
/**
 * Prove what a user of `ai-trust` gets when a dependency it resolves BY RANGE
 * publishes a new version — before that version is published.
 *
 *   npm run proof:shared-tarball -- <path-to-tarball>
 *
 * ## Why
 *
 * `package.json` asks for `@opena2a/shared` as `^0.1.0`. A fresh install of
 * `ai-trust` therefore takes a new 0.1.x the minute it reaches the registry,
 * with no change, review or test run in this repository. This script takes the
 * tarball that would be published (`npm pack` of the package's source) and
 * measures this checkout against it first. It releases nothing, changes no
 * file of the checkout and accepts no advisory.
 *
 * ## What it measures
 *
 * Two trees, because there are two:
 *
 *   BUILD TREE  A clean copy of HEAD (`git archive`, so uncommitted changes are
 *     left out and said so), `npm ci`, then the tarball installed over the
 *     registry's copy with `npm install --no-save`: the lockfile decides every
 *     other version and is not rewritten. In that copy it runs the build, the
 *     lint and the test suite as the repository's check runs it.
 *
 *   CONSUMER TREE  What `npm install ai-trust` resolves once the version is
 *     out. A consumer has no lockfile of ours, so the range is resolved against
 *     the registry's version list. To get that answer before the release, an
 *     overlay registry runs on 127.0.0.1 for the length of the run: it serves
 *     the registry's own version list for the one package, with the tarball's
 *     version added and tagged `latest`, serves the tarball, and passes every
 *     other request on to the registry. The copy of HEAD is packed, installed
 *     into an empty project through that overlay, and audited; then
 *     `npm run audit:consumer` is run through the same overlay, for the packed
 *     copy of HEAD (its CANDIDATE run) and for the published `ai-trust`
 *     (its PUBLISHED run). The PUBLISHED run is printed and does not decide
 *     the result: it fails on what the last release pinned, whatever the
 *     tarball holds.
 *
 *     The overlay is used instead of an `overrides` entry or a `file:`
 *     dependency because both of those force the version: they would hide the
 *     case this script exists to find, a package elsewhere in the tree that
 *     pins another version and so keeps its own copy.
 *
 * The run ends in one line, `RESULT: ai-trust is safe to resolve <name>
 * <version>` or `RESULT: ai-trust is NOT safe to resolve <name> <version>:
 * <reasons>`, and exits 0 or 1 to match. A step that could not be run is a
 * reason, not a pass.
 *
 * Nothing from the tarball is executed by this script itself. The build, lint
 * and test steps do load it, as `ai-trust` does.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { USAGE, parseProofArgs } from './lib/proof-tarball-args.mjs';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SELF), '..');
const UPSTREAM = 'https://registry.npmjs.org';

/**
 * The test suite as the repository's check runs it. `npm test` in CI runs the
 * same suite with `src/telemetry-exit-cap.test.ts` included.
 */
const TEST_COMMAND = [
  'npx',
  ['vitest', 'run', '--testTimeout=30000', '--exclude', 'src/telemetry-exit-cap.test.ts'],
];

/** Run a command to its end. `capture` returns its output; otherwise it prints as it runs. */
function exec(cmd, args, { cwd, env, capture = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
    });
    let stdout = '';
    let stderr = '';
    if (capture) {
      child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
      child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    }
    child.on('error', (e) => resolve({ status: null, stdout, stderr: `${stderr}${e.message}` }));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

async function capture(cmd, args, opts = {}) {
  const res = await exec(cmd, args, { ...opts, capture: true });
  if (res.status !== 0) {
    throw new Error(
      `\`${cmd} ${args.join(' ')}\` exited ${res.status}: ${res.stderr.trim().slice(0, 600)}`
    );
  }
  return res.stdout;
}

/** Name, digests and file list of the tarball, read without running anything in it. */
async function describeTarball(tarball) {
  const bytes = readFileSync(tarball);
  const listing = (await capture('tar', ['-tzf', tarball])).split('\n').filter(Boolean);
  const manifestEntry = listing.find((f) => /^[^/]+\/package\.json$/.test(f));
  if (!manifestEntry) {
    throw new Error(
      `${tarball} holds no <folder>/package.json, so it is not a package tarball as \`npm pack\` ` +
        'writes one.'
    );
  }
  const manifest = JSON.parse(await capture('tar', ['-xzOf', tarball, manifestEntry]));
  if (typeof manifest.name !== 'string' || typeof manifest.version !== 'string') {
    throw new Error(`the package.json in ${tarball} has no name and version.`);
  }
  return {
    path: tarball,
    file: path.basename(tarball),
    bytes,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sha1: createHash('sha1').update(bytes).digest('hex'),
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    files: listing.filter((f) => !f.endsWith('/')).sort(),
    manifest,
  };
}

/** Every installed copy of `name` under `root/node_modules`, at any depth. */
function installedCopies(root, name) {
  const found = [];
  const walk = (dir) => {
    const modules = path.join(dir, 'node_modules');
    if (!existsSync(modules)) return;
    const manifest = path.join(modules, name, 'package.json');
    if (existsSync(manifest)) {
      found.push({
        path: path.relative(root, path.dirname(manifest)),
        version: JSON.parse(readFileSync(manifest, 'utf8')).version,
      });
    }
    for (const entry of readdirSync(modules, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (entry.name.startsWith('@')) {
        for (const scoped of readdirSync(path.join(modules, entry.name), { withFileTypes: true })) {
          if (scoped.isDirectory()) walk(path.join(modules, entry.name, scoped.name));
        }
      } else {
        walk(path.join(modules, entry.name));
      }
    }
  };
  walk(root);
  return found;
}

/** The lockfile path that `dep` resolves to when required from the package at `from`. */
function resolveDep(lock, from, dep) {
  let base = from;
  for (;;) {
    const candidate = `${base ? `${base}/` : ''}node_modules/${dep}`;
    if (lock.packages[candidate]) return candidate;
    if (!base) return null;
    const at = base.lastIndexOf('node_modules/');
    base = at <= 0 ? '' : base.slice(0, at - 1);
  }
}

/** Shortest chain of dependencies from the probe's root to the package at `target`. */
function chainTo(lock, target) {
  const seen = new Map([['', null]]);
  const queue = [''];
  while (queue.length > 0) {
    const from = queue.shift();
    if (from === target) break;
    const entry = lock.packages[from] ?? {};
    const deps = { ...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies };
    for (const dep of Object.keys(deps)) {
      const to = resolveDep(lock, from, dep);
      if (to && !seen.has(to)) {
        seen.set(to, from);
        queue.push(to);
      }
    }
  }
  if (!seen.has(target)) return null;
  const chain = [];
  for (let at = target; at; at = seen.get(at)) {
    const name = at.slice(at.lastIndexOf('node_modules/') + 'node_modules/'.length);
    chain.unshift(`${name}@${lock.packages[at]?.version ?? '?'}`);
  }
  return chain;
}

/** Every advisory of an `npm audit --json` report, with the packages each one arrives through. */
function advisoriesOf(report, lock) {
  const out = [];
  for (const entry of Object.values(report.vulnerabilities ?? {})) {
    for (const via of entry.via ?? []) {
      if (typeof via !== 'object' || !via.url) continue;
      out.push({
        id: via.url.split('/').pop(),
        severity: via.severity ?? entry.severity,
        package: via.name ?? entry.name,
        range: via.range ?? '?',
        chains: (entry.nodes ?? []).map((node) => chainTo(lock, node)?.join(' > ') ?? node),
      });
    }
  }
  return out;
}

/**
 * A registry on 127.0.0.1 that answers for one package as the real one will
 * after the release, and passes everything else on.
 */
async function startOverlay(tarball) {
  const { name, version } = tarball.manifest;
  const upstreamUrl = `${UPSTREAM}/${name.replace('/', '%2f')}`;
  const upstream = await fetch(upstreamUrl, { headers: { accept: 'application/json' } });
  let packument;
  if (upstream.status === 404) {
    packument = { name, 'dist-tags': {}, versions: {}, time: {} };
  } else if (upstream.ok) {
    packument = await upstream.json();
  } else {
    throw new Error(
      `the registry answered ${upstream.status} for ${upstreamUrl}, so the version list the ` +
        'overlay adds to is unknown.'
    );
  }
  const published = Object.keys(packument.versions ?? {});
  const alreadyPublished = published.includes(version);
  const tarballRoute = `/-/overlay/${encodeURIComponent(tarball.file)}`;
  const served = { packument: 0, tarball: 0, passedOn: 0 };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://overlay.invalid');
      if (req.method === 'GET' && decodeURIComponent(url.pathname) === `/${name}`) {
        served.packument++;
        const origin = `http://${req.headers.host}`;
        const body = JSON.stringify({
          ...packument,
          'dist-tags': { ...packument['dist-tags'], latest: version },
          versions: {
            ...packument.versions,
            [version]: {
              ...tarball.manifest,
              _id: `${name}@${version}`,
              dist: {
                tarball: `${origin}${tarballRoute}`,
                integrity: tarball.integrity,
                shasum: tarball.sha1,
              },
            },
          },
          time: { ...packument.time, [version]: new Date().toISOString() },
        });
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(body);
        return;
      }
      if (req.method === 'GET' && url.pathname === tarballRoute) {
        served.tarball++;
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': tarball.size,
          'cache-control': 'no-store',
        });
        res.end(tarball.bytes);
        return;
      }
      served.passedOn++;
      if (req.method === 'GET' || req.method === 'HEAD') {
        res.writeHead(307, { location: `${UPSTREAM}${req.url}` });
        res.end();
        return;
      }
      // A request with a body (the audit's advisory query) is sent on as it
      // came, bytes and encoding untouched, and its answer handed back.
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const headers = {};
      for (const key of ['content-type', 'content-encoding', 'accept', 'user-agent']) {
        if (req.headers[key]) headers[key] = req.headers[key];
      }
      const answer = await fetch(`${UPSTREAM}${req.url}`, {
        method: req.method,
        headers,
        body: Buffer.concat(chunks),
      });
      const answerBody = Buffer.from(await answer.arrayBuffer());
      res.writeHead(answer.status, {
        'content-type': answer.headers.get('content-type') ?? 'application/json',
      });
      res.end(answerBody);
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `overlay registry: ${e?.message ?? e}` }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}/`;

  // npm children reach the overlay directly, whatever proxy the environment
  // names for other hosts. A scoped package moves only its scope's registry.
  const noProxy = [process.env.NO_PROXY ?? process.env.no_proxy, '127.0.0.1', 'localhost']
    .filter(Boolean)
    .join(',');
  const env = { ...process.env, NO_PROXY: noProxy, no_proxy: noProxy, npm_config_noproxy: noProxy };
  if (name.startsWith('@')) env[`npm_config_${name.split('/')[0]}:registry`] = origin;
  else env.npm_config_registry = origin;

  return {
    env,
    origin,
    published,
    alreadyPublished,
    served,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function usageError(lines) {
  console.error(
    '\nProof FAILED — the command line was not understood:\n\n' +
      lines.map((l) => `  - ${l}\n`).join('') +
      '  - Nothing was copied, installed or run. Not a pass.\n\n' +
      USAGE
  );
  process.exit(2);
}

async function main() {
  const parsed = parseProofArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (parsed.problems) usageError(parsed.problems);

  const tarballPath = path.resolve(parsed.tarball);
  if (!existsSync(tarballPath) || !statSync(tarballPath).isFile()) {
    usageError([`the tarball ${tarballPath} is not a file on disk, so there is nothing to prove`]);
  }

  const self = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const tarball = await describeTarball(tarballPath);
  const { name, version } = tarball.manifest;
  const range = self.dependencies?.[name];
  if (range === undefined) {
    usageError([
      `${tarball.file} is ${name}@${version}, and ${self.name} does not list ${name} under ` +
        '`dependencies`, so no install of it resolves this package by our range',
    ]);
  }

  const reasons = [];
  const steps = [];
  const scratch = mkdtempSync(path.join(tmpdir(), 'ai-trust-tarball-proof-'));
  let overlay;

  // `decides: false` is for a step whose failure can come from something no
  // tarball changes. It is run, printed and listed, and the result line does
  // not rest on it.
  const step = async (label, cmd, args, { decides = true, ...opts } = {}) => {
    console.log(`\n## ${label}\n$ ${cmd} ${args.join(' ')}`);
    const started = Date.now();
    const { status } = await exec(cmd, args, opts);
    const seconds = Math.round((Date.now() - started) / 1000);
    steps.push({ label, status, seconds, decides });
    console.log(`-> exit ${status} (${seconds}s)${decides ? '' : ' (reported; does not decide the result)'}`);
    if (status !== 0 && decides) reasons.push(`${label} exited ${status}`);
    return status === 0;
  };

  try {
    const head = (await capture('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT })).trim();
    const dirty = (await capture('git', ['status', '--porcelain'], { cwd: REPO_ROOT })).trim();

    console.log(`# Proof: ${self.name} against ${name}@${version} from a tarball\n`);
    console.log(`${self.name}: ${self.version} at commit ${head}`);
    if (dirty) {
      console.log(
        `  (${dirty.split('\n').length} uncommitted change(s) in this checkout are NOT part of ` +
          'the proof: the copy is of the commit)'
      );
    }
    console.log(`depends on ${name} as: ${range}`);
    console.log(`node ${process.version}, npm ${(await capture('npm', ['--version'])).trim()}`);
    console.log(`\ntarball: ${tarball.file}`);
    console.log(`  package: ${name}@${version}`);
    console.log(`  size:    ${tarball.size} bytes`);
    console.log(`  sha256:  ${tarball.sha256}`);
    console.log(`  integrity: ${tarball.integrity}`);
    console.log(`  dependencies: ${JSON.stringify(tarball.manifest.dependencies ?? {})}`);
    console.log(`  files (${tarball.files.length}):`);
    for (const f of tarball.files) console.log(`    ${f}`);

    // ---- BUILD TREE -------------------------------------------------------
    const clean = path.join(scratch, 'clean');
    mkdirSync(clean);
    const archive = path.join(scratch, 'head.tar');
    await capture('git', ['archive', '--format=tar', '-o', archive, head], { cwd: REPO_ROOT });
    await capture('tar', ['-xf', archive, '-C', clean]);

    console.log('\n# Build tree: a clean copy of the commit, the lockfile, and the tarball');
    const installed =
      (await step('install the lockfile', 'npm', ['ci', '--no-audit', '--no-fund'], { cwd: clean })) &&
      (await step(
        'install the tarball over the registry copy',
        'npm',
        ['install', '--no-save', '--no-audit', '--no-fund', tarballPath],
        { cwd: clean }
      ));

    if (installed) {
      const copies = installedCopies(clean, name);
      console.log(`\ncopies of ${name} in the build tree:`);
      for (const c of copies) console.log(`  ${c.version}  ${c.path}`);
      const top = copies.find((c) => c.path === path.join('node_modules', name));
      if (top?.version !== version) {
        reasons.push(
          `the build tree's node_modules/${name} is ${top?.version ?? 'absent'}, not the ` +
            `tarball's ${version}, so the build and tests did not measure the tarball`
        );
      }
      await step('build', 'npm', ['run', 'build'], { cwd: clean });
      await step('lint', 'npm', ['run', 'lint'], { cwd: clean });
      await step('test', TEST_COMMAND[0], TEST_COMMAND[1], { cwd: clean });
    } else {
      reasons.push('the build tree could not be installed, so build, lint and tests were not run');
    }

    // ---- CONSUMER TREE ----------------------------------------------------
    console.log('\n# Consumer tree: what `npm install` resolves once the version is published');
    overlay = await startOverlay(tarball);
    console.log(`registry holds ${name}: ${overlay.published.join(', ') || '(no version)'}`);
    if (overlay.alreadyPublished) {
      console.log(
        `  ${version} is already published; the overlay serves the tarball in its place, so ` +
          'this measures the tarball and not the published copy'
      );
    }
    console.log(`overlay registry at ${overlay.origin} adds ${version} and tags it latest`);

    const packDir = path.join(scratch, 'candidate');
    mkdirSync(packDir);
    const packed = JSON.parse(
      await capture('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', packDir], {
        cwd: clean,
      })
    );
    const candidate = path.join(packDir, packed[0].filename);
    console.log(`packed the commit as ${packed[0].filename}`);

    const probe = path.join(scratch, 'probe');
    mkdirSync(probe);
    writeFileSync(
      path.join(probe, 'package.json'),
      JSON.stringify({ name: 'tarball-proof-probe', version: '1.0.0', private: true }) + '\n'
    );
    const probed = await step(
      'consumer install of the packed commit',
      'npm',
      ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', candidate],
      { cwd: probe, env: overlay.env }
    );
    if (probed) {
      const lock = JSON.parse(readFileSync(path.join(probe, 'package-lock.json'), 'utf8'));
      const copies = Object.entries(lock.packages)
        .filter(([p]) => p.endsWith(`node_modules/${name}`))
        .map(([p, e]) => ({ path: p, version: e.version, integrity: e.integrity }));
      console.log(`\ncopies of ${name} a consumer resolves:`);
      for (const c of copies) {
        const isTarball = c.integrity === tarball.integrity;
        const chain = chainTo(lock, c.path)?.join(' > ') ?? '?';
        console.log(`  ${c.version}  ${c.path}  ${isTarball ? '(the tarball)' : '(from the registry)'}`);
        console.log(`      through: ${chain}`);
      }
      if (!copies.some((c) => c.integrity === tarball.integrity)) {
        reasons.push(
          `no copy of ${name} in the consumer tree is the tarball, so the range ${range} does ` +
            `not resolve ${version} and the consumer tree did not measure it`
        );
      }
      if (copies.length > 1) {
        console.log(
          `  ${copies.length} copies: a package in the tree asks for a version the tarball ` +
            'does not satisfy and keeps its own'
        );
      }

      const audit = await exec('npm', ['audit', '--omit=dev', '--json'], {
        cwd: probe,
        env: overlay.env,
        capture: true,
      });
      let report;
      try {
        report = JSON.parse(audit.stdout);
      } catch {
        report = null;
      }
      const counts = report?.metadata?.vulnerabilities;
      if (!report?.vulnerabilities || typeof counts?.total !== 'number') {
        reasons.push('npm audit returned no usable report for the consumer tree, so it was not measured');
        console.log('\nadvisories in the consumer tree: NOT MEASURED (no usable audit report)');
      } else {
        const advisories = advisoriesOf(report, lock);
        console.log(
          `\nadvisories in the consumer tree: ${counts.critical} critical, ${counts.high} high, ` +
            `${counts.moderate} moderate, ${counts.low} low`
        );
        if (advisories.length === 0) console.log('  none remain');
        for (const a of advisories) {
          console.log(`  ${a.id}  ${a.severity}  ${a.package} ${a.range}`);
          for (const chain of a.chains) {
            console.log(`      through: ${chain}`);
            // An advisory that still arrives through a copy of the package
            // under proof is named in the result, whatever its severity: the
            // new version was expected to end it.
            if (chain.split(' > ').some((link) => link.startsWith(`${name}@`))) {
              reasons.push(`${a.id} (${a.severity}) remains in the consumer tree through ${chain}`);
            }
          }
        }
      }
    } else {
      reasons.push('the consumer tree could not be installed, so it was not measured');
    }

    await step(
      'audit:consumer, candidate (the packed commit)',
      'npm',
      ['run', 'audit:consumer', '--', '--target', candidate],
      { cwd: clean, env: overlay.env }
    );
    // The published run measures the last release's tree. It does resolve the
    // tarball where that release asks for the package by range, so it is run
    // and printed; but it also fails on what that release pinned, which no
    // tarball changes and only a release of ai-trust clears.
    await step('audit:consumer, published (ai-trust@latest)', 'npm', ['run', 'audit:consumer'], {
      cwd: clean,
      env: overlay.env,
      decides: false,
    });
    console.log(
      `\noverlay registry served the version list ${overlay.served.packument} time(s) and the ` +
        `tarball ${overlay.served.tarball} time(s), and passed on ${overlay.served.passedOn} request(s)`
    );
    if (overlay.served.packument === 0) {
      reasons.push('no install asked the overlay registry for the package, so the consumer tree did not measure the tarball');
    }
  } catch (e) {
    reasons.push(`the proof stopped before it was complete: ${e?.message ?? e}`);
  } finally {
    if (overlay) await overlay.close();
    rmSync(scratch, { recursive: true, force: true });
  }

  console.log('\n# Summary');
  for (const s of steps) {
    const note = s.decides ? '' : '  [reported; does not decide the result]';
    console.log(`  ${s.status === 0 ? 'pass' : 'FAIL'}  ${s.label}  (exit ${s.status}, ${s.seconds}s)${note}`);
  }
  if (reasons.length > 0) {
    console.log(`\nRESULT: ${self.name} is NOT safe to resolve ${name} ${version}: ${reasons.join('; ')}`);
    process.exit(1);
  }
  console.log(`\nRESULT: ${self.name} is safe to resolve ${name} ${version}`);
}

main();
