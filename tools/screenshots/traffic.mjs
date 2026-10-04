// demo only listens on 127.0.0.1 so no real queries from LAN IPs. asks the lookup API with the
// device as client instead, gives the same answer/status/block reason
const LOCAL = ['nas.home.lan', 'proxmox.home.lan', 'homeassistant.home.lan', 'printer.home.lan', 'grafana.home.lan', 'cloud.home.lan', 'router.home.lan', 'gitlab.lab.home.lan', 'argocd.apps.lab.home.lan', 'git.example.com'];
const COMMON = [
  'www.google.com',
  'fonts.gstatic.com',
  'www.youtube.com',
  'i.ytimg.com',
  'www.wikipedia.org',
  'www.apple.com',
  'icloud.com',
  'time.apple.com',
  'www.amazon.com',
  'cdn.jsdelivr.net',
  'update.googleapis.com',
];
const ADS = [
  'doubleclick.net',
  'ad.doubleclick.net',
  'googleadservices.com',
  'pagead2.googlesyndication.com',
  'www.google-analytics.com',
  'connect.facebook.net',
  'app-measurement.com',
  'adservice.google.com',
  'bat.bing.com',
  'scorecardresearch.com',
];

export const DEVICES = {
  laptop: { ip: '10.10.10.101', rate: 3, extra: ['github.com', 'api.github.com', 'crates.io', 'registry.npmjs.org', 'news.ycombinator.com', 'www.reddit.com', 'open.spotify.com'], ads: 0.15, local: 0.25 },
  phone: { ip: '10.10.10.102', rate: 2, extra: ['graph.instagram.com', 'www.instagram.com', 'web.whatsapp.com', 'open.spotify.com', 'mask.icloud.com'], ads: 0.3, local: 0.08 },
  tablet: { ip: '10.10.10.70', rate: 1.5, extra: ['www.youtube.com', 'youtubei.googleapis.com', 'tiktok.com', 'www.roblox.com', 'www.minecraft.net'], ads: 0.35, local: 0.02 },
  tv: { ip: '10.10.10.150', rate: 1, extra: ['netflix.com', 'api-global.netflix.com', 'telemetry.example-tv.com'], ads: 0.25, local: 0.05 },
  work: { ip: '10.10.10.120', rate: 2, extra: ['outlook.office365.com', 'login.microsoftonline.com', 'teams.microsoft.com', 'dc01.corp.example.com', 'fs.corp.example.com'], ads: 0.1, local: 0.05 },
  guest: { ip: '10.10.50.23', rate: 0.7, extra: ['www.instagram.com', 'www.netflix.com', 'open.spotify.com'], ads: 0.3, local: 0 },
};

// demo forwarders point at made-up servers
const FORWARDED = { 'dc01.corp.example.com': '10.0.0.10', 'fs.corp.example.com': '10.0.0.15' };

const pick = (a) => a[Math.floor(Math.random() * a.length)];

function namesOf(d) {
  return [...new Set([...LOCAL, ...COMMON, ...ADS, ...d.extra])];
}

export async function learn(call) {
  const jobs = [];
  for (const [device, d] of Object.entries(DEVICES)) {
    for (const name of namesOf(d)) for (const type of ['A', 'AAAA']) jobs.push({ device, client: d.ip, name, type });
  }
  const out = {};
  const work = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const key = `${j.device} ${j.name} ${j.type}`;
      if (FORWARDED[j.name]) {
        out[key] = { status: 'forwarded', rcode: 'No Error', answer: j.type === 'A' ? FORWARDED[j.name] : '', reason: '', upstream: '10.0.0.10' };
        continue;
      }
      try {
        const r = await call('POST', '/api/lookup', { name: j.name, type: j.type, client: j.client });
        const blocked = r.steps?.map((s) => (typeof s === 'string' ? s : s.detail ?? '')).find((s) => /blocked by/.test(s));
        const answer = r.answers
          .filter((a) => ['A', 'AAAA', 'CNAME', 'PTR'].includes(a.type))
          .map((a) => a.data.replace(/\.$/, ''))
          .slice(0, 6)
          .join(', ');
        out[key] = { status: r.status, rcode: r.rcode, answer, reason: blocked ? blocked.replace(/^.*blocked by /, '') : '', upstream: r.status === 'upstream' ? 'Cloudflare (DoH)' : '' };
      } catch {
        /* upstream didn't answer, skip */
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, work));
  return out;
}

const DURATION = { local: [40, 200], blocked: [30, 150], cached: [20, 120], forwarded: [1500, 6000], upstream: [7000, 45000], error: [2000000, 2000000], refused: [20, 60] };

export function entries(templates, minutes, nodes = ['dns1', 'dns2']) {
  const now = Date.now();
  const out = [];
  const seen = new Set();
  for (const [device, d] of Object.entries(DEVICES)) {
    const node = pick(nodes);
    const count = Math.round(d.rate * 60 * minutes * 0.25);
    const times = Array.from({ length: count }, () => now - Math.random() * minutes * 60_000).sort((a, b) => a - b);
    for (const t of times) {
      const r = Math.random();
      const name = r < d.local ? pick(LOCAL) : r < d.local + d.ads ? pick(ADS) : Math.random() < 0.5 ? pick(d.extra) : pick(COMMON);
      const type = Math.random() < 0.6 ? 'A' : 'AAAA';
      const tpl = templates[`${device} ${name} ${type}`];
      if (!tpl) continue;
      let status = tpl.status;
      // second time it comes from cache
      const k = `${node} ${name} ${type}`;
      if (status === 'upstream' && seen.has(k) && Math.random() < 0.8) status = 'cached';
      seen.add(k);
      const [lo, hi] = DURATION[status] ?? [100, 1000];
      out.push({
        time: new Date(t).toISOString(),
        node,
        client: d.ip,
        name,
        type,
        status,
        rcode: tpl.rcode,
        answer: tpl.answer,
        reason: tpl.reason,
        upstream: status === 'upstream' ? tpl.upstream : status === 'forwarded' ? tpl.upstream : '',
        duration_us: Math.round(lo + Math.random() * (hi - lo)),
      });
    }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time));
}
