/** Stand-in for the `cloudflare:workers` runtime module when running in Node. */
export class DurableObject<Env = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: Env,
  ) {}
}
