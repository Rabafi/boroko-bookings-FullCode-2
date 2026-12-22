// Protected drafts are stored by Main. No lead data is written to browser storage.
/** @typedef {ReturnType<typeof import('../../utils/commandCentralCards.js').createLeadEditState>} LeadEditState */
/** @param {LeadEditState} state */
export function encodeLeadDraft(state) {
  return JSON.stringify({ version: 1, leadId: state.leadId, state })
}
/** @param {string} text @param {string} id @returns {LeadEditState|null} */
export function decodeLeadDraft(text, id) {
  if (!text) return null
  const value = JSON.parse(text)
  const s = value?.state
  if (value?.version !== 1 || value.leadId !== id || s?.leadId !== id
    || !['stage','follow_up_at','follow_up_timezone','owner','owner_id','baseOwnerId','baseCurrency','currency','sales_notes','lost_reason','converted_lodge_id','baseUpdatedAt'].every(k => typeof s[k] === 'string')
    || ![null, 'new','contacted','demo_scheduled','proposal_sent','won','lost'].includes(s.baseStage)
    || !(s.crm_version === null || Number.isSafeInteger(s.crm_version) && s.crm_version >= 1)
    || !['string','number'].includes(typeof s.estimated_value) || !['string','number'].includes(typeof s.probability)) {
    throw new Error('The protected lead draft could not be verified. It was not changed.')
  }
  return s
}
/** Rebase only after the operator has reviewed the current authoritative row.
 * @param {LeadEditState} draft @param {LeadEditState} current @returns {LeadEditState} */
export function rebaseLeadDraft(draft, current) {
  if (!draft.leadId || draft.leadId !== current.leadId || !Number.isSafeInteger(current.crm_version)) {
    throw new Error('A matching, versioned lead is required for review.')
  }
  return { ...current, stage: draft.stage, follow_up_at: draft.follow_up_at,
    follow_up_timezone: draft.follow_up_timezone, owner_id: draft.owner_id,
    estimated_value: draft.estimated_value, currency: draft.currency, probability: draft.probability,
    sales_notes: draft.sales_notes, lost_reason: draft.lost_reason, converted_lodge_id: draft.converted_lodge_id }
}
/** Serialize writes so rapid typing and retries cannot overwrite a newer draft.
 * @param {string} id @param {number} initialRevision @param {string} initialText
 * @param {(id:string,text:string,revision:number)=>Promise<{text:string,revision:number}>} save */
export function createLeadDraftWriter(id, initialRevision, initialText, save) {
  let revision = initialRevision, saved = initialText
  let tail = Promise.resolve()
  return {
    /** @param {string} text */
    write(text) {
      const next = tail.catch(() => {}).then(async () => {
        if (text === saved) return
        const result = await save(id, text, revision)
        if (result.text !== text || result.revision !== revision + 1) throw new Error('The local draft receipt could not be verified.')
        revision = result.revision; saved = text
      })
      tail = next
      return next
    }
  }
}
