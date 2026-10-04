// puts the old PNG back if nothing visible changed, otherwise every run commits all images
// 48 per channel: anti-aliasing and font smoothing stay below that
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(process.argv[2] ?? path.join(here, '../../docs/images'));
const THRESHOLD = Number(process.env.SCREENSHOT_THRESHOLD ?? 0.001);
const git = (...a) => execFileSync('git', a, { cwd: dir, maxBuffer: 64 << 20 });

async function raw(input) {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

async function difference(oldPng, newPng) {
  const [a, b] = await Promise.all([raw(oldPng), raw(newPng)]);
  if (a.width !== b.width || a.height !== b.height) return 1;
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (
      Math.abs(a.data[i] - b.data[i]) > 48 ||
      Math.abs(a.data[i + 1] - b.data[i + 1]) > 48 ||
      Math.abs(a.data[i + 2] - b.data[i + 2]) > 48 ||
      Math.abs(a.data[i + 3] - b.data[i + 3]) > 48
    ) {
      changed++;
    }
  }
  return changed / (a.width * a.height);
}

// byte-wise diff vs last commit
const modified = git('diff', '--name-only', '--', '.')
  .toString()
  .split('\n')
  .filter((f) => f.endsWith('.png'));

const top = git('rev-parse', '--show-toplevel').toString().trim();
const rows = [];
for (const file of modified) {
  const abs = path.join(top, file);
  const old = git('show', `HEAD:${file}`);
  const ratio = await difference(old, fs.readFileSync(abs));
  const keep = ratio <= THRESHOLD;
  if (keep) git('checkout', '--', abs);
  rows.push({ file: path.basename(file), ratio, result: keep ? 'unchanged, kept the old one' : 'changed' });
}

for (const r of rows) console.log(`${r.file.padEnd(16)} ${(r.ratio * 100).toFixed(3).padStart(8)} %  ${r.result}`);
if (!rows.length) console.log('no screenshot differs from the last commit');

if (process.env.GITHUB_STEP_SUMMARY) {
  const table = [
    `### Screenshots (threshold ${(THRESHOLD * 100).toFixed(2)} % of the pixels)`,
    '',
    '| Image | Pixels changed | Result |',
    '| --- | ---: | --- |',
    ...rows.map((r) => `| ${r.file} | ${(r.ratio * 100).toFixed(3)} % | ${r.result} |`),
    '',
  ].join('\n');
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, table + '\n');
}
