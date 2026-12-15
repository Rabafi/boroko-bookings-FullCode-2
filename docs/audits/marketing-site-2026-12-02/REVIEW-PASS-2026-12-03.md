# Marketing review pass — 3 December 2026

Work is local; the website and release have not been published.

1. Lodge and Bar now have section navigation and expanded guest/owner and shift walkthroughs. Restaurant retains its detailed walkthrough. Package and permission caveats remain alongside relevant features.
2. The homepage and selected product and FAQ copy use more direct operator language. A full editorial review of every public sentence remains advisable.
3. Price is removed from the homepage and early product sections. Available product amounts remain on the pricing page and at the bottom of product pages.
4. Hotel planning prices, add-on estimator and quotation behavior were removed from public pages and JavaScript; Hotel and Property remain interest-only. The website's quote-download handler rejects Hotel tokens while retaining non-Hotel behavior. Internal catalogues and desktop release behavior were not touched; the live Supabase deployment was not modified.
5. Homepage cards grow with their contents and align actions; a sample-data LodgingOS booking screen replaces the POS image.
6. Explicit contrast styles cover pricing rows and Restaurant cards; Lodge workflow steps use light backgrounds; anchors have scroll margins. Browser verification results are recorded in the task handoff.
7. Five generated illustrations depict floor service, ticket handoff, receiving stock, staff and till close, with visible provenance labels. Built-in image generation used the prompt pattern: “photorealistic natural editorial scene in a contemporary Botswana restaurant, warm natural light, horizontal, no screens, interface, logos, writing or watermark,” with the respective activity. Optimized project files are `marketing-site/assets/generated/illustrations/restaurant-review-{floor,ticket,stock,staff,close}.webp`.
8. Windows warning was removed from product sales pages and appears after registration and in post-download guidance, with source checks and a stop/contact path.

Focused browser evidence is written to `.tmp/marketing-review/` as `source-` and `generated-` PNGs for home cards, Lodge, Restaurant, Bar and pricing, at desktop, mobile and narrow widths. The Restaurant card and price table checks verify computed text contrast and the product-navigation checks verify the target is not hidden under the header. These local screenshots are ignored build evidence, not deployed content.

The full 136-capture site audit passed before the final Bar/pricing copy and Restaurant narrow-layout adjustments. The final generated build and focused source/generated browser review cover those later changes. The focused review passed at 1366, 390 and 320 pixels. The existing brochure PDF's extracted text was checked for the Hotel Core amount and Windows warning and contained neither; this is a text check rather than a page-by-page visual reapproval of the PDF.

Bar manual impact: no update required. The website descriptions, navigation and installer-message placement change; the installed Bar setup, navigation, controls, permissions, workflow, stock/financial behavior, recovery and supported equipment do not. Existing Bar product guides and package contents were not changed. Reassess if the application or customer operating guidance changes.
