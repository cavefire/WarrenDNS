import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // self-signed

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portFree(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
}

export async function startInstance({ bin, ports, outDir }) {
  if (!fs.existsSync(bin)) {
    throw new Error(`WarrenDNS binary not found at ${bin}. Build it first: npm run build (in tools/e2e), or set WARREN_BIN.`);
  }
  for (const p of [ports.web, ports.dot, ports.dns, ports.metrics]) {
    if (!(await portFree(p, '127.0.0.1'))) throw new Error(`port 127.0.0.1:${p} is in use, is an old test instance still running?`);
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'warrendns-e2e-'));
  const logFile = path.join(outDir, 'warrendns.log');
  const log = fs.openSync(logFile, 'w');

  // only our WARREN_* vars, not the ones from the shell
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('WARREN_')));
  Object.assign(env, {
    WARREN_DATA_DIR: dataDir,
    WARREN_NODE_NAME: 'e2e',
    WARREN_HTTP_LISTEN: `127.0.0.1:${ports.web}`,
    WARREN_DNS_LISTEN: `127.0.0.1:${ports.dns}`,
    WARREN_DOT_LISTEN: `127.0.0.1:${ports.dot}`,
    WARREN_METRICS_LISTEN: `127.0.0.1:${ports.metrics}`,
    WARREN_UPDATE_CHECK: 'off',
    WARREN_TELEMETRY: 'off',
    WARREN_LOG: 'info',
    NO_COLOR: '1',
  });
  const child = spawn(bin, [], { env, cwd: dataDir, stdio: ['ignore', log, log] });
  let exited = null;
  child.on('exit', (code, signal) => (exited = { code, signal }));

  const url = `https://127.0.0.1:${ports.web}`;
  const end = Date.now() + 30_000;
  for (;;) {
    if (exited) throw new Error(`WarrenDNS exited during start (${JSON.stringify(exited)}), see ${logFile}`);
    try {
      if ((await fetch(url + '/api/setup')).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > end) throw new Error(`WarrenDNS did not answer on ${url} within 30 s, see ${logFile}`);
    await sleep(200);
  }

  const stop = async () => {
    if (!exited) {
      child.kill('SIGTERM');
      for (let i = 0; i < 50 && !exited; i++) await sleep(100);
      if (!exited) child.kill('SIGKILL');
    }
    fs.closeSync(log);
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { url, dns: `127.0.0.1:${ports.dns}`, dot: ports.dot, dataDir, logFile, stop, exited: () => exited };
}

export function signCsr(dir, csrPem, name) {
  const f = (n) => path.join(dir, n);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '30', '-subj', '/O=E2E Test CA/CN=E2E Test CA', '-keyout', f('e2e-ca-key.pem'), '-out', f('e2e-ca.pem')], { stdio: 'pipe' });
  fs.writeFileSync(f('e2e.csr'), csrPem);
  fs.writeFileSync(f('e2e-ext.cnf'), `subjectAltName=DNS:${name}\n`);
  execFileSync('openssl', ['x509', '-req', '-in', f('e2e.csr'), '-CA', f('e2e-ca.pem'), '-CAkey', f('e2e-ca-key.pem'), '-CAcreateserial', '-days', '30', '-extfile', f('e2e-ext.cnf'), '-out', f('e2e-cert.pem')], { stdio: 'pipe' });
  const certPem = fs.readFileSync(f('e2e-cert.pem'), 'utf8');
  const der = Buffer.from(certPem.replace(/-----[^-]+-----|\s/g, ''), 'base64');
  const fingerprint = crypto.createHash('sha256').update(der).digest('hex');
  return { chainPem: certPem + fs.readFileSync(f('e2e-ca.pem'), 'utf8'), fingerprint };
}
