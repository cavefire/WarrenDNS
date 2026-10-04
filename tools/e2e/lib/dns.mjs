// hand rolled, node's resolver caches and hides the rcode
import dgram from 'node:dgram';

const TYPES = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33 };
const TYPE_NAMES = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, k]));
export const RCODES = ['NOERROR', 'FORMERR', 'SERVFAIL', 'NXDOMAIN', 'NOTIMP', 'REFUSED'];

function encodeName(name) {
  const parts = name.replace(/\.$/, '').split('.').filter(Boolean);
  const bufs = parts.map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p, 'ascii')]));
  return Buffer.concat([...bufs, Buffer.from([0])]);
}

function readName(buf, off) {
  const labels = [];
  let jumped = false;
  let end = off;
  for (let guard = 0; guard < 128; guard++) {
    const len = buf[off];
    if (len === 0) {
      if (!jumped) end = off + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (!jumped) end = off + 2;
      off = ((len & 0x3f) << 8) | buf[off + 1];
      jumped = true;
      continue;
    }
    labels.push(buf.toString('ascii', off + 1, off + 1 + len));
    off += 1 + len;
  }
  return [labels.join('.').toLowerCase(), end];
}

function question(buf) {
  const [name, off] = readName(buf, 12);
  return { name, type: buf.readUInt16BE(off), end: off + 4 };
}

function parse(buf) {
  const flags = buf.readUInt16BE(2);
  const counts = [4, 6].map((o) => buf.readUInt16BE(o));
  let off = 12;
  for (let i = 0; i < counts[0]; i++) off = readName(buf, off)[1] + 4;
  const answers = [];
  for (let i = 0; i < counts[1]; i++) {
    const [name, o] = readName(buf, off);
    const type = buf.readUInt16BE(o);
    const ttl = buf.readUInt32BE(o + 4);
    const len = buf.readUInt16BE(o + 8);
    const rd = o + 10;
    let data;
    if (type === TYPES.A) data = [...buf.subarray(rd, rd + 4)].join('.');
    else if (type === TYPES.CNAME || type === TYPES.NS || type === TYPES.PTR) data = readName(buf, rd)[0];
    else data = buf.subarray(rd, rd + len).toString('hex');
    answers.push({ name, type: TYPE_NAMES[type] ?? String(type), ttl, data });
    off = rd + len;
  }
  return { rcode: RCODES[flags & 0xf] ?? String(flags & 0xf), aa: !!(flags & 0x0400), answers };
}

export function query(server, name, type = 'A', timeoutMs = 3000) {
  const [host, port] = server.split(':');
  const id = Math.floor(Math.random() * 65535);
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0x0100, 2); // RD
  header.writeUInt16BE(1, 4);
  const q = Buffer.alloc(4);
  q.writeUInt16BE(TYPES[type], 0);
  q.writeUInt16BE(1, 2);
  const packet = Buffer.concat([header, encodeName(name), q]);
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      sock.close();
      reject(new Error(`no DNS answer from ${server} for ${name} ${type} within ${timeoutMs} ms`));
    }, timeoutMs);
    sock.on('message', (msg) => {
      if (msg.readUInt16BE(0) !== id) return;
      clearTimeout(timer);
      sock.close();
      try {
        resolve(parse(msg));
      } catch (e) {
        reject(e);
      }
    });
    sock.on('error', (e) => {
      clearTimeout(timer);
      sock.close();
      reject(e);
    });
    sock.send(packet, Number(port), host);
  });
}

export async function fakeUpstream(listen, address) {
  const [host, port] = listen.split(':');
  const sock = dgram.createSocket('udp4');
  const asked = [];
  sock.on('message', (msg, rinfo) => {
    try {
      const q = question(msg);
      asked.push(q.name);
      const header = Buffer.from(msg.subarray(0, 12));
      const isA = q.type === TYPES.A;
      header.writeUInt16BE(0x8180 | (msg.readUInt16BE(2) & 0x0100), 2); // QR, RA, keep RD
      header.writeUInt16BE(1, 4);
      header.writeUInt16BE(isA ? 1 : 0, 6);
      header.writeUInt16BE(0, 8);
      header.writeUInt16BE(0, 10);
      const parts = [header, msg.subarray(12, q.end)];
      if (isA) {
        const rr = Buffer.alloc(16);
        rr.writeUInt16BE(0xc00c, 0); // pointer to the question
        rr.writeUInt16BE(TYPES.A, 2);
        rr.writeUInt16BE(1, 4);
        rr.writeUInt32BE(5, 6);
        rr.writeUInt16BE(4, 10);
        address.split('.').forEach((o, i) => rr.writeUInt8(Number(o), 12 + i));
        parts.push(rr);
      }
      sock.send(Buffer.concat(parts), rinfo.port, rinfo.address);
    } catch {
      /* not a query we understand */
    }
  });
  await new Promise((resolve, reject) => {
    sock.once('error', reject);
    sock.bind(Number(port), host, resolve);
  });
  return { asked, close: () => sock.close() };
}
