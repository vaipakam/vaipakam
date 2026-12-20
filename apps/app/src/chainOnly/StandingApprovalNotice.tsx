/**
 * #4431 (Security, #4636 r3) — the new screen's view of an approval a
 * stopped step left in force (`standingApprovals`).
 *
 * It sits above the read-again key, so it outlives the screens that were
 * rebuilt. For each recorded approval held by the connected account, it
 * reads the allowance from the chain (through the wallet, like every read
 * in the copy) and says what it reads. Nothing a read returns drops the
 * record (Codex #4636 r6): a zero reading may come before the approval's
 * own transaction settles, or from a lagging node, so the notice says it
 * reads zero and the user dismisses it. Each record is read under its own
 * key (the record's number is in it), so an earlier record's cached answer
 * never shows for a later one (Codex #4636 r5). Removing it is a step of its
 * own, started by its own click, so it is fenced like any other step.
 * The user may also keep it; the record is then dropped and the approval
 * stays as the chain shows it.
 *
 * An NFT approval (#4730) has its own row: it reads whether the collection's
 * operator approval, or the one token's approval, is in force, and removes
 * it with `revokeNftApproval`. "Not in force" is treated as the ERC-20 zero
 * is: said, and dismissed by the user.
 */
import { useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { erc20Abi } from 'viem';
import { useAccount, useChains, usePublicClient, useWalletClient } from 'wagmi';
import { copy } from '../content/copy';
import { revokeAllowance } from '../contracts/erc20';
import { readNftApprovalInForce, revokeNftApproval, type NftApprovalAt } from '../contracts/nft';
import { formatTokenAmount, shortAddress } from '../lib/format';
import { captureTxError } from '../lib/errors';
import { beginFlow } from './walletReads';
import {
  clearStandingApproval,
  standingApprovalKey,
  standingApprovals,
  subscribeStandingApprovals,
  type StandingApproval,
} from './standingApprovals';

export function StandingApprovalNotice() {
  const all = useSyncExternalStore(subscribeStandingApprovals, standingApprovals);
  const { address } = useAccount();
  if (!address) return null;
  const mine = all.filter((a) => a.owner.toLowerCase() === address.toLowerCase());
  if (mine.length === 0) return null;
  return (
    <>
      {mine.map((a) =>
        a.kind === 'erc20' ? (
          <StandingApprovalRow key={standingApprovalKey(a)} approval={a} />
        ) : (
          <NftStandingApprovalRow key={standingApprovalKey(a)} approval={a} />
        ),
      )}
    </>
  );
}

function StandingApprovalRow({ approval }: { approval: StandingApproval & { kind: 'erc20' } }) {
  const c = copy.chainOnlyCopy;
  const publicClient = usePublicClient({ chainId: approval.chainId });
  const { data: walletClient } = useWalletClient();
  const chains = useChains();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useQuery({
    queryKey: ['chainOnly', 'standingApproval', standingApprovalKey(approval)],
    enabled: Boolean(publicClient),
    queryFn: async () => {
      const base = { address: approval.token, abi: erc20Abi } as const;
      const allowance = await publicClient!.readContract({
        ...base,
        functionName: 'allowance',
        args: [approval.owner, approval.spender],
      });
      const [symbol, decimals] = await Promise.all([
        publicClient!.readContract({ ...base, functionName: 'symbol' }).catch(() => null),
        publicClient!.readContract({ ...base, functionName: 'decimals' }).catch(() => null),
      ]);
      return { allowance, symbol, decimals };
    },
  });

  // A zero reading does NOT drop the record (Codex #4636 r6): the
  // approval's own transaction may not have settled, or the node may lag,
  // so zero now is not proof that nothing will land. The notice says what
  // it reads and the user dismisses it.
  const readZero = read.data?.allowance === 0n;

  const tokenName = read.data?.symbol ?? shortAddress(approval.token);
  const onChain = walletClient?.chain?.id === approval.chainId;
  const chainName = chains.find((ch) => ch.id === approval.chainId)?.name ?? String(approval.chainId);

  async function remove() {
    const flow = beginFlow();
    if (!walletClient || !publicClient) return;
    setBusy(true);
    setError(null);
    try {
      const sent = await revokeAllowance({
        flow,
        publicClient,
        walletClient,
        token: approval.token,
        owner: approval.owner,
        spender: approval.spender,
      });
      // Only a removal that was sent and confirmed drops the record (Codex
      // #4636 r11). When the helper's own read gave zero it sends nothing,
      // and that zero is no more proof than the notice's own (it may come
      // before the approval settles, or from a lagging node): read again
      // and show the zero reading with its Dismiss, as any other zero.
      if (sent === null) void read.refetch();
      else clearStandingApproval(approval);
    } catch (err) {
      setError(captureTxError(err));
      void read.refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="banner banner-warn" role="status" data-testid="chain-only-standing-approval">
      <p>
        {readZero
          ? c.standingApprovalZero(tokenName)
          : read.data && read.data.decimals !== null
          ? c.standingApproval(
              tokenName,
              `${formatTokenAmount(read.data.allowance, Number(read.data.decimals))} ${tokenName}`,
            )
          : read.isError || (read.data && read.data.decimals === null)
            ? c.standingApprovalUnread(tokenName)
            : null}
      </p>
      {readZero ? (
        <p>
          {/* Not while this record's removal step is in flight (Security
              #4636): a zero read mid-removal is the removal's own result,
              which drops the record when it completes. */}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() => clearStandingApproval(approval)}
          >
            {c.standingApprovalDismiss}
          </button>
        </p>
      ) : read.data ? (
        onChain ? (
          <p>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void remove()}>
              {busy ? c.standingApprovalRemoving : c.standingApprovalRemove}
            </button>{' '}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => clearStandingApproval(approval)}
            >
              {c.standingApprovalKeep}
            </button>
          </p>
        ) : (
          <p>{c.standingApprovalSwitch(chainName)}</p>
        )
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}

/** The row for an NFT approval (#4730): operator or one token. */
function NftStandingApprovalRow({
  approval,
}: {
  approval: StandingApproval & { kind: 'nftOperator' | 'nftToken' };
}) {
  const c = copy.chainOnlyCopy;
  const publicClient = usePublicClient({ chainId: approval.chainId });
  const { data: walletClient } = useWalletClient();
  const chains = useChains();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const at: NftApprovalAt = {
    what: approval.kind === 'nftToken' ? { kind: 'nftToken', tokenId: approval.tokenId } : { kind: 'nftOperator' },
    contract: approval.token,
    owner: approval.owner,
    spender: approval.spender,
  };

  const read = useQuery({
    queryKey: ['chainOnly', 'standingApproval', standingApprovalKey(approval)],
    enabled: Boolean(publicClient),
    queryFn: async () => ({ inForce: await readNftApprovalInForce(publicClient!, at) }),
  });

  const collection = shortAddress(approval.token);
  const what =
    approval.kind === 'nftToken'
      ? c.standingNftOne(approval.tokenId.toString(), collection)
      : c.standingNftAllOf(collection);
  // Not in force now is no proof nothing will land (Codex #4636 r6): said,
  // and dismissed by the user.
  const readOff = read.data?.inForce === false;
  const onChain = walletClient?.chain?.id === approval.chainId;
  const chainName = chains.find((ch) => ch.id === approval.chainId)?.name ?? String(approval.chainId);

  async function remove() {
    const flow = beginFlow();
    if (!walletClient || !publicClient) return;
    setBusy(true);
    setError(null);
    try {
      const sent = await revokeNftApproval({ flow, publicClient, walletClient, approval: at });
      // As for an allowance (Codex #4636 r11): only a removal sent and
      // confirmed drops the record; a "not in force" read is shown again.
      if (sent === null) void read.refetch();
      else clearStandingApproval(approval);
    } catch (err) {
      setError(captureTxError(err));
      void read.refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="banner banner-warn" role="status" data-testid="chain-only-standing-approval">
      <p>
        {readOff
          ? c.standingNftApprovalOff(what)
          : read.data
            ? c.standingNftApproval(what)
            : read.isError
              ? c.standingNftApprovalUnread(what)
              : null}
      </p>
      {readOff ? (
        <p>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() => clearStandingApproval(approval)}
          >
            {c.standingApprovalDismiss}
          </button>
        </p>
      ) : read.data ? (
        onChain ? (
          <p>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void remove()}>
              {busy ? c.standingApprovalRemoving : c.standingApprovalRemove}
            </button>{' '}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => clearStandingApproval(approval)}
            >
              {c.standingApprovalKeep}
            </button>
          </p>
        ) : (
          <p>{c.standingApprovalSwitch(chainName)}</p>
        )
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
