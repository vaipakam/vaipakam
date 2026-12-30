## Price feed register — a proposer can be stopped at once

The key that proposes price feed changes can now be switched off at once by the Pauser Safe or the owner. Everything it had waiting ends with it and never comes back, even if the owner appoints the same key again. Only the owner appoints a proposer, and the owner's own right to propose can't be switched off.

A proposer can have at most four proposals waiting, so everything that needs reading before it takes effect stays a short list. A proposal that was withdrawn, vetoed, applied or can no longer be applied holds no place. The Pauser Safe can veto a list of proposals in one step. The daily feed service names the changes that found no place and proposes them later.

Advances #2880
