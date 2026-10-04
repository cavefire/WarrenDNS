use std::num::NonZeroUsize;
use std::time::{Duration, Instant};

use hickory_proto::op::{Message, ResponseCode};
use hickory_proto::rr::{Name, RData, RecordType};
use lru::LruCache;
use parking_lot::Mutex;

#[derive(Clone, Hash, PartialEq, Eq)]
pub struct Key {
    pub name: Name,
    pub qtype: RecordType,
}

struct Entry {
    msg: Message,
    stored: Instant,
    expires: Instant,
}

pub struct Cache {
    inner: Mutex<LruCache<Key, Entry>>,
}

const MAX_TTL: u32 = 86_400;

impl Cache {
    pub fn new(size: usize) -> Cache {
        Cache {
            inner: Mutex::new(LruCache::new(NonZeroUsize::new(size.max(1)).unwrap())),
        }
    }

    pub fn resize(&self, size: usize) {
        self.inner
            .lock()
            .resize(NonZeroUsize::new(size.max(1)).unwrap());
    }

    pub fn len(&self) -> usize {
        self.inner.lock().len()
    }

    pub fn clear(&self) {
        self.inner.lock().clear();
    }

    pub fn get(&self, key: &Key) -> Option<Message> {
        let mut c = self.inner.lock();
        let now = Instant::now();
        let e = c.get(key)?;
        if now >= e.expires {
            c.pop(key);
            return None;
        }
        let age = now.duration_since(e.stored).as_secs() as u32;
        let mut msg = e.msg.clone();
        for r in msg
            .answers
            .iter_mut()
            .chain(msg.authorities.iter_mut())
            .chain(msg.additionals.iter_mut())
        {
            r.ttl = r.ttl.saturating_sub(age);
        }
        Some(msg)
    }

    pub fn put(&self, key: Key, msg: &Message, neg_cap: Option<u32>) {
        let Some(ttl) = cache_ttl(msg, neg_cap) else {
            return;
        };
        if ttl == 0 {
            return;
        }
        let now = Instant::now();
        self.inner.lock().put(
            key,
            Entry {
                msg: msg.clone(),
                stored: now,
                expires: now + Duration::from_secs(ttl as u64),
            },
        );
    }
}

// negative answers use SOA minimum, RFC 2308
pub fn cache_ttl(msg: &Message, neg_cap: Option<u32>) -> Option<u32> {
    match msg.metadata.response_code {
        ResponseCode::NoError | ResponseCode::NXDomain => {}
        _ => return None,
    }
    if msg.metadata.truncation {
        return None;
    }
    let positive = msg.metadata.response_code == ResponseCode::NoError && !msg.answers.is_empty();
    if positive {
        return msg
            .answers
            .iter()
            .map(|r| r.ttl)
            .min()
            .map(|t| t.min(MAX_TTL));
    }
    let soa_ttl = msg
        .authorities
        .iter()
        .find_map(|r| match &r.data {
            RData::SOA(soa) => Some(r.ttl.min(soa.minimum)),
            _ => None,
        })
        .unwrap_or(30);
    let mut ttl = soa_ttl.min(3600);
    if let Some(cap) = neg_cap {
        ttl = ttl.min(cap);
    }
    Some(ttl)
}
