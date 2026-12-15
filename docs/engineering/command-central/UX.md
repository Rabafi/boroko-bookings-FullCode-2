# Command Central · interaction and visual specification

Version 2 extension · 14 December 2026 · Proposed design. The existing standalone preview in the ZIP illustrates the intent using fictional data. This specification governs where the preview simplifies authorisation, responsiveness or functionality. Use the real app's components, bridge and authoritative contracts. Do not ship the demonstration as the application.

## What a good day looks like

A caller asks why Accounting is missing. Press Ctrl+K, type the name, select the correct business and see product, installation and evidence age together. Choose Access. Read which check blocked use and when it was last known. An old sync should lead to local instructions for checking the installed state. A valid, enabled, provisioned and permitted installation with a missing route should open a software issue with that evidence. Never offer to sell the customer an add-on they already own.

A bartender says cash-up disappeared. Search a case number directly. Keep the thread on screen while checking the last shared shift summary, local business day and sync watermark. If the customer has never synced and supplied no report, state that plainly. Offer concise offline checks and a reviewed diagnostic request. Never close a shift, resend cash or mark a variance as corrected from a historical cloud copy.

An operator opens Today after a weekend. Five alerts from one outdated device appear as one issue with five observations. The last contact, affected customer, evidence age, suggested action, assigned person and next review appear together. Opening the issue and returning keeps position. No repeated dismissals or full-page reloads.

## Destination map

Keep six everyday destinations. A separate Advanced control in the footer or command palette exposes permitted administration. Leave labels explicit in the collapsed rail via accessible names and focus tooltips. Preserve old aliases at the reducer boundary.

| Current entry and alias | New home | Interaction rule |
|---|---|---|
| Dashboard, dashboard, cockpit, AdminToday | Today, Summary | Work first. Summary contains comparisons, definitions, drill-downs and the former executive charts. No second inbox. |
| Companies, companies, Client360 | Customers | The directory and record share selection. The preview uses the same data as the full record. The page title names the customer. |
| Client Desk, client-desk, tickets | Support | Queue and case with context. A ticket link opens the exact thread. |
| Marketing Leads, leads | Customers → Prospects | One pipeline with due follow-ups in Today. No additional stage editor. |
| Licensing, licensing, subscription-requests | Access & billing → Assignments or Requests | Plans are a comparison tool. Overrides and limits belong to a selected product. Health maps to a saved renewal queue. |
| Finance Office, finance, accounting, bookkeeping | Access & billing → Reporting or Commercial ledger | Keep direct links to the correct book and tab. Local Accounting remains a separate customer product. |
| Communications, communications, notifications | Today → Notifications | Alerts link to the underlying item. Rules and dispatch are under Advanced → Communications. |
| Broadcasts and Email Config, broadcasts, email-alerts | Advanced → Communications | Explicit recipient and delivery review. Configuration is separate from sending. |
| Platform Operations, platform, health, surfaces, fleet | Devices → Fleet or Diagnostics | Scope controls distinguish a device from the fleet. Surface coverage includes missing sources. |
| Releases, releases and Push | Advanced → Releases and notices | Publishing, feature expiry and notices are separate operations. Link back to device version filters. |
| Data Recovery, recovery | Advanced → Starter recovery | Guided, disposable destination. No local Bar restore button. |
| Activity Log, activity | History | Exact same timeline component embedded in entity pages and filtered globally. |
| Add-ons, implementation | Customers → Managed setup | Website and payment readiness only when supported. Entitlement management stays under Access. |
| Admin Tools, tools, search | Header search and Ctrl+K | Available from every route, including a profile. |
| Bulk Actions, bulk | Selected rows and Advanced → Batch history | The selected entity owns the action. Never a new ledger writer. |
| Test Reset, test-reset | Advanced → Restricted maintenance | Only an independently verified disposable target. Never adjacent to search or routine support work. |
| Master setup, unlock, sign out | Separate setup route and account controls | Show session state, current actor and one reliable sign-out. Preserve main's privilege checks. |

## Composition at a 1366 × 768 desktop viewport

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Command Central    Find customer, case, invoice or device   Ctrl+K    Account │
├─────────────────┬────────────────────────────────────────────────────────────┤
│ Today           │ Today                Last checked 09:41     Refresh       │
│ Customers       │ Needs review (4)   Waiting (2)   Mine (3)   Summary       │
│ Support         │ Customer and reason       Evidence     Owner    Next step │
│ Access & billing│ Motswedi · Bar            08:16        You     Review     │
│ Devices         │   2 failed uploads · last confirmed yesterday             │
│ History         │ Reed House · Lodge        09:31        —       Open case  │
│                 │   Customer replied · case 214                             │
│ Advanced        │ One unavailable source · Billing · Retry                  │
└─────────────────┴────────────────────────────────────────────────────────────┘
```

Names, times and counts are illustrative. No permanent row of nine tiles. Show at least four actionable rows at a normal desktop height when data is available. Reserve a stable location for source warnings. One source warning must not push the entire worklist below the fold.

```text
Customers / Motswedi Bar                     ID suffix · Bar · Installation 1
Last confirmed yesterday 18:40 CAT            Evidence available through sync
Overview   Access   Cases   Devices   History                     More actions
┌─────────────────────────────────────┬───────────────────────────────────────┐
│ Accounting                         │ Evidence                              │
│ Commercial grant     Valid         │ Confirmed revision 18 · yesterday     │
│ Owner activation     Last known on │ Local state may have changed           │
│ Local prerequisites  Unknown       │ What to check on the local computer   │
│ User role            Not shared    │ Copy instructions    Link to case     │
└─────────────────────────────────────┴───────────────────────────────────────┘
```

The context line carries the **complete** accessible ID, with a visually shortened suffix only for recognition, site/product picker when necessary, business time zone and last evidence. Keep visible while scrolling any risky editor. Show local versus hosted state together. Never fill missing identity with the active desktop lodge. Put restricted operations in a labelled menu. A customer being discussed in a ticket cannot become the accidental target of an action for a different customer.

## Component and layout contract

- Build a scoped CC theme using existing local fonts, icon library and shell conventions. One primary accent for navigation and the primary action. Neutral cards only for meaningful groups. Reserve amber for action needed, red for confirmed danger, green for confirmed success and neutral for unknown. Pair colour with icon and clear text. No remote fonts. Prefer a single keyline to stacked panels.
- Start with 4, 8, 12, 16, 24 and 32 px spacing. Desktop header 56 px, rail 208–224 px, main gutters 20–24 px. Use 22–24 px screen headings, 16–18 px section titles and 14–16 px body text. Minimum proposed secondary text 12 px with adequate contrast. Use tabular numerals for amounts. Do not put essential text in faint uppercase 10 px captions.
- Use at least 36 px for desktop controls and 44 px for primary or touch controls, 44–52 px single-line rows and a visible keyboard indicator. Target text contrast 4.5 to 1, control edges and focus 3 to 1. Verify in normal and high-contrast modes. These are proposed product targets. Respect zoom, font scaling, reduced motion and local theme. Do not globally change shared Bar components without checking their other uses.
- At 1280 px and up use 208 px rail and a two-pane layout only when list has at least 420 px and detail at least 520 px after gaps. At 1024–1279 collapse the rail, prioritise one content pane and move the detail to a full page when there is insufficient space. Below 1024 or at large zoom use header menu and full-width stacked content. Use measured container width for panes. No desktop-page horizontal scroll. Put wide ledger tables in a labelled local scroll area with a sticky key column, visible cue and keyboard access.
- Use one heading and one persistent main task per view, a short breadcrumb, filter count and clear action. Keep rarely used actions in More. A row opens via a real button or link. Row checkbox selects only. Do not nest buttons or let a secondary control also open the row. Put destructive actions behind a named review, away from primary navigation and default keyboard focus.
- Use semantic headings, navigation landmarks, captioned tables and labelled inputs. Pair input ID with htmlFor and connect error text with aria-describedby. Give icon controls explicit names. Tabs have selected state, arrow navigation and correct panel association. Restoring selection must restore scroll. A dialog has a visible heading, labelled dialog semantics, contained focus, inert background and a single Escape consumer. Initial focus goes to the safest action for risky choices. Preserve adjacent drafts on cancellation.
- One main scroll owner. Avoid nested vertical scrolling in a modal, narrow table and side sheet simultaneously. Keep important submit controls visible without covering fields and scroll invalid controls into view. Use real local date and number formatters with explicit currency, business zone and absolute timestamp alongside relative time on inspection. Test doubled label length, decimal commas, three-digit currency scales, right-to-left layout and midnight.

## State and action language

| State | Visible treatment | Allowed action |
|---|---|---|
| First load | Skeleton with scope, then a short progress message | Navigate or cancel read. No fabricated figures. |
| Known empty | “No open cases for this customer” with applied filters | Clear filters, if any |
| Disabled sharing | “Cloud Sync is off” only when that fact is known | Explain the local check. No automatic upload. |
| Missing source | “No report received for this device” | Ask for a report or review setup |
| Stale | “Last confirmed 13 Dec, 18:40 CAT” | Inspect evidence. Prevent actions requiring fresher information. |
| Partial | Name the missing source beside the affected value | Retry that source. Keep valid rows. |
| Access denied | Explain the required role or case permission without revealing restricted data | Return or request authorised review |
| Review | Who, customer, product, effect, prior and next values, scope count, reason, reversibility | Cancel or a specific verb such as Archive company |
| Submitted | Disable repeat commit. Keep operation reference | Inspect status |
| Unknown outcome | “Confirmation missing. Check the outcome before trying again.” | Resolve original ID. No new submission. |
| Confirmed, refresh failed | “Payment recorded. Balance refresh pending.” with receipt | Retry read only |
| Delivery pending | Show last central decision and last observed local revision | View history or provide approved local steps |

## Practical UX gates

1. Measure success rate, elapsed time, wrong targets, backtracking, error recovery and actions in an internal usability session using fictional data. Record current versus proposed values under the same device, permissions, network simulation and dataset. Test a new support operator, an experienced operator and an authorised billing or release operator. These measurements have not been collected from real staff.
2. Aim for Ctrl+K → unique ticket → Enter, one click from customer to effective access, one click from Today to the underlying issue and one Back to the same filtered list. No extra verification for a harmless read unless required by data policy. Never sacrifice review for a critical change to meet a click target.
3. Proposed performance budgets on a recorded reference laptop are under 100 ms p95 for local interaction feedback and under 300 ms p95 to display permitted cached content after navigation. Measure at least 30 repeat runs after warm-up, report cold and warm separately. Include 10,000 customers, slow source, 1,000 activity events and offline. Use bounded pages and reuse in-flight requests before adding virtualisation. No full portfolio poll for a health badge.
4. Require a zero count for wrong-company frames, unlabeled primary controls, lost nonsecret drafts on failed save, trapped keyboard paths, false success, accidental sends and duplicate money effects. Re-run after all navigation or permission changes. Capture before and after states including errors, disabled actions, long labels and narrow width.
