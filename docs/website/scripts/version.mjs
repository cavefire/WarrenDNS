// Snapshot the docs for a release: content/docs -> content/versions/<version>, and add it to versions.json.
// The release workflow runs it, like `docusaurus docs:version` before.
//   node scripts/version.mjs 1.2.0
import fs from 'node:fs';
import path from 'node:path';
import { newestFirst } from '../lib/versions.mjs';

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error('usage: node scripts/version.mjs <version>, e.g. 1.2.0 or 1.2.0-rc.1');
  process.exit(1);
}

const file = 'versions.json';
const versions = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
const dest = path.join('content/versions', version);
if (versions.includes(version) || fs.existsSync(dest)) {
  console.error(`version ${version} is already in the docs`);
  process.exit(1);
}

fs.cpSync('content/docs', dest, { recursive: true });
fs.writeFileSync(file, JSON.stringify([...versions, version].sort(newestFirst), null, 2) + '\n');
console.log(`content/docs -> ${dest}`);
