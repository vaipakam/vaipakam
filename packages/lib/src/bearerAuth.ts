/**
 * Compare a presented bearer token with the configured one in constant time:
 * both are hashed first, so neither the length nor a matching prefix of the
 * secret shows in the time taken. An unset token refuses everything. The one
 * rule for every Worker route a program of ours calls with a shared token.
 */
export async function bearerMatches(header: string | null, token: string | undefined): Promise<boolean> {
  const presented = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(presented)),
    crypto.subtle.digest('SHA-256', enc.encode(token ?? '')),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = presented.length === 0 || !token ? 1 : 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}
