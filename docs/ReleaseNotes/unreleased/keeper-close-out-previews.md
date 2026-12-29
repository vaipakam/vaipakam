## Thread — The keeper reads a close-out's figures as the close-out would (PR #5309)

Every keeper pass that decides a liquidation, a default, an exit instruction or a collateral top-up now reads its figures through the platform's one read that answers as that step would. The keeper asks it always. In ordinary times each answer is the ordinary one. While an asset is priced by its main source alone, the keeper sees the figure the step itself would use, so it acts when the step can go ahead.

Many loans are asked about in one call. A page the network cannot answer in one go is read in smaller ones, and a loan that could not be read is reported as unread, never as healthy. A top-up plan the platform refuses is reported as not known, and nothing is sent on it.

The answer names the view it came from, so the keeper tells a loan backed by several assets from one backed by a single asset. The single-asset passes leave the first kind alone and say so.

A health warning to an owner now says when its figure rests on one price source and that a liquidation can go ahead on it, in every language the alerts have. If that cannot be read, the warning still goes out without the sentence.

The periodic interest sale, new loans and matches keep the ordinary rule and wait until both sources are back.
