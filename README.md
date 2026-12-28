# labelmerge

Turn a list of addresses into labels for Avery sheets or a thermal printer, or design a single
label. Live at
<https://labelmerge.vxcv.com>.

- The home page (`/`) has a small working demo. The tool itself, **Quick labels**, is at `/quick`; links
  with addresses made for `/` still open it.
- Paste rows from a spreadsheet, a CSV/TSV file, or address blocks separated by blank lines.
- Choose **Return address labels** to design one label and repeat it
  across 1–100 sheets. Type the address, choose the stock, check the preview, set
  **Sheets**, then open or download the PDF. If the first sheet is partly used, enter how many
  labels are gone in **Skip labels on the first sheet**, counted left to right from the top; the
  diagram shows them in gray. Later sheets are printed in full. Sign in to save the design and
  stock together. Both numbers reset each time you open a design, and the skipped labels also
  reset when you change the stock. The designer uses the same font and artwork renderer as the
  single-label editor. Use Quick labels for more languages.
- Choose **Custom paper** in the return address designer for other rectangular grids. Enter paper
  and label sizes, left and top margins, row and column counts, and gaps between labels in inches.
  Paper can be up to 24″ per side, with up to 24 rows and 24 columns (256 labels total).
  Labels can be 0.5–8.5″ wide and 0.5–12″ tall.
- **Find an Avery template** searches US Letter and A4 layouts by product number, dimensions, paper
  or use: `8167`, `2 x 4`, `L7160`, `63.5 x 38.1`, `A4`, `round`. A4 sizes are in millimeters.
  The [Avery template catalog](https://www.avery.com/templates) lists compatible products.
  The same stock numbers work in Quick labels, saved lists and the MCP tools. `sheets_list`
  includes each product’s template family, grid and link to the designer.

  | Use, US Letter | Avery template families (labels per sheet) |
  | --- | --- |
  | Address | 5160 (30), 5161 (20), 5162 (14) |
  | Return address | 5167 (80), 5195 (60) |
  | Shipping | 5163 (10), 5164 (6), 5168 (4, portrait), 5126 (2) |
  | File folders, name badges, squares, full sheets | 5266 (30), 5395 (8), 22806 (12), 5165 (1) |
  | Round, by diameter | 1″: 6450 (63); 1½″: 94506 (20), 94091 (30); 1⅔″: 5293 (24); 2″: 22807 (12); 2½″: 22830 (9), 5294 (12); 3″: 94513 (6) |

  | Use, A4 | Avery products (labels per sheet) |
  | --- | --- |
  | Address | L7159 (24), L7160 (21), L7161 (18), L7162 (16), L7163 (14), L7164 (12), L7177 (12), L7173 (10) |
  | Return address | L7651 (65) |
  | Shipping | L7165 (8), L7166 (6), L7169 (4), L7168 (2), 3655 (2) |
  | Files | L7172 (18, ring binder), L7171 (4, lever arch) |
  | Multipurpose, full sheets | L7654 (40), 3474 (24), 3475 (24), 3427 (8), L7167 (1), 3478 (1) |
  | Round, by diameter | 40 mm: L3415, L7780 (24); 60 mm: L3416, L7106 (12); 63.5 mm: L7630, L7670 (12) |

  Text on a round label is centered and each line shrinks to the width of the circle at its height.
  Designs for round labels are cut off at the circle.

  Print a calibration sheet at **100% / Actual size** on plain paper of the same size and check all
  four corners (or the circles) against your stock. Recheck old printer offsets for the 5161–5164
  families. The second column now includes the 3/16″ gutter and fractional row heights keep their
  full precision. Full-width stock may extend beyond the printer’s printable area.
- **Thermal labels** from 2.25" × 1.25" to 4" × 6": download ZPL for Zebra-compatible printers, or
  a PDF with one label per page. The preview is drawn from the ZPL itself.
- **Single labels**: a visual editor for one-off labels such as storage boxes. Place text, Code 128
  barcodes, QR codes, boxes and lines on a standard or custom size, upright or sideways, then
  download ZPL or a PDF. Signed in, save up to 200 labels to your account; they are yours alone.
- **Upload ZPL**: open a `.zpl` file made elsewhere (up to 5 MB and 200 labels), page through its
  labels, print it as ZPL or PDF, and save it (up to 500 KB) next to your other labels.
- Live preview, font size with automatic shrink-to-fit, vertical alignment, bold first line,
  skipping labels already used on a partial sheet, and repeating the first label (return
  addresses).
- A calibration sheet to check printer alignment on plain paper first.
- Quick labels are temporary. **Remember this draft** keeps one snapshot in this browser
  across visits and sign-outs. Anyone using the same browser profile can see it. Later edits
  and quick links leave that snapshot alone until you choose **Update remembered draft**.
  **Forget draft** removes the saved copy and keeps the text on screen for this visit.
  An older automatic draft can be restored once on the first visit after upgrading.
- Pasting or importing in Quick labels keeps addresses in the browser unless you save a list.
  A background Web Worker creates the PDF with [pdf-lib](https://pdf-lib.js.org/) and
  standard Helvetica fonts.
  When a label has characters Helvetica lacks, the page fetches [Noto Sans](https://fonts.google.com/noto/specimen/Noto+Sans)
  (SIL Open Font License 1.1, served from this site) and embeds it. Only jobs with a bold first line load the bold font. Latin, Greek, Cyrillic and
  Vietnamese print. Anything Noto Sans lacks too (for example CJK) prints as `?`, and the page
  says which labels were affected.
- Signing in (OAuth 2 authorization code with PKCE, through the operator's identity provider)
  lets you keep lists of up to 1,000 addresses: edit, tick and untick addresses for a print,
  search, add more by pasting, rename, copy, delete and download as CSV.
- After signing in, use **Switch apps** in the header to open the full application
  directory or your account settings. Up to 12 shortcuts from your last sign-in
  appear when they fit in the session cookie. Opening the menu loads any custom
  icons from this site without contacting the other applications.
- Lists can be shared, by email address, with up to 25 people who can view or edit. Sharing
  itself emails nobody: the list appears for whoever signs in with that address, provided the
  identity provider has verified it. Members can leave; only the owner can delete.
- Someone who doesn't use labelmerge yet can be **invited** while sharing (or later, from the
  list's sharing panel). The identity provider decides who may invite and how many invitations
  they have left, emails the invitation, and admits the person to labelmerge when they accept it
  (see [Invitations](#invitations)).
- **AI assistants** can import, read, edit and share lists over [MCP](https://modelcontextprotocol.io/),
  and hand you links to print (see below).

## Personal Shippo connection

The optional **Shippo** link in the signed-in header opens `/settings/shippo`. Only the configured
subject can connect, replace a key or disconnect. Use a dedicated test key first. A live key has
purchase authority at Shippo. The Worker only reads transactions and downloads existing labels.
It does not offer a purchase endpoint or expose credentials to assistants.

The Worker verifies the key before storing it and returns only the connection mode and selected
label metadata. Opening a label requests a fresh file link and fetches it without the API key.
Files from unsupported hosts, redirects and expired links are refused. ZPL opens in the viewer.
Choose **Edit ZPL** on a text label, apply the changes, then save your private copy. For shipping
changes, replace the original with the carrier. PDF and PNG labels download in their original
format. Files can contain personal addresses. Disconnecting deletes the stored key and leaves
saved copies in place. Revoke the key in Shippo to invalidate it there.

To check the API without signing in or saving a connection, pipe a dedicated **test** key
from your secret manager into `pnpm run check:shippo`. Keep the key out of arguments,
shell history and the repository. The command only sends GET requests. It lists the first
page of transactions and validates one supported label in memory. Output is limited to
status, counts and file type. Exit code 0 means a file was verified, 2 means listing worked
but the first page had no supported label, and 1 means the check failed. Live keys are refused.

Apply migration `0006` before enabling the feature. Configure both optional Worker secrets below.
The encryption key must be independent of sign-in secrets. Disconnect and revoke the Shippo key
before rotating the encryption key or changing the owner. Reconnect afterwards. Loss of the
encryption key requires replacing the connection.

## Correct printer alignment

1. Choose the label stock and, for thermal labels, the printer resolution. Expand
   **Printer alignment** beside the print controls. Start with **No correction**.
2. Print at 100% with scaling disabled. For Avery stock, print **Calibration sheet**
   on plain paper and hold it over the stock. For thermal stock, print **Test PDF**
   or **Test ZPL** using the same route you plan to use for the labels. The cross
   should sit at the center of the label.
3. Enter a printer name and the correction in millimeters. For a print 1 mm too far
   right and 0.5 mm too high, enter X = −1 and Y = 0.5. Choose **Save and apply**.
   Print the target again and check the edges before printing a batch.

Corrections move the whole page without scaling. If alignment drifts across a sheet,
check the sheet layout and print scaling first. Values range from −5 to 5 mm in 0.1 mm
steps. Generated ZPL rounds to the nearest printer dot in feed coordinates, including
sideways designs. It refuses a move that puts a field origin outside the label. Content
near an edge may still clip.

Profiles and the active selection stay in this browser across sign-outs, separately
for each Avery product or thermal size and resolution. Select **No correction** to
disable a profile. **New profile** starts another printer for the same stock.
Corrections apply to sheet and native-size PDFs and generated ZPL. Previews, Letter
proofs, uploaded ZPL source, saved designs and shared links keep their original layout.

## Proof a thermal label on plain paper

Choose **Download Letter proof** in a thermal address list, the designer or the ZPL viewer.
Print the PDF on US Letter at **Actual size (100%)**. Each label is centered on its own sheet.
Cut between the matching marks. The half-inch margins leave room for the marks, so the largest
label is 7.5″ × 10″. The regular PDF and ZPL downloads keep their original sizes.

## Printing ZPL

The ZPL file has to reach the printer unchanged, for example `lpr -l -P PRINTER_NAME label.zpl`.
Choose the printer's resolution (203, 300 or 600 dpi) in the app; it is remembered in the browser.

Text uses the printer's built-in font 0, which covers Western European characters on every
printer; the app says when a label has others. The files never change settings the printer keeps
(darkness, speed, media type). Previews, and PDFs of single labels, are drawn in the browser by
[zplr](https://www.npmjs.com/package/zplr), whose font is close to the printer's but not the same.
Its notices are in `public/third-party-notices.txt`; a test fails when they fall behind the
installed version.

An uploaded file is written back byte for byte unless you ask for more copies or choose to leave out
the commands that change the printer (saved settings, speed, darkness, media, network, deleting
stored files). The page lists those commands first. It also says when a label uses a picture, font or
layout stored in the printer, which a preview cannot show.

## Use it from an AI assistant

Add `https://labelmerge.vxcv.com/api/v1/mcp` as a remote MCP server (a "custom connector" in
Claude or ChatGPT). The assistant sends you to sign in, then labelmerge asks what it may do:

| Permission | Tools |
| --- | --- |
| `lists:read` (always) | `context_get`, `sheets_list`, `lists_list`, `lists_get`, `labels_print_link`, `labels_quick_link` |
| `lists:write` | `lists_create` (with addresses, or pasted text to parse), `lists_add_addresses`, `lists_edit`, `lists_copy`, `lists_delete` |
| `lists:share` | `lists_share`, `lists_set_member_role`, `lists_remove_member` |

A connection lists only the tools it was granted; `context_get` names the rest and why. The tools
call the same code as the website, with the same roles, limits and revision checks: an edit names
each address's revision, and a stale one is refused with the current list.

PDFs are still made in your browser. The assistant gives you a link instead:

- `labels_print_link`: `/lists/<id>?print=1` (optionally `&skip=` and `&copies=`) opens the saved
  list ready to print.
- `labels_quick_link`: opens Quick labels with the addresses filled in and nothing saved. They
  travel after `#`, which the browser omits from the page request. The page removes the fragment
  on load. Treat the full link as private. The assistant and MCP tool process the addresses to
  create the link, and anyone with the link can read them.

A browser opens a PDF only from a click, so these pages point at the Open PDF button rather than
opening it themselves.

## How it is built

One [Cloudflare Worker](https://developers.cloudflare.com/workers/) with static assets:

| Path | Served by |
| --- | --- |
| everything except below | static files from `.cloudflare/output/v1/workers/default/assets` (the React app), never invoking the Worker |
| `/auth/login`, `/auth/callback`, `/auth/logout` | `worker/auth.ts`: sign-in, a signed `__Host-` session cookie |
| `/api/me`, `/api/lists[/:id[/copy]]` | `worker/index.ts`, `worker/lists.ts`, `worker/store.ts`: lists in [D1](https://developers.cloudflare.com/d1/) |
| `/api/labels[/:id]` | `worker/labels.ts`: designed and uploaded labels, private to their owner |
| `/api/application-artwork`, `/api/application-icons/:digest.png` | `worker/artwork.ts` matches signed-in shortcuts and serves verified public icons |
| `/api/lists/:id/members[/:memberId]` | `worker/members.ts`: sharing |
| `/api/shippo`, `/api/shippo/labels[/:id]` | Personal connection settings and read-only label access |
| `/api/invitations`, `/api/lists/:id/members/:memberId/invitation` | `worker/invitations.ts`: invitations to labelmerge, sent by the identity provider |
| `/.well-known/oauth-*`, `/oauth/register`, `/oauth/token` | [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider): agent OAuth (RFC 8414 and 9728 discovery, dynamic and metadata-document clients, PKCE S256, RFC 8707 resource binding) |
| `/oauth/authorize` | `worker/oauth.ts`: the site's own sign-in, then a consent page |
| `/api/v1/mcp` | `worker/mcp.ts`: MCP over streamable HTTP, stateless, with the official SDK |
| hourly cron | `worker/tombstones.ts`: deletes the lists, memberships, invitations, name and agent connections of people deleted at the identity provider, and forgets expired invitations; `worker/store.ts`: deletes old entries of the change log |

The label logic (`src/lib/parser.ts`, `layout.ts`, `sheets.ts`) is shared by the on-screen preview
and the PDF renderer (`src/lib/pdf.ts`), and the Worker reuses it to validate saved settings.

A list is one D1 row holding its entries as a JSON array. Every change, in the browser and on
the server, is a list of operations applied by `src/lib/entries.ts`: add, update, remove or move
an entry, rename, change the layout. Each entry carries a revision, so edits by two people to
different addresses merge, while a stale edit to the same address is refused with the current
list. Writes are compare-and-swap on the list's version, and the operations are kept in
`list_changes` with a full copy of the entries every 20 versions. Nothing on the site reads that
log; it lets an operator rebuild an earlier version. The hourly cron deletes changes over 90 days
old, except each list's newest full copy from before then and everything after it.

At sign-in the Worker reads the identity provider's OAuth authorization server metadata.
The callback must include the exact issuer when the provider advertises RFC 9207.
A 404 supports older providers without metadata. Other discovery failures pause sign-in.
When supplied, the issuer must always match.

The signed session cookie carries the provider subject, credential generation and recovery
epoch. The Worker checks the account with the provider every five minutes on reads and
before every write. A disabled, reset, deleted or rolled-back identity ends the session.
It also asks again before giving an earlier sign-in, or an assistant, a share that waits for
their address: the address may belong to someone else by then, and a claimed share stays claimed.
Those checks are a budget shared by everyone, so `SUBJECT_LIMIT` allows each person 100 a
minute, counting an assistant's changes too. Past it the website answers 429 before asking the
provider; the editor keeps unsaved changes and waits for **Try again**.
A successful check sets a short-lived signed timestamp cookie bound to that session.
Even if the response arrives after sign-out, the timestamp alone cannot sign anyone in.

Sign out clears the session, status and pending sign-in cookies before the browser visits the
identity provider's `/oauth/end-session`. That visit sends only the public client ID and the
site root as the return address. If the provider is unavailable, local sign-out still takes
effect. The next sign-in can use another account once provider sign-out finishes.

The provider's name and email for each person who
signs in are kept (table `people`) to show who owns and changed a list, and are deleted with
the person.

Agent access is OAuth served by this Worker; the identity provider only signs people in. Grants,
codes, tokens and registered clients live in Workers KV (`OAUTH_KV`), hashed by the library. KV
writes are limited on the free plan, so access tokens last four hours, a connection ends after 30
idle days, and registration and token requests are rate-limited per address (`OAUTH_LIMIT`).
Opening and approving consent both require a website sign-in with a recognized password,
passkey, federated or multi-factor authentication context (`acr` and `amr`). Email code alone
and older sessions without this evidence can still use the website. Sign in again with an
eligible method to connect an assistant. Existing connections keep their refresh policy.

Approving a connection re-checks the person with the provider, as does every token refresh;
a person the provider no longer vouches for loses the connection. Every MCP request also checks
that the person still has a record here, so a deletion takes effect at once rather than after
KV propagation.

## Invitations

Sharing a list with an address gives nobody an account. Whether a new person may sign in to
labelmerge at all is the identity provider's access list for labelmerge. When that list does not
let them in (for example, only invited people may sign in), the owner can ask the provider to
invite them, using the provider's application-requested admission invitations:

- labelmerge calls the provider as its own client (a client credentials token with scope
  `invitations:admit`) and names the owner in a one-minute RS256 actor assertion bound to the exact
  URL and request body. The provider checks that the owner may still sign in to labelmerge.
- **Who may invite is the provider's decision.** labelmerge has no invite rule of its own: it sends
  invitations only while the provider's access list for labelmerge has `invite` entries, and only
  for people they allow, within any allowance they set. Without such entries the option is hidden.
  Only a list's owner can invite, and only someone the list is shared with who has not signed in.
- The provider sends the email. Its link is single-use, works only for the invited address and
  expires in seven days unless the provider sets another period for labelmerge. labelmerge shows it once to the owner who asked (to send themselves if the
  email could not be sent) and never stores, logs or gives it to an AI assistant.
- Accepting admits the person to labelmerge only, with no roles; creating an account that way
  needs a code emailed to the invited address. Their first sign-in claims the list as for any share.
- Inviting an address again resends the same invitation (a new link; the old one stops working).
  That uses none of the owner's invitations, unless the provider returned the invitation when it
  expired.
  Removing the last pending share to an address, or deleting the list, revokes its invitation.

An owner who may invite can also make a **link** to a list and send it themselves:

- It works for one person, whoever uses it first, and costs the same invitation as an email. The
  provider holds it, lets new people in with it and gives the invitation back if it goes unused.
- labelmerge shows its address once and keeps only a hash, in `list_links`. AI assistants are never
  given one.
- `/join/{code}` shows the owner's name and the list's name. Opening it uses nothing.
- Someone who signs in here already presses Join: the link is revoked at the provider first, then the
  list is theirs. Someone new signs up at the provider and gets the list at their first sign-in, from
  the provider's record of who used which link (`/api/reconciliation/code-redemptions`, which the
  client must be allowed to read).
- Cancelling a link, or deleting its list, stops it here at once. If the provider cannot be reached
  then, the hourly job revokes it there.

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

Run `pnpm type-check`, `pnpm test` and `pnpm build`. The Worker tests use SQLite with the
real migrations and a mocked provider. After building, run `pnpm test:browser` for Chromium
coverage of local drafts, quick links and PDF generation. These tests serve only `.cloudflare/output/v1/workers/default/assets`
on loopback with Python 3 and stub the account response. Install Chromium once with
`pnpm exec playwright install --only-shell chromium`.

The Vite plugin reads `cloudflare.config.ts`, which imports the resource settings from
`wrangler.jsonc`. Wrangler still manages D1 migrations and type generation. Set
`OAUTH_KV_ID` for production builds. Run `pnpm run build:deploy` to verify the output
and run a deployment dry run.

After changing `wrangler.jsonc`, run `pnpm cf-typegen` to regenerate `worker/worker-configuration.d.ts`.

## Deploy

GitHub Actions deploys every push to `main` (`.github/workflows/deploy.yml`): checks, D1
migrations, then `cf deploy --prebuilt`. It needs, in the `production` environment, the secrets
`CLOUDFLARE_API_TOKEN` (Workers Scripts, D1 and the zone's Workers Routes, edit) and
`CLOUDFLARE_ACCOUNT_ID`, and the repository variable `DEPLOY_ENABLED=true`.

For custom switcher icons, the identity provider can support
`POST /api/reconciliation/application-artwork` with the application's existing
client credentials. The Worker requests artwork only for launch URLs from the
signed session. It can reuse individual registry entries for five minutes.
The browser gets PNGs from this site. The Worker reads each public PNG from
the configured issuer, checks its SHA-256 digest and size (up to 256 KiB), and
serves it with immutable caching. Updated images get new URLs automatically.
If artwork is unavailable the shortcuts still work with window glyphs.

The KV namespace for agent OAuth is created once, with a credential that has Workers KV Storage
edit (`wrangler kv namespace create labelmerge-oauth`), and its id goes in the repository variable
`OAUTH_KV_ID`, which the deploy job writes into the built config. Deploying with the binding needs
no KV permission.

Worker secrets, set once with `wrangler secret put <NAME>`:

| Secret | |
| --- | --- |
| `OAUTH_ISSUER` | the identity provider's issuer origin |
| `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` | a confidential authorization-code client whose redirect URI is `<APP_URL>/auth/callback` |
| `SHIPPO_OWNER_SUBJECT` | Optional exact subject of one user at the configured issuer |
| `SHIPPO_ENCRYPTION_KEY` | Optional independent 32-byte random key encoded as unpadded base64url, kept outside D1 |
| `SESSION_SECRET` | at least 32 random characters; rotating it signs everyone out |
| `INVITATION_PRIVATE_KEY`, `INVITATION_KEY_ID` | optional: the RS256 private key (PKCS #8 PEM) that signs invitation actor assertions, and the key id the provider pinned its public half under. Without both, nobody can invite |

The provider client must be allowed to call the provider's identity-status and tombstone
reconciliation endpoints with its client credentials.

To turn on invitations, follow the provider's "Enabling" steps for application-requested
invitations, then:

1. Generate a key pair for invitations only (not the OAuth client's):
   `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out invitation.pem` and
   `openssl pkey -in invitation.pem -pubout -out invitation.pub.pem`.
2. Give the provider's operator `invitation.pub.pem` and a key id; they pin it to labelmerge and
   allow labelmerge's client the client credentials grant.
3. `wrangler secret put INVITATION_PRIVATE_KEY < invitation.pem` and
   `wrangler secret put INVITATION_KEY_ID`, then delete the local copy of the private key.
4. On the provider, give the people who may invite **Invite others** on labelmerge's access list
   (Authenticated Users for everyone, or a group), optionally with an allowance.

To rotate, have the provider list both key ids, change the two secrets, then remove the old id.
