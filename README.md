# Self-hosted Cloud Clipboard for Moqi IME

Your input method is your device's most privileged software. Every sentence you
type, draft you delete, and snippet you copy passes through it. A vendor's
cloud clipboard stores those fragments in the vendor's account system.

This repo takes that back: an open-source IME (**Moqi**, built on the Rime
engine, Windows + Android) syncing its text clipboard to **your own**
Cloudflare Worker + D1 database. No vendor account, no telemetry, no credit
card, free tier is plenty.

> **Hand this repo to your agent and let it do the work for you.**
> Point your coding agent at this README and ask it to deploy. Everything it
> needs is below.

Full tutorial with the privacy reasoning (Chinese): [TUTORIAL.zh-CN.md](TUTORIAL.zh-CN.md)

## How it works

```
Moqi (Windows) ──┐
                 ├── HTTPS + Basic auth ──> Cloudflare Worker (WebDAV shim) ──> D1 (text)
Moqi (Android) ──┘
```

Moqi's cloud clipboard speaks plain WebDAV. Auditing its Windows and Android
source shows it uses exactly five methods — `PROPFIND`, `MKCOL`, `PUT`,
`GET`, `DELETE` — plus Basic auth on every request. No locking, no chunked
uploads. Each clipboard entry is stored as a small text file at
`moqi-input-method/clip/<md5>.txt`, max 32 KB, directories auto-created.

Cloudflare has no native WebDAV, and R2 requires a credit card. For text
only, a Worker pretending to be WebDAV in front of D1 is enough. The shim in
`src/index.js` implements exactly the subset Moqi needs and nothing more.
Its request sequence was simulated against a prototype: 14/14 checks passed.

## Deploy

Prerequisites: a free Cloudflare account, Node.js, Wrangler
(`npm i -g wrangler`, then `wrangler login`).

```bash
# 1. Create the database and note the database_id it prints
wrangler d1 create moqi-clip

# 2. Create tables
wrangler d1 execute moqi-clip --remote --file=schema.sql

# 3. Configure: copy the example and fill in your database_id
cp wrangler.toml.example wrangler.toml

# 4. Set a dedicated username/password (long, unique — never reuse one)
wrangler secret put WEBDAV_USER
wrangler secret put WEBDAV_PASS

# 5. Ship it
wrangler deploy
```

Optionally bind your own subdomain in `wrangler.toml` (see the example);
otherwise the `workers.dev` URL works.

## Configure Moqi

Same settings on Windows and Android:

| Setting | Value |
|---|---|
| WebDAV URL | `https://clip.example.com/` (keep the trailing slash) |
| Username / password | the dedicated pair from step 4 |
| Directory | default `/moqi-input-method/`, leave as is |
| Sync interval | default 10s; 3s or 1s if you want it snappier |

- **Windows**: tray icon → Settings → Cloud Clipboard → fill in, enable.
  Copy anywhere to upload; `Ctrl+0` pulls the cloud list.
- **Android**: Moqi Settings → Cloud Clipboard → same values, enable.
  Note: Android only lets the IME read the clipboard while its window is
  visible, so uploads happen then. That's an OS restriction, not a bug.

User-dictionary sync rides the same endpoint under `dict/`. Dictionary files
can be larger than clipboard entries; raise `MAX_BODY` in `src/index.js` if
sync fails on size.

## Verify

```bash
# No credentials -> 401
curl -i -X PROPFIND https://clip.example.com/

# With credentials -> 207 Multi-Status
curl -i -u USER:PASS -X PROPFIND -H "Depth: 0" https://clip.example.com/
```

Then copy text on one device, wait one sync interval, and pull it up on the
other. Check the D1 `files` table to confirm only expected entries are stored.

## The honest privacy boundary

No marketing, read this part:

- **Moqi does no client-side encryption.** Text is stored as plaintext in
  your D1. Cloudflare, as infrastructure provider, could theoretically
  access it — but it is your account and your database, and nobody is
  building an advertising profile from it.
- **Never copy passwords, API keys, or seed phrases through it.** It is for
  ordinary text moving between your devices. Use a password manager's
  autofill instead of copy-paste for secrets.
- Use **HTTPS only**. Moqi accepts `http://`; that would send your password
  and clipboard in the clear. Don't.
- The password is the only door. Make it long, unique, generated.
- Purge old entries periodically. Moqi shows the latest 40, but older files
  remain in D1 until deleted. Clipboard history does not need archaeology;
  the longer it sits, the larger the exposure.
- Don't publish your subdomain. Consider rate limiting to blunt password
  guessing if the address ever leaks.
- Want zero third parties? Run the same WebDAV logic on a home machine and
  reach it over Tailscale. Data never leaves the house; the cost is an
  always-on machine and a VPN hop.

## What you get back

- An IME that doesn't phone home
- A clipboard that never enters a vendor account
- Data under your name, deletable anytime

The cost is a bit of setup, and one rule: secrets never get copied.

## License

MIT. Moqi IME itself is a separate open-source project
([gaboolic/moqi-ime](https://github.com/gaboolic/moqi-ime)); this repo only
contains the WebDAV shim and deployment docs.
