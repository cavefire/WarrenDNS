// pretends to be dns2 sending reports (with its client cert) full of old counters + log entries
// ALPN name is what makes the controller ask for the client cert
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';

function post(url, body, cert, key) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'POST', cert, key, rejectUnauthorized: false, ALPNProtocols: ['warrendns-cluster/1'], headers: { 'content-type': 'application/json' } }, (res) => {
      res.resume();
      res.statusCode < 300 ? resolve() : reject(new Error(`report: ${res.statusCode}`));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

// shape of a day: quiet at night, a bump at lunch, most in the evening
function day(date) {
  const h = date.getHours() + date.getMinutes() / 60;
  return 0.15 + 0.5 * Math.exp(-((h - 12.5) ** 2) / 8) + 0.85 * Math.exp(-((h - 20.5) ** 2) / 6);
}

const LIVE_PER_MINUTE = 600;

function bucket(minute, total) {
  const blocked = Math.round(total * (0.17 + Math.random() * 0.06));
  const cached = Math.round(total * (0.42 + Math.random() * 0.08));
  const local = Math.round(total * 0.07);
  const forwarded = Math.round(total * 0.02);
  const errors = Math.random() < 0.3 ? 1 : 0;
  const upstream = Math.max(0, total - blocked - cached - local - forwarded - errors);
  return { minute, total, blocked, cached, local, forwarded, upstream, errors };
}

export function report(controller, node, { logs = [], buckets = [] }) {
  const dir = path.join(node.dataDir, 'tls');
  const { dataDir: _, ...status } = node;
  return post(controller + '/cluster/v1/report', { node: status, logs, buckets }, fs.readFileSync(path.join(dir, 'cert.pem')), fs.readFileSync(path.join(dir, 'key.pem')));
}

export async function backfill(controller, node, untilMinute) {
  const scale = LIVE_PER_MINUTE / day(new Date(untilMinute * 60_000));
  const buckets = [];
  for (let minute = untilMinute - 24 * 60 + 1; minute < untilMinute; minute++) {
    buckets.push(bucket(minute, Math.round(day(new Date(minute * 60_000)) * scale * (0.9 + Math.random() * 0.2))));
  }
  await report(controller, node, { buckets });
}

// first real minute is partial and the current one isn't done yet, both show up as a dip
export async function topUp(controller, node, series, fromMinute) {
  const now = Math.floor(Date.now() / 60_000);
  const buckets = [];
  for (let minute = fromMinute; minute <= now; minute++) {
    const have = series.find((b) => b.minute === minute)?.total ?? 0;
    const missing = Math.round(LIVE_PER_MINUTE * (0.9 + Math.random() * 0.2)) - have;
    if (missing > 0) buckets.push(bucket(minute, missing));
  }
  if (buckets.length) await report(controller, node, { buckets });
}
