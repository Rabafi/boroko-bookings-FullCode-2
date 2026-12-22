# NEXT-36 W14c local briefing comparison

The Today briefing compares the previous completed business date with up to four
prior occurrences of the same weekday. It searches at most eight weeks. It
requires a complete local report, an unchanged authorized business, outlet,
operator, device and role, the same committed watermark, fresh evidence and
unchanged commissioned currency and timezone settings. It requires closed shifts
with identical recorded time windows relative to local midnight. Overlapping
shifts count once. The shift records do not establish published opening hours.
Dates without completed sales or matching closed windows are skipped. If four
eligible dates cannot be established, the comparison is withheld.

Amounts use integer minor units. The median of four values is rounded half up
to the nearest cent. A nonpositive median suppresses the comparison, and a
median below one currency unit suppresses the percentage. The view shows source
dates and links to their authorized sales reports. This is descriptive local
sales guidance and does not infer profit, expenses or wrongdoing.

The candidate screenshot [next36-w14c-briefing-candidate.png](./next36-w14c-briefing-candidate.png)
uses an isolated rendered fixture with BWP 280 recorded sales and four BWP 400
weekdays. It shows a BWP 120 decrease, or 30%. It is a candidate for manual
review and has not been added to the approved document manifest.

The focused tests are in `tests/bar-local/daily-briefing.test.mjs`,
`tests/bar-local/daily-briefing-store.test.mjs`,
`services/bar-local/tests/daily-briefing-rendered.test.mjs` and
`services/bar-local/tests/db-briefing-coverage.test.mjs`. The encrypted local
cache is usable only after fresh authorization and matching source evidence.
The database test requires the isolated local Bar test cluster. No hosted
services or production data are used.
