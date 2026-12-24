# NEXT-01 critical test inventory

The inventory now checks that critical Bar suites are discovered or registered for execution exactly once. It rejects unsafe paths, duplicate entries, missing files and missing critical registrations. This exposed two local suites that had been run separately but were absent from the bounded full runner. Both are now registered.

The inventory check passed with 138 discovered Bar files and 89 registered files after the setup, support and search additions. Focused tests cover rejection of missing, duplicated and unsafe entries. The full combined candidate is recorded in the current qualification summary.

This is release-runner enforcement. No operator workflow or manual change is required.
