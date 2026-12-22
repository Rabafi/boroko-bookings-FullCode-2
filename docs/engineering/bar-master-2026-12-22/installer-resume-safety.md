# Initialized server setup retries

An initialized PostgreSQL cluster is treated as an upgrade even when the
installer was launched with `-ResumeExisting`. The installer requires explicit
`-ConfirmDeviceQueuesReconciled`, the protected installed service environment,
and a fresh encrypted checkpoint with a verified isolated restore. It rechecks
the checkpoint and authority after stopping the service and before copying
files. The setup wrapper does not supply the confirmation automatically.

For an interrupted setup, an authorized Windows administrator should first
reconcile every till's saved operations and close outstanding shifts and tabs.
Use the approved matching server payload and the original installation
paths with the guarded elevated installer. Supply `-ResumeExisting` and
`-ConfirmDeviceQueuesReconciled` for the same saved setup. An explicit
upgrade instead uses `-Upgrade` and the same confirmation. Keep the existing
checkpoint and logs if the recheck fails.

If initialization happened before the protected service environment was
created, the installer cannot establish the authority or verify a restore.
Preserve the cluster and setup evidence for administrator recovery. Recover
the protected environment from authorized recovery material or follow the
approved recovery procedure with a verified backup. Do not reinitialize the
directory or bypass the guard.

The isolated PowerShell guard tests passed. Windows service installation,
restore and installed recovery remain unqualified.
