## Cash-out — the automatic listing's settings are readable (#3185)

Two reads on the NFT prepay-listing facet state the settings that shape the automatic grace-period listing. `getPrepayListingDutchGraceMargin` returns the configured safety margin before the grace end and the margin actually in force (an unset value reads as the one-hour default). `getPrepayListingAutoListConduit` returns the configured conduit and whether a fresh automatic listing can use it on this deployment, so an app never offers a listing that would be refused for an unset or unapproved conduit.

Closes #3185
