---
title: Updates
---

# Updates

The controller looks for new releases on GitHub every 6 hours. When a host runs an older version, the sidebar says so and the _Nodes_ page marks it with the new version number. The refresh button on the _Cluster members_ card looks for a release right away.

Update a single host with the arrow button in its row or _Update to v…_ in its details, or all of them at once with _Update all_. A host that can't update from the web interface has the button greyed out: hover it for the reason, its details link to the instructions for its install method.

How a host updates depends on how it was installed:

| Installed as | What the update does |
| --- | --- |
| deb package (apt) | runs `apt-get install --only-upgrade warrendns`, the package restarts WarrenDNS |
| rpm package (dnf) | runs `dnf upgrade warrendns`, the package restarts WarrenDNS |
| standalone binary | downloads the release for its architecture from GitHub, checks it against the release's `SHA256SUMS`, replaces its executable and restarts |
| Docker | nothing, it only shows that there is an update, see [below](#docker) |

Starting an update needs the Cluster admin permission. The controller asks the nodes through the cluster connection, so a node needs no open port for it. A host that updates stops answering DNS for a few seconds while the others keep answering. When the controller updates itself, the web interface is gone for a few seconds and comes back with the new version.

_Update all_ updates the controller last. If you update hosts one by one, keep that order too, so clients always have a host that answers.

Pre-releases are only offered when the controller already runs a pre-release. A node that is older than the controller can be updated to the controller's version even without a new release.

If an update fails, the host's version shows _Update failed_; hover it or open the host's details for the reason.

## Packages

The package's service runs as an unprivileged user and can't run apt or dnf itself. It asks `warrendns-update.service` instead, a small service that runs as root and only upgrades the `warrendns` package (`/usr/lib/warrendns/update.sh`). `warrendns-update.path` starts it when WarrenDNS creates `/run/warrendns/update`.

The package installs the version that is in the [package repository](./installation/packages.md) you added: the stable one or, with `testing`, the pre-releases too. If the repository doesn't have the new version yet, the update fails with that message. The update service writes the reason of a failed update to `/run/warrendns-update/failed`, a directory only root can write to, and the _Nodes_ page shows it. The full log is in `journalctl -u warrendns-update`.

To turn off updates from the web interface:

```sh
sudo systemctl mask --now warrendns-update.path
```

That stays off across upgrades of the package. `sudo systemctl unmask warrendns-update.path && sudo systemctl enable --now warrendns-update.path` turns it on again. `apt upgrade` and `dnf upgrade` update WarrenDNS either way.

## Standalone binary

The binary replaces itself, so the user it runs as needs write access to the directory it is in. If it can't write there, or the file has capabilities set with `setcap` (they would be lost on the new file) and WarrenDNS doesn't run as root, the _Nodes_ page says so and you replace the file by hand.

## Docker

A container can't update its own image. Pull the new one and recreate the container:

```sh
docker compose pull && docker compose up -d     # Docker Compose
docker pull ghcr.io/cavefire/warrendns:latest   # docker run: then remove and start the container again
```

The data stays in the volume.

## Turning off the check

`WARREN_UPDATE_CHECK=off` on the controller stops looking for new releases; WarrenDNS then never contacts GitHub. Nodes don't look for releases themselves, so the variable only matters on the controller. Nodes can still be updated to the controller's version.
