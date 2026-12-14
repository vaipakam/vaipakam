## Rate reference — unread sequencer history counts as outage for at most seven days

A late fee leaves out every sequencer outage after the due date. Where the outage clock cannot read the sequencer feed's history back to the due date (its walk reached its bound, or an earlier round could not be read, such as the first round of a new feed phase), the time it could not read counted as outage, all of it. After a feed upgrade or a busy run of outages, that could turn weeks of ordinary up time into outage and leave a whole late period's fee out.

Now that unread time counts as outage for at most the unreadable-state cap (seven days by default), measured back from the oldest round the clock did read. Every outage the clock did read still counts in full, and the feed's current unreadable episode keeps its own cap as before. The cross-check wait reads the same clock, so its unread time is bounded the same way.

This is the interim bound. The platform's own outage record, which keeps the history across feed upgrades and feed changes, follows before the tag.

Advances #4455
