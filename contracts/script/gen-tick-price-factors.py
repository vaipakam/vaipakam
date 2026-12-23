#!/usr/bin/env python3
"""Generate the tick price factor table for LibPoolRange (#4510).

The price at a tick is sqrt(1.0001)^tick in fixed point. LibPoolRange
multiplies, for each set bit i of |tick|, one factor in 128-bit fixed point.

Two factors per bit, both rounded down:
  FLOOR: 1 / sqrt(1.0001)^(2^i). A negative tick multiplies these; the running
         product never exceeds 2^128, so each step is one multiply and shift.
  UP:    sqrt(1.0001)^(2^i). A positive tick multiplies these with a full
         multiply-divide (the running product reaches 2^192), so the price
         keeps its full precision; it is never divided out of a small number.
Every product rounds down, so the price at any tick is never above the exact
one.

Only the Python standard library is used. Run:

    python3 contracts/script/gen-tick-price-factors.py          # print the table
    python3 contracts/script/gen-tick-price-factors.py --check  # compare with LibPoolRange.sol

--check exits non-zero when the committed table differs from what this script
computes.
"""

import re
import sys
from decimal import Decimal, ROUND_FLOOR, getcontext
from pathlib import Path

getcontext().prec = 300
BITS = 20  # |tick| <= 887272 < 2^20
Q128 = Decimal(2) ** 128
SQRT_BASE = Decimal("1.0001").sqrt()


def factors():
    out = []
    for i in range(BITS):
        down = Q128 / (SQRT_BASE ** (2 ** i))
        up = Q128 * (SQRT_BASE ** (2 ** i))
        out.append((int(down.to_integral_value(rounding=ROUND_FLOOR)), int(up.to_integral_value(rounding=ROUND_FLOOR))))
    return out


def solidity(fs):
    lines = []
    for name, idx in (("FLOOR", 0), ("UP", 1)):
        for i, f in enumerate(fs):
            lines.append(f"    uint256 private constant TICK_F{name}_{i} = 0x{f[idx]:x};")
    return "\n".join(lines)


def main():
    fs = factors()
    text = solidity(fs)
    if "--check" in sys.argv:
        src = Path(__file__).resolve().parent.parent / "src" / "libraries" / "LibPoolRange.sol"
        body = src.read_text()
        found = dict(re.findall(r"uint256 private constant (TICK_F(?:FLOOR|UP)_\d+) = (0x[0-9a-f]+);", body))
        want = dict(re.findall(r"uint256 private constant (TICK_F(?:FLOOR|UP)_\d+) = (0x[0-9a-f]+);", text))
        if found != want:
            missing = sorted(set(want) ^ set(found)) or sorted(k for k in want if want[k] != found.get(k))
            print("tick price factors differ from the generator:", ", ".join(missing))
            sys.exit(1)
        print(f"tick price factors match ({len(want)} constants)")
        return
    print(text)


if __name__ == "__main__":
    main()
