// The local confirmation is valid only for the same verified operator scope
// and the same active account version that was shown in the dialog.
export function confirmLocalAccountDeactivation({ enteredCode, account, currentAccount, scopeKey, currentScopeKey, verified, canManage }) {
  return verified === true && canManage === true && typeof scopeKey === 'string' && scopeKey.length > 0
    && scopeKey === currentScopeKey && typeof account?.code === 'string' && account.code.length > 0
    && typeof enteredCode === 'string' && enteredCode.trim() === account.code
    && Boolean(account.id) && currentAccount?.id === account.id && currentAccount.code === account.code
    && currentAccount.is_active === true && Number.isSafeInteger(account.version) && account.version > 0
    && currentAccount.version === account.version
}
