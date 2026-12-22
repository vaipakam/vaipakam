import { useCapabilities } from '../../shared/capability/CapabilityContext';
import { useCopy } from '../../shared/copy/useCopy';
import { runnerLineKey, runnerPosture, type RunnerPass } from '../../shared/runYourself/runner';
import { formatUtc } from '../../shared/ui/format';

/**
 * #4582 — one line stating whether the platform's automatic runner for these
 * steps is switched on here, and when the keeper last scanned this network
 * for that pass (its report is per pass and network, never per loan). The
 * posture is the capability service's; an unreported pass reads as not
 * known, never as on or off.
 */
export function RunnerPostureLine({ pass }: { pass: RunnerPass }) {
  const { text, format } = useCopy();
  const { caps } = useCapabilities();
  const p = runnerPosture(caps?.keeper, pass);
  return (
    <p className="tier-a" data-testid={`runner-posture-${pass}`} data-posture={p.armed}>
      {text(runnerLineKey(pass, p.armed))}
      {p.armed !== 'unknown' && p.reportedAt !== null && <> {format('runYourself.runnerReported', { at: formatUtc(p.reportedAt) })}</>}
    </p>
  );
}
