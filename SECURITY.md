# Security

Please don't open a public issue for security problems. Report them privately through
[GitHub's vulnerability reporting](https://github.com/cavefire/WarrenDNS/security/advisories/new)
(_Security_ tab → _Report a vulnerability_).

Include what you found, the version (shown on the _Nodes_ page) and how to reproduce it. You'll get an answer
within a few days. Once a fix is released, the advisory is published and you're credited unless you'd rather not be.

## Supported versions

Only the latest release gets security fixes. The built-in updater installs them, see
[Updates](https://docs.warrendns.net/docs/updates).

## Scope

Things we'd like to hear about, for example:

- getting into the web interface or API without valid credentials, or doing more than your role allows
- anything that lets a node or a client on the network take over the controller or another node
- cache poisoning, or answers to clients outside the allowed networks
- leaking secrets such as API tokens, join tokens, private keys or password hashes

A DNS server that is reachable from the internet on purpose, weak admin passwords and denial of service by
flooding the server with queries are out of scope.
