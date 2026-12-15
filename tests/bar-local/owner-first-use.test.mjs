import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const shell = readFileSync(new URL('../../src/renderer/src/components/hospitality-pos/LocalBarHposShell.jsx', import.meta.url), 'utf8')
const login = readFileSync(new URL('../../src/renderer/src/components/Login.jsx', import.meta.url), 'utf8')

test('a commissioned owner opens email sign-in without exposing the generated staff UUID', () => {
  assert.match(shell, /consumeLocalSetupNotice=\{postSetupNoticePending\}/)
  assert.match(shell, /onLocalSetupNoticeConsumed=\{\(\) => setPostSetupNoticePending\(false\)\}/)
  assert.match(login, /type="email"[\s\S]*data-testid="login-email-input"/)
  // Staff sign-in identifies by display name + PIN; the generated staff UUID
  // is never rendered or sent from this screen.
  assert.match(login, /display_name: staffName\.trim\(\)/)
  assert.doesNotMatch(login, /Staff ID|staff_id:|localLoginMethod|setup_owner_staff_id/)
  assert.doesNotMatch(shell, /initialStaffId=\{status\.setup_owner_staff_id/)
})

test('the first-use notice remains pending until the owner has signed in', () => {
  assert.match(shell, /Your Bar is ready\. Sign in with the owner email and password you chose during setup\./)
  assert.match(login, /\{initialLoginNotice\}/, 'the shell notice is rendered on the sign-in screen')
  const sessionCall = login.indexOf('await login(res)')
  const consumeCall = login.indexOf('await window.api.barLocal.consumePostSetupNotice()')
  const consumedCallback = login.indexOf('onLocalSetupNoticeConsumed?.()')
  const navigateCall = login.indexOf("navigate('/hpos/pos'")
  assert.ok(sessionCall > -1 && sessionCall < consumeCall, 'notice is consumed only after a successful local sign-in')
  assert.ok(consumeCall < consumedCallback && consumedCallback < navigateCall, 'pending state clears before entering the Bar')
  assert.match(login, /if \(consumeLocalSetupNotice\)/)
  const consumeNotice = login.slice(consumeCall, navigateCall)
  assert.doesNotMatch(consumeNotice, /setError/, 'a failed notice clear never surfaces as a sign-in error')
})
