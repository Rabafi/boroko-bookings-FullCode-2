# Automatic cloud recovery - provisioning and session design

Last reviewed: 2026-12-07. Source-only record. No Bar PC database was changed in this pass.

## Current direction (owner decision, 2026-12-07): vendor-custodial recovery

The owner chose the custodial model used by mainstream POS systems: the vendor
holds recovery key material, so a Bar owner needs only their account
(email + password, MFA recommended) to restore. The Bar's backups may be
readable by the vendor. This supersedes the client-held-key ceremony below as
the product direction.

Consequences:
- The intermediate issuer ceremony is **on hold**. The root itself is registered
  and still required by the current owner-link/upload certificate verification;
  retiring it now would break those actions until that requirement is removed.
- The client never handles recovery keys; the recovery kit becomes a fallback,
  not a requirement.
- Hosted escrow source added 2026-12-07: `bar_recovery_key_escrow` with RLS and
  owner-authorized `bar_recovery_save_key_v1`/`bar_recovery_load_key_v1`, plus
  receiver actions `save_recovery_key`/`load_recovery_key`. Verified by applying
  the base recovery migration and the escrow migration to the disposable
  Supabase project `repsrmlomedqrmrdsbga` (table, RLS and both functions).
- Still required: exercise the full keyless path on a Bar PC (owner link → escrow → replacement restore). The `key_source` field, in-memory bundle synthesis and hidden passphrase fields are implemented; the escrow migration is applied in production and the receiver is deployed.

## Superseded design (kept as history)

## Approved decisions (owner, 2026-12-07)

1. **Signer key:** an Ed25519 key generated on the Bar PC, private key in protected
   storage, certified by the offline issuer root.
2. **Unattended session:** the owner enables automatic protection once, and the
   service holds a scoped, expiring, revocable checkpoint session.

## Signer (implemented)

- Runtime: `services/bar-local/src/operations/cloudRecoveryAuthoritySigner.ts`
  - loads a PKCS#8 Ed25519 key and a root-issued certificate JSON from protected
    files; rejects links, oversized files and (on POSIX) group/world access;
  - validates exact certificate shape, Bar/authority/epoch scope, key
    fingerprint (`sha256` of the raw 32-byte key), validity window, and
    optionally the pinned issuer-root signature;
  - signs the owner challenge and package manifest with the repo's canonical
    sorted JSON, which matches the receiver's `stableJson`;
  - returns `null` (never a partial signer) when anything is missing or invalid.
- Configuration: `BAR_LOCAL_RECOVERY_SIGNER_KEY_FILE`,
  `BAR_LOCAL_RECOVERY_SIGNER_CERTIFICATE_FILE`,
  `BAR_LOCAL_RECOVERY_ISSUER_ROOT_PUBLIC_KEY_FILE` (optional pin).
- Provisioning: `services/bar-local/scripts/provision-recovery-signer.mjs`
  - `init` generates the Bar key (never overwritten) and a certificate request;
  - `sign-certificate` is run by the offline root holder;
  - `install-certificate` / `verify` validate scope, key match, window and root.
- Local ceremony check (2026-12-07): request -> root-signed certificate ->
  installed signer -> manifest and challenge signatures verified with the Bar
  public key. PASS. No database involved.

## Checkpoint session (implemented in source 2026-12-07)

Existing, granted SQL carries it without a new authorization path:
`bar_local.service_create_session`, `service_refresh_session` and
`service_revoke_session` (grants in `0007_grants.sql`, allowlist in
`0031_runtime_execution_allowlist.sql`).

Implemented flow:
1. The authenticated local owner presses **Enable automatic protection** in
   Local Recovery (`GET`/`POST /v1/admin/cloud-recovery/checkpoint-session`,
   owner + backup capability + loopback + write authority).
2. The service generates a random 32-byte token, seals it with the protected
   backup key, and calls `service_create_session` with only its SHA-256 hash,
   the owner's device and outlet, and a TTL of at most 7 days.
3. `getCheckpointSession(scope)` unseals the token, validates Bar/authority/
   epoch and expiry, extends the same hash before expiry, and returns
   `{ tokenHash, deviceId, context }`.
4. **Disable** calls `service_revoke_session` for the saved session ID, then
   deletes the sealed record. Expiry or device revocation ends it automatically.

Not exercised against a Bar database in this pass; the sealed store roundtrip
(write/read/clear, no plaintext token) was verified locally.

## Till coverage (owner-approved 2026-12-07)

The collector now accepts a `fresh_signed_checkpoint` basis: every registered
till must have a server-acknowledged signed checkpoint within the configured
age, and the evidence carries an explicit limitation that it does not prove the
till's current journal tail. A `live_till_watermark` proof is still accepted and
is required for replacement promotion. Exact pending-operation reconciliation
remains separate.

## Issuer root (created 2026-12-07)

- `root_id` `0dc99430-1c1f-4b19-af79-a1c7fe5597bc`, Ed25519, fingerprint
  `d536feb9aa0dc14b2046e2beca0af41c7a529eaa0c6dba67d0d0e04848a69c13`,
  registered active in the hosted `bar_recovery_authority_roots` table.
- The private root key was generated on the operator PC and must be moved to
  offline custody (USB or password manager) and deleted from the PC. It is
  never emailed, uploaded or committed.
- Per-Bar certificates are signed by this root until an intermediate issuer is
  approved.

## Remaining external inputs

- Offline issuer root holder to sign the Bar certificate (not available in this
  session).
- Applying local migrations `0197`/`0198`/`0200` on the Bar PC.
- Installed acceptance on the real Bar.
