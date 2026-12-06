// Docs versions. Every release tag gets a snapshot of content/docs in content/versions/<version> (made by
// scripts/version.mjs in the release workflow), listed in versions.json.
//
// DOCS_CHANNEL=release (docs.warrendns.net) builds only the released versions, the newest one that isn't a
// pre-release at /docs/, the others at /docs/<version>/. Any other build (previews of main and pull requests) has the
// docs of the branch at /docs/ and every release at /docs/<version>/.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const file = path.join(process.cwd(), 'versions.json');
/** @type {string[]} */
const released = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];

const semver = (/** @type {string} */ v) => v.split(/[.-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
/** newest first, 1.0.0 before 1.0.0-rc.1 */
export function newestFirst(/** @type {string} */ a, /** @type {string} */ b) {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    if (x[i] !== y[i]) return x[i] < y[i] ? 1 : -1;
  }
  return 0;
}

export const prerelease = (/** @type {string} */ v) => v.includes('-');

/** released versions, newest first */
export const versions = [...released].sort(newestFirst);
export const releaseChannel = process.env.DOCS_CHANNEL === 'release' && versions.length > 0;

/** the docs of the branch, content/docs */
export const CURRENT = 'current';

/** the version at /docs/ */
export const latest = releaseChannel ? (versions.find((v) => !prerelease(v)) ?? versions[0]) : CURRENT;

/** the versions this build has, in the order of the version menu */
export const built = releaseChannel ? versions : [CURRENT, ...versions];

/** URL segment of a version: none for the one at /docs/ */
export const versionPrefix = (/** @type {string} */ v) => (v === latest ? [] : [v]);

const git = (/** @type {string[]} */ args) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

function currentBuild() {
  const env = process.env;
  const pr = env.DOCS_PR || /\bpreview-(\d+)\./.exec(`${env.COOLIFY_FQDN ?? ''} ${env.COOLIFY_URL ?? ''}`)?.[1];
  if (pr) return { label: `PR #${pr}`, description: `Docs of pull request #${pr}` };
  const branch = env.COOLIFY_BRANCH || git(['rev-parse', '--abbrev-ref', 'HEAD']).replace(/^HEAD$/, '') || 'main';
  const commit = (env.SOURCE_COMMIT || git(['rev-parse', 'HEAD'])).slice(0, 7);
  return { label: commit ? `${branch} (${commit})` : branch, description: `Docs of the ${branch} branch` };
}
const current = currentBuild();

export function versionLabel(/** @type {string} */ v) {
  if (v === CURRENT) return current.label;
  return prerelease(v) ? `${v} (pre-release)` : v;
}

/**
 * What the version menu says under the version, and the notice on every page of it. Only the release channel tells
 * readers they are on an old or an unreleased version, like Docusaurus did.
 * @returns {{ description: string, notice?: 'old' | 'unreleased' }}
 */
export function versionStatus(/** @type {string} */ v) {
  if (v === CURRENT) return { description: current.description };
  if (v === latest) return { description: 'Latest release' };
  if (!releaseChannel) return { description: prerelease(v) ? 'Pre-release' : 'Release' };
  return newestFirst(v, latest) < 0 ? { description: 'Pre-release', notice: 'unreleased' } : { description: 'Older release', notice: 'old' };
}

/** directory of a version under content/ */
export const versionDir = (/** @type {string} */ v) => (v === CURRENT ? 'docs' : `versions/${v}`);
