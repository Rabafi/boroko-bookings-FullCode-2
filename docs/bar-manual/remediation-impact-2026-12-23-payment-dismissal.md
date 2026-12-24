# Payment recovery manual impact

The local Bar Till keeps the payment view open during submission and while an original attempt needs reconciliation. Back and Escape retain access to the existing recovery controls. Ordinary cancellation and Restaurant behavior remain unchanged.

The manual and quick-start explain the blocked dismissal, checking the original attempt and retrying only its saved identity. The mounted synthetic regression covers the waiting, uncertain, retry and definitive-refusal states.

S58 shows the unresolved attempt, the original-attempt retry, Re-check Sales and the guarded Back control. The raw and annotated images were captured from the mounted Till with a simulated lost response in isolated Chromium and visually reviewed. Capture source fingerprints and image checksums are in `assets/screenshots/payment-recovery-capture-20261223-v1.json`. Reproduce with `node docs/bar-manual/build/capture_payment_recovery_guard.mjs` using an installed Chromium browser and a new output directory if the default already exists.

The approved guide files remain unchanged pending independent review and approval. Packaged offline guide verification remains separate. The synthetic capture does not establish a real payment or physical-device behavior.
