#!/usr/bin/env node
/**
 * Proof before a release of a package ai-trust resolves by range: what an
 * ai-trust install gets once the tarball given here is on the registry.
 *
 *   npm run proof:shared-tarball -- <path-to-tarball>
 *
 * The tarball is one `npm pack` wrote, of `@opena2a/shared` or of any other
 * package. Nothing is published and no file of this checkout is changed: the
 * work happens in a scratch directory that is removed at the end.
 *
 * ## How the tarball takes the registry's place
 *
 * A stand-in registry listens on 127.0.0.1 for the length of the run. It
 * forwards every request to the registry npm is configured for, with one
 * change: the packument of the tarball's package also lists the tarball's
 * version, as `latest`, with the tarball as its file. Each npm command below
 * that resolves a tree runs with `npm_config_registry` set to the stand-in, so
 * a range that takes the tarball's version resolves it exactly as it will the
 * minute the version is published, and a range that does not take it resolves
 * what it resolves today. No `overrides` entry, lockfile or script of the
 * repository is edited to get there.
 *
 * ## What it runs
 *
 * 1. A clone of this checkout's HEAD, without its lockfile (a consumer has no
 *    lockfile of ours), installed through the stand-in. Then `npm run build`,
 *    `npm run lint` and the test suite as the repository's check runs it.
 * 2. `npm pack` of that clone, and `npm run audit:consumer -- --target` on the
 *    packed file through the stand-in: the CANDIDATE consumer tree.
 * 3. `npm run audit:consumer` through the stand-in: the PUBLISHED consumer
 *    tree, the `ai-trust@latest` of the registry. That tree is already
 *    shipped and may fail the gate before the tarball exists, so when it holds
 *    the tarball's package the gate is run once more on the registry as it is
 *    and the failure lines are compared: one the tarball adds counts against
 *    it, one that is there either way is listed and does not.
 * 4. For each of the two consumer trees, an install of its own that reads back
 *    which version of the tarball's package was resolved, from where, who asked
 *    for it, and whether `require()` of it loads.
 *
 * The build, the lint, the tests and the CANDIDATE audit must each pass
 * outright, whether or not the tree holds the tarball's package: a proof with a
 * red step is not a proof.
 *
 * The last line is the result: `RESULT: ai-trust is safe to resolve <name>
 * <version>`, or `RESULT: ai-trust is NOT safe to resolve <name> <version>:
 * <reason>`. Exit 0 for the first, 1 for the second, 2 when the arguments or
 * the tarball could not be read and nothing was run.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SELF), '..');
const SELF_NAME = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).name;

/** The test command of the repository's check. */
const TEST_COMMAND = ['npx', 'vitest', 'run', '--testTimeout=30000', '--exclude', 'src/telemetry-exit-cap.test.ts'];

const USAGE =
  'Usage:\n' +
  '  npm run proof:shared-tarball -- <path-to-tarball>   prove what ai-trust gets with the tarball ' +
  "in the registry's place\n" +
  '  npm run proof:shared-tarball -- --help (or -h)      print this text\n' +
  '\n' +
  'The tarball is a .tgz file as `npm pack` writes it. A path that begins with `-` is given as ' +
  '`./<name>`.\n';

/** Reads the arguments. Returns `{ help }`, `{ tarball }` or `{ error }`; runs nothing. */
export function parseArgs(argv) {
  const paths = [];
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg.startsWith('-')) {
      return { error: `${JSON.stringify(arg)} is not an option of this script.` };
    }
    paths.push(arg);
  }
  if (paths.length === 0) return { error: 'no tarball path was given.' };
  if (paths.length > 1) {
    return {
      error: `${paths.length} paths were given (${paths.map((p) => JSON.stringify(p)).join(', ')}); the proof is of one tarball.`,
    };
  }
  const given = paths[0];
  if (given.trim() === '') return { error: 'the tarball path is empty.' };
  if (!/\.(tgz|tar\.gz)$/.test(given)) {
    return { error: `${JSON.stringify(given)} does not end in .tgz or .tar.gz, so it is not a file \`npm pack\` wrote.` };
  }
  return { tarball: path.resolve(given) };
}

/** Reads name, version, hashes and file list of a tarball. Returns `{ error }` when it is not one. */
export function inspectTarball(file) {
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return { error: `the tarball ${file} does not exist.` };
  }
  if (!stat.isFile()) return { error: `${file} is not a file.` };
  const listed = spawnSync('tar', ['-tzf', file], { encoding: 'utf8' });
  if (listed.error || listed.status !== 0) return { error: `${file} is not a gzipped tar archive.` };
  const files = listed.stdout.split('\n').filter(Boolean).sort();
  const manifestRaw = spawnSync('tar', ['-xzOf', file, 'package/package.json'], { encoding: 'utf8' });
  let manifest;
  try {
    manifest = JSON.parse(manifestRaw.stdout);
  } catch {
    manifest = null;
  }
  if (
    manifestRaw.status !== 0 ||
    manifest === null ||
    typeof manifest !== 'object' ||
    typeof manifest.name !== 'string' ||
    typeof manifest.version !== 'string' ||
    !/^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/.test(manifest.name) ||
    !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(manifest.version)
  ) {
    return {
      error: `${file} holds no package/package.json with a package name and a version, so it is not a tarball \`npm pack\` wrote.`,
    };
  }
  const bytes = readFileSync(file);
  return {
    file,
    name: manifest.name,
    version: manifest.version,
    manifest,
    size: stat.size,
    files,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    shasum: createHash('sha1').update(bytes).digest('hex'),
    integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
  };
}

/** The packument npm is answered with: the registry's, plus the tarball's version as `latest`. */
export function withTarballVersion(upstream, tarball, tarballUrl) {
  const doc = upstream && typeof upstream === 'object' ? { ...upstream } : { name: tarball.name };
  const { scripts: _scripts, devDependencies: _dev, files: _files, ...manifest } = tarball.manifest;
  doc.name = tarball.name;
  doc.versions = {
    ...(doc.versions ?? {}),
    [tarball.version]: {
      ...manifest,
      dist: { tarball: tarballUrl, integrity: tarball.integrity, shasum: tarball.shasum },
    },
  };
  // A release moves `latest`; a prerelease does not.
  const tags = { ...(doc['dist-tags'] ?? {}) };
  if (!tarball.version.includes('-') || !tags.latest) tags.latest = tarball.version;
  doc['dist-tags'] = tags;
  if (doc.time) doc.time = { ...doc.time, [tarball.version]: new Date().toISOString() };
  return doc;
}

function upstreamRegistry() {
  const out = spawnSync('npm', ['config', 'get', 'registry'], { encoding: 'utf8', cwd: tmpdir() });
  const url = (out.stdout ?? '').trim();
  return (url || 'https://registry.npmjs.org/').replace(/\/+$/, '');
}

/** Starts the stand-in registry. `counts` holds how often the packument and the tarball were asked for. */
async function startStandIn(tarball, upstream) {
  const counts = { packument: 0, tarball: 0 };
  const tarballPath = `/-/proof-tarball/${path.basename(tarball.file)}`;
  const packumentPath = '/' + tarball.name;
  let base = '';
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://stand-in').pathname);
      if (req.method === 'GET' && pathname === tarballPath) {
        counts.tarball++;
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end(readFileSync(tarball.file));
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const headers = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (['host', 'connection', 'content-length', 'accept-encoding', 'if-none-match', 'if-modified-since'].includes(key)) continue;
        headers[key] = value;
      }
      const answer = await fetch(upstream + req.url, {
        method: req.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      let body = Buffer.from(await answer.arrayBuffer());
      let status = answer.status;
      if (req.method === 'GET' && pathname === packumentPath) {
        counts.packument++;
        let doc = null;
        if (answer.ok) doc = JSON.parse(body.toString('utf8'));
        else if (status !== 404) throw new Error(`the registry answered ${status} for ${tarball.name}`);
        body = Buffer.from(JSON.stringify(withTarballVersion(doc, tarball, base + tarballPath)));
        status = 200;
      }
      res.writeHead(status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' });
      res.end(body);
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `stand-in registry: ${e?.message ?? e}` }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  return { base, counts, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Runs a command without blocking the stand-in. Resolves to its exit code and its output. */
function run(cmd, args, { cwd, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('error', (e) => resolve({ code: 127, output: output + String(e) }));
    child.on('close', (code, signal) => resolve({ code: code ?? 1, output: signal ? `${output}\n(ended by ${signal})` : output }));
  });
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

function tail(text, lines) {
  return text.replace(ANSI, '').trimEnd().split('\n').slice(-lines).map((l) => '      ' + l).join('\n');
}

/** The count line and the failure lines (`  - ...`) of an `audit:consumer` run. */
export function gateFindings(output) {
  const lines = output.replace(ANSI, '').split('\n');
  const summary = lines.find((l) => l.startsWith('Consumer resolution:')) ?? '(the gate printed no count of advisories)';
  return { summary, lines: lines.filter((l) => l.startsWith('  - ')).map((l) => l.slice(4).trim()) };
}

/** Every copy of `name` in a lockfile, and the packages that ask for it. */
function copiesIn(lock, name) {
  const copies = [];
  const askedBy = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`)) {
      copies.push({ at: key, version: entry.version, resolved: entry.resolved ?? '(no resolved field)' });
    }
    for (const list of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      const range = entry[list]?.[name];
      if (range) {
        const who = key === '' ? '(the install root)' : `${key.split('node_modules/').pop()}@${entry.version}`;
        askedBy.push(`${who} asks for ${name}@${range}`);
      }
    }
  }
  return { copies, askedBy };
}

/** Says what a resolved tree holds of the tarball's package. Returns whether every copy is the tarball. */
function reportCopies(label, lock, tarball, standIn) {
  const { copies, askedBy } = copiesIn(lock, tarball.name);
  if (copies.length === 0) {
    console.log(`  ${label}: holds no ${tarball.name}. Nothing in it asks for the package, so the tarball is not installed.`);
    return { held: false, allTarball: false };
  }
  let allTarball = true;
  for (const copy of copies) {
    const isTarball = copy.version === tarball.version && copy.resolved.startsWith(standIn.base);
    if (!isTarball) allTarball = false;
    console.log(
      `  ${label}: ${copy.at} is ${tarball.name}@${copy.version}, ` +
        (isTarball ? 'the tarball' : `not the tarball (from ${copy.resolved})`)
    );
  }
  for (const line of askedBy) console.log(`  ${label}: ${line}`);
  return { held: true, allTarball };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (args.error) {
    process.stderr.write(`proof:shared-tarball: ${args.error} Nothing was run.\n\n${USAGE}`);
    return 2;
  }
  const tarball = inspectTarball(args.tarball);
  if (tarball.error) {
    process.stderr.write(`proof:shared-tarball: ${tarball.error} Nothing was run.\n\n${USAGE}`);
    return 2;
  }

  const failures = [];
  const scratch = mkdtempSync(path.join(tmpdir(), 'ai-trust-tarball-proof-'));
  const upstream = upstreamRegistry();
  const standIn = await startStandIn(tarball, upstream);
  const viaStandIn = {
    ...process.env,
    npm_config_registry: standIn.base + '/',
    npm_config_replace_registry_host: 'never',
  };
  try {
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
    const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
    console.log(`Tarball:   ${path.basename(tarball.file)} (${tarball.name}@${tarball.version})`);
    console.log(`  size:    ${tarball.size} bytes, ${tarball.files.length} files`);
    console.log(`  sha256:  ${tarball.sha256}`);
    const lifecycle = ['preinstall', 'install', 'postinstall'].filter((s) => tarball.manifest.scripts?.[s]);
    if (lifecycle.length) {
      console.log(`  scripts: declares ${lifecycle.join(', ')}; every install below runs with --ignore-scripts, so none of them ran`);
    }
    console.log(`  depends: ${JSON.stringify(tarball.manifest.dependencies ?? {})}`);
    console.log(`${SELF_NAME}:  ${head || '(no commit read)'}${dirty ? ' (uncommitted changes are not part of the proof)' : ''}`);
    console.log(`Registry:  ${upstream}, with ${tarball.name}@${tarball.version} added as latest by the stand-in\n`);

    // 1. A clean copy of HEAD, resolved the way a consumer resolves: by range.
    const copy = path.join(scratch, 'repo');
    const clone = await run('git', ['clone', '--quiet', REPO_ROOT, copy]);
    const detach = clone.code === 0 ? await run('git', ['checkout', '--quiet', '--detach', head], { cwd: copy }) : clone;
    if (detach.code !== 0) {
      console.log(tail(detach.output, 10));
      throw new Error(`could not make a clean copy of ${head || 'this checkout'} with git clone`);
    }
    rmSync(path.join(copy, 'package-lock.json'), { force: true });

    const steps = [];
    const step = async (name, cmd, cmdArgs, opts) => {
      const before = { ...standIn.counts };
      const started = Date.now();
      const result = await run(cmd, cmdArgs, opts);
      const seconds = Math.round((Date.now() - started) / 1000);
      const asked = standIn.counts.packument - before.packument;
      const fetched = standIn.counts.tarball - before.tarball;
      console.log(`[${result.code === 0 ? 'pass' : 'FAIL'}] ${name}: \`${[cmd, ...cmdArgs].join(' ')}\` exited ${result.code} in ${seconds}s`);
      if (opts?.env === viaStandIn) {
        // npm keeps a file it has fetched, so a later step can resolve the tarball without asking for it again.
        console.log(`  the stand-in was asked for ${tarball.name} ${asked} time(s) and served the tarball ${fetched} time(s)`);
      }
      steps.push({ name, code: result.code });
      return result;
    };

    const install = await step('install', 'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: copy, env: viaStandIn });
    if (install.code !== 0) {
      console.log(tail(install.output, 20));
      throw new Error('the clean copy did not install');
    }
    const devLock = JSON.parse(readFileSync(path.join(copy, 'package-lock.json'), 'utf8'));
    const dev = reportCopies('build tree', devLock, tarball, standIn);

    const build = await step('build', 'npm', ['run', 'build'], { cwd: copy });
    if (build.code !== 0) console.log(tail(build.output, 20));
    const lint = await step('lint', 'npm', ['run', 'lint'], { cwd: copy });
    if (lint.code !== 0) console.log(tail(lint.output, 20));
    const tests = await step('tests', TEST_COMMAND[0], TEST_COMMAND.slice(1), { cwd: copy });
    console.log(tail(tests.output, tests.code === 0 ? 6 : 40));
    for (const s of steps) {
      if (s.code !== 0) {
        failures.push(
          `${s.name} failed in a clean copy of ${head.slice(0, 7)}` +
            (dev.held ? ` that holds ${tarball.name}@${tarball.version}` : `, a tree that holds no ${tarball.name}`)
        );
      }
    }

    // 2 and 3. The two consumer trees, each audited by the repository's own gate.
    const trees = [];
    if (build.code === 0) {
      const packed = await run('npm', ['pack', '--ignore-scripts', '--pack-destination', scratch], { cwd: copy });
      const packedFile = path.join(scratch, packed.output.trim().split('\n').pop().trim());
      if (packed.code !== 0 || !existsSync(packedFile)) {
        console.log(tail(packed.output, 10));
        throw new Error('npm pack of the clean copy failed');
      }
      trees.push({ label: 'CANDIDATE consumer tree', what: `this commit, packed (${path.basename(packedFile)})`, spec: packedFile, auditArgs: ['--', '--target', packedFile], baseline: false });
    } else {
      console.log('\nThe CANDIDATE consumer tree was not measured: there is no build to pack.');
    }
    const published = (await run('npm', ['view', SELF_NAME, 'dist-tags.latest'], { cwd: scratch })).output.trim();
    if (/^\d+\.\d+\.\d+/.test(published)) {
      trees.push({ label: 'PUBLISHED consumer tree', what: `${SELF_NAME}@${published} of the registry`, spec: `${SELF_NAME}@${published}`, auditArgs: [], baseline: true });
    } else {
      failures.push(`the published version of ${SELF_NAME} could not be read from the registry, so its consumer tree was not measured`);
    }

    for (const tree of trees) {
      const mode = tree.label.split(' ')[0];
      console.log(`\n${tree.label}: ${tree.what}`);
      const probe = path.join(scratch, mode.toLowerCase());
      mkdirSync(probe);
      writeFileSync(path.join(probe, 'package.json'), JSON.stringify({ name: 'tarball-proof-probe', version: '1.0.0', private: true }) + '\n');
      const probeInstall = await run('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', tree.spec], { cwd: probe, env: viaStandIn });
      if (probeInstall.code !== 0) {
        console.log(tail(probeInstall.output, 20));
        failures.push(`a consumer install of ${tree.what} failed with the tarball in the registry's place`);
        continue;
      }
      const probeLock = JSON.parse(readFileSync(path.join(probe, 'package-lock.json'), 'utf8'));
      const held = reportCopies('consumer install', probeLock, tarball, standIn);
      if (held.held) {
        const from = path.join(probe, 'node_modules', SELF_NAME);
        const load = await run(process.execPath, ['-e', `const m = require(${JSON.stringify(tarball.name)}); console.log(Object.keys(m).length + ' exports, version ' + require(${JSON.stringify(tarball.name + '/package.json')}).version)`], { cwd: from });
        console.log(`  consumer install: require("${tarball.name}") from ${SELF_NAME} ${load.code === 0 ? 'loads: ' + load.output.trim() : 'FAILS:\n' + tail(load.output, 8)}`);
        if (load.code !== 0) failures.push(`require("${tarball.name}") fails in a consumer install of ${tree.what}`);
      }
      const audit = await step(`audit:consumer (${mode})`, 'npm', ['run', 'audit:consumer', ...tree.auditArgs], { cwd: copy, env: viaStandIn });
      const found = gateFindings(audit.output);
      console.log(`      ${found.summary}`);
      if (audit.code !== 0 && found.lines.length === 0) console.log(tail(audit.output, 20));

      // The published tree is already shipped, and a tarball cannot be held to
      // what it failed before the tarball existed. It is held to what it adds:
      // the same gate is run on the registry as it is, and the two are compared.
      let before = null;
      if (tree.baseline && held.held) {
        const baseline = await step(`audit:consumer (${mode}, the registry as it is)`, 'npm', ['run', 'audit:consumer', ...tree.auditArgs], { cwd: copy });
        before = gateFindings(baseline.output);
        console.log(`      ${before.summary}`);
        for (const line of before.lines.filter((l) => !found.lines.includes(l))) console.log(`  cleared by the tarball: ${line}`);
      }
      const added = before ? found.lines.filter((l) => !before.lines.includes(l)) : [];
      for (const line of found.lines) {
        const kind = !before ? 'fails' : added.includes(line) ? 'ADDED by the tarball' : 'remains, with or without the tarball';
        console.log(`  ${kind}: ${line}`);
        const via = /GHSA-[0-9a-z-]+ \(via ([^)]+)\)/.exec(line)?.[1];
        if (via) {
          const through = copiesIn(probeLock, via);
          for (const c of through.copies) console.log(`      ${c.at} is ${via}@${c.version}`);
          for (const a of through.askedBy) console.log(`      ${a}`);
        }
      }
      if (tree.baseline) {
        if (!held.held && audit.code !== 0) {
          console.log(`  The ${tree.label} holds no ${tarball.name}, so the tarball changes nothing in it and none of this counts against it.`);
        }
        if (added.length) {
          failures.push(`with the tarball, audit:consumer on the ${tree.label} (${tree.what}) reports ${added.length} failure(s) it does not report on the registry as it is: ${added.join(' | ')}`);
        }
      } else if (audit.code !== 0) {
        failures.push(
          `audit:consumer fails on the ${tree.label} (${tree.what})` +
            (held.held ? `, which holds ${tarball.name}${held.allTarball ? '@' + tarball.version : ' in a version other than the tarball'}` : `, which holds no ${tarball.name}`)
        );
      }
    }
  } catch (e) {
    // The result is one line, whatever the error holds.
    failures.push(`the proof did not run to its end: ${String(e?.message ?? e).replace(/\s+/g, ' ').trim()}`);
  } finally {
    await standIn.close();
    rmSync(scratch, { recursive: true, force: true });
  }

  console.log('');
  if (failures.length === 0) {
    console.log(`RESULT: ${SELF_NAME} is safe to resolve ${tarball.name} ${tarball.version}`);
    return 0;
  }
  console.log(`RESULT: ${SELF_NAME} is NOT safe to resolve ${tarball.name} ${tarball.version}: ${failures.join('; ')}`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  main().then((code) => process.exit(code));
}
