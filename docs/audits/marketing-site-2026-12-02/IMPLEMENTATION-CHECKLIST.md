# Marketing site implementation checklist

Local implementation only; neither a release nor evidence of production deployment.

## Funnel and persuasion

- Homepage: Botswana operator workflows, starting annual prices, available-product free-month action, product selection and a sample-data screen walkthrough. Hotel and Property remain visible as coming soon. Existing screenshots are used; no customer results or endorsements were invented.
- Navigation: generated desktop and mobile trial actions use the available-product path; Hotel and Property use interest links. Source homepage actions align. Restaurant and Bar navigation includes pricing.
- Pricing: Restaurant cards and Bar Base have package-specific trial actions, and Bar add-ons lead to an enquiry. Add-ons remain optional and scoped by quotation. Restaurant P13,999/P20,999/P25,999 matches the later 20261117100000 migration; the older shared JS fallback was not changed. Live catalogue deployment was not queried.
- Restaurant: prominent bar-only sections were rewritten around restaurant service and ingredient costing; pricing excludes the separate Bar licence. Existing product imagery has visible provenance labels, and the homepage labels generated card scenes.
- Manager and Features: shorter leads; financial and permission boundaries remain explicit. Pro overview is read-only while selected mobile actions remain feature- and permission-gated. Brochure image dimensions are reserved.
- FAQ and privacy: answers cover available products, Hotel and Property interest, Bar add-ons, and package-dependent exports. User confirmed that app data can be exported; copy describes the evidenced package boundaries. Optional Google Analytics and the separate Supabase event tracker are explained; cookie settings can reopen choices.
- Customer results, named examples, endorsements and numerical outcomes are unavailable by user confirmation. Hosting location, support response commitments, data ownership and refund/pro-ration terms have not been established. The unsupported one-working-day enquiry promises and sample 24-hour booking confirmation claim were removed.

## Interest-only products and claims

- Hotel: public scripts no longer contain the release repository or fallback. The former quotation page leads to interest registration and describes P37,998 as the planned initial purchase; it no longer presents a trial or amount due. Public source and generated HTML, JavaScript and configuration are scanned for the release repository. Browser tests cover the Hotel page, former quote page, query-selected download and thank-you with and without JavaScript while intercepting external requests. Desktop release/update behavior and the public GitHub release were not changed.
- Property: chooser and registry mark it coming soon and route to interest; browser coverage includes the property page and query-selected download and thank-you paths, with and without JavaScript.
- Multi-outlet language identifies Restaurant Growth, Bar Growth add-on or eligible Enterprise scope. Financial and PWA boundaries are retained.
- Unsigned Windows installer guidance remains; download instructions now start with registration and the unsupported release-notes claim was removed.

## Technical verification

- Source and generated CSPs permit GA4 collection hosts and retain Supabase. Controlled browser checks intercept external traffic and check default-denied and accepted consent plus the separate event tracker. No live test leads or analytics events were sent.
- Cookie notice is in document flow, with accept/decline controls and a settings link. Browser coverage checks mobile menu access and first-visit stacking.
- All six generated articles retain Article and BreadcrumbList JSON-LD. Two malformed source entity URLs were corrected. Dates and individual authors were not invented.
- Contract tests follow current navigation and package boundaries. A delayed-release regression covers confirmed registration followed by slow release discovery; the artificial short timeout is limited to the timeout scenario.
- Fresh builds validate cross-site references. The audit builds its own input; browser and screenshot timeouts were increased. CI runs contract, generated build, browser and visual checks, but the workflow has not been run on GitHub.
- The fresh visual audit produced 136 desktop/mobile captures with zero failures after reducing cookie-notice spacing. Subsequent navigation label, illustrative image and enquiry-copy edits were not part of that capture set; see final verification for the rebuilt output. CI has not run remotely.
- No assets were deleted. Existing screenshots have sample-data captions; generated restaurant illustration captions identify their origin.

## Bar manual impact

No manual update required for these website-only acquisition and descriptive changes: they do not alter Bar setup, installed navigation, permissions, daily workflows, stock or financial behavior, recovery, equipment or available features. Reassess and verify packaged offline guides if a later change affects those product areas.

## Deployment

Production DNS, live catalogue/database, website publication and the existing GitHub release were not changed. Verify live pricing, deployment and domain routing separately before publication.
