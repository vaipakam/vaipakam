import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useAccount } from 'wagmi';
import { indexerOrigins } from '../../../chain/endpoints';
import { DEFAULT_CHAIN, SUPPORTED_CHAINS, getSupportedChain } from '../../../chain/chains';
import { announceOwnChange } from '../signals';
import { worldKey } from '../identityKey';
import { createIndexerClient, type IndexerClient, type IndexerPoster } from './indexerClient';
import { freshnessOf, withCursor, type Freshness, type IngestHealth } from './ingestHealth';
import { chooseOrigin, routeClients, type OriginPassReason } from './indexerFailover';
import { invalidationsFor, openPushRail, pushRailUrl, type PushState } from './pushRail';

/** How often the index's freshness is polled while the tab is visible. The
 *  push rail's `cursor` frames advance the stamp between polls. */
export const HEALTH_POLL_MS = 60_000;

export interface WorldRail {
  /** The index client for the rail's chain (see {@link indexerFor}). */
  indexer: IndexerClient & IndexerPoster;
  /** The index client for any supported chain: its scan reads go to the
   *  origin that proves that chain's contract (#4427 A5), judged from the
   *  same health answers as the rail's. The signed-order book and every
   *  write stay on the first origin whichever origin is chosen: that book
   *  lives in the database of the index that received each order, so moving
   *  it with the scan would lose orders on a switch. */
  indexerFor: (chainId: number) => IndexerClient & IndexerPoster;
  /** The chain the rail describes (the wallet's, else the default). */
  chainId: number;
  freshness: Freshness;
  /** The freshness of the index {@link indexerFor} reads for a chain: the
   *  rail's own for its chain, the last health answer's for another. */
  freshnessFor: (chainId: number) => Freshness;
  push: { state: PushState; lastFrameAt: number | null };
  /** Re-read the index's freshness now. */
  refresh: () => void;
  /** #4427 A5 — how many indexer origins this build names, which one the
   *  rail reads (0-based), and why each other one was passed over. */
  sources: RailSources;
}

/** Which of the build's indexer origins the rail reads, and why not the
 *  others (#4427 A5). */
export interface RailSources {
  count: number;
  chosen: number;
  others: readonly { index: number; origin: string; reason: OriginPassReason }[];
}

const WorldRailContext = createContext<WorldRail | null>(null);

/** One indexer client per origin the build names (#4427 A5: the first,
 *  then any further ones); a build with none has one client that refuses
 *  every call with its reason. */
const ORIGINS = indexerOrigins(import.meta.env);
const CLIENTS: readonly (IndexerClient & IndexerPoster)[] = ORIGINS.length > 0 ? ORIGINS.map((o) => createIndexerClient(o)) : [createIndexerClient(null)];
const NONE = CLIENTS[0]!.origin === null;

/** One routed client per origin (#4427 A5): see {@link routeClients}. */
const ROUTED = routeClients(CLIENTS);

export function WorldRailProvider({ children }: { children: ReactNode }) {
  const { chainId: walletChainId, address } = useAccount();
  const chain = getSupportedChain(walletChainId) ?? DEFAULT_CHAIN;
  const queryClient = useQueryClient();
  const account = address ?? null;

  // Every origin's own health answer, polled alike; the rail reads the one
  // `chooseOrigin` picks from them.
  const healths = useQueries({
    queries: CLIENTS.map((client) => ({
      queryKey: [...worldKey(chain.chainId, 'ingestHealth'), client.origin ?? ''],
      queryFn: () => client.getJson<IngestHealth>('/health/ingest'),
      enabled: client.origin !== null,
      refetchInterval: HEALTH_POLL_MS,
      refetchIntervalInBackground: false,
      staleTime: HEALTH_POLL_MS / 2,
      retry: false,
    })),
  });

  // A one-minute tick so the age shown keeps counting between polls.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  // The choice for every supported chain, from the same health answers (one
  // answer covers every chain the origin scans).
  const choices = useMemo(() => {
    const out = new Map<number, ReturnType<typeof chooseOrigin>>();
    if (NONE) return out;
    const answers = CLIENTS.map((client, i) => {
      const h = healths[i]!;
      return {
        origin: client.origin!,
        health: h.data ?? null,
        error: h.error ? h.error.message : null,
        elapsedSec: h.dataUpdatedAt ? Math.max(0, (nowMs - h.dataUpdatedAt) / 1000) : 0,
      };
    });
    for (const c of SUPPORTED_CHAINS) out.set(c.chainId, chooseOrigin(answers, c.chainId, c.diamondAddress));
    return out;
  }, [healths, nowMs]);
  const choice = choices.get(chain.chainId) ?? null;
  const chosen = choice?.index ?? 0;
  const INDEXER = ROUTED[chosen]!;
  const signature = SUPPORTED_CHAINS.map((c) => `${c.chainId}:${choices.get(c.chainId)?.index ?? 0}`).join(',');

  // A change of origin for a chain re-reads every world figure of that chain
  // from the new one. A read still in flight from the old origin is
  // cancelled first: invalidating alone would let it land and be cached as
  // the new origin's answer. The health polls themselves are left alone.
  const lastSignature = useRef(signature);
  useEffect(() => {
    const before = new Map(lastSignature.current.split(',').map((e) => e.split(':') as [string, string]));
    lastSignature.current = signature;
    for (const entry of signature.split(',')) {
      const [cid, idx] = entry.split(':') as [string, string];
      if (before.get(cid) === idx) continue;
      const filters = { queryKey: worldKey(Number(cid)), predicate: (q: { queryKey: readonly unknown[] }) => q.queryKey[2] !== 'ingestHealth' };
      void queryClient.cancelQueries(filters).then(() => queryClient.invalidateQueries(filters));
    }
  }, [signature, queryClient]);

  // The push rail's state belongs to one chain on one origin: a cursor from
  // another origin must never age this one's stamp.
  const railKey = `${chain.chainId}|${INDEXER.origin ?? ''}`;
  const [push, setPush] = useState<{ key: string; state: PushState; lastFrameAt: number | null; cursor: { lastBlock: number; updatedAt: number } | null }>({
    key: railKey,
    state: NONE ? 'off' : 'connecting',
    lastFrameAt: null,
    cursor: null,
  });

  useEffect(() => {
    const url = pushRailUrl(INDEXER.origin, chain.chainId);
    if (url === null) return;
    const chainId = chain.chainId;
    const key = railKey;
    const handle = openPushRail({
      url,
      onState: (state) => setPush((p) => (p.key === key ? { ...p, state } : { key, state, lastFrameAt: null, cursor: null })),
      onFrame: (frame) => {
        const at = Date.now();
        const cursor =
          frame.t === 'cursor'
            ? { lastBlock: Number(frame.lastBlock), updatedAt: frame.updatedAt }
            : frame.t === 'hello'
              ? frame.cursor
              : null;
        // The state itself arrives through `onState`, derived by the rail
        // from the frames (hello, heartbeat deadline); a frame only stamps
        // the time and carries the cursor.
        setPush((p) => ({ key, state: p.key === key ? p.state : 'connecting', lastFrameAt: at, cursor: cursor ?? (p.key === key ? p.cursor : null) }));
        const what = invalidationsFor(frame, account);
        if (what.world) void queryClient.invalidateQueries({ queryKey: worldKey(chainId) });
        if (what.own && account) announceOwnChange({ chainId, account, cause: 'push' });
      },
    });
    return () => handle.close();
  }, [chain.chainId, account, queryClient, INDEXER.origin, railKey]);

  const value = useMemo<WorldRail>(() => {
    const polled: Freshness =
      choice?.freshness ?? freshnessOf({ health: null, error: 'This build has no indexer origin.', chainId: chain.chainId, diamond: chain.diamondAddress, elapsedSec: 0 });
    const pushForChain = push.key === railKey ? push : null;
    const freshness = withCursor(polled, pushForChain?.cursor ?? null, nowMs / 1000);
    return {
      indexer: INDEXER,
      indexerFor: (chainId: number) => ROUTED[choices.get(chainId)?.index ?? 0]!,
      chainId: chain.chainId,
      freshness,
      freshnessFor: (chainId: number) =>
        chainId === chain.chainId ? freshness : (choices.get(chainId)?.freshness ?? { kind: 'unavailable', reason: 'No index is read for this chain.' }),
      push: { state: pushForChain?.state ?? (NONE ? 'off' : 'connecting'), lastFrameAt: pushForChain?.lastFrameAt ?? null },
      refresh: () => {
        for (const h of healths) void h.refetch();
      },
      sources: { count: NONE ? 0 : CLIENTS.length, chosen, others: choice?.others ?? [] },
    };
  }, [choice, choices, healths, nowMs, chain.chainId, chain.diamondAddress, push, INDEXER, chosen, railKey]);

  return <WorldRailContext.Provider value={value}>{children}</WorldRailContext.Provider>;
}

export function useWorldRail(): WorldRail {
  const ctx = useContext(WorldRailContext);
  if (!ctx) throw new Error('useWorldRail outside WorldRailProvider');
  return ctx;
}
