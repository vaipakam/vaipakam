## Marketing site: Google Analytics, only with the visitor's consent

The marketing site (vaipakam.com) can now count which pages are read with Google Analytics, so the site can be improved. It runs only after the visitor says yes. Until then no Google script is on the page and nothing is sent to Google; rejecting or closing the banner sends nothing. The connected app loads no analytics.

The consent banner now asks one question. Its Customize view shows Essential (always on: theme, language and the choice itself) and Analytics (off unless turned on). The Personalization and Advertising rows are gone: the site has no ads, so those categories stay denied. Visitors who chose under the old banner are asked again once, because Analytics now means something.

What is sent is kept small. A page view carries the page's path only, never anything after a "?" or "#", so no search terms, campaign tags or click identifiers reach Google, and a path that could hold something typed (an address, an email, an encoded value) is sent as "/other". The referring site is sent as its domain only. No user id and no wallet address are sent, Google signals and ad personalisation are off, and the analytics cookies stay on vaipakam.com rather than the shared parent domain. Turning Analytics off, or erasing your data on the data-rights page, stops sending and deletes those cookies.

The site's content policy names Google's tag host for scripts and the Google Analytics collection hosts for requests and images, and the policy check accepts exactly those. The privacy policy (version 6) describes all of this, and says analytics data is kept for 2 months.

Closes #4389
