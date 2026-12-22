# Online update and linked schema qualification

The local Bar updater is restricted to the hospitality POS release repository. It checks stable release metadata, verifies the signed manifest and installer identity, and stages a package for explicit manager review. Installation retains the existing no-open-work, encrypted backup and final verification checks. Offline package import remains available. Everyday trading does not require a cloud workspace login.

The public release feed was read on 22 December 2026. Its latest release was v1.5.6 and contained `latest.yml`, the Windows installer and its blockmap. It lacked `desktop-update-manifest.json`. The actual transport rejected that release. The controlled signed fixture covers a newer release and rejection, interruption, retry and policy boundaries. This does not establish a real signed online upgrade. No approved release key was available for this build, and no key was generated for production use.

Public trust can be provisioned at build time using `BAR_DESKTOP_UPDATE_PUBLIC_KEY_FILE`, `BAR_DESKTOP_UPDATE_KEY_ID` and `BAR_DESKTOP_UPDATE_PUBLIC_KEY_SHA256`. The staging script accepts only an Ed25519 public key with the separately supplied SPKI fingerprint. A packaged application uses the staged bundle exclusively. Publication requires configured trust. Without it, signed update verification fails closed. Never supply a private key to the staging script.

The linked Supabase project was queried through the Management API read-only endpoint for migration and function metadata only. The linked migration ledger ended at `20261215131000`. The source migrations `20261215133000` and `20261215134000` were absent from that ledger. The two entitlement v2 function names were present. The three device-push acknowledgement function names queried were absent. See `linked-schema-read-only.json`. No hosted migrations were applied. The environment's separate project reference differed from the workspace-linked reference and was not queried. The metadata check does not establish full function-definition parity or deployment of edge functions.

## Reconnect regression

Background checks skip a reported offline connection. A reported reconnect prompts a fresh authorized check within the five-second polling interval, with a 15-second minimum between reconnect attempts. GitHub reachability and signature validation remain independently checked. An overlapping check schedules one follow-up. The controlled transport and trust tests passed 9/9. A real signed online upgrade remains unqualified.

Bar manual impact is required for the update and recovery guidance. The existing manager review and offline import controls remain unchanged. The approved guide review must confirm the reconnect behavior before release. No screenshots or quick-start controls changed in this source fix.
