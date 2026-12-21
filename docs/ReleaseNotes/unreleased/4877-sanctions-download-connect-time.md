### Sanctions services: OFAC downloads no longer fail from distant hosts (#4877)

The sanctions adder, the delister and the offline diff tool download OFAC's publications through one shared step. Node gives each server address only 250 ms to accept a connection by default, and OFAC's files are served from a single cloud region, so from a host far from it every address was abandoned and the download failed with a bare "fetch failed" even though the server was up.

The shared download step now gives each address at least two seconds, and never shortens a longer time an operator has set. A host that carried a local override for this can drop it after installing a release with this change.

Closes #4877
