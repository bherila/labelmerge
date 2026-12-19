# Agent instructions

- Public repository. Never commit hostnames, client ids, account ids or other deployment
  details beyond what is already here; the identity provider is "the identity provider" and its
  issuer is a Worker secret. Use `*.example.test` hosts in tests and docs.
- Stack: Vite 8 + React 19 + Tailwind 4 SPA, one Cloudflare Worker (`worker/`) with static assets
  and D1. TypeScript 7. Use pnpm with the committed lockfile.
- Vite plugin 2 builds through `cloudflare.config.ts`. Keep resource settings shared with
  `wrangler.jsonc` for D1 migrations and types. Deploy verified Build Output with `cf deploy --prebuilt`.
- Only API, authentication, OAuth and discovery paths run the Worker first. Keep static hits
  free and generate PDFs in the browser (free plan CPU budget is 10 ms).
- Run `pnpm type-check && pnpm test && pnpm build` before pushing; gate on their exit codes.
- Schema changes are new files in `migrations/`; never edit an applied one.
- Changes to sign-in, sessions or provider calls need a test in `test/worker.test.ts` that fails
  without the change.
