# Marketing site page-by-page audit - 2026-11-22

## Coverage and result

Reviewed all 28 top-level `marketing-site/*.html` files, shared shell partials, and the six generated sites. The full browser audit captured each source page at 1366x768 and 390x844 (56 captures), and each generated page at the same sizes (80 captures). The report recorded zero HTTP, horizontal-overflow, broken-local-image, public-installer-link, mobile-menu, breadcrumb-marker, mobile-floating-contact, or product-hero CTA failures. After that audit, one unsupported Bar comparison bullet was removed; a fresh six-site build and focused source/generated Bar copy check passed. Per the user's direction, the 136-capture audit was not repeated for that lower-page copy-only edit.

The six generated outputs contain 40 pages and 337 assets, with 1,654 local references checked by the site builder:

| Site | Pages |
| --- | ---: |
| HospitalityOS hub | 16 |
| LodgingOS | 10 |
| Restaurant POS | 4 |
| Bar POS | 4 |
| HotelOS | 3 |
| PropertyOS | 3 |
| **Total** | **40** |

These are first-viewport captures. The audit also opened the mobile menu and verified its expanded state and Escape close. Product lead/download behavior was checked separately with mocked requests; no real leads were submitted. Relevant lower-page anchors were checked, including Restaurant `#stock` on desktop and mobile with JavaScript enabled and disabled, plus a mobile `#pricing` check for all three price rows and the absence/hidden state of the floating WhatsApp control. The browser audit does not prove every third-party service or live backend workflow.

## Source pages

| Page | Classification | Review result |
| --- | --- | --- |
| `404.html` | Public utility | Clear recovery links; no release link; desktop/mobile layout and mobile navigation checked. |
| `admin.html` | Internal CRM, noindex | Excluded from public-product review. Isolated screenshot is blank because the external SDK is blocked; no authenticated CRM UI or authorization review is claimed. See privacy finding below. |
| `bar-pos.html` | Public product | Reworked around bar service outcomes, approved Demo Bar stock screenshot, current annual price, and add-on/commissioning boundaries. Removed the unsubstantiated per-terminal-fee comparison. Installer follows confirmed lead capture. |
| `blog-choose-lodge-management-system.html` | Public article | Accommodation language widened; generated property imagery; title/advice no longer assume every buyer is a lodge. |
| `blog-payment-tracking-for-lodges.html` | Public article | Guest billing and payment follow-up broadened to accommodation operators; generated imagery. |
| `blog-reduce-waste-in-bar-and-kitchen.html` | Public article | Restaurant/bar topic retained; generated service imagery and clear stock-control framing. |
| `blog-signs-youve-outgrown-manual-admin.html` | Public article | Copy addresses accommodation operators inclusively; generated imagery. |
| `blog-what-owners-should-expect.html` | Public article | Inclusive accommodation wording and customer-facing benefits; generated imagery. |
| `blog-when-to-add-online-reservations.html` | Public article | Reservation advice broadened to accommodation businesses; generated property imagery. |
| `blog.html` | Public article index | Inclusive editorial positioning and generated lead imagery; article routes checked in generated outputs. |
| `booking-site.html` | Public product information | Branded guest-booking capability and customer-facing route checked; no live booking transaction submitted. |
| `brochure.html` | Public brochure page | Links to rebuilt 11-page PDF; product availability and Manager PWA scope clarified. |
| `contact.html` | Public contact page | Contact/trial paths remain available without submitting a real lead; mobile CTA stack reviewed. |
| `control-center.html` | Public feature page | Reframed as accommodation owner control center with real sample interface imagery and benefit-led hierarchy. |
| `download.html` | Public conversion utility | Direct entry does not reveal installer with JavaScript enabled or disabled; registration guidance remains actionable. |
| `enterprise.html` | Public product information | HotelOS is described as in development; planned scope stays future-facing. |
| `features.html` | Public feature page | LodgingOS capabilities and accommodation audience clarified; unsupported HotelOS/resort availability is not implied. |
| `hotel.html` | Coming-soon product interest | HotelOS labeled planned/in development; planned interface and sample data are not represented as available to trial or purchase. |
| `index.html` | Public home page | Kept the selected cinematic layout and warm palette, using generated venue imagery and the approved product-screen composition. Product choice and lead flow stay scoped. |
| `lodge-app.html` | Public LodgingOS page | Rebuilt with visible CTA, inclusive accommodation audience including nature-reserve accommodation, real desktop/Manager PWA captures labeled sample data, accurate Starter/Standard/Pro boundaries, and green identity. HotelOS/resort availability remains separate. |
| `manager-app.html` | Public feature page | Clarifies that the Manager PWA gives owner overview and selected actions; it is not globally read-only, and access depends on enabled features and user permissions. |
| `packages.html` | Public pricing page | Product prices and package entitlements checked against current copy; LodgingOS, Bar POS, Restaurant POS, HotelOS and PropertyOS availability are distinguished. |
| `privacy.html` | Public legal page | Shared shell, legal navigation, responsive layout and local assets checked. This is not a legal opinion or jurisdiction-specific compliance review. |
| `property.html` | Coming-soon product interest | PropertyOS modules, purchase language and availability are consistently future-facing; no module is presented as purchasable today. |
| `restaurant-pos.html` | Public product | Reworked around service outcomes, distinct terracotta identity, current Service/Control/Growth boundaries and pricing. Venue photo says “Illustrative dining scene”; no unsupported unlimited-terminal promise or false product screenshot is shown. |
| `terms.html` | Public legal page | Shared shell, legal navigation, responsive layout and local assets checked. This is not a legal opinion or contract review. |
| `thank-you.html` | Public conversion utility | Direct entry no longer claims a download or email confirmation occurred; installer appears only for a locally confirmed registration. Direct-entry behavior checked with and without JavaScript. |
| `why-switch.html` | Public product information | Benefits and accommodation examples broadened; generated imagery replaces prior stock-style interiors. |

Bar manual impact: no customer manual or quick-start update is required. This work changes public marketing presentation only; it does not change Bar setup, navigation, controls, permissions, daily workflows, or stock/financial behavior. The page uses an existing approved Demo Bar sample screenshot.

## Shared shell and interactions

Reviewed `head.html`, `topbar.html`, `mobile-overlay.html`, `footer.html`, and `cookie-banner.html` as generated by `marketing-site/src/sites.mjs`, plus shared navigation and responsive styles. Product identity, mobile menu state, breadcrumb styling, page titles, local image references, footer contact alternatives, and six-site route rewriting were checked. Breadcrumb lists render without browser numbering. The fixed WhatsApp control is hidden at widths up to 640px so it cannot cover mobile content, including Restaurant package prices; page navigation and footer still offer contact routes. Cookie consent remains a separate fixed bottom notice until the visitor chooses Accept or Decline.

## Installer lead-capture gate

Public pages, JavaScript, generated outputs, direct download/thank-you entry and failure paths were traced. There are no public HTML release or `.exe` links before a successful lead insert. An installer is shown only after a confirmed response and stays scoped to the chosen product; Bar and Restaurant share the POS release but retain distinct lead origin/source. Definite failures, timeouts and ambiguous outcomes do not expose a download. Blocked session storage uses the in-memory confirmed result for the current page session. Direct-entry, JavaScript-disabled and retry/failure cases were checked with mocked requests; no real leads were sent. Public GitHub releases remain reachable by anyone who already has their URL outside this marketing site.

Independent browser checks reported 13 mocked funnel cases passing. The local `npm.cmd run test:marketing-site` suite covers funnel and contract behavior; its last recorded run passed 22 contract tests plus 3 browser groups. No schema or migration dependency was added for lead capture.

## Source-level CRM privacy release blocker

### Linked project verification, 22 November 2026

Read-only inspection of the linked project's PostgreSQL catalogs confirmed that the broad authenticated SELECT and UPDATE policies are deployed and that `authenticated` has the corresponding table grants. The deployed `update_lead_status` is `SECURITY DEFINER`, is executable by `authenticated`, and has no internal admin check. No lead rows were read or modified. These policies and grants permit authenticated roles to read and update lead records; the function also permits status updates. Deployment remains blocked until authorization is remediated and tested.

The deployed `auth-master-admin` function was retrieved to an isolated temporary workspace for review. It verifies credentials against `master_admins`, then creates or updates a Supabase Auth account. Its creation path uses user metadata, which must not be trusted as an authorization claim; its existing-user path does not set that metadata. Any replacement authorization contract must preserve both browser CRM and desktop administrative callers and use server-controlled identity. No policy or function changes were applied.

This is a concrete source-level potential exposure, not a verified statement about production. Migration `20260610000000_marketing_site_leads.sql` creates an authenticated `SELECT USING (true)` policy (lines 24-29). Migration `20260610100000_marketing_leads_admin.sql` creates an authenticated `UPDATE USING (true) WITH CHECK (true)` policy (lines 1-7) and grants authenticated execution of the `SECURITY DEFINER` `update_lead_status` function, which has no internal role check (lines 9-24). The newer `update_lead_crm` function adds a `super_admin`/service-role check, but does not remove the older policies/function in source migrations reviewed.

There are direct CRM table callers: `marketing-site/admin.js` selects and updates `marketing_leads` using its Supabase session (lines 137-160); desktop IPC wraps CRM callers in master-admin/capability or fresh-reauth checks (`src/main/index.js`, lines 6781-6791), and the database adapter performs direct table reads/updates. The source for the `auth-master-admin` Supabase Edge Function was not found in this checkout, so its issued role claims cannot be verified. No live table grants, deployed policies, function privileges, or customer rows were queried. A linked Supabase CLI read-only attempt could not complete in this environment.

Do not treat production exposure as confirmed or resolved. Keep release blocked until an authorized read-only deployment check verifies actual grants/policies/function privileges, and the missing edge-function role contract plus all browser/desktop CRM callers are traced. No safe local hardening migration was prepared: without the issuer contract, a policy change could either preserve broad authenticated access or break legitimate CRM access. Next: recover/review `auth-master-admin`, inspect live grants/policies read-only, then prepare a forward-only migration and isolated authorization tests covering anon lead insert, regular authenticated denial, authorized admin CRM access, and service-role behavior. No database change or deployment was made.

## Verification commands and evidence

- `npm.cmd run test:marketing-site` - final rerun passed: 22/22 contract tests and 3/3 browser groups.
- `npm.cmd run test:public-domains` - final rerun passed: 11/11 tests.
- `$env:MARKETING_OUTPUT_DIR='.tmp/marketing-qa-page-audit-20261122-final4'; npm.cmd run marketing:sites` - final build after the Bar comparison edit: six outputs, 40 pages, 337 assets, 1,654 local references.
- `$env:MARKETING_SITES_BUILD='.tmp/marketing-qa-page-audit-20261122-final3'; $env:MARKETING_AUDIT_OUTPUT_DIR='.tmp/marketing-qa-page-audit-visual-20261122-final3'; npm.cmd run audit:marketing-site` - 28 source pages / 56 captures, 40 generated pages / 80 captures, zero recorded failures.
- `npm.cmd run marketing:brochure` - rebuilt the 11-page brochure. `output/pdf/tsa-bonno-hospitalityos-brochure.pdf` was rendered and inspected page-by-page using the final contact sheet and targeted pages. Published copy SHA-256 is `63B398289B2DCBE2665C324EA85ABB1583262BE98C94872257E19731A5EF65ED` (6,089,371 bytes), matching the reviewed output.

Visual evidence: `.tmp/marketing-qa-page-audit-visual-20261122-final3/desktop-contact-sheet.jpg`, `mobile-contact-sheet.jpg`, `audit.json`, and per-page captures in `source/` and `generated/`. The final4 generated Bar pages were checked for the removed terminal-fee claim; the final3 visual screenshots remain representative because the only later page edit removed a lower-page text bullet. Brochure page renders: `tmp/pdfs/marketing-brochure-review-20261122-final2/`.

No deploy or commit was performed. CRM live state, authenticated CRM screen, legal correctness, external integrations, and real lead delivery remain unverified.
