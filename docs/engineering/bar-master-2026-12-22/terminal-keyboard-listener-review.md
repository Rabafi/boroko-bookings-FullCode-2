# Terminal keyboard listener review

The historical listener census binds complete effects by hash. The change from
`8f53c40f` to `db3db3e7` intentionally changed two effects in `HposTerminal`.

- The capture-phase scanner now passes navigation keys, shortcuts and editable
  targets through, resets partial scans, and suspends scanning while dialogs or
  other blocking actions are active. Completed scans still use the decoder.
- The shortcut handler now respects `defaultPrevented` and avoids focusing search
  while a blocking overlay is active. Escape still closes the search keyboard.
- Both listeners retain matching removal on cleanup. The scanner also clears its
  idle timer and resets the decoder.

The reviewed hashes were updated after comparing the old and new effects.
`node --test tests/bar-terminal-keyboard-effects.test.mjs tests/bar-scanner-keyboard-policy.test.mjs tests/bar-till-touch-targets.test.mjs`
passed 13 tests. The effect tests execute the parsed current source with isolated
event targets. The historical PDF approval hashes remain unchanged.
