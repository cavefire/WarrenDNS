use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

const WINDOW: Duration = Duration::from_secs(15 * 60);
const FREE: usize = 5;
const FIRST_LOCK: Duration = Duration::from_secs(30);
const MAX_LOCK: Duration = Duration::from_secs(15 * 60);
// random usernames would fill memory otherwise
const MAX_KEYS: usize = 10_000;

#[derive(Default)]
struct Entry {
    failures: Vec<Instant>,
    locked_until: Option<Instant>,
}

#[derive(Default)]
pub struct LoginLimiter {
    entries: Mutex<HashMap<String, Entry>>,
}

// v6 clients usually get a whole /64
pub fn ip_key(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => format!("ip:{v4}"),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => format!("ip:{v4}"),
            None => {
                let s = v6.segments();
                format!("ip:{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
            }
        },
    }
}

pub fn user_key(username: &str) -> String {
    format!("user:{}", username.trim().to_lowercase())
}

impl LoginLimiter {
    pub fn check(&self, keys: &[String], now: Instant) -> Result<(), Duration> {
        let entries = self.entries.lock();
        let wait = keys
            .iter()
            .filter_map(|k| entries.get(k)?.locked_until)
            .filter(|until| *until > now)
            .map(|until| until - now)
            .max();
        match wait {
            Some(w) => Err(w),
            None => Ok(()),
        }
    }

    pub fn failed(&self, keys: &[String], now: Instant) {
        let mut entries = self.entries.lock();
        if entries.len() >= MAX_KEYS {
            entries.retain(|_, e| {
                e.locked_until.is_some_and(|u| u > now)
                    || e.failures.last().is_some_and(|t| now - *t < WINDOW)
            });
        }
        for k in keys {
            if entries.len() >= MAX_KEYS && !entries.contains_key(k) {
                continue;
            }
            let e = entries.entry(k.clone()).or_default();
            e.failures.retain(|t| now - *t < WINDOW);
            e.failures.push(now);
            if e.failures.len() > FREE {
                let n = (e.failures.len() - FREE - 1).min(10) as u32;
                e.locked_until = Some(now + (FIRST_LOCK * 2u32.pow(n)).min(MAX_LOCK));
            }
        }
    }

    pub fn succeeded(&self, keys: &[String]) {
        let mut entries = self.entries.lock();
        for k in keys {
            entries.remove(k);
        }
    }
}

pub fn wait_secs(d: Duration) -> u64 {
    (d.as_secs() + u64::from(d.subsec_nanos() > 0)).max(1)
}

pub fn wait_text(d: Duration) -> String {
    let s = wait_secs(d);
    if s < 60 {
        format!("{s} second{}", if s == 1 { "" } else { "s" })
    } else {
        let m = s.div_ceil(60);
        format!("{m} minute{}", if m == 1 { "" } else { "s" })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_after_five_failures_and_grows() {
        let l = LoginLimiter::default();
        let keys = [ip_key("192.0.2.7".parse().unwrap()), user_key("Admin")];
        let t0 = Instant::now();
        for i in 0..5 {
            assert!(l.check(&keys, t0).is_ok(), "attempt {i}");
            l.failed(&keys, t0);
        }
        assert!(l.check(&keys, t0).is_ok());
        l.failed(&keys, t0);
        assert_eq!(l.check(&keys, t0), Err(Duration::from_secs(30)));
        let t1 = t0 + Duration::from_secs(31);
        assert!(l.check(&keys, t1).is_ok());
        l.failed(&keys, t1);
        assert_eq!(l.check(&keys, t1), Err(Duration::from_secs(60)));
        let mut t = t1;
        for _ in 0..20 {
            l.failed(&keys, t);
            t += Duration::from_secs(1);
        }
        assert!(l.check(&keys, t).unwrap_err() <= MAX_LOCK);
    }

    #[test]
    fn username_and_address_count_separately() {
        let l = LoginLimiter::default();
        let now = Instant::now();
        for i in 0..6 {
            let ip: IpAddr = format!("192.0.2.{i}").parse().unwrap();
            l.failed(&[ip_key(ip), user_key("admin")], now);
        }
        assert!(l.check(&[user_key("ADMIN ")], now).is_err());
        assert!(
            l.check(
                &[ip_key("192.0.2.9".parse().unwrap()), user_key("maria")],
                now
            )
            .is_ok()
        );
        let ip = ip_key("198.51.100.1".parse().unwrap());
        for i in 0..6 {
            l.failed(&[ip.clone(), user_key(&format!("u{i}"))], now);
        }
        assert!(l.check(&[ip, user_key("someone")], now).is_err());
    }

    #[test]
    fn old_failures_expire_and_success_clears() {
        let l = LoginLimiter::default();
        let keys = [user_key("admin")];
        let t0 = Instant::now();
        for _ in 0..5 {
            l.failed(&keys, t0);
        }
        let later = t0 + WINDOW + Duration::from_secs(1);
        l.failed(&keys, later);
        assert!(l.check(&keys, later).is_ok());
        for _ in 0..5 {
            l.failed(&keys, later);
        }
        assert!(l.check(&keys, later).is_err());
        l.succeeded(&keys);
        assert!(l.check(&keys, later).is_ok());
    }

    #[test]
    fn ipv6_counts_per_64() {
        assert_eq!(
            ip_key("2001:db8:1:2::5".parse().unwrap()),
            ip_key("2001:db8:1:2:ffff::1".parse().unwrap())
        );
        assert_eq!(ip_key("::ffff:192.0.2.1".parse().unwrap()), "ip:192.0.2.1");
    }

    #[test]
    fn wait_texts() {
        assert_eq!(wait_text(Duration::from_secs(1)), "1 second");
        assert_eq!(wait_text(Duration::from_secs(30)), "30 seconds");
        assert_eq!(wait_text(Duration::from_secs(61)), "2 minutes");
    }
}
