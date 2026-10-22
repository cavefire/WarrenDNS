// Reports what the Tailwind CSS IntelliSense extension warns about in class lists:
//   suggestCanonicalClasses  `py-[18px]` can be written as `py-4.5`
//   cssConflict              `p-2` and `p-4` in one list set the same properties
// Usage: node scripts/check-tailwind.mjs [--fix]   (--fix rewrites canonical classes)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { __unstable__loadDesignSystem } from '@tailwindcss/node';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');
const fix = process.argv.includes('--fix');
// same as the extension's default tailwindCSS.rootFontSize
const REM = 16;

const cssEntry = path.join(src, 'styles.css');
const ds = await __unstable__loadDesignSystem(fs.readFileSync(cssEntry, 'utf8'), { base: src });

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(tsx?|jsx?|css)$/.test(e.name) && !e.name.endsWith('.d.ts')) files.push(p);
  }
})(src);

// our own classes from the stylesheet (.btn, .badge, ...) count as classes too, they are just not checked
const ownClasses = new Set();
for (const css of files.filter((f) => f.endsWith('.css')))
  for (const m of fs
    .readFileSync(css, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .matchAll(/\.(-?[a-zA-Z_][\w-]*)(?=[^{};]*\{)/g))
    ownClasses.add(m[1]);

const isUtility = (t) => ds.parseCandidate(t).length > 0;
const isClass = (t) => isUtility(t) || ownClasses.has(t);

const canonical = new Map();
function canonicalOf(cls) {
  if (!canonical.has(cls)) canonical.set(cls, ds.canonicalizeCandidates([cls], { rem: REM })[0] ?? cls);
  return canonical.get(cls);
}

// properties a class sets, keyed by its variants: two classes conflict when both match
const shapes = new Map();
function shapeOf(cls) {
  if (shapes.has(cls)) return shapes.get(cls);
  const props = new Set();
  const walk = (nodes) => {
    for (const n of nodes) {
      if (n.kind === 'declaration') props.add(n.property);
      if (n.nodes) walk(n.nodes);
    }
  };
  walk(ds.candidatesToAst([cls])[0] ?? []);
  const c = ds.parseCandidate(cls)[0];
  const ctx = c.variants.map((v) => ds.printVariant(v)).join(':') + (c.important ? '!' : '');
  const shape = props.size ? `${ctx}|${[...props].sort().join(',')}` : null;
  shapes.set(cls, shape);
  return shape;
}

// class lists: string literals (template literals without their ${...}) and @apply rules.
// a list only counts when every word in it is a class, which keeps prose out
// String literals in JS/TS source: { start, body } with the offset of body in the file.
// A template literal's ${...} parts are blanked out of its body and scanned on their own,
// so `btn ${on ? 'btn-primary' : ''}` gives the lists "btn" and "btn-primary".
function strings(text) {
  const out = [];
  let i = 0;
  // scans code until an unmatched `}` (the end of a ${...}) or the end of the text
  const code = () => {
    let depth = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '/' && text[i + 1] === '/') i = text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i);
      else if (c === '/' && text[i + 1] === '*') i = text.indexOf('*/', i) === -1 ? text.length : text.indexOf('*/', i) + 2;
      else if (c === "'" || c === '"') quoted(c);
      else if (c === '`') template();
      else if (c === '{') (depth++, i++);
      else if (c === '}') {
        if (depth === 0) return;
        depth--;
        i++;
      } else i++;
    }
  };
  const quoted = (q) => {
    const start = ++i;
    while (i < text.length && text[i] !== q && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
    // an apostrophe in JSX text never closes on its line: not a string
    if (text[i] === q) out.push({ start, body: text.slice(start, i) });
    i++;
  };
  const template = () => {
    const start = ++i;
    let body = '';
    while (i < text.length && text[i] !== '`') {
      if (text[i] === '\\') {
        body += text.slice(i, i + 2);
        i += 2;
      } else if (text[i] === '$' && text[i + 1] === '{') {
        const from = i;
        i += 2;
        code();
        i++;
        body += ' '.repeat(i - from);
      } else body += text[i++];
    }
    i++;
    out.push({ start, body });
  };
  code();
  return out;
}

// class lists: string literals and @apply rules. A list only counts when every word in it
// is a class, which keeps prose and other strings out.
function classLists(file, text) {
  const parts = file.endsWith('.css') ? [...text.matchAll(/(@apply\s+)([^;}]+)/g)].map((m) => ({ start: m.index + m[1].length, body: m[2] })) : strings(text);
  const lists = [];
  for (const { start, body } of parts) {
    const words = [...body.matchAll(/\S+/g)].map((w) => ({ text: w[0], at: start + w.index }));
    if (words.length && words.every((w) => isClass(w.text))) lists.push(words);
  }
  return lists;
}

const lineOf = (text, at) => text.slice(0, at).split('\n').length;
const rel = (f) => path.relative(process.cwd(), f);
let problems = 0;
let fixed = 0;
const report = (file, line, msg) => {
  problems++;
  // GitHub turns these into annotations on the pull request
  if (process.env.GITHUB_ACTIONS) console.log(`::error file=${rel(file)},line=${line}::${msg}`);
  else console.log(`${rel(file)}:${line}  ${msg}`);
};

for (const file of files) {
  let text = fs.readFileSync(file, 'utf8');
  const edits = [];
  for (const list of classLists(file, text)) {
    const seen = new Map();
    for (const w of list) {
      if (!isUtility(w.text)) continue;
      const better = canonicalOf(w.text);
      if (better !== w.text) {
        if (fix) edits.push({ ...w, better });
        else report(file, lineOf(text, w.at), `The class \`${w.text}\` can be written as \`${better}\``);
      }
      const shape = shapeOf(w.text);
      if (!shape) continue;
      const other = seen.get(shape);
      if (other && other !== w.text) report(file, lineOf(text, w.at), `\`${other}\` and \`${w.text}\` apply the same CSS properties`);
      else seen.set(shape, w.text);
    }
  }
  if (edits.length) {
    for (const e of edits.sort((a, b) => b.at - a.at)) text = text.slice(0, e.at) + e.better + text.slice(e.at + e.text.length);
    fs.writeFileSync(file, text);
    fixed += edits.length;
    console.log(`${rel(file)}: fixed ${edits.length}`);
  }
}

if (fix && fixed) console.log(`Fixed ${fixed} ${fixed === 1 ? 'class' : 'classes'}.`);
if (problems) {
  console.log(`\n${problems} Tailwind ${problems === 1 ? 'warning' : 'warnings'}.${fix ? '' : ' Canonical classes can be fixed with: npm run lint:tailwind -- --fix'}`);
  process.exit(1);
}
if (!fix) console.log('No Tailwind warnings.');
