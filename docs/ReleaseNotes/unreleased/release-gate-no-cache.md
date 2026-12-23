## The release gate uses no cache

The release gate already built the contracts from the commit alone, with no build cache. It now takes its build tool the same way: the pinned version is downloaded on every run, and its digest and build provenance are checked before it is installed. The everyday checks keep their cache, with the same digest check.
