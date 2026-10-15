---
title: Setup wizard
---

# Setup wizard

A fresh host doesn't have a role yet. It only serves the setup wizard at `https://<host>:8443`, with a self-signed certificate your browser warns about.

![Setup wizard](/img/setup.png)

## The first host: create a cluster

1. Choose _Create a new cluster_.
2. Enter a _Server name_ (shown in the node list and the query log) and the password for the account `admin`, at least 10 characters.
3. The host restarts as the controller and you are taken to the sign-in page.

## Every other host: join the cluster

1. Choose _Join an existing cluster_.
2. Enter a _Server name_ of its own (not the controller's) and the _Address of the controller_, the address you open the controller's web interface with, e.g. `https://10.0.0.2:8443`.
3. _Continue on the controller_ takes you to the controller. Sign in and approve the request if both screens show the same two codes, one for each host.

The node then gets the configuration and answers DNS within a few seconds. From then on its web port sends browsers to the controller; you can change that per host, see [Nodes and protocols](./guides/nodes-and-protocols.md).

Then give the addresses of the hosts to your clients as DNS servers (DHCP option 6, or static). [First steps](./first-steps.md) goes on from here.

The role is saved in the database (`warren.db` in the data directory) together with the rest of the configuration. To run the wizard again, delete the database; that deletes the configuration too.

## Automated deployments

You can skip the wizard with environment variables.

For a node, `WARREN_ROLE=node`, `WARREN_CONTROLLER_URL` and the join token in `WARREN_JOIN_TOKEN` get it in without approval, unless another node already has its name. Without the token it waits until an admin approves it under _Nodes → Join requests_. Set `WARREN_CONTROLLER_FINGERPRINT` too, so the node checks that it talks to your controller; _Nodes → Add a node_ shows the fingerprint and the variables to copy. There's an example in [Docker Compose](./installation/docker-compose.md#nodes-without-the-wizard).

For the controller, `WARREN_ROLE=controller` does the same. Set `WARREN_ADMIN_PASSWORD` for a known `admin` password, and `WARREN_JOIN_TOKEN` if you want to choose the token yourself. Otherwise the controller makes one and keeps it in `join.token` in its data directory (`/data/join.token` in the container, `/var/lib/warrendns/join.token` for the packages, `data/join.token` for a binary). _Nodes → Add a node_ shows where it is.

All variables are listed under [Configuration](./configuration.md).
