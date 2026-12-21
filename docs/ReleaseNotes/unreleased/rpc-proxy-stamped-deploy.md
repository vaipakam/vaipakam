## rpc-proxy — deploys record their commit

The read-only RPC proxy's deploy script now goes through the shared stamped
wrapper that every other site and Worker uses, instead of a bare
`wrangler deploy`. Each deployed version carries the commit it was built
from, so the hourly deploy-lag check places it exactly instead of inferring
it from the upload time.

Nothing about the proxy's behaviour changes. The desktop deploy that made
alpha06's allowlist entry live (version 2bcbfbc4) went out unstamped, so the
check still marks that one deployment as inferred until the next deploy.
