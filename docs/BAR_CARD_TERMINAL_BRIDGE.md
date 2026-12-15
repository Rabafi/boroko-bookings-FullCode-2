# Bar card-terminal bridge contract

The Bar app never talks to a card machine directly. It sends the amount to a small
local bridge (middleware) supplied by the bank, terminal vendor or an integrator, and
reads back the approval. This keeps the app provider-agnostic: any Visa/Mastercard
terminal whose supplier exposes a local HTTP bridge can be used.

## Where it is configured

Manage > System Health > Devices & displays > Card machine:

- **Provider** - free text (for example FNB, Stanbic, Absa, Yoco, DPO). It is sent
  to the bridge so one bridge can serve several terminals.
- **Terminal name** - optional label for the physical machine.
- **Mode**
  - `Manual - charge on the machine`: the operator charges the machine and types
    the approval code at the Till. Works with every machine; no bridge needed.
  - `Local device bridge`: the bridge runs on this computer or the bar LAN.
  - `Provider API URL`: the bridge is the provider's local/API endpoint.
- **Bridge / API URL** - the `http(s)` address the Bar posts to.
- **Timeout (ms)** - 1500 to 60000; after this the Bar reports that the terminal
  timed out and the operator must check the machine before retrying.

## Request

`POST <bridge url>` with `content-type: application/json`:

```json
{
  "type": "sale",
  "provider": "FNB",
  "terminal": "Front bar terminal",
  "amount": 125.5,
  "currency": "BWP",
  "reference": "POS-1712345678901",
  "request_id": "4f1c2f7e-...",
  "metadata": {}
}
```

- `amount` is in major currency units (for example 125.50 pula), not cents.
- `request_id` is stable for one payment attempt: a retry of the same amount and
  tender reuses it. The bridge should be idempotent on it.
- A hardware test sends `"type": "test_sale"` with amount `1`; it must never move
  real money.

## Response

Any JSON object. The Bar recognises these fields (top level, or nested under
`data`/`result`):

| Meaning | Accepted fields |
|---|---|
| Approved | `approved: true`, `authorized: true`, `authorised: true`, `success: true`, `status: "approved"` / `"authorized"`, or `response_code: "00"` together with an approval code |
| Declined | anything else; `error` or `message` is shown to the operator |
| Approval code | `approval_code`, `approvalCode`, `auth_code`, `authCode`, `authorization_code`, `authorizationCode` |
| Reference | `reference`, `transaction_id`, `transactionId`, `rrn` |

Example:

```json
{ "approved": true, "auth_code": "123456", "reference": "TXN-998877", "message": "Approved" }
```

A non-2xx HTTP status is treated as a failure and its `error`/`message` is shown.

## Rules

- The bridge must run on the Bar computer or the bar's own network. Do not expose
  it to the internet and do not send card numbers, PINs or track data through it.
- The Bar records only the amount, provider, mode, approval code and reference.
  Card data never enters the Bar database.
- The Till still confirms the sale with **Pay** after the machine approves; the
  bridge only fills the approval code. Pressing Pay never charges the card again.
- The Bar cannot discover a machine by itself. "Automatic" means the bridge
  contract above is implemented by the supplier; the provider list is a label,
  not a driver.
