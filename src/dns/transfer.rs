use std::net::SocketAddr;
use std::time::Duration;

use anyhow::{Context, anyhow, bail};
use futures::StreamExt;
use hickory_proto::op::{Edns, Message, MessageType, OpCode, Query, ResponseCode};
use hickory_proto::rr::{Name, RData, Record, RecordType};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};

const TIMEOUT: Duration = Duration::from_secs(5);

// host, host:port, ip, [ipv6]:port
pub async fn server_addr(server: &str) -> anyhow::Result<SocketAddr> {
    let s = server.trim();
    if s.is_empty() {
        bail!("enter the DNS server to read from");
    }
    if let Ok(a) = s.parse::<SocketAddr>() {
        return Ok(a);
    }
    if let Ok(ip) = s.parse::<std::net::IpAddr>() {
        return Ok(SocketAddr::new(ip, 53));
    }
    let with_port = if s
        .rsplit_once(':')
        .is_some_and(|(_, p)| p.parse::<u16>().is_ok())
    {
        s.to_string()
    } else {
        format!("{s}:53")
    };
    tokio::net::lookup_host(&with_port)
        .await
        .with_context(|| format!("cannot resolve {s}"))?
        .next()
        .ok_or_else(|| anyhow!("{s} has no address"))
}

fn query_msg(name: &Name, qtype: RecordType, recursion: bool) -> Message {
    let mut m = Message::new(rand::random(), MessageType::Query, OpCode::Query);
    m.metadata.recursion_desired = recursion;
    m.add_query(Query::query(name.clone(), qtype));
    let mut edns = Edns::new();
    edns.set_max_payload(1232);
    m.edns = Some(edns);
    m
}

async fn tcp_send(stream: &mut TcpStream, msg: &Message) -> anyhow::Result<()> {
    let wire = msg.to_vec()?;
    let mut out = (wire.len() as u16).to_be_bytes().to_vec();
    out.extend_from_slice(&wire);
    stream.write_all(&out).await?;
    Ok(())
}

async fn tcp_recv(stream: &mut TcpStream) -> anyhow::Result<Message> {
    let len = stream.read_u16().await? as usize;
    let mut buf = vec![0u8; len];
    stream.read_exact(&mut buf).await?;
    Ok(Message::from_vec(&buf)?)
}

pub async fn axfr(server: SocketAddr, zone: &Name) -> anyhow::Result<Vec<Record>> {
    let run = async {
        let mut stream = TcpStream::connect(server)
            .await
            .with_context(|| format!("connecting to {server}"))?;
        let mut q = query_msg(zone, RecordType::AXFR, false);
        q.edns = None;
        tcp_send(&mut stream, &q).await?;
        let mut records = Vec::new();
        let mut soas = 0;
        loop {
            let m = tcp_recv(&mut stream)
                .await
                .context("reading the transfer")?;
            if m.metadata.response_code != ResponseCode::NoError {
                bail!(
                    "the server refused the zone transfer ({})",
                    m.metadata.response_code
                );
            }
            if records.is_empty()
                && m.answers
                    .first()
                    .is_none_or(|r| r.record_type() != RecordType::SOA)
            {
                bail!("the server refused the zone transfer (no SOA at the start)");
            }
            for r in m.answers {
                if r.record_type() == RecordType::SOA {
                    soas += 1;
                    if soas == 2 {
                        return Ok(records);
                    }
                }
                records.push(r);
            }
            if records.len() > 200_000 {
                bail!("the zone is too large to import");
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(60), run)
        .await
        .map_err(|_| anyhow!("the zone transfer timed out"))?
}

async fn ask(server: SocketAddr, name: &Name, qtype: RecordType) -> anyhow::Result<Message> {
    let q = query_msg(name, qtype, true);
    let sock = UdpSocket::bind(if server.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    })
    .await?;
    sock.connect(server).await?;
    sock.send(&q.to_vec()?).await?;
    let mut buf = vec![0u8; 4096];
    let m = loop {
        let n = tokio::time::timeout(TIMEOUT, sock.recv(&mut buf))
            .await
            .map_err(|_| anyhow!("{server} did not answer"))??;
        if let Ok(m) = Message::from_vec(&buf[..n])
            && m.metadata.id == q.metadata.id
        {
            break m;
        }
    };
    if !m.metadata.truncation {
        return Ok(m);
    }
    let run = async {
        let mut stream = TcpStream::connect(server).await?;
        tcp_send(&mut stream, &q).await?;
        tcp_recv(&mut stream).await
    };
    tokio::time::timeout(TIMEOUT, run)
        .await
        .map_err(|_| anyhow!("{server} did not answer over TCP"))?
}

const COMMON: &[&str] = &[
    "www",
    "mail",
    "webmail",
    "smtp",
    "imap",
    "pop",
    "pop3",
    "mx",
    "mx1",
    "mx2",
    "ns",
    "ns1",
    "ns2",
    "ns3",
    "ftp",
    "sftp",
    "vpn",
    "remote",
    "rdp",
    "gateway",
    "gw",
    "router",
    "fw",
    "firewall",
    "proxy",
    "autodiscover",
    "autoconfig",
    "owa",
    "exchange",
    "lync",
    "lyncdiscover",
    "sip",
    "meet",
    "api",
    "app",
    "apps",
    "dev",
    "test",
    "staging",
    "stage",
    "beta",
    "demo",
    "portal",
    "admin",
    "login",
    "auth",
    "sso",
    "id",
    "accounts",
    "cloud",
    "files",
    "share",
    "drive",
    "nas",
    "backup",
    "git",
    "gitlab",
    "jenkins",
    "ci",
    "docs",
    "wiki",
    "help",
    "support",
    "status",
    "monitor",
    "grafana",
    "intranet",
    "blog",
    "shop",
    "store",
    "cdn",
    "static",
    "assets",
    "img",
    "images",
    "media",
    "m",
    "mobile",
    "news",
    "forum",
    "crm",
    "erp",
    "db",
    "sql",
    "ldap",
    "dc",
    "dc1",
    "dc2",
    "ad",
    "kms",
    "time",
    "ntp",
    "print",
    "printer",
    "voip",
    "pbx",
    "phone",
    "calendar",
    "chat",
    "matrix",
    "mqtt",
    "home",
    "office",
    "web",
    "web1",
    "web2",
    "server",
    "srv",
    "host",
    "k8s",
    "registry",
    "s3",
    "minio",
    "vault",
    "_dmarc",
    "_mta-sts",
    "mta-sts",
    "_smtp._tls",
    "_domainkey",
    "default._domainkey",
    "google._domainkey",
    "selector1._domainkey",
    "selector2._domainkey",
    "k1._domainkey",
    "mail._domainkey",
    "dkim._domainkey",
    "s1._domainkey",
    "s2._domainkey",
    "_acme-challenge",
    "_github-challenge",
    "_amazonses",
];

const COMMON_SRV: &[&str] = &[
    "_sip._tls",
    "_sip._tcp",
    "_sip._udp",
    "_sipfederationtls._tcp",
    "_autodiscover._tcp",
    "_imap._tcp",
    "_imaps._tcp",
    "_pop3s._tcp",
    "_submission._tcp",
    "_submissions._tcp",
    "_caldav._tcp",
    "_caldavs._tcp",
    "_carddav._tcp",
    "_carddavs._tcp",
    "_xmpp-client._tcp",
    "_xmpp-server._tcp",
    "_ldap._tcp",
    "_kerberos._tcp",
    "_kerberos._udp",
    "_kpasswd._tcp",
    "_gc._tcp",
    "_minecraft._tcp",
    "_matrix._tcp",
    "_vlmcs._tcp",
    "_h323cs._tcp",
    "_turn._udp",
    "_stun._udp",
];

// known = names we already have locally, query those too
pub async fn scan(server: SocketAddr, zone: &Name, known: &[Name]) -> anyhow::Result<Vec<Record>> {
    let soa = ask(server, zone, RecordType::SOA).await?;
    match soa.metadata.response_code {
        ResponseCode::NoError => {}
        ResponseCode::Refused => bail!("{server} refuses to answer for {zone}"),
        c => bail!("{server} answered {c} for {zone}"),
    }

    let label = |rel: &str| Name::from_ascii(format!("{rel}.{}", zone.to_ascii())).ok();
    let mut jobs: Vec<(Name, RecordType)> = Vec::new();
    for t in [
        RecordType::NS,
        RecordType::MX,
        RecordType::TXT,
        RecordType::A,
        RecordType::AAAA,
        RecordType::CAA,
    ] {
        jobs.push((zone.clone(), t));
    }
    let mut names: Vec<Name> = COMMON.iter().filter_map(|n| label(n)).collect();
    names.extend(known.iter().filter(|n| *n != zone).cloned());
    names.sort();
    names.dedup();
    for n in &names {
        let txt_only = n.iter().any(|l| l.starts_with(b"_"));
        let types: &[RecordType] = if txt_only {
            &[RecordType::TXT, RecordType::CNAME]
        } else {
            &[
                RecordType::A,
                RecordType::AAAA,
                RecordType::TXT,
                RecordType::MX,
            ]
        };
        jobs.extend(types.iter().map(|t| (n.clone(), *t)));
    }
    jobs.extend(
        COMMON_SRV
            .iter()
            .filter_map(|n| label(n))
            .map(|n| (n, RecordType::SRV)),
    );

    // wildcard check, otherwise we'd import the same record for every name
    let probe = label(&format!("wdns-probe-{:08x}", rand::random::<u32>()));
    let mut wildcard: Vec<Record> = Vec::new();
    if let Some(p) = &probe {
        for t in [
            RecordType::A,
            RecordType::AAAA,
            RecordType::CNAME,
            RecordType::TXT,
        ] {
            if let Ok(m) = ask(server, p, t).await {
                for mut r in m.answers.into_iter().filter(|r| r.name == *p) {
                    r.name = Name::from_ascii(format!("*.{}", zone.to_ascii()))
                        .unwrap_or_else(|_| zone.clone());
                    wildcard.push(r);
                }
            }
        }
    }
    let is_wild = |r: &Record| {
        wildcard
            .iter()
            .any(|w| w.record_type() == r.record_type() && w.data == r.data)
    };

    let results: Vec<(Name, anyhow::Result<Message>)> = futures::stream::iter(jobs)
        .map(|(n, t)| async move {
            let r = ask(server, &n, t).await;
            (n, r)
        })
        .buffer_unordered(16)
        .collect()
        .await;

    let mut out = wildcard.clone();
    for (n, res) in results {
        let Ok(m) = res else { continue };
        if m.metadata.response_code != ResponseCode::NoError {
            continue;
        }
        // Only records for the name we asked, CNAME targets only if we query them anyway
        for r in m.answers.into_iter().filter(|r| r.name == n) {
            if !wildcard.is_empty() && n != *zone && is_wild(&r) {
                continue;
            }
            if !out
                .iter()
                .any(|x| x.name == r.name && x.record_type() == r.record_type() && x.data == r.data)
            {
                out.push(r);
            }
        }
    }
    out.retain(|r| !matches!(r.data, RData::SOA(_)));
    Ok(out)
}
