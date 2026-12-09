## Marketing site analytics: page actions stated, search text kept out

Google Analytics on vaipakam.com (only with the visitor's consent) now also records a few actions on a page, as the analytics property is set: which outside links are clicked (the link's address, such as GitHub or a social network), how far down a page a visitor scrolls, which files are downloaded, and that a help search box was used. Both help search forms now name a fixed destination, so the form event reports the search page's address and never the last search typed into it.

What visitors search for in the help is reported by the site itself, so the most-asked topics can be seen: the term is trimmed, lowercased and stripped of anything that could identify someone (addresses, long tokens, anything with "@", runs of six or more digits) and capped at 60 characters, with whether the search found anything. Google's own site-search measurement stays off, because it would read the raw text from the address. The "Search the web" link on the search page is now a button that opens Google in a new tab, so analytics never records its address, which carries the raw text.

The privacy policy (page and policy file) says so.

Part of #4389
