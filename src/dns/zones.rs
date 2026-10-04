use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::str::FromStr;

use hickory_proto::rr::rdata::{NS, PTR, SOA};
use hickory_proto::rr::{Name, RData, Record, RecordType};

use crate::model::{State, UPSTREAM, ZoneMode};

pub struct ZoneIdx {
    pub name: String,
    pub apex: Name,
    // override mode, never NXDOMAIN/NODATA from here
    overrides: bool,
    soa: Record,
    names: HashMap<Name, HashMap<RecordType, Vec<Record>>>,
    // incl empty non-terminals
    exists: HashSet<Name>,
    upstream: HashSet<Name>,
}

#[derive(Default)]
pub struct Index {
    zones: HashMap<Name, ZoneIdx>,
    // Auto PTRs for reverse zones we don't host
    synth_ptr: HashMap<Name, Vec<Record>>,
}

#[derive(Debug)]
pub enum Local {
    // chase = where the CNAME chain leaves our zones
    Answer {
        zone: String,
        records: Vec<Record>,
        chase: Option<Name>,
    },
    NoData {
        zone: String,
        soa: Record,
        records: Vec<Record>,
    },
    NxDomain {
        zone: String,
        soa: Record,
        records: Vec<Record>,
    },
    Pass {
        zone: String,
        forced: bool,
    },
}

pub fn fqdn(s: &str) -> Name {
    let s = if s.ends_with('.') {
        s.to_string()
    } else {
        format!("{s}.")
    };
    Name::from_ascii(&s)
        .map(|n| n.to_lowercase())
        .unwrap_or_else(|_| Name::root())
}

// nibbles for v6
pub fn reverse_name(ip: IpAddr) -> Name {
    let s = match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            format!("{}.{}.{}.{}.in-addr.arpa.", o[3], o[2], o[1], o[0])
        }
        IpAddr::V6(v6) => {
            let mut s = String::with_capacity(72);
            for b in v6.octets().iter().rev() {
                s.push_str(&format!("{:x}.{:x}.", b & 0xf, b >> 4));
            }
            s.push_str("ip6.arpa.");
            s
        }
    };
    fqdn(&s)
}

impl Index {
    pub fn build(state: &State) -> Index {
        let default_ttl = state.settings.default_ttl;
        let mut idx = Index::default();
        for z in &state.zones {
            let apex = fqdn(&z.name);
            let soa = Record::from_rdata(
                apex.clone(),
                z.minimum_ttl.max(1),
                RData::SOA(SOA::new(
                    fqdn(&z.primary_ns),
                    fqdn(&z.admin_email),
                    z.serial,
                    z.refresh as i32,
                    z.retry as i32,
                    z.expire as i32,
                    z.minimum_ttl,
                )),
            );
            let overrides = z.mode == ZoneMode::Override;
            let mut zi = ZoneIdx {
                name: z.name.clone(),
                apex: apex.clone(),
                overrides,
                soa: soa.clone(),
                names: HashMap::new(),
                exists: HashSet::new(),
                upstream: HashSet::new(),
            };
            // Override zones get SOA/NS from the real servers
            if !overrides {
                zi.add(soa);
            }
            for r in &z.records {
                if r.rtype == UPSTREAM {
                    let name = fqdn(&z.fqdn(&r.name)).to_lowercase();
                    zi.mark_exists(&name);
                    zi.upstream.insert(name);
                    continue;
                }
                let Ok(rdata) = r.to_rdata() else { continue };
                let ttl = if r.ttl == 0 { default_ttl } else { r.ttl };
                zi.add(Record::from_rdata(fqdn(&z.fqdn(&r.name)), ttl, rdata));
            }
            let has_ns = zi
                .names
                .get(&apex)
                .is_some_and(|m| m.contains_key(&RecordType::NS));
            if !has_ns && !overrides {
                zi.add(Record::from_rdata(
                    apex.clone(),
                    3600,
                    RData::NS(NS(fqdn(&z.primary_ns))),
                ));
            }
            idx.zones.insert(apex, zi);
        }
        for z in &state.zones {
            for r in &z.records {
                if r.no_ptr || !matches!(r.rtype.as_str(), "A" | "AAAA") {
                    continue;
                }
                let Ok(ip) = IpAddr::from_str(&r.content) else {
                    continue;
                };
                if r.name.starts_with('*') {
                    continue;
                }
                let owner = reverse_name(ip);
                let ttl = if r.ttl == 0 { default_ttl } else { r.ttl };
                let ptr =
                    Record::from_rdata(owner.clone(), ttl, RData::PTR(PTR(fqdn(&z.fqdn(&r.name)))));
                match idx.zone_for_mut(&owner) {
                    Some(zi) => {
                        // manual PTR/CNAME wins, first record per address only
                        let taken = zi.names.get(&owner).is_some_and(|m| {
                            m.contains_key(&RecordType::PTR) || m.contains_key(&RecordType::CNAME)
                        });
                        if !taken {
                            zi.add(ptr);
                        }
                    }
                    None => {
                        let list = idx.synth_ptr.entry(owner).or_default();
                        if !list.iter().any(|p| p.data == ptr.data) {
                            list.push(ptr);
                        }
                    }
                }
            }
        }
        idx
    }

    fn zone_for_mut(&mut self, name: &Name) -> Option<&mut ZoneIdx> {
        let mut n = name.clone();
        loop {
            if self.zones.contains_key(&n) {
                return self.zones.get_mut(&n);
            }
            if n.is_root() {
                return None;
            }
            n = n.base_name();
        }
    }

    pub fn zone_for(&self, name: &Name) -> Option<&ZoneIdx> {
        let mut n = name.clone();
        loop {
            if let Some(z) = self.zones.get(&n) {
                return Some(z);
            }
            if n.is_root() {
                return None;
            }
            n = n.base_name();
        }
    }

    pub fn lookup(&self, qname: &Name, qtype: RecordType) -> Option<Local> {
        let mut name = qname.to_lowercase();
        let mut records: Vec<Record> = Vec::new();
        let mut zone_name = String::new();
        for _ in 0..10 {
            let Some(zone) = self.zone_for(&name) else {
                if qtype == RecordType::PTR
                    && let Some(ptrs) = self.synth_ptr.get(&name)
                {
                    records.extend(ptrs.iter().cloned());
                    return Some(Local::Answer {
                        zone: "auto PTR".into(),
                        records,
                        chase: None,
                    });
                }
                if records.is_empty() {
                    return None;
                }
                return Some(Local::Answer {
                    zone: zone_name,
                    records,
                    chase: Some(name),
                });
            };
            zone_name = zone.name.clone();
            if zone.is_upstream(&name) {
                return Some(zone.pass(zone_name, records, name, true));
            }
            let (set, owner_found) = match zone.names.get(&name) {
                Some(set) => (Some(set), true),
                None if zone.exists.contains(&name) => (None, true),
                None => (zone.wildcard_for(&name), false),
            };
            let Some(set) = set else {
                if zone.overrides {
                    return Some(zone.pass(zone_name, records, name, false));
                }
                if owner_found {
                    return Some(Local::NoData {
                        zone: zone_name,
                        soa: zone.soa.clone(),
                        records,
                    });
                }
                return Some(Local::NxDomain {
                    zone: zone_name,
                    soa: zone.soa.clone(),
                    records,
                });
            };
            let rename = |r: &Record| {
                let mut r = r.clone();
                r.name = name.clone();
                r
            };
            if qtype == RecordType::ANY {
                records.extend(set.values().flatten().map(rename));
                return Some(Local::Answer {
                    zone: zone_name,
                    records,
                    chase: None,
                });
            }
            if let Some(rs) = set.get(&qtype) {
                records.extend(rs.iter().map(rename));
                return Some(Local::Answer {
                    zone: zone_name,
                    records,
                    chase: None,
                });
            }
            if let Some(cn) = set.get(&RecordType::CNAME).and_then(|v| v.first()) {
                let target = match &cn.data {
                    RData::CNAME(t) => t.0.to_lowercase(),
                    _ => unreachable!(),
                };
                records.push(rename(cn));
                if records
                    .iter()
                    .filter(|r| r.record_type() == RecordType::CNAME)
                    .count()
                    > 8
                {
                    return Some(Local::Answer {
                        zone: zone_name,
                        records,
                        chase: None,
                    });
                }
                name = target;
                continue;
            }
            if zone.overrides {
                return Some(zone.pass(zone_name, records, name, false));
            }
            return Some(Local::NoData {
                zone: zone_name,
                soa: zone.soa.clone(),
                records,
            });
        }
        Some(Local::Answer {
            zone: zone_name,
            records,
            chase: None,
        })
    }
}

impl ZoneIdx {
    fn pass(&self, zone: String, records: Vec<Record>, name: Name, forced: bool) -> Local {
        if records.is_empty() {
            Local::Pass { zone, forced }
        } else {
            Local::Answer {
                zone,
                records,
                chase: Some(name),
            }
        }
    }

    fn is_upstream(&self, name: &Name) -> bool {
        if self.upstream.is_empty() {
            return false;
        }
        self.upstream.contains(name)
            || (!self.exists.contains(name)
                && self
                    .wildcard_name(name)
                    .is_some_and(|w| self.upstream.contains(&w)))
    }

    fn mark_exists(&mut self, name: &Name) {
        let mut n = name.clone();
        while n.num_labels() >= self.apex.num_labels() && self.exists.insert(n.clone()) {
            if n == self.apex {
                break;
            }
            n = n.base_name();
        }
    }

    fn add(&mut self, r: Record) {
        let name = r.name.to_lowercase();
        self.mark_exists(&name);
        self.names
            .entry(name)
            .or_default()
            .entry(r.record_type())
            .or_default()
            .push(r);
    }

    // RFC 4592 closest encloser
    fn wildcard_for(&self, name: &Name) -> Option<&HashMap<RecordType, Vec<Record>>> {
        self.names.get(&self.wildcard_name(name)?)
    }

    fn wildcard_name(&self, name: &Name) -> Option<Name> {
        let mut enc = name.base_name();
        while enc.num_labels() >= self.apex.num_labels() {
            if self.exists.contains(&enc) {
                return enc.prepend_label("*").ok();
            }
            enc = enc.base_name();
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Record as MRecord, State, Zone, normalize_record};

    fn state() -> State {
        let mut s = State::initial();
        let mut z = Zone::new("home.lan").unwrap();
        let mut rev = Zone::new("1.168.192.in-addr.arpa").unwrap();
        for (n, t, c) in [
            ("nas", "A", "192.168.1.10"),
            ("www", "CNAME", "nas.home.lan"),
            ("ext", "CNAME", "example.com"),
            ("*.dev", "A", "192.168.1.20"),
            ("a.b.deep", "A", "10.9.9.9"),
            ("v6", "AAAA", "fd00::5"),
        ] {
            let mut r = MRecord {
                name: n.into(),
                rtype: t.into(),
                content: c.into(),
                ..Default::default()
            };
            normalize_record(&z, &mut r).unwrap();
            z.records.push(r);
        }
        let mut manual = MRecord {
            name: "99".into(),
            rtype: "PTR".into(),
            content: "manual.home.lan".into(),
            ..Default::default()
        };
        normalize_record(&rev, &mut manual).unwrap();
        rev.records.push(manual);
        s.zones = vec![z, rev];
        s
    }

    #[test]
    fn answers() {
        let idx = Index::build(&state());
        match idx.lookup(&fqdn("NAS.home.lan"), RecordType::A).unwrap() {
            Local::Answer { records, chase, .. } => {
                assert_eq!(records.len(), 1);
                assert!(chase.is_none());
            }
            o => panic!("{o:?}"),
        }
        match idx.lookup(&fqdn("www.home.lan"), RecordType::A).unwrap() {
            Local::Answer { records, .. } => assert_eq!(records.len(), 2),
            o => panic!("{o:?}"),
        }
        match idx.lookup(&fqdn("ext.home.lan"), RecordType::A).unwrap() {
            Local::Answer { chase, .. } => assert_eq!(chase.unwrap(), fqdn("example.com")),
            o => panic!("{o:?}"),
        }
        assert!(matches!(
            idx.lookup(&fqdn("nas.home.lan"), RecordType::MX),
            Some(Local::NoData { .. })
        ));
        assert!(matches!(
            idx.lookup(&fqdn("missing.home.lan"), RecordType::A),
            Some(Local::NxDomain { .. })
        ));
        assert!(matches!(
            idx.lookup(&fqdn("deep.home.lan"), RecordType::A),
            Some(Local::NoData { .. })
        ));
        match idx
            .lookup(&fqdn("foo.dev.home.lan"), RecordType::A)
            .unwrap()
        {
            Local::Answer { records, .. } => assert_eq!(records[0].name, fqdn("foo.dev.home.lan")),
            o => panic!("{o:?}"),
        }
        assert!(idx.lookup(&fqdn("example.com"), RecordType::A).is_none());
        assert!(matches!(
            idx.lookup(&fqdn("home.lan"), RecordType::SOA),
            Some(Local::Answer { .. })
        ));
        assert!(matches!(
            idx.lookup(&fqdn("home.lan"), RecordType::NS),
            Some(Local::Answer { .. })
        ));
    }

    #[test]
    fn auto_ptr() {
        let idx = Index::build(&state());
        match idx
            .lookup(&fqdn("10.1.168.192.in-addr.arpa"), RecordType::PTR)
            .unwrap()
        {
            Local::Answer { records, .. } => {
                assert_eq!(records[0].data.to_string(), "nas.home.lan.")
            }
            o => panic!("{o:?}"),
        }
        assert!(matches!(
            idx.lookup(&fqdn("99.1.168.192.in-addr.arpa"), RecordType::PTR),
            Some(Local::Answer { .. })
        ));
        match idx
            .lookup(&reverse_name("10.9.9.9".parse().unwrap()), RecordType::PTR)
            .unwrap()
        {
            Local::Answer { records, .. } => {
                assert_eq!(records[0].data.to_string(), "a.b.deep.home.lan.")
            }
            o => panic!("{o:?}"),
        }
        assert!(
            idx.lookup(&reverse_name("fd00::5".parse().unwrap()), RecordType::PTR)
                .is_some()
        );
        assert!(matches!(
            idx.lookup(&fqdn("11.1.168.192.in-addr.arpa"), RecordType::PTR),
            Some(Local::NxDomain { .. })
        ));
    }

    fn override_state() -> State {
        let mut s = State::initial();
        let mut z = Zone::new("example.com").unwrap();
        z.mode = crate::model::ZoneMode::Override;
        for (n, t, c) in [
            ("@", "A", "10.0.0.1"),
            ("*", "A", "10.0.0.1"),
            ("mail", "CNAME", "webmail.other.net"),
            ("app", "CNAME", "backend.example.com"),
            ("txt", "TXT", "hello"),
        ] {
            let mut r = MRecord {
                name: n.into(),
                rtype: t.into(),
                content: c.into(),
                ..Default::default()
            };
            normalize_record(&z, &mut r).unwrap();
            z.records.push(r);
        }
        s.zones = vec![z];
        s
    }

    #[test]
    fn override_zone_answers_only_what_it_has() {
        let idx = Index::build(&override_state());
        let pass =
            |n: &str, t: RecordType| matches!(idx.lookup(&fqdn(n), t), Some(Local::Pass { .. }));
        assert!(matches!(
            idx.lookup(&fqdn("example.com"), RecordType::A),
            Some(Local::Answer { .. })
        ));
        assert!(matches!(
            idx.lookup(&fqdn("foo.example.com"), RecordType::A),
            Some(Local::Answer { .. })
        ));
        match idx
            .lookup(&fqdn("mail.example.com"), RecordType::A)
            .unwrap()
        {
            Local::Answer { chase, .. } => assert_eq!(chase.unwrap(), fqdn("webmail.other.net")),
            o => panic!("{o:?}"),
        }
        assert!(pass("example.com", RecordType::MX));
        assert!(pass("example.com", RecordType::TXT));
        assert!(pass("example.com", RecordType::SOA));
        assert!(pass("example.com", RecordType::NS));
        assert!(pass("example.com", RecordType::AAAA));
        assert!(pass("txt.example.com", RecordType::A));
        assert!(pass("foo.example.com", RecordType::AAAA));
        match idx
            .lookup(&fqdn("app.example.com"), RecordType::AAAA)
            .unwrap()
        {
            Local::Answer { records, chase, .. } => {
                assert_eq!(records.len(), 1);
                assert_eq!(chase.unwrap(), fqdn("backend.example.com"));
            }
            o => panic!("{o:?}"),
        }
    }

    #[test]
    fn override_zone_without_wildcard_passes_unknown_names() {
        let mut s = override_state();
        s.zones[0].records.retain(|r| r.name != "*");
        let idx = Index::build(&s);
        assert!(matches!(
            idx.lookup(&fqdn("foo.example.com"), RecordType::A),
            Some(Local::Pass { .. })
        ));
        assert!(matches!(
            idx.lookup(&fqdn("example.com"), RecordType::A),
            Some(Local::Answer { .. })
        ));
    }

    fn with_upstream(mut s: State, names: &[&str]) -> State {
        let z = &mut s.zones[0];
        for n in names {
            z.records.retain(|r| r.name != *n);
            let mut r = MRecord {
                name: (*n).into(),
                rtype: UPSTREAM.into(),
                content: "ignored".into(),
                ttl: 300,
                ..Default::default()
            };
            normalize_record(z, &mut r).unwrap();
            assert!(r.content.is_empty() && r.ttl == 0);
            z.records.push(r);
        }
        crate::model::validate_zone(z).unwrap();
        s
    }

    fn forced(idx: &Index, n: &str, t: RecordType) -> bool {
        matches!(
            idx.lookup(&fqdn(n), t),
            Some(Local::Pass { forced: true, .. })
        )
    }

    #[test]
    fn upstream_record_beats_wildcard_in_authoritative_zone() {
        let mut s = with_upstream(state(), &["cf.dev", "*.up"]);
        let mut r = MRecord {
            name: "to-cf".into(),
            rtype: "CNAME".into(),
            content: "cf.dev.home.lan".into(),
            ..Default::default()
        };
        normalize_record(&s.zones[0], &mut r).unwrap();
        s.zones[0].records.push(r);
        let idx = Index::build(&s);
        assert!(forced(&idx, "cf.dev.home.lan", RecordType::A));
        assert!(forced(&idx, "cf.dev.home.lan", RecordType::MX));
        assert!(matches!(
            idx.lookup(&fqdn("foo.dev.home.lan"), RecordType::A),
            Some(Local::Answer { .. })
        ));
        assert!(forced(&idx, "x.up.home.lan", RecordType::A));
        assert!(matches!(
            idx.lookup(&fqdn("up.home.lan"), RecordType::A),
            Some(Local::NoData { .. })
        ));
        match idx.lookup(&fqdn("to-cf.home.lan"), RecordType::A).unwrap() {
            Local::Answer { records, chase, .. } => {
                assert_eq!(records.len(), 1);
                assert_eq!(chase.unwrap(), fqdn("cf.dev.home.lan"));
            }
            o => panic!("{o:?}"),
        }
        assert!(matches!(
            idx.lookup(&fqdn("missing.home.lan"), RecordType::A),
            Some(Local::NxDomain { .. })
        ));
    }

    #[test]
    fn upstream_record_beats_wildcard_in_override_zone() {
        let idx = Index::build(&with_upstream(override_state(), &["cf01", "txt"]));
        assert!(forced(&idx, "cf01.example.com", RecordType::A));
        assert!(forced(&idx, "cf01.example.com", RecordType::AAAA));
        assert!(forced(&idx, "txt.example.com", RecordType::TXT));
        assert!(matches!(
            idx.lookup(&fqdn("other.example.com"), RecordType::A),
            Some(Local::Answer { .. })
        ));
    }

    #[test]
    fn upstream_record_must_be_alone() {
        let mut s = with_upstream(state(), &["cf"]);
        let z = &mut s.zones[0];
        let mut r = MRecord {
            name: "cf".into(),
            rtype: "A".into(),
            content: "10.0.0.1".into(),
            ..Default::default()
        };
        normalize_record(z, &mut r).unwrap();
        z.records.push(r);
        assert!(crate::model::validate_zone(z).is_err());
    }
}
