# Owner report period validation

The owner receiver now validates real calendar dates before querying sales or operations reports. Briefing uses the same validation. Impossible dates and year zero receive a validation error. Sales and operations still accept up to 93 inclusive days.

The focused source test passed 2/2 on Node 24. It covers invalid dates, leap days, reversed ranges and the 93-day boundary. The service build and database-backed owner route checks remain outstanding. No hosted receiver or customer data was changed.

Bar manual impact is not required. This changes validation for the separate owner reporting receiver and leaves local Bar controls and workflows unchanged.
