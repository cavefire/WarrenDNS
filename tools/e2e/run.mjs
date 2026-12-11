// E2E_HEADFUL=1    show the browser
// E2E_SLOWMO=50    ms between browser actions
// WARREN_BIN=...   default target/release/warrendns
// CHROME=...
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startInstance, signCsr } from './lib/instance.mjs';
import { fakeUpstream, query } from './lib/dns.mjs';
import { button, card, click, field, fill, goto, install, menuItem, noText, row, seeText, select, tab, toast, type } from './lib/ui.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, 'out');
const BIN = process.env.WARREN_BIN || path.join(here, '../../target/release/warrendns');
const PORTS = { web: 27443, dns: 27353, dot: 27853, metrics: 27153 };
const UPSTREAM = '127.0.0.1:27354';
const UPSTREAM_ANSWER = '192.0.2.99';
const PASSWORD = 'e2e-password-123';
const ZONE = 'e2e.test';
const CHROME =
  process.env.CHROME ||
  {
    darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  }[process.platform] ||
  '/usr/bin/google-chrome';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// Config changes take a sec or two to reach the DNS server
async function eventually(fn, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      if (Date.now() > end) throw e;
      await sleep(250);
    }
  }
}

async function expectA(name, want, { aa } = {}) {
  await eventually(async () => {
    const r = await query(inst.dns, name, 'A');
    const got = r.answers.filter((a) => a.type === 'A').map((a) => a.data);
    assert(r.rcode === 'NOERROR' && got.includes(want), `DNS ${name} A: expected ${want}, got ${r.rcode} ${JSON.stringify(r.answers)}`);
    if (aa !== undefined) assert(r.aa === aa, `DNS ${name} A: expected the AA flag ${aa ? 'set' : 'unset'}`);
    return r;
  });
}

async function expectRcode(name, rcode) {
  await eventually(async () => {
    const r = await query(inst.dns, name, 'A');
    assert(r.rcode === rcode, `DNS ${name} A: expected ${rcode}, got ${r.rcode} ${JSON.stringify(r.answers)}`);
  });
}

function dotFingerprint() {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host: '127.0.0.1', port: PORTS.dot, rejectUnauthorized: false, servername: 'dns.e2e.test' }, () => {
      const der = s.getPeerCertificate().raw;
      s.end();
      resolve(crypto.createHash('sha256').update(der).digest('hex'));
    });
    s.setTimeout(3000, () => s.destroy(new Error('DoT handshake timed out')));
    s.on('error', reject);
  });
}

async function apiCall(method, p, { token, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(inst.url + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function setToggle(handle, on) {
  const now = await handle.evaluate((el) => el.checked);
  if (now !== on) await handle.evaluate((el) => el.click());
}

let inst;
let upstream;
let browser;
let page;
const pageErrors = [];
const serverErrors = [];
const results = [];

async function step(name, fn) {
  const start = Date.now();
  process.stdout.write(`  ${name} ... `);
  try {
    await fn();
    if (pageErrors.length) throw new Error(`uncaught error in the page: ${pageErrors.splice(0).join(' | ')}`);
    if (serverErrors.length) throw new Error(`server error: ${serverErrors.splice(0).join(' | ')}`);
    const ms = Date.now() - start;
    results.push({ name, ok: true, ms });
    console.log(`ok (${(ms / 1000).toFixed(1)} s)`);
  } catch (e) {
    console.log('FAILED');
    const file = path.join(OUT, `failure-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`);
    let shot = '';
    if (page) {
      try {
        await page.screenshot({ path: file, fullPage: true });
        shot = `\n  screenshot: ${path.relative(process.cwd(), file)} (page ${page.url()})`;
      } catch {
        /* browser gone */
      }
    }
    e.message = `step "${name}" failed: ${e.message}${shot}\n  server log: ${inst ? path.relative(process.cwd(), inst.logFile) : '-'}`;
    throw e;
  }
}

// known bug, doesn't fail the suite
async function knownBug(name, bug, fn) {
  process.stdout.write(`  ${name} ... `);
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`ok, known bug fixed (${bug}): make this a normal step`);
  } catch (e) {
    results.push({ name, skipped: bug });
    console.log(`SKIPPED, known bug (${bug}): ${e.message.split('\n')[0]}`);
  } finally {
    pageErrors.length = 0;
    serverErrors.length = 0;
  }
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const started = Date.now();

  console.log(`WarrenDNS e2e: ${path.relative(process.cwd(), BIN)}`);
  upstream = await fakeUpstream(UPSTREAM, UPSTREAM_ANSWER);
  inst = await startInstance({ bin: BIN, ports: PORTS, outDir: OUT });
  console.log(`instance on ${inst.url}, DNS ${inst.dns}, data ${inst.dataDir}`);

  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: !process.env.E2E_HEADFUL,
    slowMo: Number(process.env.E2E_SLOWMO || 0),
    acceptInsecureCerts: true,
    args: ['--ignore-certificate-errors', '--window-size=1440,900'],
  });
  page = await browser.newPage();
  await install(page);
  await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 500) serverErrors.push(`${r.request().method()} ${new URL(r.url()).pathname} -> ${r.status()}`);
  });
  const url = (p) => inst.url + p;

  await step('Setup wizard creates a cluster', async () => {
    await goto(page, url('/'));
    await seeText(page, 'Set up this server');
    await click(page, 'Create a new cluster', { prefix: true });
    await seeText(page, 'Create a new cluster');
    await type(page, 'Server name', 'e2e');
    await type(page, 'Password for the account admin', PASSWORD);
    await type(page, 'Repeat the password', 'something-else');
    await click(page, 'Create cluster');
    await seeText(page, 'The passwords do not match.');
    await type(page, 'Repeat the password', PASSWORD);
    await click(page, 'Create cluster');
    await page.waitForFunction(() => location.pathname === '/login' && document.querySelector('#p'), { timeout: 30_000 });
  });

  await step('Sign in', async () => {
    await page.type('#p', 'wrong-password');
    await click(page, 'Sign in');
    await page.waitForFunction(() => document.querySelector('[role=alert]')?.innerText, { timeout: 10_000 });
    await fill(await page.$('#p'), '');
    await page.type('#p', PASSWORD);
    await click(page, 'Sign in');
    await page.waitForSelector('#main-nav');
    await page.waitForSelector('button[aria-label^="Account menu, signed in as admin"]');
  });

  await step('Every page of the sidebar loads', async () => {
    const links = await page.$$eval('#main-nav a[href^="/"]', (as) => as.map((a) => [a.getAttribute('href'), a.textContent.trim()]));
    assert(links.length >= 15, `expected the full sidebar, got ${links.length} links`);
    for (const [href, label] of links) {
      // nav groups may be collapsed, click the link itself
      await page.$eval(`#main-nav a[href="${href}"]`, (a) => a.click());
      await page.waitForFunction((href) => location.pathname === href, {}, href);
      const h1 = await page.waitForFunction(() => !document.querySelector('main .animate-spin') && document.querySelector('main h1')?.textContent, { timeout: 10_000 }).catch(() => null);
      assert(h1, `page ${href} (${label}) did not finish loading`);
      assert(!(await page.$eval('main', (m) => m.innerText.includes('This page does not exist.'))), `${href} shows "not found"`);
    }
  });

  await step('Upstream resolvers: use the fake upstream only', async () => {
    await goto(page, url('/upstreams'));
    await click(page, 'Add upstream');
    await type(page, 'Name', 'e2e fake upstream', { scope: '[role=dialog], [role=alertdialog]' });
    await select(page, 'Protocol', 'udp', { scope: '[role=dialog], [role=alertdialog]' });
    await type(page, 'Priority', 1, { scope: '[role=dialog], [role=alertdialog]' });
    await type(page, 'Address', UPSTREAM, { scope: '[role=dialog], [role=alertdialog]' });
    await click(page, 'Save', { scope: '[role=dialog], [role=alertdialog]' });
    await toast(page, 'e2e fake upstream added');
    await row(page, ['e2e fake upstream', UPSTREAM]);
    for (const name of ['Cloudflare (DoH)', 'Quad9 (DoT)']) {
      const tr = await row(page, name);
      await setToggle(await tr.$('input[type=checkbox]'), false);
      await page.waitForFunction((tr) => !tr.querySelector('input[type=checkbox]').checked, {}, tr);
    }
    const list = (await apiCallAsAdmin('GET', '/api/upstreams')).body;
    assert(
      list
        .filter((u) => u.enabled)
        .map((u) => u.address)
        .join() === UPSTREAM,
      `expected only ${UPSTREAM} enabled, got ${JSON.stringify(list)}`
    );
    await expectA('example.com', UPSTREAM_ANSWER, { aa: false });
  });

  let zoneUrl;
  await step('Create a zone', async () => {
    await goto(page, url('/zones'));
    await seeText(page, 'No zones yet');
    await click(page, 'Add zone');
    await type(page, 'Domain', ZONE, { scope: '[role=dialog], [role=alertdialog]' });
    await click(page, 'Add zone', { scope: '[role=dialog], [role=alertdialog]' });
    await toast(page, `Zone ${ZONE} added`);
    await page.waitForFunction((z) => document.querySelector('h1')?.textContent.endsWith(z), {}, ZONE);
    zoneUrl = new URL(page.url()).pathname;
    await seeText(page, 'No records yet');
  });

  await step('Add A, CNAME and UPSTREAM records', async () => {
    const add = async (t, name, content, toastText) => {
      await click(page, 'Add record');
      await select(page, 'Type', t);
      await type(page, 'Name', name);
      if (content) await type(page, t === 'A' ? 'IPv4 address' : 'Target', content);
      await click(page, 'Save');
      await toast(page, toastText);
    };
    await add('A', 'www', '192.0.2.10', 'A record www added');
    await add('CNAME', 'alias', `www.${ZONE}`, 'CNAME record alias added');
    await add('UPSTREAM', 'ext', '', 'UPSTREAM record ext added');

    await row(page, ['A', `www.${ZONE}`, '192.0.2.10', 'Auto PTR']);
    await row(page, ['CNAME', `alias.${ZONE}`, `www.${ZONE}`]);
    await row(page, ['UPSTREAM', `ext.${ZONE}`, 'Looked up upstream']);
    await seeText(page, '3 records');
    const n = await page.$$eval('tbody tr', (trs) => trs.length);
    assert(n === 3, `expected 3 rows in the record list, got ${n}`);

    await goto(page, url('/zones'));
    await seeText(page, '3 records');
  });

  await step('DNS answers the new records over UDP', async () => {
    await expectA(`www.${ZONE}`, '192.0.2.10', { aa: true });
    const r = await query(inst.dns, `alias.${ZONE}`, 'A');
    assert(
      r.answers.some((a) => a.type === 'CNAME' && a.data === `www.${ZONE}`) && r.answers.some((a) => a.type === 'A' && a.data === '192.0.2.10'),
      `alias.${ZONE}: expected CNAME www.${ZONE} and A 192.0.2.10, got ${JSON.stringify(r.answers)}`
    );
    await expectA(`ext.${ZONE}`, UPSTREAM_ANSWER, { aa: false });
    assert(upstream.asked.includes(`ext.${ZONE}`), `ext.${ZONE} was not sent to the upstream`);
    await expectRcode(`missing.${ZONE}`, 'NXDOMAIN');
    const ptr = await query(inst.dns, '10.2.0.192.in-addr.arpa', 'PTR');
    assert(
      ptr.answers.some((a) => a.type === 'PTR' && a.data === `www.${ZONE}`),
      `automatic PTR for 192.0.2.10 missing: ${JSON.stringify(ptr)}`
    );
  });

  await step('Switch the zone to override mode', async () => {
    await goto(page, url(zoneUrl));
    await click(page, 'Zone settings');
    await select(page, 'Mode', 'override');
    await seeText(page, 'Only the names and record types you add here are answered from this zone.');
    await click(page, 'Save changes');
    await toast(page, 'Zone settings saved');
    await seeText(page, 'Override', { scope: '[data-kumo-component=Badge]' });
    await expectA(`missing.${ZONE}`, UPSTREAM_ANSWER);
    await expectA(`www.${ZONE}`, '192.0.2.10');
    await click(page, 'DNS records');
    await page.waitForFunction(() => document.querySelector('main h1')?.textContent.startsWith('DNS records'));
    const text = await page.$eval('main h1 + p', (p) => p.innerText);
    assert(!/authoritativ/i.test(text) && /upstream/i.test(text), `the record list of an override zone says: "${text}"`);
    await goto(page, url('/zones'));
    await seeText(page, 'Override', { scope: '[data-kumo-component=Badge]' });
  });

  await step('Nodes: protocols card saves the default', async () => {
    await goto(page, url('/nodes'));
    await card(page, 'Protocols & web port');
    const defaultRow = await row(page, 'Default', { scope: '#protocols' });
    await row(page, ['e2e', 'controller', `127.0.0.1:${PORTS.dns}`], { scope: '#protocols' });
    const dot = (await defaultRow.$$('input[type=checkbox]'))[1];
    assert(!(await dot.evaluate((e) => e.checked)), 'DoT is on by default on a fresh cluster');
    await setToggle(dot, true);
    await click(page, 'Save changes', { scope: '#protocols' });
    await toast(page, 'Saved, the hosts switch within seconds');
    await row(page, ['e2e', `127.0.0.1:${PORTS.dot}`], { scope: '#protocols' });
    await goto(page, url('/nodes'));
    const again = await row(page, 'Default', { scope: '#protocols' });
    assert(await (await again.$$('input[type=checkbox]'))[1].evaluate((e) => e.checked), 'the DoT default was not saved');
    await button(page, 'Save changes', { scope: '#protocols', enabled: false });
    await eventually(dotFingerprint);
  });

  await step('TLS certificate: signing request, upload, show and remove', async () => {
    const selfSigned = await dotFingerprint();
    await goto(page, url('/tls'));
    await row(page, ['e2e', `127.0.0.1:${PORTS.dot}`, 'self-signed']);
    await noText(page, 'Private key');

    const names = await card(page, 'Names');
    const namesSave = async () => (await names.$$('button')).at(-1);
    assert(await (await namesSave()).evaluate((b) => b.disabled), 'Save on the Names card is enabled with nothing changed');
    await fill(await field(page, 'On every host'), 'dns.e2e.test');
    await (await namesSave()).click();
    await toast(page, 'Names saved');
    const iconButton = async (label) => {
      const sel = `button[aria-label="${label}"]:not([disabled]):not([aria-disabled=true])`;
      await page.waitForSelector(sel, { timeout: 20000 });
      return page.$(sel);
    };
    await iconButton('Download the signing request of e2e');
    const csr = await page.evaluate(async () => (await fetch('/api/tls/hosts/e2e/csr')).text());
    assert(csr.includes('BEGIN CERTIFICATE REQUEST') && !csr.includes('PRIVATE KEY'), `not a signing request: ${csr.slice(0, 80)}`);
    const c = signCsr(OUT, csr, 'dns.e2e.test');

    await (await iconButton('Upload a certificate for e2e')).click();
    await fill(await field(page, 'Certificate chain', { scope: '[role=dialog], [role=alertdialog]' }), c.chainPem);
    await click(page, 'Upload certificate', { scope: '[role=dialog], [role=alertdialog]' });
    await toast(page, 'Certificate for e2e installed');
    const certs = await card(page, 'Certificates');
    await page.waitForFunction((el) => /uploaded/i.test(el.innerText), {}, certs);
    const text = await certs.evaluate((el) => el.innerText);
    for (const want of ['dns.e2e.test', 'E2E Test CA']) assert(text.includes(want), `certificates card is missing "${want}": ${text}`);
    assert(/(29|30) days left/.test(text), `certificates card doesn't say how long it is valid: ${text}`);
    await eventually(async () => assert((await dotFingerprint()) === c.fingerprint, 'DoT does not serve the uploaded certificate yet'), 15000);
    await row(page, ['e2e', `127.0.0.1:${PORTS.dot}`, 'own']);
    const res = await page.evaluate(
      async () =>
        (await fetch('/api/tls/hosts/e2e/certificate', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-requested-with': 'warrendns' }, body: JSON.stringify({ chain_pem: 'garbage' }) }))
          .status
    );
    assert(res === 400, `a broken chain was answered with ${res}`);

    await (await iconButton('Remove the certificate of e2e')).click();
    await click(page, 'Remove', { scope: '[role=dialog], [role=alertdialog]' });
    await toast(page, 'Certificate for e2e removed');
    await eventually(async () => assert((await dotFingerprint()) === selfSigned, 'DoT still serves the removed certificate'), 15000);
  });

  await step('Settings save', async () => {
    await goto(page, url('/settings'));
    const ttlInput = async () =>
      (
        await page.waitForFunction(() => {
          const l = [...document.querySelectorAll('.font-semibold')].find((e) => e.textContent.trim() === 'Blocked answer TTL');
          return l?.parentElement.parentElement.querySelector('input') ?? false;
        })
      ).asElement();
    await button(page, 'Save changes', { enabled: false });
    const input = await ttlInput();
    assert((await input.evaluate((e) => e.value)) === '60', 'expected the default blocked answer TTL of 60');
    await fill(input, '');
    await input.type('120');
    await click(page, 'Save changes');
    await toast(page, 'Settings saved and applied to all nodes');
    await button(page, 'Save changes', { enabled: false });
    await goto(page, url('/settings'));
    assert((await (await ttlInput()).evaluate((e) => e.value)) === '120', 'the blocked answer TTL was not saved');
  });

  await step('API token: create, use and revoke', async () => {
    await goto(page, url('/access'));
    await click(page, 'Create token');
    await type(page, 'Name', 'e2e-ci', { scope: '[role=dialog], [role=alertdialog]' });
    await page.evaluate(() =>
      [...document.querySelectorAll('[role=dialog] label')]
        .find((l) => l.textContent.startsWith('Zone admin'))
        .querySelector('input')
        .click()
    );
    await click(page, 'Create token', { scope: '[role=dialog], [role=alertdialog]' });
    const code = await page.waitForSelector('[role=dialog] code');
    const token = (await code.evaluate((e) => e.textContent)).trim();
    assert(token.length > 20, `token looks wrong: ${token}`);
    await click(page, 'Done', { scope: '[role=dialog], [role=alertdialog]' });
    await row(page, ['e2e-ci', 'Zone admin']);

    const zones = await apiCall('GET', '/api/zones', { token });
    assert(zones.status === 200, `GET /api/zones with the token: ${zones.status}`);
    const zone = zones.body.find((z) => z.name === ZONE);
    assert(zone, `GET /api/zones with the token does not list ${ZONE}`);
    const add = await apiCall('POST', `/api/zones/${zone.id}/records`, { token, body: { name: 'api', type: 'A', content: '192.0.2.20', ttl: 0, comment: 'from the API' } });
    assert(add.status < 300, `POST a record with the token: ${add.status} ${JSON.stringify(add.body)}`);
    await expectA(`api.${ZONE}`, '192.0.2.20');
    assert((await apiCall('GET', '/api/zones', { token: 'not-a-token' })).status === 401, 'a wrong token is not refused');

    await goto(page, url('/access'));
    const tr = await row(page, 'e2e-ci');
    await (await tr.$('button[aria-label="Actions for token e2e-ci"]')).click();
    await menuItem(page, 'Revoke');
    await click(page, 'Revoke', { scope: '[role=dialog], [role=alertdialog]' });
    await toast(page, 'Token revoked');
    await noText(page, 'e2e-ci');
    const after = await apiCall('GET', '/api/zones', { token });
    assert(after.status === 401, `the revoked token still works: ${after.status}`);
  });

  await step('A CNAME target without a dot is read in the zone', async () => {
    await goto(page, url(zoneUrl));
    await click(page, 'Add record');
    await select(page, 'Type', 'CNAME');
    await type(page, 'Name', 'rel');
    await type(page, 'Target', 'www');
    await click(page, 'Save');
    const outcome = await page.waitForFunction(() => {
      if ([...document.querySelectorAll('[aria-label=Notifications] [role=dialog]')].some((t) => t.innerText.includes('CNAME record rel added'))) return 'added';
      return document.querySelector('[role=alert]')?.innerText ? 'refused' : false;
    });
    assert((await outcome.jsonValue()) === 'added', 'the CNAME record was refused');
    const r = await query(inst.dns, `rel.${ZONE}`, 'CNAME');
    const target = r.answers.find((a) => a.type === 'CNAME')?.data;
    assert(target === `www.${ZONE}`, `rel.${ZONE} CNAME points to "${target}." instead of www.${ZONE}`);
  });

  await step('A refused settings value shows an error message', async () => {
    await goto(page, url('/settings'));
    const input = (
      await page.waitForFunction(() => {
        const l = [...document.querySelectorAll('.font-semibold')].find((e) => e.textContent.trim() === 'Blocked answer TTL');
        return l?.parentElement.parentElement.querySelector('input') ?? false;
      })
    ).asElement();
    await fill(input, '9999999999'); // > u32 on the server
    await click(page, 'Save changes');
    const msg = await (
      await page.waitForFunction(() => {
        const t = [...document.querySelectorAll('[aria-label=Notifications] [role=dialog]')].find((d) => d.querySelector('[data-kumo-part=surface]')?.className.includes('kumo-danger'));
        return t ? { text: t.innerText } : false;
      })
    ).jsonValue();
    assert(msg.text.trim(), 'the error toast is empty');
  });

  await step('Your account: change the password', async () => {
    await goto(page, url('/account'));
    await seeText(page, 'Cluster admin');
    const change = async (current, next) => {
      await type(page, 'Current password', current);
      await type(page, 'New password', next);
      await type(page, 'Repeat the new password', next);
      const done = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/password' && r.request().method() === 'PUT');
      await click(page, 'Change password');
      await done;
    };
    await change('wrong-password-1', 'e2e-password-456');
    await seeText(page, 'the current password is wrong');
    await change(PASSWORD, 'e2e-password-456');
    await toast(page, 'Password changed');
    assert((await page.evaluate(async () => (await fetch('/api/auth/me')).status)) === 200, 'signed out after changing the password');
    await change('e2e-password-456', PASSWORD);
    await toast(page, 'Password changed');
  });

  await step('Sign out', async () => {
    await (await page.waitForSelector('button[aria-label^="Account menu"]')).click();
    await menuItem(page, 'Sign out');
    await page.waitForFunction(() => location.pathname === '/login' && document.querySelector('#p'));
    const me = await page.evaluate(async () => (await fetch('/api/auth/me')).status);
    assert(me === 401, `/api/auth/me after signing out: ${me}`);
    await goto(page, url('/zones'));
    await page.waitForFunction(() => location.pathname === '/login' && location.search === '?next=%2Fzones' && document.querySelector('#p'));
  });

  console.log(
    `\nall ${results.filter((r) => r.ok).length} steps passed${results.some((r) => r.skipped) ? `, ${results.filter((r) => r.skipped).length} skipped` : ''} in ${((Date.now() - started) / 1000).toFixed(1)} s`
  );
}

let adminCookie = '';
async function apiCallAsAdmin(method, p) {
  if (!adminCookie) {
    const r = await fetch(inst.url + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'e2e' },
      body: JSON.stringify({ username: 'admin', password: PASSWORD }),
    });
    adminCookie = r.headers.get('set-cookie').split(';')[0];
  }
  const res = await fetch(inst.url + p, { method, headers: { 'cookie': adminCookie, 'x-requested-with': 'e2e' } });
  return { status: res.status, body: await res.json() };
}

async function cleanup() {
  await browser?.close().catch(() => {});
  await inst?.stop().catch(() => {});
  upstream?.close();
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await cleanup();
    process.exit(130);
  });
}

try {
  await main();
  await cleanup();
} catch (e) {
  console.error(`\n${e.message}`);
  if (inst) {
    const tail = fs.readFileSync(inst.logFile, 'utf8').trim().split('\n').slice(-25).join('\n');
    console.error(`\nlast lines of the server log:\n${tail}`);
  }
  await cleanup();
  process.exit(1);
}
