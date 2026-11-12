import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function session(base, password) {
  let cookie = '';
  async function call(method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-requested-with': 'screenshots', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    const text = await res.text();
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return text;
    }
  }
  await call('POST', '/api/auth/login', { username: 'admin', password });
  return call;
}

export async function seed(call) {

  const home = await call('POST', '/api/zones', { name: 'home.lan', comment: 'Main network' });
  const rec = (zone, r) => call('POST', `/api/zones/${zone.id}/records`, { ttl: 0, comment: '', ...r });
  for (const [name, type, content, comment] of [
    ['@', 'A', '10.10.10.2', 'dns1'],
    ['@', 'TXT', 'v=spf1 mx -all', ''],
    ['router', 'A', '10.10.10.1', 'OPNsense'],
    ['dns1', 'A', '10.10.10.2', ''],
    ['dns2', 'A', '10.10.10.3', ''],
    ['nas', 'A', '10.10.10.10', 'Synology'],
    ['nas', 'AAAA', 'fd00::10', ''],
    ['proxmox', 'A', '10.10.10.20', ''],
    ['homeassistant', 'A', '10.10.10.30', ''],
    ['mail', 'A', '10.10.10.25', ''],
    ['pbx', 'A', '10.10.10.40', 'FreePBX'],
    ['printer', 'A', '10.10.10.50', 'Office'],
    ['grafana', 'CNAME', 'proxmox.home.lan', ''],
    ['cloud', 'CNAME', 'nas.home.lan', 'Nextcloud'],
  ]) {
    await rec(home, { name, type, content, comment });
  }
  await rec(home, { name: '@', type: 'MX', content: 'mail.home.lan', priority: 10 });
  await rec(home, { name: '_sip._tcp', type: 'SRV', content: 'pbx.home.lan', priority: 10, weight: 5, port: 5060 });

  const lab = await call('POST', '/api/zones', { name: 'lab.home.lan', comment: 'Homelab VLAN' });
  for (const [name, ip] of [
    ['k3s-1', '10.20.0.11'],
    ['k3s-2', '10.20.0.12'],
    ['k3s-3', '10.20.0.13'],
    ['gitlab', '10.20.0.20'],
    ['*.apps', '10.20.0.100'],
  ]) {
    await rec(lab, { name, type: 'A', content: ip });
  }
  await call('POST', '/api/zones', { name: '10.10.10.in-addr.arpa', comment: 'Reverse zone for 10.10.10.0/24' });

  // public domain, LAN services resolve to LAN addresses
  const pub = await call('POST', '/api/zones', { name: 'example.com', comment: 'Public domain, LAN addresses for these names', mode: 'override' });
  for (const [name, type, content, comment] of [
    ['git', 'A', '10.10.10.60', 'Gitea, public address is the reverse proxy'],
    ['vpn', 'A', '10.10.10.1', ''],
    ['photos', 'CNAME', 'nas.home.lan', 'Immich'],
    ['status', 'A', '10.10.10.20', ''],
  ]) {
    await rec(pub, { name, type, content, comment });
  }
  await rec(pub, { name: 'www', type: 'UPSTREAM', content: '', comment: 'Always the public website' });

  for (const [domain, servers, comment] of [
    ['corp.example.com', ['10.0.0.10', '10.0.0.11'], 'Active Directory'],
    ['_msdcs.corp.example.com', ['10.0.0.10', '10.0.0.11'], ''],
    ['0.0.10.in-addr.arpa', ['10.0.0.10'], 'Reverse lookups for AD'],
  ]) {
    await call('POST', '/api/forwarders', { id: '', domain, servers, enabled: true, comment });
  }

  const lists = {};
  for (const [name, url] of [
    ['StevenBlack Unified', 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts'],
    ['OISD small', 'https://small.oisd.nl/'],
    ['AdGuard DNS filter', 'https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt'],
  ]) {
    lists[name] = (await call('POST', '/api/blocklists', { id: '', name, url, enabled: true })).id;
  }

  for (const [action, pattern, comment] of [
    ['allow', 's.youtube.com', 'Watch history'],
    ['allow', '|click.redditmail.com', 'Password reset links'],
    ['block', 'tiktok.com', ''],
    ['block', '|telemetry.example-tv.com', 'Smart TV'],
  ]) {
    await call('POST', '/api/rules', { id: '', action, pattern, enabled: true, comment });
  }

  for (const r of [
    { name: 'Kids tablets', match: '10.10.10.64/28', blocking_enabled: true, blocklists: [], comment: 'All lists' },
    { name: 'Guest WiFi', match: '10.10.50.0/24', blocking_enabled: true, blocklists: [lists['OISD small']], comment: '' },
    { name: 'Work laptop', match: '10.10.10.120', blocking_enabled: false, blocklists: [], comment: 'VPN breaks with blocking' },
  ]) {
    await call('POST', '/api/client-rules', { id: '', ...r });
  }

  await call('POST', '/api/users', { username: 'maria', password: 'viewer-password-123', permissions: ['cluster_viewer'] });
  await call('POST', '/api/tokens', { name: 'ansible', permissions: ['cluster_admin', 'user_admin', 'zone_admin'] });
  await call('POST', '/api/tokens', { name: 'grafana', permissions: ['cluster_viewer'] });
}

export async function seedTls(call) {
  await call('PUT', '/api/listeners', { default: { dns: true, dot: true, web: 'redirect' }, hosts: {} });
  await call('PUT', '/api/tls/names', { shared: ['dns.home.lan'], hosts: { dns1: ['dns1.home.lan'], dns2: ['dns2.home.lan'] } });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warrendns-shots-ca-'));
  const ssl = (...a) => execFileSync('openssl', a, { cwd: dir, stdio: 'pipe' });
  try {
    ssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '3650', '-subj', '/O=Example Home Lab/CN=Example Home Lab Root CA', '-keyout', 'ca.key', '-out', 'ca.pem');
    for (const host of ['dns1', 'dns2']) {
      // CSR comes with the next report
      const end = Date.now() + 60_000;
      let csr;
      for (;;) {
        const info = (await call('GET', '/api/tls')).certificates.find((c) => c.name === host);
        if (info?.csr && info.csr.names.includes(`${host}.home.lan`)) {
          csr = await call('GET', `/api/tls/hosts/${host}/csr`);
          break;
        }
        if (Date.now() > end) throw new Error(`${host} sent no signing request`);
        await sleep(1000);
      }
      fs.writeFileSync(path.join(dir, `${host}.csr`), csr);
      ssl('x509', '-req', '-in', `${host}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '397', '-copy_extensions', 'copy', '-out', `${host}.pem`);
      const chain = fs.readFileSync(path.join(dir, `${host}.pem`), 'utf8') + fs.readFileSync(path.join(dir, 'ca.pem'), 'utf8');
      await call('PUT', `/api/tls/hosts/${host}/certificate`, { chain_pem: chain });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
