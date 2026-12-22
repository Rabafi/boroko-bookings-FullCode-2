# First-client qualification

## 0291 diagnostic candidate

The Windows x64 hospitality POS 1.5.8 installer is at `dist/hospitality-pos/Tsa-Bonno-Restaurant-Bar-POS-1.5.8-x64.exe`. SHA-256 is `C1DFCA55BB79EA54B3FABFEB2494DB7CFE7A9400347E96907B616D85DEE6FF5B`. Authenticode reports `NotSigned`. This diagnostic artifact is unsuitable for customer distribution.

The frozen desktop fingerprint matched before and after packaging. The product workflow verified the service stage before NSIS. The payload passed 7-Zip integrity and matched 2,317 service files, with 282 migrations. Packaged offline startup and the Practice setup and guarded reset prompt passed. See `installer-0291-final2-{build.log,payload.json,startup.log,result.json}`.

The isolated database gates passed 97/24/1 and the local UI gate passed 26/26. An installed Windows service upgrade, signed online upgrade, approved packaged guides and physical trading acceptance remain unproved. The public feed still requires a newer approved signed release and provisioned public trust for a real upgrade. No public release or hosted deployment was made.

## 0290 frozen candidate

The local Windows x64 hospitality POS 1.5.8 NSIS installer is at `dist/hospitality-pos/Tsa-Bonno-Restaurant-Bar-POS-1.5.8-x64.exe`. Its SHA-256 is `E204C64DC34A2ACDC6F1ECFD5A82888B1F88B15CBFE9388FD3FF647FB6EB926C`. Authenticode reports `NotSigned`. This diagnostic artifact is unsuitable for customer distribution.

The desktop fingerprint matched before and after packaging. The product workflow verified the service stage immediately before NSIS. The payload check passed 7-Zip integrity and verified 2,316 service entries against the stage, including its manifest. The stage contains 281 migrations. Packaged offline startup and the Practice setup and guarded reset prompt passed 1/1. See `installer-0290-actual-final-{build.log,payload.json,startup.log,result.json}`.

The isolated database gates passed 96/24/1 tests, including the populated upgrade and encrypted physical recovery. Local UI checks passed 19/19, including the paid Basic shift workflow with fixtures. These checks did not install or upgrade a Windows service. A full installed trading and handover day remains unproved.

The public feed was reachable on 22 December and returned v1.5.6 without a signed manifest. Controlled update and rejection tests passed. A newer approved signed release and provisioned public trust are required for a real upgrade. See `online-feed-qualification.json`. Approved guides compatible with 1.5.8 are also missing. No release was published and no hosted migration was applied.

## Historical candidates

The local Windows x64 hospitality POS 1.5.8 NSIS build completed with publishing and signing disabled. The diagnostic installer is `dist/hospitality-pos/Tsa-Bonno-Restaurant-Bar-POS-1.5.8-x64.exe`. Its SHA-256 is `445FC570AF1A6A28129A6BA16EF17AAC7D62F754C9B12DCDB4F1450574B1E41F`. Authenticode reports `NotSigned`.

The service stage verified 2,311 files and 280 migrations immediately before packaging. The source fingerprint matched before the build, before NSIS and after packaging. The build lacked the approved manual and quick-start PDFs and an approved public update trust key. The installer is unsuitable for customer distribution. See `installer-rebuild-nsis.log` and `installer-rebuild-result.txt`.

The actual NSIS payload passed 7-Zip integrity checking. All 2,311 service file hashes matched the manifest and 2,317 archive entries matched by size and CRC. The packaged executable passed the isolated offline startup and Practice reset-confirmation smoke test 1/1. The test did not install the application or provision a Windows service. See `installer-rebuild-archive-verification.json` and `installer-rebuild-startup.log`.

The isolated 0274 to 0289 populated upgrade passed 1/1, including preserved record and operation identities and the capabilities handshake. The 0289 suggestion, correction and privilege run passed 5/5. An earlier 0288 run passed 5/5, including encrypted physical recovery and briefing publication. Server upgrade policy checks passed 33/33. Local UI checks passed 19/19 with an installed browser, including opening a paid Basic shift. These checks use fixtures and do not establish elevated Windows service installation or a complete packaged trading day.

The full `test:bar` run recorded 1,303 passes, 35 failures and 8 skips. All 35 failures were in guide suites requiring missing historical PDF assets, Python or the approved PDF pair. See `retest-bar-0289.log`. The approved guide gate remains failing.

The public release feed was reachable and the unsigned latest release was rejected. Controlled signed update and refusal tests passed. A real signed upgrade requires an approved public trust key and a newer signed release manifest. The linked hosted migration ledger is behind source. No hosted migrations or customer data were changed.

Remaining acceptance includes approved offline guides in the installer, provisioned public trust, a real signed update, elevated service upgrade and full packaged trading on a sufficiently provisioned isolated Windows host. The three master phase gates remain open. No public release was published.
