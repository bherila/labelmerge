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
  Characters outside Windows-1252 (for example CJK) print as `?`, and the page says which
  labels were affected.
- Signing in (OAuth 2 authorization code with PKCE, through the operator's identity provider)
  lets you save named lists to your account.

## How it is built

One [Cloudflare Worker](https://developers.cloudflare.com/workers/) with static assets:

| Path | Served by |
| --- | --- |
| everything except below | static files from `dist/client` (the React app), never invoking the Worker |
| `/auth/login`, `/auth/callback`, `/auth/logout` | `worker/auth.ts`: sign-in, a signed `__Host-` session cookie |
| `/api/me`, `/api/lists[/:id]` | `worker/index.ts`, `worker/lists.ts`: saved lists in [D1](https://developers.cloudflare.com/d1/) |
| hourly cron | `worker/tombstones.ts`: deletes the lists of people deleted at the identity provider |

The label logic (`src/lib/parser.ts`, `layout.ts`, `sheets.ts`) is shared by the on-screen preview
and the PDF renderer (`src/lib/pdf.ts`), and the Worker reuses it to validate saved settings.

Sessions are stateless: the cookie carries the provider subject, its credential generation and
recovery epoch, and is HMAC-signed. The Worker re-asks the provider whether the person is still
active at most every five minutes, and always before a write; a disabled, reset, deleted or
rolled-back identity ends the session. No name or email is stored server-side.

## Develop

Requires Node 24 and pnpm (the version in `package.json`).

```sh
pnpm install
cp .dev.vars.example .dev.vars     # sign-in stays hidden until the OAUTH_* values are set
pnpm db:migrate:local
pnpm dev                           # Vite + the Worker in the local workerd runtime
```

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
