use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, anyhow, bail};
use hickory_proto::op::Message;
use parking_lot::Mutex;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;

use crate::model::{Forwarder, Upstream};

const DOWN_FOR: Duration = Duration::from_secs(15);

pub fn tls_client_config(alpn: &[&[u8]]) -> rustls::ClientConfig {
    let roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let mut cfg = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    cfg.alpn_protocols = alpn.iter().map(|p| p.to_vec()).collect();
    cfg
}

enum Transport {
    Udp(SocketAddr),
    Tcp(SocketAddr),
    Tls {
        addr: SocketAddr,
        server_name: rustls::pki_types::ServerName<'static>,
        connector: TlsConnector,
        idle: Mutex<Vec<TlsStream<TcpStream>>>,
    },
    Https {
        url: String,
        client: reqwest::Client,
    },
}

pub struct Client {
    pub name: String,
    transport: Transport,
    down_until: Mutex<Option<Instant>>,
    pub queries: AtomicU64,
    pub errors: AtomicU64,
    // EWMA, us
    pub latency_us: AtomicU64,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct ClientStatus {
    pub name: String,
    pub queries: u64,
    pub errors: u64,
    pub latency_ms: f64,
    pub up: bool,
}

impl Client {
    pub fn from_upstream(u: &Upstream) -> anyhow::Result<Client> {
        let transport = match u.protocol.as_str() {
            "udp" => Transport::Udp(u.address.parse()?),
            "tcp" => Transport::Tcp(u.address.parse()?),
            "tls" => Transport::Tls {
                addr: u.address.parse()?,
                server_name: rustls::pki_types::ServerName::try_from(u.server_name.clone())
                    .context("TLS server name")?,
                connector: TlsConnector::from(Arc::new(tls_client_config(&[]))),
                idle: Mutex::new(Vec::new()),
            },
            "https" => Transport::Https {
                url: u.address.clone(),
                client: reqwest::Client::builder()
                    .tls_backend_preconfigured(tls_client_config(&[b"h2", b"http/1.1"]))
                    .pool_idle_timeout(Duration::from_secs(60))
                    .timeout(Duration::from_secs(10))
                    .build()?,
            },
            p => bail!("unknown protocol {p}"),
        };
        Ok(Client::new(&u.name, transport))
    }

    pub fn plain(addr: SocketAddr) -> Client {
        Client::new(&addr.to_string(), Transport::Udp(addr))
    }

    fn new(name: &str, transport: Transport) -> Client {
        Client {
            name: name.to_string(),
            transport,
            down_until: Mutex::new(None),
            queries: AtomicU64::new(0),
            errors: AtomicU64::new(0),
            latency_us: AtomicU64::new(0),
        }
    }

    pub fn is_up(&self) -> bool {
        self.down_until.lock().is_none_or(|t| Instant::now() >= t)
    }

    pub fn status(&self) -> ClientStatus {
        ClientStatus {
            name: self.name.clone(),
            queries: self.queries.load(Ordering::Relaxed),
            errors: self.errors.load(Ordering::Relaxed),
            latency_ms: self.latency_us.load(Ordering::Relaxed) as f64 / 1000.0,
            up: self.is_up(),
        }
    }

    pub async fn exchange(&self, req: &Message, timeout: Duration) -> anyhow::Result<Message> {
        self.queries.fetch_add(1, Ordering::Relaxed);
        let start = Instant::now();
        let res = tokio::time::timeout(timeout, self.exchange_inner(req))
            .await
            .unwrap_or_else(|_| Err(anyhow!("timeout after {timeout:?}")));
        match &res {
            Ok(resp) if resp.metadata.id == req.metadata.id => {
                *self.down_until.lock() = None;
                let us = start.elapsed().as_micros() as u64;
                let old = self.latency_us.load(Ordering::Relaxed);
                let new = if old == 0 { us } else { (old * 7 + us) / 8 };
                self.latency_us.store(new, Ordering::Relaxed);
            }
            _ => {
                self.errors.fetch_add(1, Ordering::Relaxed);
                *self.down_until.lock() = Some(Instant::now() + DOWN_FOR);
            }
        }
        let resp = res?;
        if resp.metadata.id != req.metadata.id {
            bail!("response id mismatch");
        }
        Ok(resp)
    }

    async fn exchange_inner(&self, req: &Message) -> anyhow::Result<Message> {
        let wire = req.to_vec()?;
        match &self.transport {
            Transport::Udp(addr) => {
                let resp = udp_exchange(*addr, &wire, req.metadata.id).await?;
                if resp.metadata.truncation {
                    return tcp_exchange(&mut TcpStream::connect(addr).await?, &wire).await;
                }
                Ok(resp)
            }
            Transport::Tcp(addr) => tcp_exchange(&mut TcpStream::connect(addr).await?, &wire).await,
            Transport::Tls {
                addr,
                server_name,
                connector,
                idle,
            } => {
                // reuse idle conn, if it's dead retry once with a new one
                let pooled = idle.lock().pop();
                if let Some(mut s) = pooled
                    && let Ok(resp) = tcp_exchange(&mut s, &wire).await
                {
                    idle.lock().push(s);
                    return Ok(resp);
                }
                let tcp = TcpStream::connect(addr).await?;
                tcp.set_nodelay(true).ok();
                let mut s = connector.connect(server_name.clone(), tcp).await?;
                let resp = tcp_exchange(&mut s, &wire).await?;
                let mut idle = idle.lock();
                if idle.len() < 4 {
                    idle.push(s);
                }
                Ok(resp)
            }
            Transport::Https { url, client } => {
                // id 0 per RFC 8484, better for http caches
                let mut m = req.clone();
                m.metadata.id = 0;
                let body = m.to_vec()?;
                let resp = client
                    .post(url)
                    .header("content-type", "application/dns-message")
                    .header("accept", "application/dns-message")
                    .body(body)
                    .send()
                    .await?
                    .error_for_status()?;
                let bytes = resp.bytes().await?;
                let mut msg = Message::from_vec(&bytes)?;
                msg.metadata.id = req.metadata.id;
                Ok(msg)
            }
        }
    }
}

async fn udp_exchange(addr: SocketAddr, wire: &[u8], id: u16) -> anyhow::Result<Message> {
    let bind: SocketAddr = if addr.is_ipv4() {
        "0.0.0.0:0".parse()?
    } else {
        "[::]:0".parse()?
    };
    let sock = UdpSocket::bind(bind).await?;
    sock.connect(addr).await?;
    sock.send(wire).await?;
    let mut buf = vec![0u8; 4096];
    loop {
        let n = sock.recv(&mut buf).await?;
        if let Ok(m) = Message::from_vec(&buf[..n])
            && m.metadata.id == id
        {
            return Ok(m);
        }
    }
}

pub async fn tcp_exchange<S: AsyncRead + AsyncWrite + Unpin>(
    s: &mut S,
    wire: &[u8],
) -> anyhow::Result<Message> {
    let mut out = Vec::with_capacity(wire.len() + 2);
    out.extend_from_slice(&(wire.len() as u16).to_be_bytes());
    out.extend_from_slice(wire);
    s.write_all(&out).await?;
    s.flush().await?;
    let len = s.read_u16().await? as usize;
    let mut buf = vec![0u8; len];
    s.read_exact(&mut buf).await?;
    Ok(Message::from_vec(&buf)?)
}

// if all are down we just try them all anyway
pub struct Group {
    pub clients: Vec<Arc<Client>>,
}

impl Group {
    pub fn upstreams(list: &[Upstream]) -> Group {
        let mut list: Vec<&Upstream> = list.iter().filter(|u| u.enabled).collect();
        list.sort_by_key(|u| u.priority);
        let clients = list
            .into_iter()
            .filter_map(|u| match Client::from_upstream(u) {
                Ok(c) => Some(Arc::new(c)),
                Err(e) => {
                    tracing::warn!("upstream {}: {e:#}", u.name);
                    None
                }
            })
            .collect();
        Group { clients }
    }

    pub fn forwarder(f: &Forwarder) -> Group {
        Group {
            clients: f
                .servers
                .iter()
                .filter_map(|s| s.parse().ok())
                .map(|a| Arc::new(Client::plain(a)))
                .collect(),
        }
    }

    pub async fn exchange(
        &self,
        req: &Message,
        timeout: Duration,
    ) -> anyhow::Result<(Message, Arc<Client>)> {
        if self.clients.is_empty() {
            bail!("no upstream servers configured");
        }
        let mut order: Vec<&Arc<Client>> = self.clients.iter().filter(|c| c.is_up()).collect();
        order.extend(self.clients.iter().filter(|c| !c.is_up()));
        let mut last = anyhow!("no servers");
        for c in order {
            match c.exchange(req, timeout).await {
                Ok(m) => return Ok((m, c.clone())),
                Err(e) => {
                    tracing::debug!("{} failed: {e:#}", c.name);
                    last = e.context(c.name.clone());
                }
            }
        }
        Err(last)
    }

    pub fn status(&self) -> Vec<ClientStatus> {
        self.clients.iter().map(|c| c.status()).collect()
    }
}
