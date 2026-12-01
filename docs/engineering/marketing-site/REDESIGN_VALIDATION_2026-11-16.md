# Marketing website redesign validation — 2026-11-16

## Direction and scope

The marketing homepage follows the approved desert-modern direction in `docs/design/marketing-directions-modern-2026-11-16/06-desert-modern.png`: warm plaster and terracotta, an editorial headline on the left, and a wide desktop product screen paired with the actual Manager App screenshot. At 1366×728 the browser preview matches the reference composition and fold. At 390×844 the headline remains on the pale wall, the menu stays at the right edge, and both real product screens remain visible above the product cards.

Four new desert-modern assets and ten replacement photo scenes were generated for the site. The ten former stock-photo sources were replaced in place and their AVIF/WebP variants rebuilt. They are marketing atmosphere, not product evidence:

- `marketing-site/assets/photos/desert-modern-hero.webp` — warm plaster, terracotta arch and Botswana savanna hero background.
- `marketing-site/assets/photos/desert-lodge.webp` — lodge and savanna card image.
- `marketing-site/assets/photos/desert-restaurant.webp` — restaurant card image.
- `marketing-site/assets/photos/desert-bar.webp` — bar card image.
- Existing photo paths for lodge exterior, reception, guest room, lodge lounge, Okavango landscape, restaurant, bar stock, financial follow-up, inventory checking, and reporting now contain generated Botswana scenes. Their responsive image variants and manifest entries were updated.

The desktop LodgingOS screenshot and Manager App screenshot in the homepage mockup remain the actual application screens, labelled as sample data. Genuine application screenshots under `marketing-site/assets/screenshots/` were retained. The Lodge shell keeps its green identity; Restaurant uses coral and plum; Bar uses a separate sienna and cocoa palette; Hotel uses copper; Property uses slate. Warm paper and editorial typography unify the marketing pages while preserving each product identity.

## 2026-11-17 follow-up: hero contrast and breadcrumb flow

Independent visual review found that shared image-led page heroes could paint their photo over the darkening gradient, while hero copy and dark CTA panels inherited dark body text. The shared page hero now stacks the photo at z-index 0, its overlay and bottom fade at 1, and content at 2. Hero text uses a light foreground; dark CTA panels use light headings and body copy. The Windows download status line now inherits the hero color.

The same review found a duplicate `padding-top:100px` on 20 breadcrumb navs. Those inline offsets are removed. The sticky header remains in normal flow, so breadcrumbs now follow its bottom edge and the hero follows the breadcrumb row without a large blank gap.

## Audit and review findings

- Independent review finding 1 is resolved: the homepage follows the chosen warm direction and pairs the desktop dashboard with the real Manager App screen.
- Independent review finding 2 is resolved: `MARKETING_OUTPUT_DIR` must point to a new direct child of `.tmp/marketing-qa-*`; the builder rejects an existing output, links/junctions and paths outside the safe temporary root rather than deleting prior evidence.
- Marketing audit F13 is now addressed with five native feature disclosures on `restaurant-pos.html`. They are open by default for desktop and no-JavaScript use; on phone widths JavaScript closes them progressively, while direct feature links open their matching section. All feature copy remains present.
- Restaurant POS disclosure summaries are styled for keyboard focus and native disclosure semantics. Source links and feature anchors remain in the site contract.

## Verification

- `npm.cmd run test:marketing-site` — passed, 12/12, including hero/CTA contrast and breadcrumb/sticky-header regression checks.
- `npm.cmd run test:public-domains` — passed, 11/11. `node --check marketing-site/script.js` — passed during the original redesign verification.
- `npm.cmd run marketing:sites` — passed. All 40 pages validated with their links, assets and anchors: hub 670 refs, Lodge 517, Restaurant 195, Bar 150, Hotel 121, Property 109.
- The rebuilt output was inspected in-browser at 1366×768 and 390×844. Restaurant and Download heroes, the Windows installer safety card, and dark CTA banners were readable at both widths. Browser-computed layers are photo 0, overlay 1, content 2. The Restaurant CTA measured 14.0:1 for headings and 10.3:1 for body copy.
- Sticky-header checks at the top of the generated Restaurant and Download pages found no breadcrumb overlap: at desktop, header bottom and breadcrumb top were both 103px; at mobile both were 95px. The breadcrumb row ended at 145px/137px respectively, with the hero starting 16px later. On scroll, the header remained sticky and compact.
- No enquiry was submitted. The generated marketing images are not represented as product screenshots.

## Manual impact and release state

No Bar manual or quick-start update is required. This change affects public marketing presentation, generated images, and marketing-site build/test tooling only. It does not change an in-app Bar workflow, control, permission, operating step, financial or stock behavior, recovery path, supported equipment, or guide applicability. No approved guide, screenshot, packaged guide, or manifest changed.

The work remains local source and QA output. Nothing was deployed, published, committed, or pushed. Live DNS, subdomain hosting, production forms, and analytics were not changed or verified.

## Evidence paths

- Reference: `docs/design/marketing-directions-modern-2026-11-16/06-desert-modern.png`
- Source: `marketing-site/index.html`, `marketing-site/restaurant-pos.html`, `marketing-site/download.html`, `marketing-site/script.js`, `marketing-site/styles.css`, `marketing-site/src/sites.mjs`
- Build guard and contract: `scripts/build-marketing-sites.mjs`, `tests/marketing-site-contract.test.mjs`
- Current six-site build: `output/marketing/{hub,lodge,restaurant,bar,hotel,property}/`
- Original redesign QA output: `.tmp/marketing-qa-desert-modern-final2-20261116/`


## 2026-11-17 follow-up: generated hardware composition and copy corrections

- Replaced the flat laptop mockup with a generated photorealistic laptop-and-phone frame. Its display fills are transparent, with the real LodgingOS desktop and Manager App captures fitted inside using `object-fit: contain`; all screenshot pixels remain undistorted and visible.
- Updated homepage phone sources to the available 240/320/400/480px responsive derivatives. Focused tests check the 400px dashboard derivative against its original and verify both display apertures are transparent while the hardware bezel remains opaque.
- Tightened the mobile device stage to 108% width with a -4% offset. A 390px static composition check keeps the full laptop and phone within the viewport; the preview is `.tmp/device-mobile-390-qa.png`. The full device/screenshot composite is `.tmp/device-composite-final-qa.png`.
- Bar add-on availability and provider-supplied mobile data copy remain qualified. Restaurant wording reflects staff-triggered WhatsApp updates, on-demand owner digests, and the limited offline POS sale path.
- `npm.cmd run test:marketing-site` passed 15/15. `npm.cmd run marketing:sites` built all six sites and validated all 40 pages, links, assets, and anchors.
- `npm.cmd run marketing:images` previously stopped while writing `desktop-pos-1600.avif` with an AVIF encoder I/O error. Existing responsive Manager App derivatives were already present and remain verified against their source.
- The generated device composite and mobile viewport fit were visually inspected as static images. A browser-rendered homepage comparison was not captured because the available browser session rejected local preview navigation. Nothing was deployed, published, committed, or pushed.
