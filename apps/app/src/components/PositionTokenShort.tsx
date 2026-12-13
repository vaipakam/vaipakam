/**
 * #4365 — the short form of a position token id, "#57 · Base", shown
 * beside the full id.
 *
 * From the fresh deploy a network's ids start at its chain id times 10^10,
 * so a full id is long and the network is inside it. The short form is
 * shown only when the id's network is the network it was read on
 * (`positionTokenShortLabel` returns null otherwise, and for an id below
 * 10^10, which carries no network). It is never shown in place of the full
 * id: the full id is what a marketplace or explorer lists, so the reader
 * can always match the two.
 */
import { positionTokenShortLabel } from '@vaipakam/lib/positionTokenId';

export function PositionTokenShort({
  tokenId,
  chainId,
  networkName,
}: {
  tokenId: string;
  chainId: number;
  networkName: string;
}) {
  const label = positionTokenShortLabel(tokenId, chainId, networkName);
  if (label === null) return null;
  return (
    <span className="muted" data-testid="position-token-short">
      {label}
    </span>
  );
}
