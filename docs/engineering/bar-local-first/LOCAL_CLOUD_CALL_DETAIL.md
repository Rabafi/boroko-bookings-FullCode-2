# Local Bar - exact cloud calls per screen (review list)

Generated 2026-12-08 from the screens the local Bar shell mounts. It lists every
`window.api.*` call each screen still references. `barLocal` (the local bridge) is
excluded. A screen may already route some calls through a local adapter, so each
row is a candidate to check, not automatically broken.

## How many screens use each area

- **pos**: 19 screen(s) - HposCashClose.jsx, HposControl.jsx, HposCustomers.jsx, HposFloorPlan.jsx, HposKitchen.jsx, …
- **outlets**: 7 screen(s) - HposCashClose.jsx, HposMenu.jsx, HposMyCashup.jsx, HposMyShift.jsx, HposSharedShiftClose.jsx, …
- **inventory**: 4 screen(s) - HposMenu.jsx, HposMyShift.jsx, HposReports.jsx, HposTerminal.jsx
- **sync**: 3 screen(s) - HposLayout.jsx, HposSystemHealth.jsx, HposTerminal.jsx
- **users**: 3 screen(s) - HposMyShift.jsx, HposSystemHealth.jsx, Staff.jsx (via Manage)
- **mesh**: 3 screen(s) - HposOpenChecks.jsx, HposSystemHealth.jsx, HposTerminal.jsx
- **admin**: 2 screen(s) - HposLayout.jsx, HposSystemHealth.jsx
- **incidents**: 1 screen(s) - HposControl.jsx
- **data**: 1 screen(s) - HposExpenses.jsx
- **expenses**: 1 screen(s) - HposExpenses.jsx
- **requests**: 1 screen(s) - HposLayout.jsx
- **app**: 1 screen(s) - HposSystemHealth.jsx
- **receipts**: 1 screen(s) - HposSystemHealth.jsx
- **reports**: 1 screen(s) - HposSystemHealth.jsx
- **activity**: 1 screen(s) - Staff.jsx (via Manage)
- **backup**: 1 screen(s) - Staff.jsx (via Manage)
- **usage**: 1 screen(s) - Staff.jsx (via Manage)

## Per screen

### HposCashClose.jsx

Local mode: checked in this screen · local adapters: hposCashupApi, hposOpenChecksApi, hposDrawerApi

- `outlets`
- `pos`

### HposControl.jsx

Local mode: checked in this screen · local adapters: hposControlApi.js

- `incidents`
- `pos`

### HposCustomers.jsx

Local mode: not checked · local adapters: none

- `pos`

### HposExpenses.jsx

Local mode: not checked · local adapters: none

- `data`
- `expenses`

### HposFloorPlan.jsx

Local mode: checked in this screen · local adapters: hposFloorApi.js

- `pos`

### HposKitchen.jsx

Local mode: not checked · local adapters: none

- `pos`

### HposLayout.jsx

Local mode: checked in this screen · local adapters: none

- `admin`
- `admin.createSupportTicket`
- `pos`
- `requests`
- `sync`

### HposManageHub.jsx

Local mode: checked in this screen · local adapters: none

- `pos`

### HposMenu.jsx

Local mode: checked in this screen · local adapters: none

- `inventory`
- `outlets`
- `pos`
- `pos.createMenuItem`
- `pos.deleteMenuItem`
- `pos.saveBarProductWithPacks`
- `pos.setBarPackTemplate`
- `pos.updateMenuItem`

### HposMyCashup.jsx

Local mode: not checked · local adapters: none

- `outlets`
- `pos`

### HposMySales.jsx

Local mode: not checked · local adapters: none

- `pos`

### HposMyShift.jsx

Local mode: not checked · local adapters: none

- `inventory`
- `outlets`
- `pos`
- `users`
- `users.changeOwnPin`

### HposOpenChecks.jsx

Local mode: checked in this screen · local adapters: hposOpenChecksApi.js

- `mesh`
- `pos`

### HposReports.jsx

Local mode: not checked · local adapters: none

- `inventory`
- `pos`

### HposServiceReservations.jsx

Local mode: not checked · local adapters: none

- `pos`
- `pos.createRestaurantReservation`
- `pos.createRestaurantWaitlistEntry`
- `pos.removeRestaurantWaitlistEntry`
- `pos.seatRestaurantWaitlistEntry`
- `pos.serviceRestaurantReservationAction`
- `pos.updateRestaurantWaitlistEntry`

### HposSetupReadiness.jsx

Local mode: checked in this screen · local adapters: hposSetupReadiness.js

- `pos`

### HposSharedShiftClose.jsx

Local mode: checked in this screen · local adapters: hposDelegatedCashupApi.js, hposDrawerApi.js

- `outlets`
- `pos`

### HposSystemHealth.jsx

Local mode: checked in this screen · local adapters: none

- `admin`
- `admin.createSupportTicket`
- `app`
- `mesh`
- `pos`
- `receipts`
- `reports`
- `sync`
- `users`

### HposTeam.jsx

Local mode: checked in this screen · local adapters: hposTeamLocalApi.js

- `pos`

### HposTerminal.jsx

Local mode: checked in this screen · local adapters: nativeTillApi.js

- `inventory`
- `mesh`
- `outlets`
- `pos`
- `sync`

### Staff.jsx (via Manage)

Local mode: checked in this screen · local adapters: hposStaffLocalApi.js

- `activity.clear`
- `activity.getAll`
- `backup.getInfo`
- `backup.openFolder`
- `outlets.getAll`
- `usage.getSnapshot`
- `users.create`
- `users.delete`
- `users.getAccessAudit`
- `users.getAll`
- `users.resetPassword`
- `users.sendInvite`
- `users.update`
