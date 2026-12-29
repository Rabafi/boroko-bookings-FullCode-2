# Approved Cloud Sync transport

The service defaults to `disabled` and the network policy defaults to `offline`. A server administrator may provision `BAR_LOCAL_CLOUD_SYNC_TRANSPORT=approved` and `BAR_LOCAL_CLOUD_SYNC_RECEIVER_ORIGIN` with the exact HTTPS origin of the separately authorised owner receiver. The origin must have no credentials, path, query or fragment. The service fixes the upload path to `/v1/cloud/batches` and the link-status and claim paths to their existing contracts. The renderer cannot supply the receiver address for linking. Any saved upload address must equal the pinned endpoint.

Provision a distinct protected `BAR_LOCAL_CLOUD_SYNC_KEY_FILE` and a matching `BAR_LOCAL_CLOUD_SYNC_KEY_ID` using the existing server secret-management process. Set `reporting_only` or `full` only with the owner's informed reporting consent. Link with a one-time owner enrollment code, then approve the Bar in the owner portal before enabling uploads. The service verifies the signed, nonce-bound owner-link proof and its authority, business and outlet scope before sending a batch. Redirects are refused. Batch destination stamps and acknowledgement hashes remain authoritative on retries.

This source change does not provision an origin, secret, owner approval, receiver or deployed service. Before release, independently verify the deployed receiver's TLS and key custody, enrollment, revocation, signed ingestion, owner isolation, receipt and retry behaviour on an authorised staging environment. Local synthetic tests cannot establish hosted delivery.

The customer workflow remains owner linking and approval. Customer manuals and screenshots must be reviewed for the approved linking flow before distribution.
