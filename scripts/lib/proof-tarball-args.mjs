/**
 * The command line of `scripts/proof-shared-tarball.mjs`, read apart from the
 * script so a test can call it without starting a proof.
 *
 * The script takes one thing: the path of a tarball, as `npm pack` writes it,
 * of a package this repository depends on. Everything else is refused, and
 * refused before anything is copied, installed or run, because each wrong
 * reading here ends in a proof of the wrong artifact:
 *
 *   - no path proves nothing, and must not fall back to the registry's copy:
 *     that is the tree `npm run audit:consumer` already measures;
 *   - two paths leave open which one was proved;
 *   - a flag this script does not know may be a mistyped one;
 *   - a value that begins with `-` would reach `npm install` as a flag of
 *     npm's own. A tarball whose name begins with `-` is named as `./<name>`;
 *   - a value with whitespace around it can name a different file once
 *     trimmed, so it is refused and not trimmed;
 *   - a URL or a registry spec is fetched by npm, so what was proved would be
 *     whatever that name resolves to on the day and not a file with a digest.
 *
 * No imports, no I/O and no top-level statement but the exports: whether the
 * file exists is the script's question, asked after this returns.
 */

export const USAGE =
  'Usage:\n' +
  '  npm run proof:shared-tarball -- <path-to-tarball>   ' +
  'prove this checkout against a packed dependency (.tgz or .tar.gz)\n' +
  '  npm run proof:shared-tarball -- --help (or -h)       print this text\n' +
  '\n' +
  'Exit status: 0 the tarball is safe to resolve, 1 it is not or it could not be\n' +
  'measured, 2 the command line was not understood and nothing was run.\n';

/**
 * @param {string[]} argv the arguments after the script's name
 * @returns {{ help: true } | { problems: string[] } | { tarball: string }}
 */
export function parseProofArgs(argv) {
  const problems = [];
  const paths = [];
  let help = false;

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg.trim() === '') {
      problems.push(`the argument ${JSON.stringify(arg)} is empty, so it names no tarball`);
    } else if (arg.trimStart().startsWith('-')) {
      problems.push(
        `unrecognised option ${JSON.stringify(arg)}; a tarball whose name begins with \`-\` is ` +
          'named as `./<name>`'
      );
    } else if (arg.trim() !== arg) {
      const begins = arg.trimStart() !== arg;
      const ends = arg.trimEnd() !== arg;
      problems.push(
        `the path ${JSON.stringify(arg)} ` +
          `${begins && ends ? 'begins and ends' : begins ? 'begins' : 'ends'} with whitespace; ` +
          'name the tarball without it'
      );
    } else if (/^[a-z][a-z\d+.-]*:\/\//i.test(arg)) {
      problems.push(
        `${JSON.stringify(arg)} is a URL; the proof is of a file on disk, so download it and ` +
          'name the file'
      );
    } else if (!/\.(tgz|tar\.gz)$/i.test(arg)) {
      problems.push(
        `${JSON.stringify(arg)} does not end in .tgz or .tar.gz, so it is not a tarball as ` +
          '`npm pack` writes one'
      );
    } else {
      paths.push(arg);
    }
  }

  if (help) return { help: true };
  if (paths.length > 1) {
    problems.push(
      `${paths.length} tarballs were named (${paths.map((p) => JSON.stringify(p)).join(', ')}); ` +
        'one proof covers one tarball'
    );
  }
  if (paths.length === 0 && problems.length === 0) {
    problems.push('no tarball was named');
  }
  if (problems.length > 0) return { problems };
  return { tarball: paths[0] };
}
