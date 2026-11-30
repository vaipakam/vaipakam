/**
 * A fake client's `multicall`, answered entry by entry from its own
 * `readContract`. The matcher reads its registries through the keeper's one
 * deadline-bound batched read (`settledRead`), so a fake that answers only
 * `readContract` would see every registry read as unread.
 */
export function multicallFromReads(readContract: (req: never) => Promise<unknown>) {
  return async ({ contracts }: { contracts: readonly unknown[] }) =>
    Promise.all(
      contracts.map((c) =>
        readContract(c as never).then(
          (result) => ({ status: 'success' as const, result }),
          (error: unknown) => ({ status: 'failure' as const, error }),
        ),
      ),
    );
}
