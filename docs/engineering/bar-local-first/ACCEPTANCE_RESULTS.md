# Bar local authority acceptance results

## 30 November 2026 — EV-295 protected recovery-account persistence and builds

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Modern main, preload and renderer compiled; Bar service staging verified 2,151 files. Main bundle contains `bar-local/cloud-recovery/auth-session.bin`, the recovery sign-in IPC and refresh race guard. Source fingerprint in `build/bar-local-server/manifest.json`: `03163841b5a38c3d07366c663de8fe3762e4d318e3af1f00d5bca24f74cb90c8`. |
| Modern main artifact | SHA-256 verified | `out/hospitality-pos/main/index.js`, 4,935,394 bytes: `FF6669CA24E4877ED557512861F567D8AC2487975DF3FE0D26B6E9AD3C722D4B`. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main, preload and renderer compiled. Main `legacy-pos/out/main/index.cjs`, 467,633 bytes: `C6DB511CD6E950C751481C9401958887D142065BDD6CCB7558331E79164065B8`. |
| Scope | Integrated source | Electron main stores recovery Auth tokens only in the OS-encrypted safeStorage file, serializes refreshes and persists token rotation before continuing, and clears the file on sign-out. The account session persists on the same desktop user; it does not configure service-side automatic backup or prove a Bar owner link. |
| Remaining recovery and acceptance | Pending | No tests, migrations, DB operations, install/restart, hosted receiver/trust configuration, signing, live cloud account activity or physical restore were performed. Automatic backups remain not configured; replacement remains blocked by missing independent latest-till/fence and external-file mapping. Build output does not establish installed behavior. `.git/index.lock` and unrelated worktree changes were preserved; no commit/push was attempted. |

## 30 November 2026 — EV-294 source hardening and Modern/Legacy builds

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main, preload and renderer compiled. Main `legacy-pos/out/main/index.cjs`, 467,633 bytes, SHA-256 `C6DB511CD6E950C751481C9401958887D142065BDD6CCB7558331E79164065B8`; preload `legacy-pos/out/preload/index.cjs`, 11,318 bytes, SHA-256 `0A7887BA156EF9CFC3D2F1953527CD86DA6A250A043A4213ABBA42187DE20BF2`; renderer `legacy-pos/out/renderer/assets/index-C_NmVXVo.js`, 797,147 bytes, SHA-256 `88B3E660C3C816B08EB3A403F2C6670571F66248A27B818C27C4CA448BEB3456`. |
| `npm.cmd run build:hospitality-pos` | Passed on the final recovery/status source | Modern main/preload/renderer compiled. Local Bar staging verified 2,151 files for service 0.1.0, PostgreSQL 17.6 and Node v24.14.0. The first attempt caught four TS18047 nullability errors in retained artifact validation; after correction, the final build also compiled the independent-watermark status separation and legacy-marker startup normalization. |
| Modern core artifacts | SHA-256 verified | Main `out/hospitality-pos/main/index.js`, 4,928,672 bytes: `997C74346B3800F270BA2D9147DCC7DED6B39EBB320749BDC41D866627C4911A`; preload `out/hospitality-pos/preload/index.mjs`, 119,474 bytes: `7EBB1F903F73B622489E41D14DF8013B2F4D502EEA281B62E17D11DBEAA6382B`. |
| Modern Bar workflow artifacts | SHA-256 verified from the final build | Local Recovery/System Health `HposSystemHealth-ByKEI4DR.js`: `73F771874B05875EA828E1D8712CA870C71B6D6A055A4AE9286DF6AC051BBCCB`; Cash & Close `HposCashClose-C-tVzbaf.js`: `D085B3D786211EA9C07FD237105FA49A6AC8D0666AF1CBAFC2A7B7F748811CB4`; Sell `HposTerminal-D-n5SLX_.js`: `5247F7D0E1441C2A71986C31694C9FE1585263D4F80197163CB92A19B97FBF91`; menu/catalogue `HposMenu-MYoHNZ68.js`: `01BDF49164A8F55F8BB1489E624D1AF2AFA0294DBF42766607B05E02613278B2`; Subscription `SubscriptionAccessPanel-BKhrLAZL.js`: `2F65C518209FB0840EF610575839730885D18EA6E39A7C0AF2AC64C0ACE1BAD7`; Welcome `Welcome-DpkZxOJK.js`: `B2A038CCC323FD45380D08D6A2E40236FCAFCCE87C41B8B9A86FBA34B692758C`. |
| Legacy POS workflow artifacts | SHA-256 verified | Customer Display `CustomerDisplay-CvT29j8i.js`: `69A9450F2277304F6E60D2E0D7A9D5C6CC987B534978ADAAFB51FF49EE1CC2ED`; Prep Board `KitchenDisplay-xFWiwGD4.js`: `7478D76F15AED90AE3F203EEC729839611B609EE9A27AC7D6F11A57AE826E51E`. |
| Staged Local Bar recovery service | Verified from the final build | `build/bar-local-server/server/dist/app.js`, 172,537 bytes, SHA-256 `8671E683A6AA7B5706AC845B83F10DBD1A3ACEB4AD25113424B5686BE4073C6B`; `server.js`, 18,870 bytes, SHA-256 `D0D7ED0C148BC6A02523A347B56EEEE04A8FCD02A4C3640EE182AD8C689CB915`; `operations/recoveryReplacement.js`, 79,466 bytes, SHA-256 `29C29059EF0362675BAACA063925C0FC299DC8AA15E4417D6900A678E22CE896`; `operations/cloudRecoveryTransfer.js`, 88,732 bytes, SHA-256 `390D2BB6B0656E7D69266C82FC2A0886022BAA20537871CADD86B42A9E602F4A`; `operations/witness.js`, 55,874 bytes, SHA-256 `7C8D18B3E2F7FDB1BA1A81AC663E0A9534A36EA87ADB4BA2D82F172A72BA2ADC`. Migration 0188 source and staged copies each SHA-256 `D7C67BF5F302AFF949A54EEF96934A2A544FE8EAA70B60DDEBBE0FD4E407D673`. |
| Tests, migrations, installed acceptance | Not run | Per instruction: no tests/disposable DBs, migration application, install/restart, live operations, hosted configuration/activation, signing, customer guides or physical qualification. Output hashes verify compiled files only and do not establish running-app behavior. `.git/index.lock` and unrelated worktree edits were preserved; no commit/push was attempted. |

## 30 November 2026 — EV-293 final integrated Modern/Legacy builds

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Modern main, preload and renderer compiled. Local Bar service staging verified 2,151 files; PostgreSQL 17.6 / Node v24.14.0. Source fingerprint: `f34d72b788ac2e0e88ec6bd1bf422aebcdaef655f450605460f60dc76c4cdcb0`. Existing Node `DEP0190` and Vite mixed-import warnings remain. |
| Local Bar migration stage | Verified | `0187_inclusive_comp_cogs_discount_validation.sql` source/staged SHA-256: `93597F55DB3DD4C71AD44F537352C67C5B006EAC9969BB1B3B80A2F1235EDCBB`; `0188_recipe_lot_allocation_evidence.sql` source/staged SHA-256: `D7C67BF5F302AFF949A54EEF96934A2A544FE8EAA70B60DDEBBE0FD4E407D673`. |
| Modern core artifacts | SHA-256 verified | Main `out/hospitality-pos/main/index.js`: `0D570BF2C3E224DE9FF5F4EB74138ABDFE1D9055D987FAD7CCAE00F6B688B0D0`; preload `out/hospitality-pos/preload/index.mjs`: `7EBB1F903F73B622489E41D14DF8013B2F4D502EEA281B62E17D11DBEAA6382B`. |
| New-Bar recovery setup handoff | Compiled in the Modern build | Existing post-setup local sign-in offers “Owner: sign in and set up cloud recovery”. The action performs the ordinary local login, then routes to `/hpos/system-health?tab=local` only when the service session returns role `owner` and capability `backup.manage`; other sessions go to POS. This is navigation to the existing owner-link workflow, not an authority-signature bypass or automatic cloud activation. |
| Modern workflow artifacts | SHA-256 verified | Welcome `Welcome-DeVaynCN.js`: `5C3FA73C605CE5219D552A6961E8EBA36654278CBDC936159A2501B2CD45F910`; Login `Login-DkyZp3kk.js`: `127DFC2473D446A6BE4423457FDAF284D2FDEE3462AAD3F22E2BACB5492677EB`; Local Recovery/System Health `HposSystemHealth-CMw_LJWW.js`: `12E1CDEA0A935196F2C1BF42D779DD6001116E2728B7C878473D19D5C251585E`; Cash & Close `HposCashClose-Bae7gHlr.js`: `6BFE022DBA5E115EC296819C9EA31F3940B4D0A3720563B20AAC0BDB91046337`; Sell `HposTerminal-BZyjkk00.js`: `ED2174F701BDACF7829A27886332EE3396D194E4524DCB470ECBD672E2B90C36`; local shell `LocalBarHposShell-C9aQ6RnW.js`: `0775348157F293979D99DDDC01FA79644A6119727736FE6CD931D6ABFE064142`; Stock Pro API `barLocalRestaurantStockApi-4W5GpLQU.js`: `E6CB1BB9C2B36101C4352173897D15A8CB9E4519B8000F1D6D8439EFB7C01EE9`. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main, preload and renderer compiled. Main `legacy-pos/out/main/index.cjs`: `C6DB511CD6E950C751481C9401958887D142065BDD6CCB7558331E79164065B8`; preload `legacy-pos/out/preload/index.cjs`: `0A7887BA156EF9CFC3D2F1953527CD86DA6A250A043A4213ABBA42187DE20BF2`; renderer entry `legacy-pos/out/renderer/assets/index-C_NmVXVo.js`: `88B3E660C3C816B08EB3A403F2C6670571F66248A27B818C27C4CA448BEB3456`; Customer Display `CustomerDisplay-CvT29j8i.js`: `69A9450F2277304F6E60D2E0D7A9D5C6CC987B534978ADAAFB51FF49EE1CC2ED`; prep board `KitchenDisplay-xFWiwGD4.js`: `7478D76F15AED90AE3F203EEC729839611B609EE9A27AC7D6F11A57AE826E51E`. |
| Tests, database and installed acceptance | Not run | Tests/disposable DBs, migration application, install, app/service restart, hosted configuration/activation, customer transactions, signing and physical qualification remain deferred. No commit/push was attempted because `.git/index.lock` exists and the shared worktree contains unrelated edits. |

**Acceptance boundary:** The build and hashes prove source compilation and staged/output artifact identity only. They do not prove the running app/service loaded these artifacts, that migrations were applied, or that Rabafi/runtime operations passed. The source now wires the Welcome cloud restore selection into the existing isolated importer, but still rejects non-empty/unverified external-file, till and pending-operation groups. Automatic cloud backup, trusted host fencing and installed/physical recovery acceptance remain open.

## 29 November 2026 — EV-290 Modern/Legacy integrated build

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed after one source syntax correction | Modern main/preload/renderer compiled. Staged Local Bar service verified 2,145 files, PostgreSQL 17.6 / Node v24.14.0. Existing Node `DEP0190` and Vite mixed-import warnings remain. |
| Bar migration stage | Verified | Migrations 0183–0185 are present in `build/bar-local-server/server/db/migrations/`; each source SHA-256 matches its staged SHA-256: 0183 `C6CF96D48CC50B740077AE07C7BC291E79A7B3D7CE688CA331345AD4DA65084B`, 0184 `57C759FB4C147341119ECB91309F6AA9B0FDE17A4D120DD10B67004C6FA43031`, 0185 `D964A0DE918D8922C626DE3248F8CCD4A11D2400BA8E2E889B897ACDA616681C`. |
| Modern artifacts | SHA-256 verified | Main `out/hospitality-pos/main/index.js`: `E44BA3FD2950F1EF8CC7DA6534794BB8600AB321C96243E0BD549D1DE6814B25`; preload `out/hospitality-pos/preload/index.mjs`: `8366A2870A250857C9D3A3E96F390AF6CC57192BCF9C098CD3FEC5052AB722FD`; Cash & Close `HposCashClose-CQZXIgAY.js`: `E04ADA5F01A69FD3966BD22673EF1CCE914BD859D005EA67ED944DD07D2B97C9`; Sell `HposTerminal-1jil0sMC.js`: `10E821CC5E72CBA5F5B0CFBC6D521CD7ECAF2BEDB9AF770F8D0AD5A52656E332`; Stock Pro API `barLocalStockProApi-BrGRTN5x.js`: `EA524598DF674D5E14EB4E9042FD606C4074C49376CA785D2AEAF91D4E7C9611`; Settings `Settings-CZVw-Td-.js`: `BA22F0619520160D6DF37F2CEFF9A17E2E19A2962E67E38034CFED6063F8EC3E`; Welcome `Welcome-DfZJUoeo.js`: `93680F459736734B792FA2014E3C37CEFB5D5A833C4A895A505047AE4854CE7B`. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main/preload/renderer compiled. Main `legacy-pos/out/main/index.cjs`: `15DC0F5EF4BA5BF9720180BEB1480759EAA93FC41F221D984D49AF5E28B72CEA`; preload `legacy-pos/out/preload/index.cjs`: `6923694CAAC2A921002ED89F3A7CF36E2632F3C552E7591046F28EBDE92A3460`; renderer `legacy-pos/out/renderer/assets/index-BnT2G3uM.js`: `EFC568DCC14D250F7AE169DDB88F48C8F7D133C25B105238BD9421C2E630F93C`. |
| Tests, migrations and installed acceptance | Not run | Explicitly deferred. No customer DB/service/app was accessed, migrated, restarted or installed; no live transaction, hosted activation, signing or hardware acceptance. `.git/index.lock` was preserved, so no commit/push was attempted. |

**Acceptance boundary:** These builds verify source compilation and staged artifact identity only. They do not mean the migrations are applied or that the running Rabafi app/service has loaded the changes. BAR-P3 cloud upload/restore remains unconfigured and offline replacement promotion remains blocked by the independent fence and complete recovery-evidence requirements.

## 28 November 2026 — EV-287 Modern build after new-Bar recovery guidance

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Modern main/preload/renderer compiled. The Local Bar service stage verified 2,143 files, PostgreSQL 17.6 / Node v24.14.0. Existing Node/Vite import warnings remain. |
| Modern artifacts | Verified | Main `out/hospitality-pos/main/index.js`: `864FE678FE3EDA41E0EE1352AB19A1B50AA30869937FD4C388202E293DC89F6B`; preload `out/hospitality-pos/preload/index.mjs`: `8366A2870A250857C9D3A3E96F390AF6CC57192BCF9C098CD3FEC5052AB722FD`; Welcome `out/hospitality-pos/renderer/assets/Welcome-T0NceFk3.js`: `DB604B130FAD17FEF914BE1913D6D08AEA247EE72B20015C1EE18588DF4DD2BE`; renderer `index-BGytz83O.js`: `13E8B0BC0546A4AB2E2432BB5A1C725921030B9DE4D1DEBB4A94F682B4CB822B`. |
| Legacy | Still verified by EV-284 | No Legacy source changed in EV-285–EV-287. |
| Installed acceptance | Not run | No migration, service/app restart, install, cloud backup, restore or live customer operation. BAR-P3 provider/scheduler/restore gaps remain. |

**Acceptance boundary:** This confirms source compilation and the updated onboarding guidance only. It does not enable hosted cloud recovery or prove that the installed app has loaded the change.

## 27 November 2026 — EV-285 Modern rebuild after recovery-guidance correction

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Modern main/preload/renderer compiled. Existing stage verified 2,143 service files (PostgreSQL 17.6 / Node v24.14.0). |
| Updated Modern artifacts | Verified | Main `out/hospitality-pos/main/index.js`: `864FE678FE3EDA41E0EE1352AB19A1B50AA30869937FD4C388202E293DC89F6B`; preload `out/hospitality-pos/preload/index.mjs`: `8366A2870A250857C9D3A3E96F390AF6CC57192BCF9C098CD3FEC5052AB722FD`; renderer `index-ChMGJLc0.js`: `379345D656782AF4A702F29ACA68C126861558D16F3AD3EE46A920AED922158B`; Local Recovery/System Health `HposSystemHealth-Bc_8zW_G.js`: `B196C3A9BCEC167AD1404A7104F6F1AD7131901533FF14DE7E5278CB01F9BCF4`. |
| Legacy | Still verified by EV-284 | No Legacy files changed for this recovery-copy correction; the EV-284 Legacy build/artifact hashes remain current. |
| Installed acceptance | Not run | No migrations, saved-service/app restart, installation, backup/restore, till reconnect or hardware qualification. The provider fence trust root is not provisioned. |

**Acceptance boundary:** Rebuild verifies the updated existing recovery guidance and Modern artifacts only. It does not establish an installed or physically qualified replacement workflow.

## 27 November 2026 — EV-284 Modern/Legacy builds and staged artifacts

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Modern Local Bar service, main, preload and renderer compiled; staging verified 2,143 files for PostgreSQL 17.6 / Node v24.14.0. Existing Vite mixed static/dynamic import and Node `DEP0190` notices remain. |
| Migration 0183 stage | Verified | Source and `build/bar-local-server/server/db/migrations/0183_comp_stock_cost_to_ledger.sql` SHA-256 both `5D242891EF251C057F7EFD8E771E42316E9C243C783AA0CA6573ED454F31D9C1`. |
| Modern artifacts | Verified | Main `out/hospitality-pos/main/index.js`: `864FE678FE3EDA41E0EE1352AB19A1B50AA30869937FD4C388202E293DC89F6B`; preload `out/hospitality-pos/preload/index.mjs`: `8366A2870A250857C9D3A3E96F390AF6CC57192BCF9C098CD3FEC5052AB722FD`; renderer `index-CeuxoN5F.js`: `7E04FE40930213DA3555A89ADC7F52C4671DCC65774F2DC713B44D8D742E6A6F`; Cash & Close `HposCashClose-B_va3GlT.js`: `498C37066590797F96EBD00A918EAD1B1F34BD5843DFE1C6FA3DB0E853E2354C`; General Ledger `RestaurantGeneralLedger-DJAY6hYb.js`: `2A8FE969FB32CDAD10FF3F1340DE112EAC7C54F17289E592FA9356F8C17A2BAC`. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main, preload and renderer compiled. Main `legacy-pos/out/main/index.cjs`: `15DC0F5EF4BA5BF9720180BEB1480759EAA93FC41F221D984D49AF5E28B72CEA`; preload `legacy-pos/out/preload/index.cjs`: `6923694CAAC2A921002ED89F3A7CF36E2632F3C552E7591046F28EBDE92A3460`; renderer `legacy-pos/out/renderer/assets/index-BnT2G3uM.js`: `EFC568DCC14D250F7AE169DDB88F48C8F7D133C25B105238BD9421C2E630F93C`. |
| Tests / database / installed acceptance | Not run | No tests/disposable DBs per instruction. Migration 0183 is not applied; account mappings are not configured; no comp, journal or close was executed, and the running app/service was not restarted or installed. |

**Acceptance boundary:** This verifies source compilation and staged/output file integrity only. It does not establish SQL runtime behavior, account mapping, COGS journal posting or installed Rabafi behavior.

## 27 November 2026 — EV-283 Modern/Legacy builds and staged artifacts

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Local Bar service, Modern main/preload/renderer compiled. Existing Node `DEP0190` and Vite mixed static/dynamic import notices remain. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main/preload/renderer compiled. |
| `node scripts/stage-bar-local-server.mjs --verify-only` | Passed | Verified 2,142 staged service files, PostgreSQL 17.6 and Node v24.14.0. Migration 0182 source and staged file each SHA-256 `D65DA3A1ACDDC783E372A06A9617C366FB4C7B7A7F2A5444DAF2C326F1B618E8`. |
| Modern main | Verified | `out/hospitality-pos/main/index.js`, 4,625,244 bytes, SHA-256 `864FE678FE3EDA41E0EE1352AB19A1B50AA30869937FD4C388202E293DC89F6B`. |
| Modern preload and Sell renderer | Verified | `out/hospitality-pos/preload/index.mjs`, 118,793 bytes, SHA-256 `8366A2870A250857C9D3A3E96F390AF6CC57192BCF9C098CD3FEC5052AB722FD`; `HposTerminal-C4yu9E5A.js`, 500,401 bytes, SHA-256 `A284D2E94C0D34C96B05883D0AAFD229CAA941D90ACEB99778FFA38F33A9D508`. |
| Legacy main and renderer | Verified | `legacy-pos/out/main/index.cjs`, 461,034 bytes, SHA-256 `15719A607B576A15774FB47B3CC53F7F144CAD580FC7C9A7F6F32A0ACEFA4E80`; `legacy-pos/out/renderer/assets/index-BnT2G3uM.js`, 796,188 bytes, SHA-256 `EFC568DCC14D250F7AE169DDB88F48C8F7D133C25B105238BD9421C2E630F93C`. |
| Tests / database / installed acceptance | Not run | No tests or disposable databases per instruction. Migration 0182 was not applied; app/service were not restarted or installed. No customer transaction, hosted action, signing, recovery execution or physical qualification occurred. |

**Acceptance boundary:** These checks verify source builds and staged/output files only. They do not verify live COGS posting, migration installation, installed UI or customer recovery.

## 27 November 2026 — EV-282 Modern/Legacy builds and staged artifacts

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed after adding the five missing shared recovery error codes | Local Bar service, Modern main/preload/renderer compiled. Existing Node `DEP0190` and mixed static/dynamic import notices remain. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main, preload and renderer compiled; renderer transformed 1,519 modules. |
| `node scripts/stage-bar-local-server.mjs --verify-only` | Passed | Verified 2,135 staged service files; fingerprint `f5f5f1dd1e03f0aab2dc0241b88b3f80bc344a0cdfe5c6e5525a4ea5c0bf5c20`, PostgreSQL 17.6, Node v24.14.0. Migration 0176, 0177 and 0178 entries match their source hashes. |
| Targeted artifacts | Verified | Modern main `DE507D80C67AE00C0788F6A40C627EA43897DA393B6EE2F1DD54D7FC694B2C4D`; preload `1A7FA785D4EE61DBF267C7D10F277DB5D662E7B1D9A7C18D23EC140A37783AE4`; Local Recovery/System Health chunk `E1369EC1667B70D01974D77E23062C1B12D3895D10D4EE5D45BE071CD74189B0`. Legacy main `741590DEDB2449B57D02FDF05045D9A5331A25B6C695965F7688BD73DE312F9D`; preload `6923694CAAC2A921002ED89F3A7CF36E2632F3C552E7591046F28EBDE92A3460`; renderer `6471A000251DD953666A62601A8EDB4420F6CCBDD37E3CD0BD5D4F6EF64AE138`. |
| Tests / disposable database | Not run | User explicitly directed to skip tests and disposable databases. |
| Migration / installed app or service / live operation | Not run | No migration, saved-service/app restart, installation, credentials, customer operation, hosted change, signed release, recovery export, restore or physical qualification occurred. |

**Acceptance boundary:** EV-282 proves source compilation and selected staged-file integrity only. It does not prove that the installed Rabafi application or local service has loaded these changes. See `FINISHING_TRACKER.md` for remaining issue boundaries.

## 26 November 2026 — EV-281 Modern/Legacy builds and staged artifacts

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed after source fixes | Local service, Modern main/preload/renderer compiled. Existing Vite mixed static/dynamic import notices and Node `DEP0190` warning remain. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main, preload and renderer compiled. |
| `node scripts/stage-bar-local-server.mjs --verify-only` | Passed | Verified 2,135 staged service files; manifest fingerprint `e0b4948e18d844b0674dcd6ad153b77f2ea377aff385e093505098a3b4291865`, PostgreSQL 17.6, Node v24.14.0. Migrations 0176, 0177 and 0178 appear in the manifest with matching digests. |
| Targeted artifacts | Verified | Modern main `6CB797F214F11154BCAEC8BDF9B460FB2142342424DEE81454F7C29BD624FBF5`; preload `1A7FA785D4EE61DBF267C7D10F277DB5D662E7B1D9A7C18D23EC140A37783AE4`; Cash & Close `71944B00DF972EF8434DBCC924B165E74C246AE058D09D957EED971E6B7ECF34`. Legacy main `A862859E84BADDC967EB26A19025D424271DAEE5E149A4504585EAEFB0CBD28C`; preload `6923694CAAC2A921002ED89F3A7CF36E2632F3C552E7591046F28EBDE92A3460`; renderer `793E2358558B3F7952DA76A521C7002383190F6EFD019B6CA25EB588357F09F1`. |
| Tests / disposable database | Not run | User explicitly directed to skip tests and disposable databases. |
| Migration / installed app or service / live operation | Not run | No migration, saved-service/app restart, installation, credentials, customer operation, hosted change, signed release, email delivery, restore or physical acceptance occurred. |

**Acceptance boundary:** EV-281 proves source compilation and selected staged-file integrity only. It does not prove that the installed Rabafi application or service has loaded these changes. See `FINISHING_TRACKER.md` for item-specific blockers.

## 26 November 2026 — EV-280 Modern/Legacy source builds and staged artifacts

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Local Bar service, Modern main/preload/renderer compiled. Existing Vite mixed static/dynamic import notices and Node `DEP0190` warning remain. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main, preload and renderer compiled. |
| Service stage | Verified | `build/bar-local-server/manifest.json` records 2,132 files, service 0.1.0, PostgreSQL 17.6, Node v24.14.0, final fingerprint `0ebc46a19dc33c65ea08e30e3dd51fb316d77107de6a280e82e1e3902456c781`. Staged migration 0175 SHA-256 equals the manifest entry (`70cae2a7c83cf744ae994fc4f0538db9cbf65aed7ce1819d35ebe8c76db6c925`). The stage `--verify-only` check passed after the recovery-status wording correction. |
| Targeted artifacts | Verified | Modern main/preload, Settings, Cash & Close and Payroll chunks; Legacy main/preload/renderer hashes and selected feature markers are in `EVIDENCE_LOG.md`. |
| Tests / disposable database | Not run | User explicitly directed to skip tests and disposable databases. |
| Migration / installed app or service / live operation | Not run | No database migration, saved-service/app restart, install, credentials, customer operation, hosted change, signed release, email delivery or physical acceptance occurred. |

**Acceptance boundary:** EV-280 proves source compilation and selected staged-file integrity only. It does not prove that the installed Rabafi application or service has loaded these changes. See `FINISHING_TRACKER.md` for item-specific blockers.

## 26 November 2026 — EV-279 source build and staged artifact verification

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed on final rerun | First attempt failed on recovery/failover error-code unions and cleanup typing; source was corrected. Final service, Modern main, preload and renderer compiled. Existing Node `DEP0190` and Vite mixed static/dynamic import notices remain. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main, preload and renderer compiled; renderer transformed 1,519 modules. |
| Service stage | Verified | Manifest records 2,131 files, service 0.1.0, PostgreSQL 17.6, Node v24.14.0, source fingerprint `2728868811f9f05a3b2669b1b67b735cad3ac5645f21a2ace856db0432826392`. Migrations 0169–0172 and 0174 are present. Staged 0174 hash matches the manifest. |
| Targeted artifacts | Verified | Modern main/preload/renderer and Legacy main/preload/renderer hashes and recovery bundle markers are recorded in `EVIDENCE_LOG.md`. |
| Tests / disposable databases | Not run | User explicitly directed to skip tests and disposable databases. |
| Migration / installed runtime / live operation | Not run | No migration, service/app restart, install, credential entry, customer operation, hosted change, signed release or physical acceptance occurred. |

**Acceptance boundary:** EV-279 proves source compilation and selected staged artifacts only. It does not prove the installed Rabafi app/service has loaded changes. Migration deployment and installed acceptance remain pending; no customer data was touched.

## 26 November 2026 — EV-278 source build and staged artifact verification

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Modern main, preload, renderer and local service compiled. Warnings were existing Node `DEP0190` and Vite mixed dynamic/static import notices. |
| `npm.cmd --prefix legacy-pos run build` | Passed | Legacy main, preload and renderer compiled. |
| Local Bar service staging | Verified | `build/bar-local-server/manifest.json` records 2,126 files, service 0.1.0, PostgreSQL 17.6, Node v24.14.0 and migrations 0001–0168 (162 files). SHA-256 matched the manifest for five sampled recovery/admin/app/migration artifacts. |
| Modern output markers | Verified | Staged main/preload and original Settings/System Health renderer chunks contain the catalogue recovery, SMTP settings and cloud recovery status IPC/UI identifiers. |
| Legacy output | Verified | Main, preload and renderer outputs were present with 26 November build timestamps. |
| Automated tests / DB tests | Not run | User directed to skip tests and disposable databases. |
| Migration / installed runtime / live operation | Not run | No saved database migration, app or service restart, installation, customer credential entry, receipt email, stock recount, close report, restore, display operation, hosted change or physical qualification occurred. |

**Acceptance boundary:** EV-278 proves source compilation and selected staged-file integrity only. It does not prove the user's installed application has loaded these changes or that migrations are applied. See the issue-specific next actions in `FINISHING_TRACKER.md`.

The final Modern build initially caught an outdated type union for the new `database_embedded_only` candidate result. The return now uses the status from the verified asset scan, and the final `npm.cmd run build:hospitality-pos` passed. The final manifest was regenerated at 2026-11-26 12:25 UTC; the staged `cloudRecovery.js`, `recoveryReplacement.js`, `admin.js`, `app.js`, and migration 0168 hashes all match it. The Legacy build passed at 14:23 local time; its output is unchanged by the Modern-only recovery evidence addition.

## 23 November 2026 — EV-277 AUB-12 Daily checks and card comparison

| Check | Result | Scope and limits |
|---|---|---|
| Source review | Implemented | Existing local System Health reads `reports.sales_summary.period.to` and `by_tender`, validates scope and exact amounts, and keys local reminders to the confirmed Bar business date/outlet/operator/device. Failed or stale results remain unavailable. |
| `npm.cmd run build:hospitality-pos` | Pending | Included in the current integrated Modern source build. |
| External card settlement/runtime | Not performed | Local tenders do not confirm provider settlement. No live app/service, settlement provider, database or customer data was used. |

## 23 November 2026 — EV-276 local receipt-device wiring

| Check | Result | Scope and limits |
|---|---|---|
| Source review | Implemented; independent review findings corrected | Original Sell receipt/reprint uses the server-re-read sale and verified business profile in a sandboxed print/PDF document; device settings are allowlisted without drawer PIN/payment-terminal metadata; saved 58/80 mm paper width applies; duplicate print clicks are blocked while output starts. Auto-print follows the saved setting only after commit. |
| `npm.cmd run build:hospitality-pos` | Pending | Required after current Modern source integration. |
| Physical print/PDF/device test/migration | Not run | Per user deferrals; 0148 is source-only, physical qualification remains pending, and no customer sale or output was performed. |

## 23 November 2026 — EV-275 Legacy offline admission copies

| Check | Result | Scope and limits |
|---|---|---|
| Source review | Implemented | Trusted Legacy restore checks same-lodge saved-session and scoped company-cache evidence together. Either Bar-only marker blocks; contradictory property types require online review. |
| `npm.cmd --prefix legacy-pos run build` | Pending | Required after the integrated Legacy source slice. |
| Tests/session restore/queue replay | Not run | Per user instruction; no customer identity or queue was changed. Hosted optional schema projection and server-side writer fence remain pending. |

## 23 November 2026 — EV-274 immutable rejected drawer cutoff

| Check | Result | Scope and limits |
|---|---|---|
| Source review | Implemented | Migration 0146 stores the first submission boundary separately from mutable `submitted_at`, backfills rejected periods from their earliest closing-count evidence, preserves the boundary on recount, and refuses when historical evidence is missing. |
| `npm.cmd run build:hospitality-pos` | Pending | Required once the current integrated source slice is complete. |
| Tests/live cash-up/migration | Not run | Per user instruction; migration is unapplied and no saved drawer period was changed. |

## 23 November 2026 — EV-273 Bar admission before queue/mesh use

| Check | Result | Scope and limits |
|---|---|---|
| Source review | Implemented | Modern queue drains re-check classification before replay and between operations. Legacy mesh start, peer queue reads/imports, discovery and manual connections require current authenticated business admission. Bar-only/unverified results preserve pending queue records. |
| `npm.cmd run build:hospitality-pos` | Pending | Required for Modern auth/session/queue changes. |
| `npm.cmd --prefix legacy-pos run build` | Pending | Required for Legacy main/mesh changes. |
| Tests, queue replay, hosted writer fence | Not run / not changed | Per user instruction. No queued items were replayed or rewritten. Hosted Supabase writers/cutover remain an external separately authorized boundary. |

## 23 November 2026 — EV-272 rejected drawer recount boundary

| Check | Result | Scope and limits |
|---|---|---|
| Source inspection | Implemented | Migration 0145 caps pre-0137 unlinked legacy cash at the rejected period's saved original submission time. Missing/invalid time fails closed; old submitted/review evidence is not overwritten. |
| `npm.cmd run build:hospitality-pos` | Pending | Included in the current combined source build. |
| Tests/live cash-up/migration | Not run | Per user instruction. Migration 0145 is unapplied; no customer drawer was touched. |

## 23 November 2026 — EV-271 Local Recovery evidence

| Check | Result | Scope and limits |
|---|---|---|
| Source inspection | Implemented | Isolated point-in-time reports are HMAC-authenticated with the local backup key; recovery status validates the latest report path, signature, checks and cleanup record. Original Local Recovery receives separate backup/copy/restore evidence and says what remains unproven for replacement-host recovery. |
| `npm.cmd run build:hospitality-pos` | Pending | Included in the current combined integration build after source completion. |
| Tests/live recovery | Not run | Per user instruction; no backup, restore drill, migration, app/service restart or customer operation was performed. |

## 23 November 2026 — EV-270 Open tabs exact-add recovery

| Check | Result | Scope and limits |
|---|---|---|
| Source inspection | Implemented | Retry records must match the saved tab, original version and non-empty add payload; exact recovery is resolved before consulting a changed tab version. Existing Open tabs and Sell actions are retained. |
| `npm.cmd run build:hospitality-pos` | Pending | To be run once after the current integrated source slice is complete. |
| Tests/runtime | Not run | Per user instruction; no local service or customer operation was invoked. |

## 23 November 2026 — EV-269 customer display correction

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Pending | Source changes make display presentation latest-only and outside the sale operation journal, require exact receipt sale ID, and show stale-feed standby. New migration 0144 updates the feed and scoped projection. |
| AUB-05 customer display/checkout | Source correction implemented | The equal-total receipt inference is removed. The service derives committed display items, totals and cash change from the scoped completed sale; live basket totals remain null. |
| Migration/app/runtime | Not run | Migration 0144 is not applied; no live read, service restart or app install was performed. |
| Tests | Not run | Per user instruction. |

## 23 November 2026 — EV-268 final source integration build

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Contracts, Bar local service, Electron main/preload and renderer compiled. Service staging verified 2,089 files. The staged artifact includes migrations 0142 and 0143. Existing Node `DEP0190`, mixed-import and unused `link` warnings remain. |
| AUB-07 My Sales correction | Source/build passed | Original page has scoped manager-approved full cancellation and selected-quantity returns, service-computed amounts, stock disposition, and exact protected retries. No financial correction was executed. |
| AUB-09 attendance | Source/build passed; migration unapplied | Original My Shift has self-only attendance and own-PIN clock-in/out. Manager commands stay separately authorized. Cash-up and exact shared-drawer handover fences are included. No clock-in/out was performed. |
| AUB-04 inclusive tax | Fail-closed fence built; full parity open | Migration 0142 blocks new sale/tab pricing while mode is enabled or unverified. Complete inclusive pricing, receipt, return, report and accounting parity remains unfinished. |
| Tests, DB, install and live operation | Not run / not produced | No tests were run. Migrations 0142/0143 were not applied to saved data; the app/service were not restarted; signing, live acceptance, hosted changes and customer operations were not performed. |

Source/build evidence only; installed runtime behavior is unknown. Local Bar remains unqualified. Customer PDF/manual/quick-start/guide work and physical multi-PC qualification remain deferred by user direction.

## 23 November 2026 — EV-267 source integration build

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Superseded by EV-268 | EV-267 predates partial-return and self-attendance source integration; see the passing final build above. |
| R18 Settings, R19 customer display and R20 prep board | Source updated; installed state unknown | Local field help/profile projection and named display empty-state result validation are in source. Query registration is present. No running app/service or migration was inspected or changed, so screenshot fixes are not claimed as installed. |
| AUB-07 My Sales correction | Full cancellation and selected-quantity return source wired | The original My Sales page uses scoped service-calculated corrections, independent approval, encrypted exact-operation recovery, fresh sale snapshots, and explicit restock/waste disposition for partial returns and post-close corrections. Same-shift void only restocks. No live correction was attempted. |
| AUB-04 inclusive tax | Unsupported writes are fenced; pricing parity remains open | Migration 0142 blocks new sale/tab pricing while inclusive tax is enabled or unverified and preserves exact replay and reversal paths. Complete inclusive calculations, receipt evidence, returns, reports and accounting parity are not implemented. |
| AUB-09 self attendance | Source wired; migration and final build pending | Original My Shift has self-only status and own-PIN clock-in/out with exact recovery. Manager routes remain staff.manage-gated; both clock-out routes enforce cash-up and shared-drawer handover evidence. Migration 0143 is source-only. |
| Tests, migration, database, app/service, signing/installer | Not run / not produced | Per current user direction, tests were not repeated. Migrations 0142/0143 were not applied; no saved DB write, app/service restart, installer, signing, customer trading or hosted operation was performed. PDFs/guides and physical multi-PC acceptance remain deferred. |

## 22 November 2026 — EV-264 source integration build

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Contracts, local Bar service, Electron main/preload and renderer compiled. Local-service staging verified 2,074 files; generated bundles are under `out/hospitality-pos/`. Existing Vite mixed-import and Node `DEP0190` warnings remain; the main build also reported one unused `link` import in `desktopAppUpdate.js`. |
| Tests, typechecks, disposable database tests, saved DB/service, installed app, installer | Not run / not produced | Per user direction, tests and test-only typechecks were skipped. No migrations were applied, customer identity/credentials/journals were not changed, and no app/service restart or installer was performed. Source/build success is not installed/runtime acceptance. |
| Automatic failover promotion | Source contract present; unavailable without fencer | Witness startup/promotion remains fail-closed because no independently verifiable host/power/storage fencer or provider signature verifier is configured. Physical/multi-PC qualification remains pending. |
| Customer manuals and offline guides | Pending by user direction | No PDFs were edited. Manual impact is recorded in `MANUAL_IMPACT.md`; customer-release documentation gates remain pending. |

## 22 November 2026 — desktop update delivery, Legacy build repair, original tips page

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Contracts, local Bar service, Electron main/preload and renderer compiled (`out/hospitality-pos/{main,preload,renderer}`; renderer 27.84 s, `RestaurantGrowthControls-CTuGbPQq.js` 63.88 kB). Existing Vite mixed static/dynamic import warnings only. |
| `npm.cmd --prefix legacy-pos run build` | Passed | 1,519 modules, `legacy-pos/out/renderer/assets/index-CzDITTqh.js` 700.70 kB, after restoring the shared local sections the Legacy workspace imports. |
| Signed desktop update package verify/stage/install | Implemented, not exercised | The flow verifies a pinned Ed25519 manifest, product/version compatibility and installer SHA-256, then requires typed confirmation, a named authoriser, a reason, no unresolved local operations and a verified encrypted backup. `BAR_DESKTOP_UPDATE_PUBLIC_KEY_FILE` / `BAR_DESKTOP_UPDATE_KEY_ID` are absent in this checkout, so status truthfully reports `not_configured` and no package was verified or installed. |
| Local tips on the original Tips & Payouts page | Implemented, not exercised | `/restaurant/finance-close?tab=tips` uses the local contracts only in Bar authority mode; allocation, payout with a different approver PIN, reversal with a recovery drawer, history and same-key retry are wired. No live payout was attempted and the tip migrations remain source-only. |
| Tests, typechecks, disposable PostgreSQL, saved DB/service, installed app, installer | Not run / not produced | Per user direction, no tests, test-only typechecks or disposable DB work were run. No migration was applied, no customer identity, credential, PIN, grant or journal was touched, and no installer or hosted release was produced. |

See EV-263 in `EVIDENCE_LOG.md`. Local Bar remains unqualified and not commissioned; installed runtime acceptance, authorized migration, updater trust provisioning and hardware/multi-PC gates remain outstanding.

## 22 November 2026 — six-area source integration build

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Contracts, local Bar service, Electron main/preload, and renderer compiled. The local service staging step verified 2,071 files; its manifest and staged directory contain migrations 0123, 0124, and 0125. Existing Vite mixed static/dynamic import warnings and Node `DEP0190` remain. Original Purchase Suggestions and Team/Staff attendance screen bundles are present. |
| Tests, typechecks, disposable PostgreSQL, saved DB/service, installed app, and installer | Not run / not produced | Per user direction, no tests, test-only typechecks or disposable DB work were run. No migrations were applied and the saved setup or running app was not changed. No installer was generated; the approved desktop-update signing public key is not provisioned. Source/build success does not establish installed/runtime acceptance or release qualification. |
| Customer PDFs, quick-start, screenshots, manifest and packaged offline guides | Pending by user direction | No PDFs were edited. Manual-impact assessment is recorded in `MANUAL_IMPACT.md`; customer release documentation and offline-guide checks remain gates. |

See EV-262 in `EVIDENCE_LOG.md`. Local Bar remains unqualified and not commissioned for customer trading; installed saved-profile workflow acceptance, authorized migration, updater trust provisioning and hardware/multi-PC gates remain outstanding.

## 15 November 2026 — original Accounting Pro local setup build

| Check | Result | Scope and limits |
|---|---|---|
| `npm.cmd run build:hospitality-pos` | Passed | Contract package and local service TypeScript build, 2,056-file local server staging, Electron main/preload, and renderer production bundle compiled. Existing mixed static/dynamic import warnings remain. |
| Tests, test-only typechecks, disposable PostgreSQL, saved DB/service, and installed app | Not run | The user explicitly directed implementation/build-first and to skip tests, disposable-database tests, and test-only typechecks. Migration 0105 remains source-only and is not installed on the saved Bar. No runtime or release claim follows from the build. |

The source slice restores the existing Accounting Pro setup route in local mode, adds a safe additive default chart, supports versioned cash-flow classification, and renders cash-flow statements from local journal snapshots. The migration must be applied only through the required protected-backup and isolated-restore gate; those checks remain pending. Customer guide/PDF work remains explicitly deferred by the user.

## 4 November 2026 — normal Hpos local Menu checkpoint

| Check | Result | Scope and limits |
|---|---|---|
| Local chooser, Menu route, complete menu snapshot and local-default regressions | Passed, 13/13 | Renderer/test contract checks. They do not substitute for Electron IPC transport. |
| Renderer typecheck and Hospitality POS production build | Passed | Production build emitted existing mixed static/dynamic import warnings only. |
| Menu availability and optimistic catalogue versions | Passed, 2/2 | Identity-checked disposable PostgreSQL 17.6, all 81 migrations. Stale product versions were refused and outlet availability was enforced. |
| Stock completeness/FEFO, shift-readiness and tabs/cash-up contracts | Passed, 6/6 | Identity-checked disposable PostgreSQL 17.6; no Rabafi or hosted database. |
| Rendered local Menu create/edit/availability/archive and lost-reply retry | Passed, 1/1 | Chromium actions used a test-only `barLocal` bridge to the actual local service HTTP listener and disposable PostgreSQL. After the server committed create but the bridge dropped its reply, the rendered retry resent the same operation ID and got the stored receipt; one create/audit effect remained. This did not run Electron IPC or the SQLite journal. |
| Shared owner first-use notice and local Electron regression suite | Focused checks passed 6/6; `npm.cmd run test:bar-local-electron` passed 109/109 | The owner notice clears only after successful owner authentication. This does not represent a rendered login against the installed local service. |
| A08 closed-shift/menu recovery and unsubmitted-operation refusal | Passed, 2/2 | Same-operation replay retained the original receipt after close/menu unavailability and product price/version change. A pre-close sale envelope first sent after close was refused under the same operation ID; the shift date/status and one sale/stock effect remained unchanged. New work on the closed shift was refused. |
| Legacy local authority/cloud queue boundary | Passed, `npm.cmd --prefix legacy-pos test` | The current Legacy regression command passed, including **54/54** Node tests. Local authority refuses cloud IPC/direct database channels; queue classification retains local intents while rejecting cloud and mesh queue items. Cross-surface cloud-mode integration and physical multi-PC mesh qualification remain outside this result. |
| Client process crash after service commit, before SQLite receipt checkpoint | Passed in prior guarded API/DB run, 1/1; current `test:bar-local-electron` 110/110; Legacy suite 54/54 | Modern restart marks the original SQLite operation outcome-unknown and same-ID replay returns the one committed receipt/effect. Both Modern journal formats and Legacy JSONL now normalize interrupted sends durably. A standalone DB/API rerun in this execution was refused because the isolated-test opt-in/cluster was not configured. The full pre-send, print, service restart and power-loss matrix remains open. |
| Isolated practice/training authority and reset guard | Passed, 3/3 unit tests; real-cluster integration skipped | The separate workspace, environment scrub, isolated authority setup/reset protections and live-data preservation are covered. The opt-in test that provisions a real practice PostgreSQL cluster, trades, restarts and resets was skipped; 4 GiB free space and packaged app qualification remain required. |
| Daily focused commits | Local focused commits recorded in branch history | Push was rejected by automatic review because the configured origin is not verified as a trusted private organization repository; see EV-192 for exact remaining action. |

Local Bar commissioning remains **NO-GO**. Stock and Till continue through local service-backed Bar workspace panels and do not yet use the regular `HposStock`/`HposTerminal` components. Electron IPC/service-transport rendered acceptance, legacy saved-setup migration, broad renderer/workspace isolation, installed Windows/customer qualification, physical multi-PC work and Supabase/hosted work remain open or excluded. PDF and approved guide/package work remains pending by user direction and is non-blocking for this software checkpoint. See EV-191–199 and `NORMAL_HPOS_LOCAL_AUTHORITY_INTEGRATION_2026-11-03.md`.

## 30 October 2026 — continuation verification (supersedes older status for this checkpoint)

| Check | Result | Limit |
|---|---|---|
| Registration guard + replacement client proof | 13/13 passed | Synthetic IPC/client proof; no customer Bar was created. |
| Replacement challenge HTTP tests | 3/3 passed | Real loopback HTTP listener with a fake DB pool; DB permission/migration is covered by guarded suite, not an independent production service. |
| Modern Bar Electron regression | 101/101 passed | Source/runtime tests; not installed service or physical tills. |
| Bar browser UI | 5/5 passed | Installed Chromium with test IPC fixtures; not an authenticated customer service click-through. |
| Modern and Legacy builds; Bar renderer/service typechecks | Passed | Build/source evidence only; no signed package or Windows installer execution. |
| Post-close correction DB integration | 3/3 passed | Fresh guarded loopback PostgreSQL cluster; test directory `.tmp/bar-isolated-tests/2026-10-30T09-26-44-522Z-5735cb5c`. |
| Planned physical replacement/reconnect DB integration | 1/1 passed | Fresh guarded loopback PostgreSQL cluster; test directory `.tmp/bar-isolated-tests/2026-10-30T09-27-59-840Z-fa3cae89`. This synthetic promotion test does not qualify replacement-host restore or multi-PC LAN operation. |
| Complete guarded service suite | **Not green**: 211/245 passed, 34 failed before the 30-minute timeout | One physical PITR runtime-authentication failure, a subsequently fixed replacement-test endpoint argument, and cascading failures because the test promoted/fenced the shared cluster before later DB files. Runner now isolates destructive cases last and uses `--test-force-exit`; the full suite has not been rerun after that change. Logs are retained at `.tmp/bar-isolated-tests/2026-10-30T08-40-22-976Z-fd852f6d`. |

Software completeness remains partial and customer commissioning remains NO-GO. See the 30 October section in `IMPLEMENTATION_REPORT.md` for the feature-by-feature status, exact UI steps and pending work. No hosted Supabase changes or customer cutover occurred. PDF/quick-start/screenshots/approved-manifest/packaged-guide work remains pending by user direction.

Date: 22 October 2026 (Africa/Gaborone)

## Final verification run — 22 October 2026

| Command / check | Result | Scope and limits |
|---|---|---|
| `npm run bar-local:test` | Passed, 132/132 (594.1s) | Fresh isolated PostgreSQL 17.6 loopback cluster at `127.0.0.1:55441`, database `bar_local_test_codex`, explicit cluster-data identity, migrations through `0040`. No hosted target was contacted. |
| `services/bar-local/tests/api-admin.test.mjs` | Passed within the 132-test suite | Real HTTP admin status/replication/update, backup create/list/verify with `pg_dump`, unauthenticated 401, low-capability 403, traversal 400, missing 404, no-standby durability 409, unverified-coordinator switchover 409 and audit rows. |
| `services/bar-local/tests/admin-replication.test.mjs` | Passed within the 132-test suite | Standby enrollment order, durability refusal without a standby, fenced switchover, no-rollback recovery report and unverified-coordinator fail-closed refusal. |
| `npm run test:bar-local-electron` | Passed, 40/40 | Modern runtime/recovery, administration panel, shared tender math, split-tender/tab/operations wiring. Not a live rendered service click-through. |
| `npm run legacy-pos:test` | Passed, 219 source checks + 43 Node tests | Legacy split tenders, tab transfer/split/merge, stock operations, admin/operations panels, runtime, transport and verified-receipt adapter. No installed Windows 7 or physical hardware. |
| `npm run build:hospitality-pos`; `npm run legacy-pos:build` | Passed | Modern build 53.8s; Legacy build 25.1s. Existing Modern mixed static/dynamic import warnings remain. |
| `npm run typecheck:preload`; `npm run typecheck:renderer`; `npm run typecheck:main`; `npm --prefix services/bar-local run typecheck` | Passed | The preload contract now declares the admin methods and request parameters. No broad main-surface claim. |
| `npm run typecheck:main-surface` | Not clean: 5,385 diagnostics | TypeScript-migration baseline (TS7006=1,934, TS2339=1,460, TS18046=488, TS18048=473, others). Sidecar: `docs/engineering/typescript-migration/evidence/L02-main-surface-diagnostics-2026-10-22T11-20-26-869Z.jsonl`. This is not a pass. |
| PowerShell parser over 9 packaging `.ps1` files; `node --check services/bar-local/scripts/provision-local.mjs` | Passed | Source syntax only. No installation, service start, scheduled task, standby enrollment or hardware test. |
| `git diff --check` | Passed | Existing CRLF normalization warnings only. |

This continuation validated the admin backup route against a disposable PostgreSQL target using both the manifest checksum and AES-GCM authentication with the configured key, made database status/backup-directory/audit-write errors visible, and persisted switchover reason plus start/result audit entries. The Modern and Legacy readiness views distinguish current ready, blocked, stale, unknown and unavailable states, and admin panels distinguish an unavailable backup folder from an empty backup set. The isolated database was created specifically for this run; no hosted migration or database write occurred.

## Follow-up UI and tender boundary verification — 22 October 2026

| Command / check | Result | Scope and limits |
|---|---|---|
| `node --test tests/bar-local/readiness-status.test.mjs` | Passed, 2/2 | Modern current/blocked/stale/unknown/unavailable states and readiness-gated action behavior. |
| `node --test legacy-pos/tests/bar-local-readiness-ui.test.mjs` | Passed, 2/2 | Legacy readiness states and fail-closed action behavior. |
| `node --test tests/bar-local/tender-workflows.test.mjs` | Passed, 13/13 | Money/tender math, explicit local-only provider status, room-charge refusal, and refusal of crafted provider-confirmed input. |
| `node --test legacy-pos/tests/bar-local-operator-workflows.test.mjs` | Passed, 10/10 | Legacy local-only tender UI, room-charge refusal, tabs and stock workflow regressions. |
| `node --test tests/bar-local/admin-response.test.mjs` | Passed, 2/2 | Modern admin panel unwraps service status/replication envelopes and reads the service's `packages` list shape. |
| `npm run typecheck:renderer` | Passed | Modern renderer project typecheck after tender UI changes. |
| `npm run build:hospitality-pos`; `npm run legacy-pos:build` | Passed | Rebuilt after both admin and tender UI changes. Modern reports existing mixed static/dynamic import warnings. |
| `npm run build --prefix services/bar-local` | Passed | Service/contracts TypeScript build. |

Both tender editors now state that external tender status is locally asserted and provider authorisation/settlement is not verified. The client rejects a crafted `provider_confirmed` status; SQL already rejects provider-confirmed claims from the local authority. Room charge is visibly unavailable and refused before submission because it requires the hotel authority. UI/evaluator regressions passed 13/13 Modern and 10/10 Legacy, including checks that the controls do not offer provider confirmation and cannot complete room charges. The Modern admin response adapter also has 2/2 shape tests; the renderer/API+database path was not exercised in this follow-up. No PDF or other customer guide file was edited.

Acceptance disposition:

- **A03 - Verified and reverified.** The 100-identical-request HTTP regression ran in the 132-test suite: one operation/sale/receipt, 99 exact replays, changed payload refused and stock depleted once.
- **A16, A21, A24, A28, A29 - Partial.** Source and tests now cover packaging/scripts, split tender and Legacy operations, admin backup/verification, administration panels and update preflight. Installed service lifecycle, signed release, replacement-host restore, physical hardware and Windows 7 qualification remain open.
- **A22, A23, A25, A30, A31, A32 - Not run.** Coordinator selection, three-host partition tests, power/maintenance, rehearsal authority and replacement-host workflows remain unavailable.
- **A19 - Pending user direction.** No PDF, quick-start, screenshot, approved-manifest or packaged-guide file was edited.
- Feature matrix: **64 rows - 28 locally implemented, 35 partial, 1 external pending, 0 not implemented.** `locally_implemented` remains source/service evidence only.

This is a source/build checkpoint, not customer commissioning or release approval. The full acceptance IDs and current gates are in `ACCEPTANCE_MANIFEST.csv`.

Current SHA-256 values for this continuation are in `CHANGED_FILE_HASHES.csv`; the dated 21 October continuation manifest remains historical. The shared checkout remains dirty with unrelated TypeScript-migration, website and Legacy company-login work; those changes were preserved, and no clean/reset, commit, push or release was performed.

## Executed in this continuation

### Latest cashier promotion and discount-policy continuation

| Command | Result | Scope and limits |
|---|---|---|
| `npm.cmd test` from `services/bar-local` | Passed, 113/113 | Isolated PostgreSQL 17.6 loopback cluster, explicit cluster data-directory identity, dedicated test database/roles, migrations through 0038. No hosted database was contacted. |
| `node --test tests/db-menu-modifier-config.test.mjs` with the guarded local target | Passed, 1/1 | Manager can inspect all definitions; a `pos.view` session can query business-scoped, currently active promotions and exact discount policy; future promotion is excluded from cashier results; caller scope remains server-owned. |
| `npm.cmd run test:bar-local-electron` | Passed, 26/26 | Estimate, runtime/recovery and static shared Modern/Legacy cashier/settings regressions; not a live renderer or DB click-through. |
| `npm.cmd run legacy-pos:test` | Passed, 219 source checks + 30 Node tests | Local client/runtime/receipt behavior included; no installed Windows 7 or physical-printer qualification. |
| `npm.cmd run build:hospitality-pos`; `npm.cmd run legacy-pos:build` | Passed | Both current Modern/Legacy workspaces compile with promotion and discount-policy panels. Modern build retains existing mixed static/dynamic import warnings. |
| `npm.cmd run typecheck:renderer`; `npm.cmd run bar-local:typecheck` | Passed | Modern renderer and strict Bar service/contracts checks. Does not qualify installer or live operation. |

| Command | Result | Scope and limits |
|---|---|---|
| `node --test tests/bar-local/cash-estimate.test.mjs tests/bar-local/modern-client.test.mjs` | Passed, 31/31 | Includes modifier-adjusted estimate and required-selection checks plus exact-scope/hash approvals for local correction and cash-up workflows. No live UI/database interaction. |
| `npm.cmd run test:bar-local-electron` | Passed, 21/21 | Modern authority runtime/profile/journal/IPC/recovery and display-estimate tests. No live service, rendered interaction, Windows secure storage or installed client. |
| `npm.cmd run legacy-pos:test` | Passed, 219 regression checks + 30 Node tests | Legacy regressions, local client/runtime, transport and IPC fence, including exact multi-line return/void/cash-up review/reopen approval binding and verified-receipt adapter cases. No physical printer or installed Windows 7 qualification. |
| `npm.cmd run build:hospitality-pos` | Passed | Modern main/preload/renderer compiled. Existing mixed static/dynamic import warnings remain. No installer or click-through exercise. |
| `npm.cmd run legacy-pos:build` | Passed | Legacy main/preload/renderer compiled. No packaged service runtime or target hardware exercise. |
| `npm.cmd run typecheck:main` | Passed | Modern main-process types pass; no claim about Windows runtime behavior or an installed service. |
| `npm.cmd run typecheck:renderer` | Passed | Modern renderer TypeScript project passes. Legacy renderer is covered by its production build, not this Modern typecheck project. |
| `node --test tests/bar-local/export-workflow-ui.test.mjs` | Passed, 2/2 | Modern and Legacy admin source checks confirm local command/query wiring, complete unsigned bundle checks, local-only/no-ack guidance and same-batch recovery. No browser download was exercised. |
| `node --test --test-name-pattern="every registered query has a version and validator" services/bar-local/tests/contract-surface-parity.test.mjs` | Passed, 1/1 | Confirms the registered export query has a version and accepted validator. The DB-backed command-routing case was not selected. |
| `node --test services/bar-local/tests/export-unit.test.mjs` | Passed, 3/3 | Deterministic bundle, payload/manifest hash verification and unsigned/disabled signing boundary. Unit evidence only. |
| `node --test services/bar-local/tests/contract-surface-parity.test.mjs` | Failed closed at isolated-target guard | Seven selected/non-DB checks passed, but the DB-backed HTTP routing test requires `BAR_LOCAL_TEST_DB=1` plus the isolated target configuration, which is unavailable in this worktree. No database was contacted. |
| `node --test tests/bar-local/modern-client.test.mjs`; `node --test legacy-pos/tests/bar-local-client.test.mjs`; `node --test legacy-pos/tests/bar-local-operator-workflows.test.mjs` | Passed, 31/31; 21/21; 11/11 | Current Modern/Legacy adapter contracts and Legacy operator workflow suite. No live export service or rendered UI interaction. |
| `npm.cmd run build:hospitality-pos`; `npm.cmd run legacy-pos:build` | Passed | Modern and Legacy production application builds. Modern emitted existing mixed static/dynamic import warnings. No installer or packaged service verification. |
| `npm.cmd run legacy-pos:test` | Passed, 219 source checks + 47 Node tests | Full current Legacy regression/client/runtime/operator suite after the export status UI addition. No live local service or packaged-device behavior. |
| `npm.cmd run bar-local:typecheck` | Passed | Contracts package build and Bar local service TypeScript check pass; no isolated database integration tests were run. |
| `node --test services/bar-local/tests/contract-menu-availability.test.mjs` | Passed, 2/2 | Includes catalogue update validation requiring a positive expected product version. |
| `node --test services/bar-local/tests/contract-audit-search.test.mjs` | Passed, 1/1 | Confirms the local audit query is read-only, requires settings management and rejects unsupported filters. |
| `npm.cmd run legacy-pos:test` (after adding the local Audit panel) | Passed, 219 source checks + 30 Node tests | Includes local client/runtime and authenticated transport checks; no authenticated audit-panel click-through. |
| `npm.cmd run build:hospitality-pos`, `npm.cmd run legacy-pos:build`, `npm.cmd run typecheck:renderer` (after adding the local Audit panel) | Passed | Both local workspaces compile; no installed service verification. |
| `npm.cmd run typecheck:renderer`, `npm.cmd run build:hospitality-pos`, `npm.cmd run legacy-pos:build`, `npm.cmd run test:bar-local-electron` (after adding local stock/cash-up reports) | Passed; local Electron 21/21 | Both local report panels compile and Modern runtime regressions pass; live local report requests were not exercised. |
| `npm.cmd run typecheck:renderer`, `npm.cmd run build:hospitality-pos`, `npm.cmd run legacy-pos:build`, `node --test services/bar-local/tests/contract-audit-search.test.mjs` (after adding local support entry) | Passed; contract tests 2/2 | Both local forms compile; the existing DB/API report-redaction tests were not rerun in this continuation. |
| `npm.cmd run legacy-pos:typecheck` | Not a package script | No such script is defined. Legacy renderer is covered by the Legacy production build and test suite. |
| `git diff --check` | Passed | No whitespace errors in tracked diffs; Git may report configured CRLF normalization warnings. |
| Fresh isolated PostgreSQL 17.6 cluster + `db-drawer-movements.test.mjs` | Passed, 1/1 | Applied all 33 local-only migrations; verified paid-out and float movements write one ledger/audit row each, update expected cash correctly, and replay the original receipt without duplication. Temporary loopback-only cluster stopped after the run. |
| Fresh isolated PostgreSQL 17.6 cluster + `db-menu-availability.test.mjs` | Passed, 1/1 | Applied all 33 local-only migrations; verified outlet availability, stale-version refusal, sold-out sale refusal, reactivation, and audit rows. Temporary loopback-only cluster stopped after the run. |

Earlier service/database evidence remains dated in `EVIDENCE_LOG.md`. It includes 96/96 isolated service tests against the test cluster available at that checkpoint; it is not a fresh run against a customer install and does not qualify the current host/service lifecycle.

The 4 November catalogue, stock, shift-readiness, tabs/cash-up, sale-replay and rendered Menu service HTTP tests ran against explicitly identified disposable loopback PostgreSQL clusters bootstrapped through all 81 local migrations; see EV-191 and EV-194–197. The full isolated PostgreSQL/API suite was not rerun. Existing modifier SQL/API evidence remains dated evidence, not proof of a live UI click-through.

## Acceptance status summary

The feature matrix contains 64 rows: 28 locally implemented, 35 partial, 1 external pending and 0 not implemented. Both dedicated Bar workspaces now include versioned menu editing, outlet availability, modifiers/recipes, promotions and approval policy, multi-line returns, full-sale voids, cash-up review, drawer movements, audit/support, reports, split/non-cash tenders, local administration, backup/replication/update status and the manager-approved Legacy operational/admin panels. The matrix remains partial because installed renderer/database qualification, coordinator/switchover, hardware, power-loss, soak and customer cutover have not run; some add-on domains also remain service-only.

- **A01 — Partial.** Modern owner/setup and join forms, local login, cashier/menu setup, sales, tabs, stock, cash-up, receipt view and pairing-code settings exist. A supported service/PostgreSQL installer and air-gapped end-to-end commissioning are absent.
- **A03 — Verified and reverified.** The 100-identical-request HTTP regression passed in the 132-test run: one operation/sale/receipt, 99 exact replays, changed payload refused and stock depleted once.
- **A04, A11, A20, A22, A23, A25, A29–A32 — Not run or not implemented.** Process/power fault matrix, long soak/load, coordinator/replication, service lifecycle and signed update/recovery proof remain open.
- **A16, A21, A24, A26–A28 — Partial.** Client UI/build paths exist, including Legacy verified-receipt printing and readiness gating. Installed runtime, printer, backup destination, reboot and multi-PC qualification remain open.
- **A19 — Pending by user direction.** PDF, quick-start, screenshot, approved document-manifest and packaged-guide edits/checks have been deferred. The engineering manual-impact assessment is recorded; no guide approval is claimed.
- **Other A02, A05–A10, A12–A15, A17–A18 — Partial/not run.** See the manifest for per-ID evidence and exact remaining gates.

## Explicit release boundary

Windows PowerShell/C# service and PostgreSQL lifecycle source exists, but no packaged offline installer was produced or qualified; the server must already be installed and running before Modern first-owner setup can work. No production deployment, hosted write, customer cutover, signed release or hardware qualification occurred. The feature matrix remains the authoritative list of locally offered Bar workflows not yet wired to application callers.

## 22 October continuation — Legacy loyalty customer actions

The Legacy customer panel now connects enrollment, sale-linked earning and referenced points redemption to the local service command bridge; Modern already exposes the same commands with recent-sale selection. Verification: `node --test tests/bar-local-operator-workflows.test.mjs` from `legacy-pos` passed 11/11; `npm run build` from `legacy-pos` passed; root `npm run typecheck:renderer` passed. Neither UI infers a balance as authority, and redemption is not represented as sale payment/discount. This is a source/build check only: no live service interaction was exercised, current-balance reads and programme management remain open, and A19 guide edits remain pending at user direction.

## 22 October continuation — Modern/Legacy export save workflow

Modern and Legacy Administration panels now invoke the stable local `export.bundle.create` command, retrieve by its confirmed batch ID through `outbox.bundle.get`, check complete bundle metadata and explicit unsigned/transport-disabled status, and request a JSON download locally. They also show current-scope outbox counts and watermarks, validate recent batch integrity, and pause new exports when status is unavailable or integrity fails. The last confirmed ID is retained for another read if download/retrieval fails. SQL reads check the outer canonical manifest digest, event payload hashes and batch-item linkage; API/DB regression assertions cover payload-hash mismatch with a recomputed outer digest and the reconciled status envelope. Focused source-contract checks passed 2/2, Modern renderer typecheck passed, and Modern/Legacy product builds passed. The export API/database assertions remain unrun because the guarded isolated PostgreSQL target is not configured; no live service or browser download was exercised. Signing, hosted transport, upload/acknowledgement, worker replay and cutover reconciliation remain open. The user asked to defer all PDF/document edits; A19 and customer guide, screenshot, approved-manifest and packaged-guide work remain pending.

## 22 October continuation — scoped export bundle retrieval

Added the `outbox.bundle.get` query to the versioned contract, Modern and Legacy client allowlists, and local migration 0041. It requires `export.manage`, scopes by authenticated business/outlet/authority epoch, verifies the canonical manifest hash and event count, and never acknowledges or deletes exported events. Shared bundle verification also checks each event payload hash. Modern and Legacy admin panels now create a bundle through their durable local command bridge and request a JSON download only after the authenticated query returns a complete unsigned bundle with hosted transport disabled. Bundle retrieval API/DB assertions were added to `api-advanced-commands.test.mjs`; they remain unrun because the guarded isolated PostgreSQL target is not configured. The service/contracts build, query validator, export unit tests, Modern/Legacy client tests, UI contract tests and both product builds passed. A live API/DB result and actual browser download remain unverified; signing, worker and checkpoint reconciliation remain open. Customer PDF work remains pending per user direction.

## EV-251 — Control recovery and local setup-readiness follow-up (14 November 2026)

The exact Control command and payload are now stored through the main-process OS-protected storage before dispatch, scoped to the active local business/outlet. Retry distinguishes a matching unresolved journal operation from an earlier unrelated operation and from a command that was refused before its own journal intent existed. It preserves the original operation ID/payload and safely resubmits after the earlier intent resolves. The incident dialog shows the original incident awaiting confirmation, preserves edited content as a separate draft across close/reopen, and reports only which operation was actually confirmed. Local setup readiness reads authenticated local core gates and discloses its limits.

Verification: `node --test tests/bar-local/hpos-control-api.test.mjs tests/bar-local/control-recovery-store.test.mjs tests/bar-local/hpos-setup-readiness.test.mjs tests/bar-local/normal-hpos-local-routes.test.mjs tests/bar-local/electron-runtime.test.mjs services/bar-local/tests/contract-control.test.mjs` passed **52/52**. The rendered Chromium recovery flow passed **1/1**. Renderer and main-process typechecks passed; `npm.cmd run build:hospitality-pos` passed. `npm.cmd run typecheck:preload` remains red on unrelated Booking, backup and Day Use type contracts; the repository's captured full-preload API comparison also fails on numerous additive methods already present across other domains. No customer DB or running app was used. Manual impact is required; PDF/manual/quick-start/screenshots/manifest/package-guide work remains pending and non-blocking by user direction. Local alert feed, installed acceptance, overall local-first qualification and commissioning remain open.

## EV-252–253 — Lots, event cursor and My Shift recovery (14 November 2026)

The established Lots & Expiry tab uses local current balances and exact-lot approved waste. The event feed accepts safe PostgreSQL bigint decimal strings and rejects unsafe integers. The original My Shift page handles closed and returned cash-ups, verifies a committed start against its shift receipt, and retains the original opening float and operation ID for retry. The evidence log records **94/94** focused lot/client/contract/runtime checks and **12/12** My Shift adapter, attempt-storage and rendered checks, plus the applicable typechecks and source build. These are synthetic/source checks; no saved business database or installed app was exercised.

The installer attempt failed at electron-builder packaging with `connect EACCES 20.87.245.0:443`; a source build is not an installer. Older returned cash-ups after a later shift opens, shared-drawer and PIN handover, and the remaining original workflows stay open. Customer PDFs and guide packaging, Supabase and physical multi-PC tasks remain deferred by user direction.

### 14 November continuation: original chooser and earlier returned counts

EV-254 supersedes the preceding older-returned-cash-up gap: scoped earlier returned counts can be selected in the original My Cash-up page and corrected through the existing atomic handover. EV-255 records synthetic same-host selection and rendered original chooser/login checks, including refusal of an unreadable saved authority. The Hospitality POS source build passed, including the branded fallback asset. This does not demonstrate the user's installed Windows profile or complete the remaining workflows. Shared-drawer close and staff-PIN handover remain open, along with other local workflow gaps. Customer PDFs and guides, Supabase and physical multi-PC work remain deferred. The running application and saved database were not changed.

The focused commit and push remain pending: the shared repository has an existing `.git/index.lock` and an active Git process (PID 4568 at inspection), with substantial unrelated work in the tree. Preserve the lock and unrelated changes. Once the owning process finishes, review and stage only this task's changes, commit them, and push the configured branch to `origin`.

## EV-291 — 29 November 2026 — integrated Modern/Legacy build and artifact verification

- `npm.cmd run build:hospitality-pos` — **passed**. Bar service/contracts TypeScript compiled; the stage process verified 2,146 files and reported PostgreSQL 17.6 / Node v24.14.0. Source and staged SHA-256 match for migrations 0183–0186: `C6CF96D48CC50B740077AE07C7BC291E79A7B3D7CE688CA331345AD4DA65084B`, `57C759FB4C147341119ECB91309F6AA9B0FDE17A4D120DD10B67004C6FA43031`, `D964A0DE918D8922C626DE3248F8CCD4A11D2400BA8E2E889B897ACDA616681C`, `477FCB015C8EBA7CC2773C84A3AA708EEF2ED49CB91742BD1638CDBA55B43EC8`.
- Modern output SHA-256: `out/hospitality-pos/main/index.js` `0FEEA92922C8B17CC8DA89E20F2C714BD3FDF1DF5147D1B2250B28490BF42617`; `preload/index.mjs` `B9DF16E186C6F9CD2AC0617F46CCF0912C2A3E530E4C066A2332338CA917FA4B`; renderer Welcome chunk `Welcome-LC7jjIOm.js` `9477B7E8A63EED11707F661FF69678D635A4A04D6DB05C3D1A7F87A38A8F5949`; Cash & Close `HposCashClose-DLFQrDIe.js` `F67C6335FE6F034ABF7BF7D6323B4CB814FD949861E863096C25847100D94386`; System Health `HposSystemHealth-DhvS4wCY.js` `A4B43B32ED482D129A417FB6AAEC36BF58CD6BD93A1F4CE8E4E099680CCA4B7E`.
- `npm.cmd --prefix legacy-pos run build` — **passed**. Legacy output SHA-256: `out/main/index.cjs` `15DC0F5EF4BA5BF9720180BEB1480759EAA93FC41F221D984D49AF5E28B72CEA`; `out/preload/index.cjs` `6923694CAAC2A921002ED89F3A7CF36E2632F3C552E7591046F28EBDE92A3460`; `out/renderer/assets/index-BnT2G3uM.js` `EFC568DCC14D250F7AE169DDB88F48C8F7D133C25B105238BD9421C2E630F93C`; `out/renderer/index.html` `A4FEF29642BFA9CF7BC95619C47CF2FCE009122367EADFEEDCC957C5C08AB68D`.
- The new hosted source migration `supabase/migrations/20261129110000_bar_recovery_owned_bar_listing.sql` SHA-256 is `6CBC88E173BD73188D5C7250A470B8AEF94E4FC62F10B67C2D38C98C17164AC0`; it is not included in local-Bar service migration staging and is **not deployed**. Edge source `supabase/functions/bar-recovery-v1/index.ts` SHA-256 is `6D6CF9E73630515BFB8405D145E65AE4553F109E9007805F71608A5AC9E67CA1`.
- No test suites, disposable database, standalone typecheck, migration application, hosted request/deployment, installer packaging, signing, live service/app restart or customer operation was performed. Build output is not installed acceptance. `.git/index.lock` was preserved, and no commit/push was attempted.

## EV-292 — 30 November 2026 — source integration and Modern/Legacy builds

- `npm.cmd run build:hospitality-pos` — **passed** after strict runtime path/digest/directory validation was added to `cloudRecoveryTransfer.ts`. The first two attempts caught TypeScript narrowing errors in that helper; both were corrected before the successful build. Bar contracts/service, Modern main/preload and renderer compiled. The stage process verified **2,148 files**, PostgreSQL 17.6 / Node v24.14.0. Migration 0187 source/staged SHA-256: `93597F55DB3DD4C71AD44F537352C67C5B006EAC9969BB1B3B80A2F1235EDCBB`; migration 0188 source/staged SHA-256: `D7C67BF5F302AFF949A54EEF96934A2A544FE8EAA70B60DDEBBE0FD4E407D673`.
- Modern artifact SHA-256: `out/hospitality-pos/main/index.js` `BC46C3073FFB70B7E281E7757977F1CB7C9A6FEA789B2947592C29AAAC9D6659`; `preload/index.mjs` `B9DF16E186C6F9CD2AC0617F46CCF0912C2A3E530E4C066A2332338CA917FA4B`; Cash & Close `renderer/assets/HposCashClose-BNbG8n-l.js` `DEEA2C3171C1CEF1E30993C90815A6023B997058B863F50226A8F2EC24804F29`; Stock Pro API `renderer/assets/barLocalRestaurantStockApi-CFmWZ_XM.js` `C87438AD574E2B1B9F84D28A163B5B54E00A0849A30E5483F348E63902985928`; Settings `renderer/assets/Settings-DdimHZ_j.js` `4D9C0125F5380DD1EDE4F32D15817316F3F936D324AC8275C8ADAD7E1771F4A0`; Welcome `renderer/assets/Welcome-m01u816U.js` `EA88F9D83C2D90EAEFD794F970A6D91EBEF613AC57904AF1790DD516AD281C7C`; System Health `renderer/assets/HposSystemHealth-DhwkIKeG.js` `BD941F0100DADEA7BA2A3982A8B3BBABDFED82031F93E0D46C52E578B0D61CBA`; POS/display renderer chunk `renderer/assets/POS-1JG6DzU4.js` `2E8B0D8A92987159AA2A366E5AAFE5B0F9B253BE63D0A79BA0EFC08D4D34C7DC`.
- `npm.cmd --prefix legacy-pos run build` — **passed**. Legacy artifact SHA-256: `out/main/index.cjs` `BE5D9F4A245EA1187F08EDD35B92860F4B46AF8036C027394949B83C9ED9665C`; `out/preload/index.cjs` `6923694CAAC2A921002ED89F3A7CF36E2632F3C552E7591046F28EBDE92A3460`; Customer Display `out/renderer/assets/CustomerDisplay-C9o_6wt3.js` `9962A7ABA06DCEFA33085DE32413629424DA7A53F9753B5572C71AC923FFDF5E`; Prep Board `out/renderer/assets/KitchenDisplay-BhATa6ip.js` `6B86F5053D7996FB800C53CABD5F1B10E2A3EAB6808CABE6D88C7EE8C0FF2507`; local display adapter `out/renderer/assets/legacyLocalDisplayApis-BWMXRT7_.js` `5FFBE316E351F1D55A1C9AD2A66A8C5E88EAEC57E6020165EEF0197C102A2F8E`.
- Source scope: migration 0187 fixes inclusive-tax comp COGS validation; 0188 ties sale/comp recipe components to exact stock movement and lot events and labels unprovable historical links unavailable. The original close report rejects predecessor/self supplemental approvals; local SMTP IPC uses the owner’s actual `settings.manage` capability; original Settings guidance reflects the uncapped manager approval; Modern/Legacy displays distinguish failed reads from confirmed empty states; replacement import uses the service’s stable `request_id`. The cloud materializer stays fail-closed for non-empty asset/till/pending groups because the candidate importer cannot retain/reconcile them and it has no UI call site.
- No tests, disposable databases, migrations, install, app/service restart, live/customer operations, hosted changes, signing, PDF/manual edits or hardware qualification were performed. Modern emitted existing mixed static/dynamic import and Node deprecation warnings. Source/build does not prove installed behavior. `.git/index.lock` remains present and was not removed; the mixed shared worktree was not staged, committed or pushed.
