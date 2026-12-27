## Thread — Request traces stay off on every Worker

Cloudflare can record a trace of every outside request that a Worker makes. The platform does not use these traces, and they are off today only because that is Cloudflare's default. Every Worker's configuration now turns them off by name, so a change of that default cannot turn them on. Logs stay as they are.

The check that reads every Worker configuration on each pull request now refuses one that does not say so, including a named environment with settings of its own. The deployment runbook has one new line for the switch in Cloudflare's dashboard.
