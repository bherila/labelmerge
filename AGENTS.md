# Agent instructions

- Public repository. Never commit hostnames, client ids, account ids or other deployment
  details beyond what is already here; the identity provider is "the identity provider" and its
  issuer is a Worker secret. Use `*.example.test` hosts in tests and docs.
- Stack: Vite 8 + React 19 + Tailwind 4 SPA, one Cloudflare Worker (`worker/`) with static assets
  and D1. TypeScript 7. pnpm, with `minimumReleaseAge` enforced: a package published in the last
  day will be refused, so pick the previous release rather than bypassing the policy.
- `@cloudflare/vite-plugin` is pinned to 1.x on purpose: 2.x stops reading `wrangler.jsonc` and
  needs a `cloudflare.config.ts` migration, which should be its own change.
- The Worker should run only for `/api/*` and `/auth/*` (`assets.run_worker_first`), so static
  hits stay free. PDFs are made in the browser; keep server CPU near zero (free plan: 10 ms).
- Run `pnpm type-check && pnpm test && pnpm build` before pushing; gate on their exit codes.
- Schema changes are new files in `migrations/`; never edit an applied one.
- Changes to sign-in, sessions or provider calls need a test in `test/worker.test.ts` that fails
  without the change.
