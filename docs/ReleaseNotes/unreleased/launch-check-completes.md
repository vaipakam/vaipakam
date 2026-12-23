## Thread — The launch check reaches its verdict (PR #5153)

The daily launch check reads a network and compares it with the launch list. It stopped after the first part on every network and reported "not running". It reads each fallible value through a call to itself, so that one failed read is reported as unknown and doesn't end the run. The Foundry version in use refuses such a call when the contract making it is the script.

The script now creates the check as a contract of its own and runs it there. Every comparison is the same as before, nothing is broadcast, and the command an operator types does not change.

Two additions keep this from going unnoticed again. The pull-request job that already runs the deploy script on a local chain now also runs the launch check there and requires a verdict. And when the check does stop, the workflow prints Foundry's own error line, with addresses and web addresses taken out, instead of only saying that it did not complete.

It follows #3937, which built the check, and #2347, which fixed the same refusal in the deploy script.
