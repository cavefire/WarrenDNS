//! What a caller may do. Global permissions sit on users and API tokens,
//! zone permissions come from the groups they are in.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Permission {
    // everything but users and zones: settings, filtering, TLS, nodes, backups
    ClusterAdmin,
    // read all of it, the query log included, and every zone
    ClusterViewer,
    // users, API tokens, groups and single sign-on
    UserAdmin,
    // create zones and manage every zone
    ZoneAdmin,
}

impl Permission {
    pub fn label(self) -> &'static str {
        match self {
            Permission::ClusterAdmin => "Cluster admin",
            Permission::ClusterViewer => "Cluster viewer",
            Permission::UserAdmin => "User admin",
            Permission::ZoneAdmin => "Zone admin",
        }
    }
}

// ordered: a higher level includes the lower ones
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ZoneLevel {
    // the zone and its records
    View,
    // add, change and delete records, import
    Edit,
    // the zone's settings too, and deleting it
    Manage,
}

impl ZoneLevel {
    pub fn label(self) -> &'static str {
        match self {
            ZoneLevel::View => "view",
            ZoneLevel::Edit => "edit",
            ZoneLevel::Manage => "manage",
        }
    }
}

// what the old admin role could do, for migrations and the break-glass account
pub fn admin_set() -> BTreeSet<Permission> {
    [
        Permission::ClusterAdmin,
        Permission::UserAdmin,
        Permission::ZoneAdmin,
    ]
    .into()
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Perms {
    #[serde(rename = "permissions")]
    pub global: BTreeSet<Permission>,
    // zone id -> highest level any of the caller's groups grants
    pub zones: BTreeMap<String, ZoneLevel>,
}

impl Perms {
    pub fn has(&self, p: Permission) -> bool {
        self.global.contains(&p)
            || (p == Permission::ClusterViewer && self.global.contains(&Permission::ClusterAdmin))
    }

    pub fn zone(&self, id: &str) -> Option<ZoneLevel> {
        if self.has(Permission::ZoneAdmin) {
            return Some(ZoneLevel::Manage);
        }
        let from_groups = self.zones.get(id).copied();
        if self.has(Permission::ClusterViewer) {
            return Some(from_groups.unwrap_or(ZoneLevel::View).max(ZoneLevel::View));
        }
        from_groups
    }

    // grants nothing at all, an SSO sign-in like that is refused
    pub fn is_empty(&self) -> bool {
        self.global.is_empty() && self.zones.is_empty()
    }

    pub fn grant_zones(&mut self, zones: &BTreeMap<String, ZoneLevel>) {
        for (id, l) in zones {
            let e = self.zones.entry(id.clone()).or_insert(*l);
            *e = (*e).max(*l);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn perms(global: &[Permission], zones: &[(&str, ZoneLevel)]) -> Perms {
        Perms {
            global: global.iter().copied().collect(),
            zones: zones.iter().map(|(z, l)| (z.to_string(), *l)).collect(),
        }
    }

    impl Perms {
        fn can_zone(&self, id: &str, need: ZoneLevel) -> bool {
            self.zone(id).is_some_and(|l| l >= need)
        }
    }

    #[test]
    fn levels_and_implications() {
        use Permission::*;
        use ZoneLevel::*;
        let none = perms(&[], &[]);
        assert!(none.is_empty());
        assert_eq!(none.zone("a"), None);

        let admin = perms(&[ClusterAdmin], &[]);
        assert!(admin.has(ClusterViewer));
        assert!(!admin.has(ZoneAdmin));
        assert_eq!(admin.zone("a"), Some(View));

        let viewer = perms(&[ClusterViewer], &[("a", Edit)]);
        assert_eq!(viewer.zone("a"), Some(Edit));
        assert_eq!(viewer.zone("b"), Some(View));
        assert!(!viewer.can_zone("b", Edit));

        let zones = perms(&[ZoneAdmin], &[]);
        assert!(zones.can_zone("anything", Manage));
        assert!(!zones.has(ClusterViewer));

        let group = perms(&[], &[("a", View)]);
        assert!(group.can_zone("a", View));
        assert!(!group.can_zone("a", Edit));
        assert_eq!(group.zone("b"), None);

        let mut p = perms(&[], &[("a", Manage)]);
        p.grant_zones(&[("a".to_string(), View), ("b".to_string(), Edit)].into());
        assert_eq!(p.zone("a"), Some(Manage));
        assert_eq!(p.zone("b"), Some(Edit));
    }

    #[test]
    fn serialized_names() {
        assert_eq!(
            serde_json::to_string(&Permission::ClusterAdmin).unwrap(),
            "\"cluster_admin\""
        );
        assert_eq!(
            serde_json::to_string(&ZoneLevel::Manage).unwrap(),
            "\"manage\""
        );
        let p = perms(&[Permission::ZoneAdmin], &[("z1", ZoneLevel::Edit)]);
        assert_eq!(
            serde_json::to_value(&p).unwrap(),
            serde_json::json!({"permissions": ["zone_admin"], "zones": {"z1": "edit"}})
        );
    }
}
