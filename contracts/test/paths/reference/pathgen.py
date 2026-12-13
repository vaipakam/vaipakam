"""The path runner's shared half (#3949, CanonicalSpecDesign §10.3).

A model's reference model is a small Python class that knows the model's
states and figures. This module reads the model's paths from the
catalogue's generator (packages/canonical-spec/bin/paths.mjs), walks every path through the
reference model, and writes one Solidity test per path, each carrying the
`@custom:spec` tag of the obligation it answers and, for every step, the
state and the figures the reference model expects after it. The forge
runner then takes each step through the real contracts and compares.

So the paths are data, the expectations come from the reference model and
never from the code, and the tests are generated: a model that grows a path
grows a test, and a stale test file is refused by `--check`.

Standard library only.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]


def load(model_key):
    """The model's paths, from the catalogue's generator (never a copy)."""
    out = subprocess.run(
        ["node", str(REPO / "packages/canonical-spec/bin/paths.mjs"), "--print", model_key],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return json.loads(out)


def fn_name(path_id):
    """A test function name from the obligation id, readable and unique."""
    body = path_id.split(" ", 1)[1]
    return "test_path_" + re.sub(r"[^A-Za-z0-9]+", "_", body).strip("_")


def emit(model, reference, header, contract, base, step_ids, state_ids, figures, scenario="", known=()):
    """Write the Solidity test file text for every path of `model`.

    `reference` is a factory: reference() returns a fresh reference model with
    .apply(step) -> bool (True when its statements refuse the step, or say it
    changes nothing), .state, and .figures() -> dict. The reference decides
    refusals from the statements; a path where it and the model differ is a
    model disagreement, reported and not run.
    `step_ids` / `state_ids` map the model's step and state names to the
    runner's constants; `figures` is the ordered list of figure names.
    """
    out = [header.rstrip(), "", f"contract {contract} is {base} {{"]
    if scenario:
        # The reference model's scenario, so the runner and the model use one set of figures.
        out.append(scenario.rstrip())
    seen = set()
    disagreements = []
    tests = []
    for path in model["paths"]:
        ref = reference()
        rows = []
        disagreed = None
        for i, s in enumerate(path["steps"]):
            refused = ref.apply(s["step"])
            if refused != s["refused"]:
                said = "refused" if s["refused"] else "allowed"
                says = "refused" if refused else "allowed"
                disagreed = f"step {i + 1} ({s['step']} from {s['from']}): the model says {said}, the statements say {says}"
                break
            if ref.state != s["to"]:
                disagreed = f"step {i + 1} ({s['step']}): the model says {s['to']}, the statements say {ref.state}"
                break
            f = ref.figures()
            rows.append(
                (step_ids[s["step"]], "true" if s["refused"] else "false", state_ids[s["to"]], [f[k] for k in figures])
            )
        if disagreed:
            # The model and its statements disagree on this path: no test is
            # written for it, so its obligation stays open in the gap report
            # until the model is corrected. Listed at the head of the file.
            disagreements.append(f"{path['id']}: {disagreed}")
            continue
        name = fn_name(path["id"])
        if name in seen:
            raise SystemExit(f"two paths make the test name {name}")
        seen.add(name)
        tests.append("")
        tests.append(f"    /// @custom:spec {path['id']}")
        tests.append(f"    function {name}() public {{")
        tests.append(f"        Step[] memory s = new Step[]({len(rows)});")
        for i, (st, refused, to, fig) in enumerate(rows):
            args = ", ".join([st, refused, to] + [str(x) for x in fig])
            tests.append(f"        s[{i}] = Step({args});")
        tests.append("        _runPath(s);")
        tests.append("    }")
    if disagreements:
        # Before the contract, so a reader sees what the runner does not run.
        head = ["// Paths not run: the model and the statements its reference model follows", "// disagree on them (reported for a model correction):"]
        head += [f"//   {d}" for d in disagreements]
        out[1:1] = head
        for d in disagreements:
            print(f"model disagreement: {d}", file=sys.stderr)
    new = [d for d in disagreements if d.split(": ", 1)[0] not in known]
    gone = [k for k in known if not any(d.startswith(f"{k}: ") for d in disagreements)]
    if new or gone:
        msg = []
        if new:
            msg.append("new disagreements (report them for a model correction, then list them in `known`):")
            msg += [f"  {d}" for d in new]
        if gone:
            msg.append("listed in `known` but no longer disagreeing (remove them):")
            msg += [f"  {k}" for k in gone]
        raise SystemExit("\n".join(msg))
    out += tests
    out.append("}")
    return "\n".join(out) + "\n"


def write_or_check(target, text):
    target = Path(target)
    if "--check" in sys.argv[1:]:
        if not target.exists() or target.read_text() != text:
            print(f"{target.name}: STALE. Run python3 {Path(sys.argv[0]).as_posix()} and commit the result.", file=sys.stderr)
            sys.exit(1)
        print(f"{target.name}: current")
        return
    target.write_text(text)
    print(f"wrote {target.name}")
