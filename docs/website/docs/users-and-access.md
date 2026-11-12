---
title: Users and access
---

# Users and access

You sign in to the web interface on the controller, with a local account or through single sign-on (OpenID Connect). Scripts use API tokens. Users, password hashes, tokens and the single sign-on secret stay on the controller and never go to the nodes.

## Permissions and groups

What someone may do comes from two places:

- **Permissions** are global and set on each user and API token.
- **Groups** share single zones with their members, each with a level.

### Permissions

| Permission | Can |
| --- | --- |
| Cluster admin | change settings, forwarding, upstreams, filtering, TLS, nodes (approve, remove, update) and restore backups. Includes Cluster viewer. |
| Cluster viewer | see all of the above, the query log, the statistics, the nodes and the audit log, use the lookup tool, and view every zone |
| User admin | manage users, API tokens, groups and single sign-on, and read the audit log |
| Zone admin | create zones and manage every zone |

Permissions combine: a user with Cluster viewer and Zone admin can see the whole cluster and change every zone, but no settings. A user with none of them only sees the zones their groups share. The badge next to your name in the top bar sums up what you have; its tooltip lists it.

Downloading a backup needs Cluster admin, restoring one needs Cluster admin and Zone admin, since a backup holds every zone.

### Groups

Manage groups under _Users & groups → Groups_. A group has a name, an optional description, a list of zones, and its members: local users, API tokens and [groups of your identity provider](#permissions-and-groups-from-the-provider). Each zone gets one of three levels:

| Level | Can |
| --- | --- |
| View | see the zone and its records, export it |
| Edit | also add, change and delete records, and import |
| Manage | also change the zone's settings and delete the zone |

Someone in several groups gets the highest level any of them gives for a zone. Zones nobody shared with them don't exist for them: they don't show up in the list, and the API answers 404. Changes to groups apply at once, also to people who are signed in. A deleted zone leaves every group.

Groups only grant zones. Cluster viewer and Zone admin already reach every zone, so groups matter for everyone else.

## Your account

Click your name at the bottom of the sidebar to open _Your account_. It shows how you sign in, your permissions and groups, and every zone your groups share with you, with the level and the group it comes from.

Local users change their own password there: enter the current one and the new one twice. The new password needs at least 10 characters. Changing it signs you out in every other browser; this one stays signed in. Wrong current passwords count like failed sign-ins, see [Sign-in limits](#sign-in-limits). Single sign-on users change their password at their identity provider, and while password sign-in is turned off nobody can change a password.

## Local users

Manage local accounts under _Users & groups → Local users_. _Add user_ asks for a username, a password, the permissions and the groups. Passwords need at least 10 characters. _Edit_ changes permissions and groups, or sets a new password (leave it empty to keep the old one); a new password signs the user out everywhere. _Delete_ removes the account and signs it out right away.

A sign-in lasts 12 hours. Sessions are kept in memory, so restarting the controller signs everyone out.

### The admin account

The `admin` account is the break-glass account: it can't be deleted and always keeps Cluster admin, User admin and Zone admin. Like all local users it can only sign in while password sign-in is on. You choose its password in the setup wizard. If you forget it, set `WARREN_ADMIN_PASSWORD` on the controller and restart it: the password is set again at every start while the variable is there. `WARREN_ADMIN_PASSWORD_FILE` reads it from a file.

A controller that is set up with `WARREN_ROLE=controller` and without `WARREN_ADMIN_PASSWORD` creates `admin` with a random password on its first start and writes it to the log once.

## API tokens

Create tokens under _Users & groups → API tokens_ with _Create token_: a name that says where the token is used, its permissions and its groups, like a user. A token for one zone needs no permission, only a group that shares the zone with Edit. _Edit_ changes the permissions and groups of a token later. The token (it starts with `wdns_`) is shown once. Copy it then: only a hash of it is stored.

Send it as `Authorization: Bearer <token>`, see [API](./api.md). The list shows when each token was last used, updated at most every 5 minutes. _Revoke_ makes a token stop working at once.

## Single sign-on

WarrenDNS signs users in with any OpenID Connect provider, e.g. Authentik, Keycloak or Microsoft Entra ID. A user admin sets it up in the web interface under _Users & groups → Single sign-on_. The settings are kept on the controller only, like users and tokens, and changes take effect at once, without a restart.

### Set it up

1. At the provider, create an OpenID Connect application (a "confidential" client with the authorization code flow). Note its issuer URL, client ID and client secret.
2. In WarrenDNS, open _Users & groups_ and turn on _Single sign-on_.
3. Enter the _Issuer URL_, the _Client ID_ and the _Client secret_. _Name on the sign-in button_ is optional: with `Authentik` the button reads _Sign in with Authentik_.
4. Check the _Redirect URL_. It is filled in from _Controller address for browsers_ on _TLS certificates_ if that is set, otherwise from the address you opened the interface with, e.g. `https://dns1.example.lan:8443/api/auth/oidc/callback`. It must be the address of the controller as the browser sees it, followed by `/api/auth/oidc/callback`. Copy it and register exactly this URL at the provider.
5. Enter the provider groups for each permission, see [Permissions and groups from the provider](#permissions-and-groups-from-the-provider). If the provider puts the groups under another claim than `groups`, change _Groups claim_.
6. Click _Save_. WarrenDNS reads the provider's discovery document (`<issuer>/.well-known/openid-configuration`) before it saves anything. If that fails, the error is shown and nothing is saved.
7. Sign out and use _Sign in with …_ on the sign-in page to try it.

The client secret is never shown again and no API returns it: the card only says whether one is set. Leave the field empty to keep the stored secret. Every change is in the audit log, without the secret.

WarrenDNS asks for the scopes `openid`, `profile`, `email` and `groups`, and uses PKCE. To turn single sign-on off, switch it off and save; password sign-in is then on again.

### Permissions and groups from the provider

The groups in the ID token decide what a single sign-on user may do, again on every request, so a change in WarrenDNS applies at once:

- Under _Permissions from provider groups_, each permission has its own list of provider groups. Members of any of them get the permission.
- A WarrenDNS group with _Single sign-on groups_ counts everyone in those provider groups as a member and shares its zones with them.
- With _Anyone who signs in is a Cluster viewer_ on, everyone the provider signs in gets Cluster viewer.
- Someone who gets neither a permission nor a group is refused with "not in an allowed group".

_Anyone who signs in is a Cluster viewer_ is off by default. Turn it on only if everyone your provider can sign in may see the DNS configuration.

Settings from older versions with admin and viewer groups are converted on the first start: admin groups get Cluster admin, User admin and Zone admin, viewer groups get Cluster viewer.

The user name shown in the interface and the audit log is the `preferred_username` claim, or the email address, or the subject. Single sign-on users don't appear under _Local users_.

### Password sign-in

Once single sign-on works, a user admin can switch off _Password sign-in_ on the same card. Only a user admin who signed in through single sign-on can do that, so you can't lock yourself out with a provider that doesn't work. While it is off:

- the sign-in page only shows _Sign in with …_,
- the API refuses password sign-in and setting passwords, also for `admin`,
- local users who are signed in with a password are signed out,
- API tokens keep working.

Turning single sign-on off, or saving settings whose discovery document can't be read, turns password sign-in back on.

If the provider is down and nobody can sign in, set `WARREN_LOCAL_LOGIN=on` on the controller and restart it. Password sign-in then works whatever the switch says, the controller logs a warning at start, and the card shows a notice. Remove the variable once single sign-on works again. See [Troubleshooting](./troubleshooting.md#locked-out).

## Sign-in limits

Wrong passwords slow down further attempts. 5 failed sign-ins within 15 minutes from one address, or for one user name, are free. The next failure blocks sign-ins from that address or for that user name for 30 seconds, every further failure for twice as long as the one before, up to 15 minutes. The answer is `429 Too Many Requests` with a message that says how long to wait. A successful sign-in clears the count. Failed single sign-on attempts count for the address too.

## Upgrading from roles

Older versions had two roles. Updating converts them once: `admin` users and tokens get Cluster admin, User admin and Zone admin, `viewer` users and tokens get Cluster viewer. Nothing changes for them until you change their permissions.

## Audit log

Every change is recorded under _Audit log_ with the user, the time, the object and the values before and after, including changes to permissions and groups. Cluster viewers and user admins can read it. Changes made with a token show up as `token:<name>`.
