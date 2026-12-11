### The default rate counts only loans that ended badly (#3616)

Closes #3616.

The protocol's default rate counted every loan that reached Settled, and an
ordinary loan reaches Settled once it is repaid and both sides have claimed.
So a deployment where every loan was repaid and claimed read a 100% default
rate.

It now counts only the two ways a loan ends badly: a default (a time-based
default or a liquidation) and a match liquidation. A loan counts once, when it
ends; claiming it afterwards does not count it again, and a repaid loan never
counts. This is the same rule an integrator's public record already used, so
the two figures cannot disagree about what a bad end is. A loan in the
fallback state is not counted until it actually ends badly.

The old counter's storage place is kept, unused, and the new count starts at
the next fresh deploy, so nothing is carried over.
