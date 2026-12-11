/** The one export the OAuth library takes from `cloudflare:workers`, for tests run in Node. */
export class WorkerEntrypoint {
  constructor(readonly ctx: unknown, readonly env: unknown) {}
}
