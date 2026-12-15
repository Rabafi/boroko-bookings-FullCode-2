# Independent marketing redesign review — 2026-11-16

## Findings

1. **The chosen homepage direction is incomplete.** The homepage still uses the earlier green, sans-serif design rather than the warm editorial direction selected from the concepts. Its hero shows the desktop product but does not include the Manager PWA alongside it. The actual PWA screenshot is available on the separate Manager App page. The selected concept and brief call for both desktop and mobile product imagery in the main presentation.
2. **The build output override can erase an existing directory.** `MARKETING_OUTPUT_DIR` is constrained lexically to a child of `.tmp`, but the build recursively removes the selected output directory before generating. Pointing it at an existing `.tmp` directory containing unrelated evidence or work deletes that content. Require a dedicated, verified disposable output directory or fail when an existing directory is not marked as generated output; account for symlinks and junctions when enforcing containment.

## Verification

- `npm.cmd run test:marketing-site`: 8 tests passed.
- `npm.cmd run test:public-domains`: 11 tests passed.
- Independently viewed the local homepage and Manager App page, and the generated Lodge and Bar homepages, in the in-app browser. Lodge and Bar have distinct styling; HotelOS and PropertyOS appear as coming soon in the homepage product chooser. The Manager page contains actual PWA screenshots.
- No production deployment or live subdomain configuration was verified as part of this review.
