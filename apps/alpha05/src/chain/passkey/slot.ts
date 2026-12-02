/**
 * #4203 / #4217 — one operation at a time per passkey account, shared by
 * every path that builds one (the connector's steps and the owner change).
 *
 * Each draft takes the account's next nonce from the chain, so a second
 * draft made while the first is unsent or not yet on chain would carry the
 * same nonce, and whichever lands second could never run. A step is refused,
 * in words, until the one before it is on chain or its validity has ended.
 * The slot lives in this module, not in one provider, so a path that does
 * not go through the connector still waits its turn.
 */
import type { Hex, PublicClient } from 'viem';
import { PasskeyRefusal } from './errors';
import { operationStatus, recordSentOperation, type SentOperation } from './tracker';

type Reader = Pick<PublicClient, 'getLogs' | 'getBlock'>;

interface Slot {
  inFlight: boolean;
  previous: { hash: Hex; op: SentOperation } | null;
}

const slots = new Map<string, Slot>();

function slotOf(account: string): Slot {
  const key = account.toLowerCase();
  let s = slots.get(key);
  if (s === undefined) {
    s = { inFlight: false, previous: null };
    slots.set(key, s);
  }
  return s;
}

/**
 * Runs `body` holding `account`'s slot. Refuses while another step is being
 * confirmed, or while the last one sent is neither on chain nor ended.
 * `body` calls `sent` once its operation is signed, before it is handed to
 * anyone, so the next step waits for it.
 */
export async function withOperationSlot<T>(
  account: string,
  client: (chainId: number) => Reader,
  body: (sent: (hash: Hex, op: SentOperation) => void) => Promise<T>,
): Promise<T> {
  const s = slotOf(account);
  if (s.inFlight) throw new PasskeyRefusal('Another step from this account is still being confirmed. Finish or decline it first.');
  s.inFlight = true;
  try {
    if (s.previous !== null) {
      const st = await operationStatus(client(s.previous.op.chainId), s.previous.hash, s.previous.op);
      if (st.kind === 'waiting') {
        const until = new Date(s.previous.op.validUntil * 1000).toISOString().slice(11, 16);
        throw new PasskeyRefusal(`Your previous step from this account is not on chain yet. Send it, or wait until it ends at ${until} UTC, before the next one.`);
      }
      s.previous = null;
    }
    return await body((hash, op) => {
      recordSentOperation(hash, op);
      s.previous = { hash, op };
    });
  } finally {
    s.inFlight = false;
  }
}
