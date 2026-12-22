// Installed, static guidance. It reads no account, business or device data.
export default function BarRecoveryHelp() {
  return <details className="rounded-xl border border-[#d7b8a7] bg-[#fffaf5] p-3 text-sm text-[#49352f]">
    <summary className="cursor-pointer font-semibold">Offline recovery help</summary>
    <div className="mt-2 space-y-2">
      <p>For a local connection problem, check that the Main Server PC is powered on and the till is connected to the correct local network. Retry sign-in after the service is ready.</p>
      <p>For low disk space, preserve saved work and use another drive for recovery copies. Ask the owner to review available space. Do not delete queues, journals or protected profiles.</p>
      <p>If the main PC is lost, stop trading on any potential replacement. Preserve each till and its saved operations. On the replacement PC, choose Restore an existing Bar and follow the isolated recovery steps. Activation requires verified fencing and reconciliation.</p>
      <p>This help is available offline. It contains no business details and sends nothing.</p>
    </div>
  </details>
}
