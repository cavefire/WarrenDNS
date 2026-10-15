---
sidebar_position: 2
title: Docker Compose
---

# Docker Compose

## Prerequisites

The same as for [Docker](./docker.md#prerequisites) (a Linux host, one of the published platforms, free ports, a fixed IP address), plus Docker Compose v2, the `docker compose` command.

## One host per container

Every host gets the same image and the same compose file. This is `deploy/compose.yml` from the repository, with the published image:

```yaml
# Every host: controller or node is chosen in the setup wizard on first start
# (https://<host>:8443). The choice is kept in ./data/warren.db.
services:
  warrendns:
    image: ghcr.io/cavefire/warrendns
    restart: unless-stopped
    network_mode: host
    environment:
      # Bind DNS to the host's LAN address (avoids clashes with systemd-resolved on 127.0.0.53).
      WARREN_DNS_LISTEN: ${WARREN_DNS_LISTEN:-0.0.0.0:53}
      WARREN_TLS_SANS: ${WARREN_TLS_SANS:-}
    volumes:
      - ./data:/data
```

```sh
docker compose -f deploy/compose.yml up -d
```

`network_mode: host` matters: port 53 binds directly on the host's address and there's no docker proxy in the DNS path. It also covers port 853 for [DNS over TLS](../guides/dns-over-tls.md), there is nothing to publish. A firewall on the host still has to allow the [ports](./docker.md#running-it). Then open `https://<host>:8443` and go through the [setup wizard](../setup-wizard.md).

:::note

The compose files in `deploy/` use `image: warrendns:latest`, the name you get when you build the image yourself. Change it to `ghcr.io/cavefire/warrendns` to use the published image.

:::

## Updating

The web interface shows when there is a new release. Update a host with:

```sh
docker compose pull && docker compose up -d
```

See [Updates](../updates.md).

## Nodes without the wizard

`deploy/compose.node.yml` sets up a node through environment variables. Put `WARREN_CONTROLLER_URL` and the join token into `.env` next to it:

```yaml
services:
  warrendns:
    image: ghcr.io/cavefire/warrendns
    restart: unless-stopped
    network_mode: host
    environment:
      WARREN_ROLE: node
      WARREN_CONTROLLER_URL: ${WARREN_CONTROLLER_URL} # e.g. https://10.0.0.2:8443
      WARREN_JOIN_TOKEN: ${WARREN_JOIN_TOKEN:-}
      WARREN_CONTROLLER_FINGERPRINT: ${WARREN_CONTROLLER_FINGERPRINT:-} # Nodes page on the controller; trust on first use if empty
      WARREN_DNS_LISTEN: ${WARREN_DNS_LISTEN:-0.0.0.0:53}
    volumes:
      - ./data:/data
```

See [Automated deployments](../setup-wizard.md#automated-deployments) for how the token works.

Keep `./data` on nodes too: it holds the node's cluster certificate and its TLS key. A node that starts without them has to be admitted again and gets a new TLS certificate.

## Demo on one Docker host

The `docker-compose.yml` in the repository root starts a controller and one node on a single Docker host, configured by environment variables (no setup wizard). It builds the image from source:

```sh
echo "WARREN_JOIN_TOKEN=$(openssl rand -base64 32)" > .env
echo "WARREN_ADMIN_PASSWORD=change-me-please" >> .env
docker compose up -d --build
```

Open `https://localhost:8443` and log in as `admin`. Test with `dig @127.0.0.1 -p 5300 example.com` (controller) and `-p 5301` (node). DNS over TLS is published on 8530 (controller) and 8531 (node); turn it on under _Nodes → Protocols & web port_, then test with `kdig @127.0.0.1 -p 8530 +tls example.com`.

This is for trying it out. In production run one container per physical host as described above.
