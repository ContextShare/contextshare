export async function recordChannelStats(..._args: unknown[]) { /* Optional component absent. */ }
// A missing upload route must never be advertised to a recording client.
export async function statsEnabled(_userId: string) { return false; }
