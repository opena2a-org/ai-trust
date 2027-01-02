/**
 * Which version a committed recording or capture may name.
 *
 * It may name the version in package.json, or the release before it: the
 * version of the CHANGELOG.md heading directly after the heading of
 * package.json's version. A release render needs a published package, and the
 * release change comes before the publish, so at the release change no true
 * record of the new version can exist yet.
 */
export const WHY_ONE_BEHIND =
  "a release render needs a published package, and the release change comes before the publish, so a record may name the version in package.json or the release before it in CHANGELOG.md, and no other";

/** The version each `## ` heading of the changelog names, in order; null for a heading that names none (Unreleased). */
export function headingVersions(changelog) {
  return [...changelog.matchAll(/^## (.*)$/gm)].map(([, title]) => /^\d+\.\d+\.\d+\S*/.exec(title)?.[0] ?? null);
}

/** The versions a record may name: `version`, and the release directly after its heading in the changelog when there is one. */
export function recordableVersions(changelog, version) {
  const headings = headingVersions(changelog);
  const at = headings.indexOf(version);
  const before = at === -1 ? null : headings[at + 1];
  return before ? [version, before] : [version];
}

/**
 * What is wrong with the versions a record's places name, as { place: version };
 * empty when every place names the same version and it is one a record may name.
 */
export function recordedVersionProblems(places, changelog, version) {
  const problems = [];
  const named = Object.entries(places);
  if (new Set(named.map(([, v]) => v)).size !== 1) {
    problems.push(`the places name different versions: ${named.map(([place, v]) => `${place} ${v}`).join(", ")}`);
  }
  const allowed = recordableVersions(changelog, version);
  for (const [place, v] of named) {
    if (!allowed.includes(v)) problems.push(`${place} names ${v}, not ${allowed.join(" or ")}: ${WHY_ONE_BEHIND}`);
  }
  return problems;
}
