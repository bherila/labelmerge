# labelmerge

Turn a list of addresses into a print-ready PDF for Avery label sheets. Live at
<https://labelmerge.vxcv.com>.

- Paste rows from a spreadsheet, a CSV/TSV file, or address blocks separated by blank lines.
- Supported sheets: Avery 5160/8160, 5161/8161, 5162/8162, 5163/8163/48163 and 5164 (US Letter).
- Live preview, font size with automatic shrink-to-fit, vertical alignment, bold first line,
  skipping labels already used on a partial sheet, and repeating the first label (return
  addresses).
- A calibration sheet to check printer alignment on plain paper first.
- **Your addresses never leave your browser** unless you sign in and save a list. The PDF is
  made in the page, with [pdf-lib](https://pdf-lib.js.org/), using the standard Helvetica fonts.
  When a label has characters Helvetica lacks, the page fetches [Noto Sans](https://fonts.google.com/noto/specimen/Noto+Sans)
  (SIL Open Font License 1.1, served from this site) and embeds it, so Latin, Greek, Cyrillic and
  Vietnamese print. Anything Noto Sans lacks too (for example CJK) prints as `?`, and the page
  says which labels were affected.
- Signing in (OAuth 2 authorization code with PKCE, through the operator's identity provider)
  lets you keep lists of up to 1,000 addresses: edit, tick and untick addresses for a print,
  search, add more by pasting, rename, copy, delete and download as CSV.
- Lists can be shared, by email address, with up to 25 people who can view or edit. Nobody is
  emailed: the owner sends the link, and the list appears for whoever signs in with that
  address, provided the identity provider has verified it. Members can leave; only the owner
  can delete.

## How it is built

One [Cloudflare Worker](https://developers.cloudflare.com/workers/) with static assets:

| Path | Served by |
| --- | --- |
| everything except below | static files from `dist/client` (the React app), never invoking the Worker |
| `/auth/login`, `/auth/callback`, `/auth/logout` | `worker/auth.ts`: sign-in, a signed `__Host-` session cookie |
| `/api/me`, `/api/lists[/:id[/copy]]` | `worker/index.ts`, `worker/lists.ts`, `worker/store.ts`: lists in [D1](https://developers.cloudflare.com/d1/) |
| `/api/lists/:id/members[/:memberId]` | `worker/members.ts`: sharing |
| hourly cron | `worker/tombstones.ts`: deletes the lists, memberships and name of people deleted at the identity provider |

The label logic (`src/lib/parser.ts`, `layout.ts`, `sheets.ts`) is shared by the on-screen preview
and the PDF renderer (`src/lib/pdf.ts`), and the Worker reuses it to validate saved settings.

A list is one D1 row holding its entries as a JSON array. Every change, in the browser and on
the server, is a list of operations applied by `src/lib/entries.ts`: add, update, remove or move
an entry, rename, change the layout. Each entry carries a revision, so edits by two people to
different addresses merge, while a stale edit to the same address is refused with the current
list. Writes are compare-and-swap on the list's version, and the operations are kept in
`list_changes` with a full copy of the entries every 20 versions.

Sessions are stateless: the cookie carries the provider subject, its credential generation and
recovery epoch, and is HMAC-signed. The Worker re-asks the provider whether the person is still
active at most every five minutes, and always before a write; a disabled, reset, deleted or
rolled-back identity ends the session. The provider's name and email for each person who
signs in are kept (table `people`) to show who owns and changed a list, and are deleted with
the person.

## Develop

Requires Node 24 and pnpm (the version in `package.json`).

```sh
pnpm install
cp .dev.vars.example .dev.vars     # sign-in stays hidden until the OAUTH_* values are set
pnpm db:migrate:local
pnpm dev                           # Vite + the Worker in the local workerd runtime
```

To try sign-in and lists locally, run `pnpm dev:provider` in another terminal and uncomment
the three `OAUTH_*` lines in `.dev.vars`. `scripts/dev-provider.mjs` is a stand-in identity
provider on `127.0.0.1:8788` that lets you sign in as one of a few made-up people. The Worker
accepts a plain-HTTP issuer only when both it and the app run on loopback.

Checks: `pnpm type-check`, `pnpm test` (Vitest; the Worker tests run against SQLite with the real
migrations and a mocked provider), `pnpm build`.

After changing `wrangler.jsonc`, run `pnpm cf-typegen` to regenerate `worker/worker-configuration.d.ts`.

## Deploy

GitHub Actions deploys every push to `main` (`.github/workflows/deploy.yml`): checks, D1
migrations, then `wrangler deploy`. It needs, in the `production` environment, the secrets
`CLOUDFLARE_API_TOKEN` (Workers Scripts, D1 and the zone's Workers Routes, edit) and
`CLOUDFLARE_ACCOUNT_ID`, and the repository variable `DEPLOY_ENABLED=true`.

Worker secrets, set once with `wrangler secret put <NAME>`:

| Secret | |
| --- | --- |
| `OAUTH_ISSUER` | the identity provider's issuer origin |
| `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` | a confidential authorization-code client whose redirect URI is `<APP_URL>/auth/callback` |
| `SESSION_SECRET` | at least 32 random characters; rotating it signs everyone out |

The provider client must be allowed to call the provider's identity-status and tombstone
reconciliation endpoints with its client credentials.
