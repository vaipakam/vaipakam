## A scheduled check that stays blind is announced again

The scheduled checks (launch check, chain checker, certificates, backups, deployed code and others) share one alert job. It opened an issue and sent one operator message when a check could not run, then stayed silent for as long as nothing changed. A check could be blind for weeks with a single message to show for it.

The alert job now announces an unchanged condition again. A check that cannot run is announced again after two days, and every three days after that. A difference that still stands is announced every seven days. Each repeat is one comment on the open issue and one operator message, and says for how many days it has been so. A changed condition is still announced at once, and a healthy run still closes the issue.

The mainnet operations checklist gains a line: every scheduled check must have worked at least once before launch. A check that has never read anything counts as a failed setup.

The checklist also asks the owner to confirm, with a dated screenshot, that every GitHub environment has the branch rule the procedures list for it, and that list now names every environment and secret in use.

Closes #5124.
