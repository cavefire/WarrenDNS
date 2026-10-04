//   dns1   controller   web 28443, DNS 28353, DoT 28853
//   dns2   node         web 28444, DNS 28354, DoT 28854
//   dns3   not set up   web 28445 (wizard)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // self-signed

export const PASSWORD = 'screenshot-demo';
const JOIN_TOKEN = 'screenshot-demo-join-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const HOSTS = {
  dns1: { web: 28443, dns: 28353, dot: 28853, env: { WARREN_ROLE: 'controller', WARREN_ADMIN_PASSWORD: PASSWORD, WARREN_JOIN_TOKEN: JOIN_TOKEN } },
  dns2: { web: 28444, dns: 28354, dot: 28854, env: { WARREN_ROLE: 'node', WARREN_CONTROLLER_URL: 'https://127.0.0.1:28443', WARREN_JOIN_TOKEN: JOIN_TOKEN } },
  dns3: { web: 28445, dns: 28355, dot: 28855, env: {} },
};

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

async function waitUp(url, what, exited, log) {
  const end = Date.now() + 60_000;
  for (;;) {
    if (exited()) throw new Error(`${what} exited during start, see ${log}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > end) throw new Error(`${what} did not start within 60 s, see ${log}`);
    await sleep(300);
  }
}

export async function startStack({ bin, logDir }) {
  if (!fs.existsSync(bin)) throw new Error(`no WarrenDNS binary at ${bin}: build it (see README.md) or set WARREN_BIN`);
  for (const h of Object.values(HOSTS)) {
    for (const p of [h.web, h.dns, h.dot]) if (!(await portFree(p))) throw new Error(`port 127.0.0.1:${p} is in use`);
  }
  fs.mkdirSync(logDir, { recursive: true });
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('WARREN_')));
  const procs = [];
  const hosts = {};
  for (const [name, h] of Object.entries(HOSTS)) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `warrendns-shots-${name}-`));
    const logFile = path.join(logDir, `${name}.log`);
    const fd = fs.openSync(logFile, 'w');
    const env = {
      ...base,
      NO_COLOR: '1',
      WARREN_NODE_NAME: name,
      WARREN_DATA_DIR: dataDir,
      WARREN_HTTP_LISTEN: `127.0.0.1:${h.web}`,
      WARREN_DNS_LISTEN: `127.0.0.1:${h.dns}`,
      WARREN_DOT_LISTEN: `127.0.0.1:${h.dot}`,
      WARREN_METRICS_LISTEN: 'off',
      WARREN_UPDATE_CHECK: 'off',
      WARREN_TELEMETRY: 'off',
      ...h.env,
    };
    const child = spawn(bin, [], { env, cwd: dataDir, stdio: ['ignore', fd, fd] });
    let exited = false;
    child.on('exit', () => (exited = true));
    procs.push({ child, fd, dataDir, exited: () => exited });
    hosts[name] = { url: `https://127.0.0.1:${h.web}`, dns: `127.0.0.1:${h.dns}`, dataDir, logFile, exited: () => exited };
    // node needs the controller up to join
    if (name === 'dns1') await waitUp(hosts.dns1.url + '/api/auth/config', 'dns1', () => exited, logFile);
  }
  await waitUp(hosts.dns3.url + '/api/setup', 'dns3', hosts.dns3.exited, hosts.dns3.logFile);

  const stop = async () => {
    for (const p of procs) if (!p.exited()) p.child.kill('SIGTERM');
    for (let i = 0; i < 50 && procs.some((p) => !p.exited()); i++) await sleep(100);
    for (const p of procs) {
      if (!p.exited()) p.child.kill('SIGKILL');
      fs.closeSync(p.fd);
      fs.rmSync(p.dataDir, { recursive: true, force: true });
    }
  };
  return { hosts, stop };
}
