//   --only a,b     only these shots
//   --out <dir>    default docs/images and docs/website/public/img
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { PASSWORD, startStack } from './stack.mjs';
import { seed, seedTls, session } from './seed.mjs';
import { backfill, report, topUp } from './backfill.mjs';
import { entries, learn } from './traffic.mjs';
import { query } from '../e2e/lib/dns.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const ONLY = arg('only', '')?.split(',').filter(Boolean);
const OUTS = arg('out') ? [path.resolve(arg('out'))] : [path.join(here, '../../docs/images'), path.join(here, '../../docs/website/public/img')];
const BIN = process.env.WARREN_BIN || path.join(here, '../../target/release/warrendns');
const LOGS = path.join(here, 'out');
const CHROME =
  process.env.CHROME ||
  {
    darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  }[process.platform] ||
  '/usr/bin/google-chrome';

// fake LAN addresses instead of 127.0.0.1, longest first
const REWRITE = [
  ['https://127.0.0.1:28443', 'https://dns1.home.lan:8443'],
  ['https://127.0.0.1:28444', 'https://dns2.home.lan:8443'],
  ['127.0.0.1:28443', '10.10.10.2:8443'],
  ['127.0.0.1:28444', '10.10.10.3:8443'],
  ['127.0.0.1:28353', '10.10.10.2:53'],
  ['127.0.0.1:28354', '10.10.10.3:53'],
  ['127.0.0.1:28853', '10.10.10.2:853'],
  ['127.0.0.1:28854', '10.10.10.3:853'],
];

const GB = 1024 ** 3;
const SYSTEMS = {
  dns1: { os_name: 'Debian GNU/Linux', os_version: '12', arch: 'x86_64', cpus: 4, memory_bytes: 8 * GB, uptime_secs: 41 * 86400 + 3 * 3600, kernel: 'Linux 6.1.0-28-amd64' },
  dns2: { os_name: 'Debian GNU/Linux', os_version: '12', arch: 'aarch64', cpus: 4, memory_bytes: 4 * GB, uptime_secs: 17 * 86400 + 6 * 3600, kernel: 'Linux 6.6.51+rpt-rpi-v8' },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

async function waitFor(what, fn, timeoutS = 300) {
  const end = Date.now() + timeoutS * 1000;
  for (;;) {
    try {
      if (await fn()) return;
    } catch {
      /* not yet */
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(1000);
  }
}

log(`starting the demo cluster from ${path.relative(process.cwd(), BIN)}`);
const { hosts, stop } = await startStack({ bin: BIN, logDir: LOGS });
let browser;
const cleanup = async () => {
  await browser?.close().catch(() => {});
  await stop();
};
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => cleanup().then(() => process.exit(130)));

try {
  const CONTROLLER = hosts.dns1.url;
  const call = await session(CONTROLLER, PASSWORD);

  log('seeding');
  await seed(call);
  await waitFor('dns2', async () => (await call('GET', '/api/nodes')).nodes.some((n) => n.name === 'dns2' && n.online), 60);
  log('certificates');
  await seedTls(call);
  await waitFor('blocklists', async () => ((l) => l.length > 0 && l.every((b) => b.rules > 0 || b.error))(await call('GET', '/api/blocklists/status')));

  const dns2 = async () => ({ ...(await call('GET', '/api/nodes')).nodes.find((n) => n.name === 'dns2'), dataDir: hosts.dns2.dataDir });
  const startMinute = Math.floor(Date.now() / 60_000);
  log('filling the chart with the last 24 hours');
  await backfill(CONTROLLER, await dns2(), startMinute);
  log('making up the query log');
  const templates = await learn(call);
  const logs = entries(templates, 60);
  for (let i = 0; i < logs.length; i += 500) await report(CONTROLLER, await dns2(), { logs: logs.slice(i, i + 500) });
  await topUp(CONTROLLER, await dns2(), (await call('GET', '/api/stats?hours=1')).series, startMinute - 59);

  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    acceptInsecureCerts: true,
    args: ['--ignore-certificate-errors', '--hide-scrollbars', '--force-color-profile=srgb'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  if (process.env.SCREENSHOT_FONT) {
    // no SF Pro on linux (CI)
    await page.evaluateOnNewDocument((font) => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.textContent = `:root { --font-sans: '${font}', sans-serif !important; }`;
        document.head.append(style);
      });
    }, process.env.SCREENSHOT_FONT);
  }

  await page.evaluateOnNewDocument((systems) => {
    const fetch0 = window.fetch;
    window.fetch = async (...a) => {
      const r = await fetch0(...a);
      if (!String(a[0]?.url ?? a[0]).includes('/api/nodes')) return r;
      const j = await r
        .clone()
        .json()
        .catch(() => null);
      if (!j?.nodes) return r;
      for (const n of j.nodes) {
        if (n.system && systems[n.name]) Object.assign(n.system, systems[n.name]);
        if (n.name === 'dns2') n.address = '10.10.10.3';
      }
      return new Response(JSON.stringify(j), { status: r.status, headers: r.headers });
    };
  }, SYSTEMS);

  await page.goto(CONTROLLER + '/login', { waitUntil: 'networkidle0' });
  await page.waitForSelector('#p');
  await page.type('#p', PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#main-nav', { timeout: 15000 });

  const zones = await call('GET', '/api/zones');
  const zoneId = (name) => zones.find((z) => z.name === name).id;
  const clickRow = (text) =>
    page.evaluate((text) => {
      const row = [...document.querySelectorAll('tbody tr')].find((r) => r.innerText.toLowerCase().includes(text));
      (row?.querySelector('button[aria-expanded]') ?? row)?.click();
    }, text);

  const SHOTS = {
    'dashboard': [
      '/',
      async () => {
        await topUp(CONTROLLER, await dns2(), (await call('GET', '/api/stats?hours=1')).series, startMinute - 59);
        await page.reload({ waitUntil: 'networkidle0' });
      },
    ],
    'zone': [`/zones/${zoneId('home.lan')}`],
    'override-zone': [`/zones/${zoneId('example.com')}`],
    'querylog': ['/querylog', () => clickRow('blocked')],
    'lookup': [
      '/lookup',
      async () => {
        const input = await page.$('input');
        await input.click({ clickCount: 3 });
        await input.type('ad.doubleclick.net');
        await page.type('input[placeholder="127.0.0.1"]', '10.10.10.102'); // the phone
        await page.keyboard.press('Enter');
      },
    ],
    'blocklists': ['/blocklists'],
    'rules': ['/rules'],
    'clients': ['/clients'],
    'upstreams': ['/upstreams'],
    'forwarders': ['/forwarders'],
    'tls': ['/tls'],
    'access': ['/access'],
    'settings': ['/settings'],
    'backup': ['/backup'],
    'audit': ['/audit'],
    'nodes': [
      '/nodes',
      async () => {
        const end = Date.now() + 12_000;
        const names = ['nas.home.lan', 'proxmox.home.lan', 'git.example.com', 'printer.home.lan', 'router.home.lan'];
        while (Date.now() < end) {
          await Promise.all([hosts.dns1.dns, hosts.dns2.dns].flatMap((s) => names.map((n) => query(s, n).catch(() => {}))));
          await sleep(100);
        }
        await page.reload({ waitUntil: 'networkidle0' });
      },
    ],
  };

  const rewrite = () =>
    page.evaluate((pairs) => {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        let t = n.nodeValue;
        for (const [a, b] of pairs) t = t.split(a).join(b);
        if (t !== n.nodeValue) n.nodeValue = t;
      }
      for (const el of document.querySelectorAll('input, textarea')) {
        let v = el.value;
        for (const [a, b] of pairs) v = v.split(a).join(b);
        if (v !== el.value) el.value = v;
      }
    }, REWRITE);

  async function save(name, png) {
    // palette PNG: a third of the size, no visible difference on UI screenshots
    const buf = await sharp(png).png({ palette: true, quality: 95, effort: 10 }).toBuffer();
    for (const dir of OUTS) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${name}.png`), buf);
    }
    log('took', name);
  }

  for (const [name, [url, before]] of Object.entries(SHOTS)) {
    if (ONLY.length && !ONLY.includes(name)) continue;
    await page.goto(CONTROLLER + url, { waitUntil: 'networkidle0' });
    await sleep(1200);
    if (before) {
      await before();
      await sleep(1500);
    }
    await rewrite();
    await save(name, await page.screenshot());
  }

  if (!ONLY.length || ONLY.includes('setup')) {
    await page.goto(hosts.dns3.url + '/', { waitUntil: 'networkidle0' });
    await sleep(1000);
    const box = await page.evaluate(() => {
      const h = document.querySelector('h1, h2');
      const card = h.closest('div.rounded-lg, form, section') ?? h.parentElement;
      const logo = document.querySelector('svg');
      const a = card.getBoundingClientRect();
      const b = logo.getBoundingClientRect();
      return { x: a.x, y: Math.min(a.y, b.y), w: a.width, h: a.bottom - Math.min(a.y, b.y) };
    });
    const pad = 40;
    await rewrite();
    await save('setup', await page.screenshot({ clip: { x: box.x - pad, y: box.y - pad, width: box.w + 2 * pad, height: box.h + 2 * pad } }));
  }
  log('done');
} catch (e) {
  console.error(e);
  console.error(`server logs in ${path.relative(process.cwd(), LOGS)}`);
  process.exitCode = 1;
} finally {
  await cleanup();
}
