## Thread — List and revoke the backup keys from our own tool (#5140)

The owner can now list every Backblaze application key on the account and
revoke one of them with a single command from the backup tools' folder. The
list shows each key's name, id, buckets and rights, and never a secret.

Our keys are confined to a list of buckets. Backblaze documents that older
versions of its key list leave such keys out, so a web page or tool on an older
version may not show them. A key nobody can see can't be revoked in a hurry.
The new list uses the present version.

Revoking takes the key's id and its name together, so a slip in one of them
stops the step. It then lists again and says whether the key is gone, also when
Backblaze's answer was lost on the way.

All our Backblaze scripts now list keys through one shared function. The setup
script prints a ready revoke command for each older key, and it names the keys
when it finds more than one for the same purpose. The README, the backup design
and the restore runbook send the owner to this step.

Closes #5140.
