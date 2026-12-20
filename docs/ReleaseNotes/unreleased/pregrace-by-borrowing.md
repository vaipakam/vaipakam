## One pre-grace reminder per borrowing

A borrower whose loans are gathered into a borrowing now gets one auto-refinance pre-grace reminder for the borrowing instead of one message per part. It goes when the borrowing's earliest part comes within a day of its due date, and lists every part set to auto-refinance, earliest first, each with the hours left to its own due date and its own link. Parts already past their due date are counted on their own line, with a pointer to repay them before their grace period ends. Other parts it does not list (not set to auto-refinance, or not read that time) are counted too, so the message never implies it shows the whole borrowing when it does not. A part due years later is still listed.

Each part keeps its own due date and grace period, and the message says so. A later part whose window opens on another day gets its own reminder then. A loan in no borrowing still gets the single-loan warning as before, and so does any loan whose borrowing could not be read: a failed read never silences a warning.

The Telegram wording lives in the shared alert catalogue, so the agent renders it the same way as the Push message. The agent must be deployed with this change before the keeper sends the new reminder; until then its Telegram copy is refused and only the Push copy goes out.
