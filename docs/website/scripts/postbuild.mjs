// After `next build`: out/ -> build/, every page as <path>/index.html (so /docs/intro works on any static host, as
// with Docusaurus), and redirect pages for old and versioned URLs.
import fs from 'node:fs';
import path from 'node:path';
import { built, latest, releaseChannel } from '../lib/versions.mjs';

const out = path.resolve('out');
const dest = path.resolve('build');
fs.rmSync(dest, { recursive: true, force: true });
fs.renameSync(out, dest);

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

// docs/intro.html -> docs/intro/index.html
const pages = [];
for (const file of walk(dest)) {
  const rel = path.relative(dest, file);
  if (!rel.endsWith('.html') || rel === '404.html' || path.basename(rel) === 'index.html') {
    if (path.basename(rel) === 'index.html') pages.push('/' + path.dirname(rel).replace(/^\.$/, ''));
    continue;
  }
  const target = path.join(dest, rel.slice(0, -'.html'.length), 'index.html');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(file, target);
  pages.push('/' + rel.slice(0, -'.html'.length));
}
const exists = new Set(pages.map((p) => p.replace(/\/$/, '') || '/'));

// the docs start at the introduction. app/page.tsx redirects there too, for `next dev`; its exported page only does
// it with JavaScript, so it is replaced
const replace = new Set(['/']);
const redirects = new Map([
  ['/', '/docs/intro'],
  ['/docs', '/docs/intro'],
  ['/docs/dns-over-tls', '/docs/guides/dns-over-tls'],
  ['/docs/override-zones', '/docs/guides/override-zones'],
  ['/docs/importing-zones', '/docs/guides/zones-and-records'],
]);
// the web interface links /docs/<its version>/..., the version at /docs/ has no prefix of its own
if (releaseChannel) {
  for (const p of exists) {
    if (!/^\/docs\//.test(p)) continue;
    const first = p.split('/')[2];
    if (built.includes(first)) continue;
    redirects.set(`/docs/${latest}${p.slice('/docs'.length)}`, p);
  }
}

const html = (to) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Redirecting…</title>
<link rel="canonical" href="${to}">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=${to}">
<script>location.replace(${JSON.stringify(to)} + location.search + location.hash)</script>
</head>
<body><a href="${to}">${to}</a></body>
</html>
`;

let n = 0;
for (const [from, to] of redirects) {
  if (exists.has(from) && !replace.has(from)) continue;
  if (!exists.has(to)) throw new Error(`redirect ${from} -> ${to}: no such page`);
  const file = path.join(dest, from, 'index.html');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html(to));
  n++;
}

console.log(`build/: ${exists.size} pages, ${n} redirects, /docs/ is ${latest === 'current' ? 'the current docs' : latest}`);
