// Electron may omit application switches when relaunching. Practice must
// always reopen with its separate profile and authority selected.
/** @param {string[]} argv */
export function trainingRelaunchArgs(argv) {
  return [...argv.slice(1).filter(arg => arg !== '--bar-training'), '--bar-training']
}
