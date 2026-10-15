---
title: Users and access
---

# Users and access

You sign in to the web interface on the controller, with a local account or through single sign-on (OpenID Connect). Scripts use API tokens. Users, password hashes, tokens and the single sign-on secret stay on the controller and never go to the nodes.

## Roles

There are two roles:

| Role | Shown as | Can |
| --- | --- | --- |
| `admin` | Admin | see and change everything, manage users and tokens, approve and remove nodes, start updates, restore backups |
| `viewer` | Read-only | see the configuration, the query log, the audit log and the nodes, use the lookup tool and download a backup |

Pages that list users and API tokens are only for admins.

## Local users

Manage local accounts under _Users & API tokens → Local users_. _Add user_ asks for a username, a password and a role. Passwords need at least 10 characters. _Edit_ changes the role or sets a new password (leave it empty to keep the old one); the user is then signed out everywhere. _Delete_ removes the account and signs it out right away.

A sign-in lasts 12 hours. Sessions are kept in memory, so restarting the controller signs everyone out.

### The admin account

The `admin` account is the break-glass account: it can't be deleted and always stays an admin. Like all local users it can only sign in while password sign-in is on. You choose its password in the setup wizard. If you forget it, set `WARREN_ADMIN_PASSWORD` on the controller and restart it: the password is set again at every start while the variable is there. `WARREN_ADMIN_PASSWORD_FILE` reads it from a file.

A controller that is set up with `WARREN_ROLE=controller` and without `WARREN_ADMIN_PASSWORD` creates `admin` with a random password on its first start and writes it to the log once.

## API tokens

Create tokens under _Users & API tokens → API tokens_ with _Create token_: a name that says where the token is used, and a role. The token (it starts with `wdns_`) is shown once. Copy it then: only a hash of it is stored.

Send it as `Authorization: Bearer <token>`, see [API](./api.md). The list shows when each token was last used, updated at most every 5 minutes. _Revoke_ makes a token stop working at once.

## Single sign-on

WarrenDNS signs users in with any OpenID Connect provider, e.g. Authentik, Keycloak or Microsoft Entra ID. Admins set it up in the web interface under _Users & API tokens → Single sign-on_. The settings are kept on the controller only, like users and tokens, and changes take effect at once, without a restart.

### Set it up

1. At the provider, create an OpenID Connect application (a "confidential" client with the authorization code flow). Note its issuer URL, client ID and client secret.
2. In WarrenDNS, open _Users & API tokens_ and turn on _Single sign-on_.
3. Enter the _Issuer URL_, the _Client ID_ and the _Client secret_. _Name on the sign-in button_ is optional: with `Authentik` the button reads _Sign in with Authentik_.
4. Check the _Redirect URL_. It is filled in from _Controller address for browsers_ on _TLS certificates_ if that is set, otherwise from the address you opened the interface with, e.g. `https://dns1.example.lan:8443/api/auth/oidc/callback`. It must be the address of the controller as the browser sees it, followed by `/api/auth/oidc/callback`. Copy it and register exactly this URL at the provider.
5. Enter the admin groups and the viewer groups, see [Roles from groups](#roles-from-groups). If the provider puts the groups under another claim than `groups`, change _Groups claim_.
6. Click _Save_. WarrenDNS reads the provider's discovery document (`<issuer>/.well-known/openid-configuration`) before it saves anything. If that fails, the error is shown and nothing is saved.
7. Sign out and use _Sign in with …_ on the sign-in page to try it.

The client secret is never shown again and no API returns it: the card only says whether one is set. Leave the field empty to keep the stored secret. Every change is in the audit log, without the secret.

WarrenDNS asks for the scopes `openid`, `profile`, `email` and `groups`, and uses PKCE. To turn single sign-on off, switch it off and save; password sign-in is then on again.

### Roles from groups

The role is decided at every sign-in from the groups in the ID token:

1. A user in one of the admin groups is an admin.
2. Otherwise, a user in one of the viewer groups gets read-only access.
3. Otherwise, with _Anyone who signs in is a viewer_ on, the user gets read-only access.
4. Everyone else is refused with "not in an allowed group".

_Anyone who signs in is a viewer_ is off by default: with no viewer groups, only members of the admin groups get in. Turn it on only if everyone your provider can sign in may see the DNS configuration.

The user name shown in the interface and the audit log is the `preferred_username` claim, or the email address, or the subject. Single sign-on users don't appear under _Local users_.

### Password sign-in

Once single sign-on works, an admin can switch off _Password sign-in_ on the same card. Only an admin who signed in through single sign-on can do that, so you can't lock yourself out with a provider that doesn't work. While it is off:

- the sign-in page only shows _Sign in with …_,
- the API refuses password sign-in and setting passwords, also for `admin`,
- local users who are signed in with a password are signed out,
- API tokens keep working.

Turning single sign-on off, or saving settings whose discovery document can't be read, turns password sign-in back on.

If the provider is down and nobody can sign in, set `WARREN_LOCAL_LOGIN=on` on the controller and restart it. Password sign-in then works whatever the switch says, the controller logs a warning at start, and the card shows a notice. Remove the variable once single sign-on works again. See [Troubleshooting](./troubleshooting.md#locked-out).

## Sign-in limits

Wrong passwords slow down further attempts. 5 failed sign-ins within 15 minutes from one address, or for one user name, are free. The next failure blocks sign-ins from that address or for that user name for 30 seconds, every further failure for twice as long as the one before, up to 15 minutes. The answer is `429 Too Many Requests` with a message that says how long to wait. A successful sign-in clears the count. Failed single sign-on attempts count for the address too.

## Audit log

Every change is recorded under _Audit log_ with the user, the time, the object and the values before and after. Changes made with a token show up as `token:<name>`.
