# Independent marketing website follow-up — 17 November 2026

## Scope and evidence

Reviewed the selected homepage reference against the local source at desktop and 390×844; checked the mobile navigation, HotelOS interest journey, PropertyOS coming-soon presentation, and sampled the generated Lodge, Restaurant and Bar pages. Compared findings with the 22 October audit and its later implementation report. This review did not exercise production submissions or inspect every page at every viewport.

## Findings and follow-up

- The homepage now uses the warm architectural composition and pairs the real desktop and Manager App screenshots, labelled as sample data. Lodge and Bar have visibly distinct product styling. HotelOS and PropertyOS are labelled coming soon.
- The source and generated Restaurant hero originally had the photo and overlays above the copy, and its dark CTA used near-matching dark text. After the correction, the source hero was independently viewed with readable copy at desktop and mobile sizes; the rebuilt Restaurant desktop page was also viewed. Other dark surfaces and links require the same review.
- A duplicate 100px breadcrumb offset on 20 pages created a large blank space below the header. After correction, the Restaurant source page was independently viewed at 390×844 with the breadcrumb and hero directly below the header.
- The generated Bar page had low-contrast Windows installer guidance on its dark hero. The source now has a targeted contrast rule and the marketing contract suite checks it. Its copy previously claimed no monthly internet bills while advertising live mobile oversight, and conflicted on whether recipes are excluded. Current copy states that connectivity is supplied by the customer's provider and qualifies add-on scope by the commissioned release.
- A direct Restaurant feature link (`#stock`) revealed detailed copy that claimed automated waitlist notification, an automatically sent owner digest and unqualified offline operation. The current source describes staff-sent updates, an on-demand owner digest and selected supported offline actions, with online requirements stated for other workflows. Focused contract checks pass; this review did not exercise the operational application itself.
- The homepage mobile menu opened and dismissed with Escape, returning focus to its toggle. The Hotel source page offered registration of interest, and the generated Property page labelled the product in development and coming soon. No form was submitted.
- Independent automated checks after the device and copy corrections: `npm.cmd run test:marketing-site` 15/15; `npm.cmd run test:public-domains` 11/11 after the earlier hero and breadcrumb fixes. Independently viewed the new homepage frame on desktop and at 390×844; both device edges were visible at the latter width. The implementer reports a successful six-site, 40-page build.
- The full image-regeneration command previously failed to write a generated image. An independent read-only decode check subsequently loaded all 248 images under `marketing-site/assets/generated` without error; this does not prove that a future complete regeneration will succeed.

## Deployment and limits

Nothing was deployed as part of this review. Local generated pages contain production subdomain links; the browser could not resolve the Property subdomain during one local navigation attempt. DNS, deployed headers, production forms and cross-domain journeys must be verified in the target deployment environment. The historical implementation report records prior fixes, but this focused review does not establish that every original F01–F16 finding was independently re-tested.
