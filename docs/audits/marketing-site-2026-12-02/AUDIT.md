# Marketing site audit — 2 December 2026

**Scope:** the whole public marketing surface as it is built today: `marketing-site/` (26 source pages) composed into six sites by `scripts/build-marketing-sites.mjs` — hub (`tsabonno.com`), lodge, restaurant, bar, hotel, property.

**Question asked:** is this a good website — UX, narrative, persuasion, ease of use, creativity — and does it sell what the product actually does?

**Method:** read every source page and every generated page; audited the generated build in a real browser at 1366×768 and 390×844 (`scripts/audit-marketing-site-pages.mjs`); ran the project's own test suite (`npm run test:marketing-site`); and traced each material claim into the product code (`src/shared/commercialEntitlements.js`, `src/shared/subscriptionPlans.js`, `supabase/migrations/*`, `manager-pwa/src/App.jsx`, `src/main/domains/settings.js`, `marketing-site/quote.js`).

**Limits:** this is a local-build review. It does not prove what is currently deployed on Netlify, and no live Supabase state was queried. Statements about deployment are marked as such.

---

## 1. Verdict

This is a **well-engineered, unusually honest, under-persuasive** site.

The build system, accessibility, mobile behaviour, form failure handling and installer-safety guidance are better than most funded SaaS marketing sites. The claims are, with a handful of exceptions, **true against the code** — pricing matches the entitlement catalogue to the Pula, package boundaries match the feature gates, and the "80+ permissions" claim is conservative.

What it does not do is *sell*. It reads like documentation written by the people who built the product, for people who already understand it. There is no social proof of any kind, no demonstration, no customer voice, and no single page that answers "why should I believe you?" for a stranger being asked for P13,999–P37,998 a year.

The conversion path also loops in on itself: the strongest pages send visitors to a pricing page that sends them back to where they came from, and no page anywhere completes a purchase or a booking of a sales conversation for a specific package.

**Scorecard (out of 10):**

| Dimension | Score | One-line reason |
|---|---|---|
| UX and usability | 7 | Clean, fast, accessible, mobile-safe; three navigation dead-ends cost it. |
| Narrative / story | 5 | Coherent and repeated, but told in one register with no characters and no change-over-time. |
| Persuasion | 4 | Excellent price transparency; zero social proof, zero risk reversal beyond the trial. |
| Ease of use (getting started) | 6 | Trial funnel works and fails closed; homepage and download copy misroute people. |
| Creativity / craft | 6 | Distinctive product screenshots and one excellent long-form page; asset reuse is severe. |
| Claim accuracy vs code | 8 | Prices, limits and gates verified; three overstatements and one dropped schema. |
| Release truth | 5 | Fresh build is clean, but the audit gate fails out of the box on a stale, gitignored snapshot. |

---

## 2. What the site actually is

One source tree, one build, six storefronts. Thirty-nine shared pages become 40 pages across six subdomains, with cross-site links rewritten, per-site `sitemap.xml`, `robots.txt`, `_redirects` and `netlify.toml`, and 1,695 internal references validated at build time.

| Site | Pages | Role |
|---|---|---|
| hub | 16 | Product family, blog (6 posts), contact, brochure, enterprise quotes, legal |
| lodge | 10 | The real sales engine: features, packages, why-switch, manager-app, booking-site, control-center, download |
| restaurant | 4 | Single long-form page (2,065 words) + download/thank-you/404 |
| bar | 4 | Single long-form page (1,018 words) + download/thank-you/404 |
| hotel | 3 | Coming-soon page with a live quote form |
| property | 3 | Coming-soon page |

The asymmetry is the first strategic finding: **only the lodge product has a full funnel.** Restaurant and Bar are the products with the shortest sales cycle and the clearest local pain (a bar owner can decide in a week), and they get one page and no pricing page of their own.

---

## 3. Narrative and story

**The story that exists** is consistent and it is the right one: hospitality operators in Botswana have outgrown notebooks, WhatsApp threads and memory; the software connects the day's work so the owner stops depending on second-hand updates. Every page tells a version of it:

- "Because running a lodge should not depend on scattered notebooks, memory, and guesswork."
- "The control center for owners who need the truth of the lodge, not second-hand updates."
- "See what the till says, then count what is there."

That last one is the best line on the site, because it is concrete, it is a scene, and it is a *test* the operator recognises.

**The problems with how it is told:**

1. **It is told in one register, fifteen times.** Every page is: short problem list → capability list → "Ready to …?" → two buttons. A reader who lands on three pages feels they have read the same page three times. There is no variation in form — no narrative page, no day-in-the-life, no before/after, no "what changed for a property like yours".

2. **No characters, no change over time.** The story is always in the present tense and always about the system, never about a person: no owner, no receptionist, no barman, no named property, no "six months ago this happened; now this happens". Narrative requires change; this copy only has states.

3. **The hub homepage does not tell a story at all.** At 330 words it is a directory: five product cards, three benefit bullets, a contact button. Its headline — "Run exceptional hospitality, effortlessly." — is a category slogan that could sit on any hotel software site in the world. The one distinctive thing the business has (built in Botswana, for Botswana operating conditions and price points) is in the footer, not the hero.

4. **Naming taxes the reader.** "Tsa Bonno HospitalityOS" is the umbrella; "LodgingOS", "HotelOS", "PropertyOS" are products; "Restaurant POS" and "Bar POS" are… also products, but named in a different system. A guest-house owner in Maun has to work out that their guest house is "LodgingOS" and not "HotelOS", and that "HospitalityOS" is not a fourth thing to buy. The site knows this — it spends a sentence on every page explaining that HotelOS is separate and coming soon — which is the tell that the naming is costing comprehension.

---

## 4. Persuasion

**What works**

- **Price transparency.** Every price is on the page, in Pula, with the annual term stated. For this market that is a genuine differentiator and it is done well.
- **Package boundaries are honest.** "These packages do not include the separate Bar POS licence or accommodation products" is exactly the sentence most vendors omit.
- **Trial terms are specific**: one month, no credit card, once per property, capacity limits apply. The code backs all four.
- **The unsigned-installer guidance** is the single most credible piece of copy on the site. Telling a prospect "Windows will warn you, here is why, here is how to verify us, stop and ask if anything looks unfamiliar" buys more trust than any testimonial would.

**What is missing**

1. **No social proof whatsoever.** No testimonial, no case study, no customer name, no logo wall, no review count, no "used by N properties". Verified across all 26 source pages. The only trust signal repeated is "Built by Batswana" — 27 occurrences — which is a *values* claim, not *evidence*. For an unknown vendor asking P18,999/year, evidence is the binding constraint, not features.

2. **No demonstration.** Zero `<video>`, zero embedded demo, zero interactive product tour, zero annotated screenshot walkthrough. The product screenshots are real and good — but they are static and unlabelled beyond "sample data". A 40-second screen recording of one booking from enquiry to final balance would outperform the 2,065-word restaurant page.

3. **No risk reversal beyond the trial.** Nothing about what happens to a customer's data if they leave, whether they can export it, whether the annual fee is pro-rated, what support response times are, or where data is hosted. The privacy page says "Data is stored securely and access is restricted to authorised personnel only" — which is the weakest possible formulation for a financial system.

4. **No competitor framing.** "Why switch" explains why to leave manual admin, not why to choose this over the incumbent or over a generic international product. The price advantage is stated ("Priced for reality") but never quantified against the alternative.

5. **CTAs are inconsistent.** Six verbs for two actions: "Get started", "Start trial", "Start free month", "Start your free month", "Contact us", "See packages", "Compare packages". "Get started" on the homepage goes to an enquiry form; "Start trial" in the header opens a product chooser. Same site, two different meanings for "start".

---

## 5. UX and ease of use

**Verified strengths** (all confirmed in the browser at both viewports, on all 40 pages):

- No horizontal overflow, no broken local images, exactly one `h1` per page, skip link, visible focus rings, `prefers-reduced-motion` honoured.
- Mobile menu opens correctly on every page; the floating WhatsApp button is correctly hidden below 640px so it does not cover prices or controls.
- Breadcrumbs are unstyled lists, not numbered.
- All 1,695 internal links, assets and anchors resolve after the build's cross-site rewrite.
- Lead forms fail honestly: a conflict or timeout produces "We could not confirm whether your enquiry was received. Please contact us on WhatsApp or email before trying again" — not a fake success.
- The installer is product-scoped: registering for Restaurant POS can never reveal a LodgingOS binary, and the release/installer is never exposed without registration (tested with and without JavaScript).

**The three dead ends**

1. **The homepage's primary CTA leaves the funnel.** Hero button "Get started" → `contact.html`, an enquiry form promising a reply "usually within one working day". Meanwhile the header's "Start trial" opens the instant installer chooser. The homepage sends its warmest traffic to the slowest path.

2. **Restaurant and Bar pricing loops.** `restaurant-pos.html` → "Compare Restaurant packages" → `lodge.tsabonno.com/packages.html#restaurant-packages` → the only button in that section is "Compare Restaurant POS" → back to `restaurant.tsabonno.com`. Same for Bar. Three package cards on the pricing page have **one** CTA between them, and the four Bar add-ons have **none**. A visitor who has decided on "Restaurant Control" has no action available.

3. **`download.html` contradicts itself.** "Download the installer above and run it" — there is no installer above (by design: it appears only after registration). The page also promises "Release notes available on GitHub" with no link, on a page whose whole purpose is to hand over a file.

**Smaller frictions**

- The contact form asks for business name, name, email, phone, interest, notes, and does not say what happens to the data beyond "we reply by email".
- The contact FAQ answers only lodging questions ("What do we actually test in the free 1-month trial? LodgingOS supports guest houses, B&Bs…"), even though the form's interest selector offers Restaurant POS, Bar POS, HotelOS and PropertyOS.
- The ecosystem pricing page — which sells four products — still renders "Tsa Bonno LodgingOS" as the header brand and links its logo to the lodge home. The `<title>` was corrected ("Tsa Bonno Pricing | LodgingOS, HotelOS, Restaurant and Bar POS"); the visible brand was not.
- `restaurant-pos.html` declares "these packages do not include the separate Bar POS licence", then runs three sections about bars: "Features that keep your bar running", "Know your pour cost", "From first pour to last count". The longest, best-written page on the site is also the most confused about what it is selling.
- No search, no sitemap link, no pricing link in the restaurant/bar nav — the restaurant nav offers only Restaurant POS, Download, Brochure, Contact, so pricing is reachable only by scrolling 2,000 words.

---

## 6. Creativity and craft

**Genuinely good**

- The device-frame hero (desktop window + Manager App phone in a keyed desert frame) is distinctive, product-specific and instantly explains "desktop plus phone".
- The restaurant page's "Seven workspaces. One application." structure with imperative section headings ("See every table. Manage every reservation." / "Orders appear instantly. Tickets route by station." / "Open with a float. Close with certainty.") is the strongest writing on the site. It is the only place where the copy is organised around the operator's shift rather than the product's module list.
- The per-product accent colours, section tags and gradient headings give the family a coherent identity without a redesign.

**Where craft is thin**

- **Asset reuse is severe.** `restaurant-pos.html` has 12 image slots and 4 distinct images — `restaurant-service.webp` appears five times, `desert-bar.webp` four times. The same `financial-dashboard` hero is reused on packages, download, why-switch, manager-app and control-center. Readers notice repetition on a long page; it reads as unfinished.
- **Approximately 4.6 MB of unused assets ship** (`desert-modern-hero.png` 2.2 MB, `safari-landscape.jpg` 737 KB, `booking-site-lodge.png`, `bar-service-stock-sample.png`, `booking-site-book.png`), and the brochure PDF is 5.9 MB.
- **The blog is not publishable as SEO content.** Six posts of 314–555 words, no visible dates, no author, no `datePublished`, and — critically — the build **drops their structured data entirely** (see §7). They will not rank and they do not persuade.
- **No motion, no video, no interactive element anywhere.** The only interactive flourish is the trial modal.

---

## 7. Claims vs code

Every material claim was traced. Results:

| Claim (site) | Code evidence | Verdict |
|---|---|---|
| Lodge Starter/Standard/Pro at P8,999 / P12,999 / P18,999 | `src/shared/commercialEntitlements.js` | ✅ Exact |
| Hotel Core P37,998 + add-ons P9,000/6,000, 9,000/5,000, 18,000/12,000, 12,000/5,000, 9,000/4,000 | `commercialEntitlements.js`, `quote.js` `addonPrices` | ✅ Exact (add-ons) |
| Restaurant Service/Control/Growth P13,999 / P20,999 / P25,999 with the stated feature boundaries | `RESTAURANT_SERVICE_FEATURES` / `CONTROL` / `GROWTH` | ✅ Exact |
| Bar Base P4,500 + P2,500 / P3,500 / P2,000 add-ons | `commercialEntitlements.js`, price-catalogue migration | ✅ Exact |
| 120/400/600 bookings, 6/20/30 rooms, 2/5/10 users | `subscriptionPlans.js` | ✅ Exact |
| "80+ permissions" | capability catalogue (`accessControl.js`) | ✅ Conservative |
| AI assistant works without a connection | `aiOrchestrator.js` + `localAssistant.js` | ✅ True |
| Offline queuing, Manager App push notifications, device-local queue | desktop JSON/JSONL queue, PWA service worker | ✅ True, honestly scoped |
| "Multi-outlet POS — run separate outlets for bar, kitchen, spa, or shop" shown with no plan qualifier | `multi_outlet_controls` is **excluded** from Restaurant Service and Control and from Pro; it ships in the Bar Growth add-on and Enterprise | ⚠️ **Overstated** |
| Restaurant-only pricing "does not include the separate Bar POS licence", followed by three bar sections | Bar content on the restaurant page | ⚠️ **Incoherent** |
| HotelOS "coming soon" and "trial, purchase and activation will open when it launches" | quote form is live and collects a real, priced quote request; `planPrices.Hotel.annual` is `null` so the summary renders **"To be confirmed"** while the page states P37,998 | ⚠️ **Contradictory** |
| "Actual desktop and Manager App screens — sample data" | real captures | ✅ True |
| Hub hero photo alt: "Tented lodge suites and a stone terrace beside the Botswana savanna at sunset" | the same asset family is labelled "Generated illustrative … no product interface is shown" on the restaurant page | ⚠️ **Inconsistent** — the hub implies real photography of real properties |
| "We will confirm your registration by email" (trial modal) | no email infrastructure in the repo; leads land in `marketing_leads` and are worked through the CRM pipeline | ⚠️ **Unbacked by code** |
| "Release notes available on GitHub" | no GitHub link on the page | ❌ False |
| Blog Article + BreadcrumbList structured data | present in all six source posts (12 blocks, all inside `<body>`) but the build only preserves JSON-LD found in `<head>` | ❌ **Dropped at build** |
| One blog post's canonical entity URL | `…/blog-choose-accommodation business-management-system` (a space in the URL, from a botched rename) | ❌ Invalid |

Nothing was found that overstates the financial or offline capability of the product. That is the important result: the risky claims are all true. The inaccuracies are confined to packaging, imagery provenance and one broken link.

---

## 8. Release truth

**Build and output.** `npm run marketing:sites` rebuilds all six sites from source and reports "all links, assets and anchors resolve". Before that rebuild, `output/marketing` was five days older than the source files, which is why earlier reviews reported defects (LodgingOS-branded pricing `<title>`, numbered breadcrumbs, visible mobile WhatsApp button) that no longer exist in source.

**Audit gate.** `npm run audit:marketing-site` **fails out of the box** — 65 failures, exit 1 — because `MARKETING_SITES_BUILD` defaults to `.tmp/marketing-qa-audit-20261122-final`, a build snapshot dated 22 Nov 10:26 that predates the CSS fixes committed at 15:00. `.tmp/` is gitignored, so the gate is not reproducible on a clean clone and an empty `.tmp` would 404 every generated page. Pointed at a fresh build, the same gate reports **0 failures across 56 source and 80 generated captures**. The site is clean; the gate's default input is not.

**Tests.** `npm run test:marketing-site` passes 25/25 (22 contract tests, 3 browser tests, ~70 s). One browser test — the download funnel — failed once at 38 s waiting for the installer link and passed on re-run at 17 s. It is timing-sensitive, not broken.

**Deployment.** No CI workflow builds or deploys the marketing sites, and `output/` is git-excluded. Production state cannot be inferred from this repository; the audit above applies to source and to a local build of it.

---

## 9. Prioritised fixes

### P0 — funnel breaks

1. **Give Restaurant and Bar their own pricing with per-package actions.** Three cards, one CTA that returns to the page it came from, is a dead end. Either add `packages.html` to the restaurant and bar sites, or move the restaurant/bar pricing sections to those subdomains and point the lodge page at them. Every card needs "Start free month" or "Request an invoice for this package".
2. **Fix `download.html`'s copy.** "Download the installer above" and the unlinked "Release notes available on GitHub" are on the page whose only job is to hand over a file. Replace with "Register above to reveal the installer" and either a real release-notes link or no claim.
3. **Stop dropping blog structured data.** Move the two JSON-LD blocks into `<head>` in all six posts (or extend the build to carry body JSON-LD), and fix the `…/blog-choose-accommodation business-management-system` URL.
4. **Make the audit gate reproducible.** Either build into the temp root at audit time, or fail with a clear message when `MARKETING_SITES_BUILD` is absent, instead of silently auditing a five-day-old snapshot.

### P1 — persuasion

5. **Add evidence.** Two or three named customer stories with one number each ("cash-up variance down from X to Y", "Month-end from 3 days to half a day") will do more than any remaining copy work. If customers cannot be named, publish anonymised operating results and be explicit about why they are anonymous.
6. **Record one demo.** 40–60 seconds, one workflow, no voiceover needed beyond captions, embedded on the homepage and each product page.
7. **Unify the primary action.** One verb ("Start free month") and one destination (the product chooser) everywhere. Homepage hero included.
8. **Add a product-selection table.** Property type → product → package → price. This is the question the site is actually being asked, and no page answers it in one view.
9. **Fix the pricing page's brand.** The ecosystem pricing page should not carry a LodgingOS header and logo when it sells four products.

### P2 — accuracy and craft

10. Qualify "Multi-outlet POS" on the features page (Enterprise/Bar add-on), or move it under the plan label it belongs to.
11. Remove the bar sections from `restaurant-pos.html`, or retitle the page "Restaurant and Bar POS" and price accordingly.
12. Make the imagery provenance consistent: either call the desert photography illustrative everywhere, or replace the hub hero alt text with something that does not imply a real property.
13. Fix the HotelOS quote summary: price the core line from the stated P37,998 rather than rendering "To be confirmed" beside it.
14. Replace the reused images on `restaurant-pos.html` (five uses of one photo) and drop the ~4.6 MB of unused assets.
15. Make the FAQ answer for restaurants and bars, or move the product-specific FAQ to the product pages.
16. Add the missing trust content: data ownership and export, hosting location, support response times, refund/pro-ration policy.
17. Say what actually happens after the trial form is submitted. Either send the confirmation email the modal promises, or change the copy to "we will contact you" and make sure the lead is worked.

---

## 10. Evidence log

- `npm run marketing:sites` → 6 sites, 40 pages, 1,695 refs validated, 0 broken.
- `MARKETING_SITES_BUILD=output/marketing npm run audit:marketing-site` → 56 source + 80 generated captures, **0 failures**.
- `npm run audit:marketing-site` (default) → 136 captures, **65 failures**, all `breadcrumbListStyles: ["decimal"]` and/or mobile `floatingContactVisible`, all from the 22 Nov snapshot; source captures: 0 failures.
- `npm run test:marketing-site` → 25 pass, 0 fail (one earlier funnel failure at 38 s did not reproduce; re-run 17 s).
- `grep` for testimonial/case study/logo wall/review → none; `<video>`/`youtube`/`vimeo`/`<iframe>` → 0 across 26 pages.
- Blog word counts: 555, 442, 425, 335, 334, 314; no `datePublished`, no visible date.
- Generated blog pages contain 0 `application/ld+json` blocks; source posts contain 2 each, all after `</head>`.
- Homepage: 330 words; hero CTA → `contact.html`; header CTA → product chooser modal.
- `restaurant-pos.html`: 2,065 words, 12 image slots, 4 distinct images, 3 bar sections.
- `packages.html`: restaurant section 3 cards / 1 CTA; bar add-ons 4 cards / 0 CTAs; header brand "Tsa Bonno LodgingOS".
- `quote.js`: `planPrices.Hotel = { annual: null, setup: null }` → "To be confirmed"; add-on prices match the page exactly.
- `src/main/domains/settings.js`: `initializeCompanySetup` provisions the company and first admin, so the advertised trial is genuinely self-service after download.
- `supabase/migrations/20260610000000_marketing_site_leads.sql`: `marketing_leads` is anon-insert / authenticated-read; no trigger or edge function sends email.
