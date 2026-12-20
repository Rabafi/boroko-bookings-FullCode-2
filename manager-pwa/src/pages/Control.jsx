import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, MessageCircle, Plus, RefreshCw, Search, Send, Wifi, WifiOff, X } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { useFeatures } from '../contexts/FeaturesContext'
import { useInbox } from '../contexts/InboxContext'
import { addSupportTicketMessage, createSupportTicket, flushOfflineQueue, markSupportRequestRead } from '../lib/api'
import { supabase } from '../lib/supabase'
import { clearPwaBlockedOperations, exportPwaOfflineQueue, getPwaQueueHealth, getPwaStorageHealth, getOfflineQueue, markPwaNotificationReadBySourceKey, publishPwaHealth, subscribeRuntimeEvent } from '../lib/runtime'
import { shortDateTime, titleCase } from '../lib/format'
import { buildSupportAuthorFromUser, normalizeSupportMessages, supportMessageSide, supportSenderMeta, supportSenderName } from '@shared/supportThreads'
import { getFrontDeskNotificationSourceKey } from '../lib/frontDeskNotifications'
import { useToast } from '../App'

/** @typedef {Record<string, unknown> & {id: string, title?: string | null, description?: string | null, requester_name?: string | null, status?: string | null, created_at?: string | null, updated_at?: string | null, manager_has_unread?: unknown, front_desk_read_message_id?: unknown}} InboxConversationView */
/** @typedef {Omit<import('@shared/supportThreads').SupportMessage, 'metadata' | 'created_at'> & {metadata: Record<string, unknown>, created_at: string | number | null}} InboxMessageView */
/** @typedef {{id: string, type: string, label: string, payload: unknown, createdAt: string}} PendingOperationView */
/** @typedef {{body?: string, ticket_id?: string, title?: string, description?: string}} PendingSupportPayloadView */
/** @typedef {{queueLength: unknown, blockedCount: number, deadLetterCount: number, unresolvedItems: unknown[], deviceOnly: true, checkedAt: string}} QueueHealthView */
/** @typedef {{queueLength: unknown, queueBytes: number | null, warn: boolean, warnCount: number, deviceOnly: true, checkedAt: string}} StorageHealthView */
/** @typedef {{processed?: number, queued?: boolean, id?: string} | null | undefined} SupportMutationResultView */
/** @param {unknown} error @returns {string | undefined} */
function supportErrorMessage(error) {
  // API failures are Error values in the existing producer; this view leaves
  // other thrown values and their current message property reads unchanged.
  return /** @type {{message?: string} | null | undefined} */ (error)?.message
}

/** @param {InboxConversationView} request @returns {InboxMessageView | null} */
function latestMessage(request) {
  const messages = normalizeSupportMessages(request)
  return /** @type {InboxMessageView | undefined} */ (messages[messages.length - 1]) || null
}

/** @param {InboxConversationView} request */
function conversationTimestamp(request) {
  return request?.updated_at || latestMessage(request)?.created_at || request?.created_at || ''
}

/** @param {string} body @param {ReturnType<typeof useAuth>['user']} user @returns {string} */
function conversationTitle(body, user) {
  const firstLine = String(body || '').split(/\r?\n/).find((line) => line.trim()) || ''
  const trimmed = firstLine.trim()
  if (trimmed) return trimmed.length > 72 ? `${trimmed.slice(0, 69)}...` : trimmed
  return `Message from ${user?.name || 'Manager'}`
}

/** @param {unknown} name @returns {string} */
function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'FD'
  return parts.slice(0, 2).map((part) => part[0]?.toUpperCase()).join('')
}

/** @param {unknown} status @returns {string} */
function statusTone(status) {
  const value = String(status || 'open').toLowerCase()
  if (value === 'resolved' || value === 'closed') return 'bg-green-900/50 text-green-300'
  if (value === 'in_progress') return 'bg-blue-900/50 text-blue-300'
  if (value === 'acknowledged') return 'bg-amber-900/50 text-amber-300'
  return 'bg-gray-900 text-gray-300'
}

/** @param {{request: InboxConversationView, onSelect: () => void}} props */
function ConversationRow({ request, onSelect }) {
  const latest = latestMessage(request)
  const latestSender = latest ? supportSenderName(latest) : request.requester_name || 'Manager'
  const isUnread = request.manager_has_unread === true
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full items-center gap-3 px-3 py-3 text-left transition-colors hover:bg-white/5"
    >
      <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
        isUnread ? 'bg-green-600 text-white' : 'bg-gray-900 text-green-200'
      }`}>
        {initials(request.requester_name || latestSender)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <p className={`truncate text-sm font-semibold ${isUnread ? 'text-white' : 'text-gray-300'}`}>{request.title || 'Conversation'}</p>
          <span className="shrink-0 text-[10px] text-gray-500">{shortDateTime(/** @type {string|number|null|undefined} */ (conversationTimestamp(request)))}</span>
        </div>
        <p className={`mt-0.5 truncate text-xs ${isUnread ? 'text-gray-300' : 'text-gray-500'}`}>
          {latestSender}: {latest?.body || request.description || 'No messages yet'}
        </p>
      </div>
      {isUnread && (
        <span className="shrink-0 h-2.5 w-2.5 rounded-full bg-green-500" />
      )}
    </button>
  )
}

/** @param {{message: InboxMessageView, request: InboxConversationView, isPending?: boolean}} props */
function ChatBubble({ message, request, isPending }) {
  const isManager = supportMessageSide(message) === 'manager'
  const isQueued = /** @type {{queued?: boolean}|null|undefined} */ (message.metadata)?.queued === true || isPending
  const messages = normalizeSupportMessages(request)
  const readMessageId = request?.front_desk_read_message_id
  const isRead = isManager && !isQueued && readMessageId && (() => {
    const readIndex = messages.findIndex((m) => m.id === readMessageId)
    if (readIndex < 0) return false
    const msgIndex = messages.findIndex((m) => m.id === message.id)
    return msgIndex >= 0 && msgIndex <= readIndex
  })()

  return (
    <div className={`flex ${isManager ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[84%] rounded-2xl px-3 py-2 ${
        isPending ? 'border border-dashed border-green-500/40 bg-green-800/60 text-white' :
        isManager
          ? 'rounded-br-md bg-green-700 text-white'
          : 'rounded-bl-md bg-gray-800 text-gray-100'
      }`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className={`text-[10px] font-semibold uppercase tracking-wide ${isManager ? 'text-green-100' : 'text-gray-400'}`}>
              {supportSenderName(message)}
            </p>
            {supportSenderMeta(message) ? (
              <p className={`mt-0.5 text-[10px] ${isManager ? 'text-green-100/75' : 'text-gray-500'}`}>
                {supportSenderMeta(message)}
              </p>
            ) : null}
          </div>
          <span className="shrink-0 text-[10px] opacity-70">{shortDateTime(/** @type {string|number|null|undefined} */ (message.created_at))}</span>
        </div>
        <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{message.body}</p>
        {isManager && (
          <p className="mt-1 text-[10px] text-green-200/60 text-right">
            {isQueued ? 'Waiting for connection' : isRead ? 'Read' : 'Sent'}
          </p>
        )}
      </div>
    </div>
  )
}

/** @param {{item: PendingOperationView}} props */
function PendingMessageBubble({ item }) {
  // Queue JSON remains unvalidated; this expected support payload view keeps
  // the existing property reads and does not normalize stored data.
  const payload = /** @type {PendingSupportPayloadView | null | undefined} */ (item.payload) || {}
  const body = payload.body || ''
  return (
    <div className="flex justify-end">
      <div className="max-w-[84%] rounded-2xl rounded-br-md border border-dashed border-green-500/40 bg-green-800/60 px-3 py-2 text-white">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-green-100">You</p>
        <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{body}</p>
        <p className="mt-1 text-[10px] text-green-200/60 text-right">Waiting for connection</p>
      </div>
    </div>
  )
}

/** @param {{item: PendingOperationView}} props */
function PendingConversationBubble({ item }) {
  // Queue JSON remains unvalidated; this expected support payload view keeps
  // the existing property reads and does not normalize stored data.
  const payload = /** @type {PendingSupportPayloadView | null | undefined} */ (item.payload) || {}
  const title = payload.title || 'New conversation'
  const description = payload.description || ''
  return (
    <div className="rounded-2xl border border-dashed border-green-500/30 bg-green-900/20 px-4 py-3">
      <p className="text-xs font-semibold text-green-300">{title}</p>
      <p className="mt-1 text-xs text-gray-400 line-clamp-2">{description}</p>
      <p className="mt-1.5 text-[10px] text-green-400/60">Waiting for connection · {shortDateTime(item.createdAt || new Date().toISOString())}</p>
    </div>
  )
}

export default function Control() {
  const { user } = useAuth()
  // Authenticated routes are rendered by AppShell only after session confirmation.
  const authenticatedUser = /** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user)
  const manager = authenticatedUser
  const barOnly = manager.product_family === 'hospitality_pos' && String(manager.hospitality_mode || '').toLowerCase() === 'bar_only'
  const supportTeam = barOnly ? 'Bar support' : 'Front desk'
  const { features } = useFeatures()
  const { showToast } = useToast()
  // InboxProvider filters fetched rows with isFrontDeskConversation and the shared
  // support normalizer supplies the displayed message/request fields below.
  const { conversations, loading: inboxLoading, error: inboxError, refreshFresh, updateConversation } = /** @type {{conversations: SupportRequestExpectedView[], loading: boolean, error: string, refreshFresh: () => void, updateConversation: (ticketId: string, updates: Partial<SupportRequestExpectedView>) => void}} */ (useInbox())
  const [loadError, setLoadError] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [startingNew, setStartingNew] = useState(false)
  const [newMessage, setNewMessage] = useState('')
  const [replyDraft, setReplyDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [queueHealth, setQueueHealth] = useState(/** @type {QueueHealthView | null} */ (null))
  const [storageHealth, setStorageHealth] = useState(/** @type {StorageHealthView | null} */ (null))
  const messagesEndRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  const textareaRef = useRef(/** @type {HTMLTextAreaElement | null} */ (null))
  const acknowledgedMessagesRef = useRef(/** @type {Set<string>} */ (new Set()))
  const pwaDisabled = Object.keys(features).length > 0 && features.pwa !== true
  // InboxProvider normalizes RPC rows; the view does not validate untrusted
  // cached rows or alter conversation ordering.
  const conversationRows = /** @type {InboxConversationView[]} */ (conversations)

  const filteredConversations = useMemo(() => {
    if (!searchQuery.trim()) return conversations
    const q = searchQuery.toLowerCase()
    return conversationRows.filter((request) => {
      const title = (request.title || '').toLowerCase()
      const desc = (request.description || '').toLowerCase()
      const messages = normalizeSupportMessages(request)
      const hasMatchingMessage = messages.some((m) => (m.body || '').toLowerCase().includes(q))
      return title.includes(q) || desc.includes(q) || hasMatchingMessage
    })
  }, [conversationRows, searchQuery])

  const activeRequest = useMemo(() => {
    if (selectedId) return conversationRows.find((c) => c.id === selectedId) || null
    return null
  }, [conversationRows, selectedId])

  const activeMessages = useMemo(
    () => activeRequest ? /** @type {InboxMessageView[]} */ (normalizeSupportMessages(activeRequest)) : [],
    [activeRequest]
  )

  const pendingMessages = useMemo(() => {
    if (!user?.lodge_id) return []
    // Persisted queue data is intentionally not validated before this view.
    const queue = /** @type {PendingOperationView[]} */ (getOfflineQueue(authenticatedUser.lodge_id))
    if (!activeRequest) return queue.filter((item) => item.type === 'support/create')
    return queue.filter((item) => item.type === 'support/message' && item.payload?.ticket_id === activeRequest.id)
  }, [manager?.lodge_id, activeRequest])

  const pendingNewConversations = useMemo(() => {
    if (!user?.lodge_id || activeRequest) return []
    // Persisted queue data is intentionally not validated before this view.
    const queue = /** @type {PendingOperationView[]} */ (getOfflineQueue(authenticatedUser.lodge_id))
    return queue.filter((item) => item.type === 'support/create')
  }, [manager?.lodge_id, activeRequest])

  const load = useCallback(async () => {
    if (pwaDisabled || !manager?.lodge_id) return
    try {
      setLoadError('')
      const health = getPwaQueueHealth(authenticatedUser.lodge_id)
      setQueueHealth(health)
      setStorageHealth(getPwaStorageHealth(authenticatedUser.lodge_id))
      const isOnline = typeof navigator !== 'undefined' && navigator.onLine !== false
      if (isOnline) {
        publishPwaHealth(authenticatedUser.lodge_id, supabase, health)
      }
    } catch (error) {
      setLoadError(supportErrorMessage(error) || 'Inbox could not load.')
    }
  }, [pwaDisabled, manager?.lodge_id])

  useEffect(() => {
    if (pwaDisabled) return undefined
    load()
    const unsubscribe = subscribeRuntimeEvent('boroko:pwa-queue', load)
    const unsubscribeIssues = subscribeRuntimeEvent('boroko:pwa-issues', load)
    return () => {
      unsubscribe?.()
      unsubscribeIssues?.()
    }
  }, [load, pwaDisabled])

  useEffect(() => {
    if (!activeRequest?.id || !manager?.lodge_id || activeRequest.manager_has_unread === false) return
    const latestDeskMessage = [...activeMessages].reverse().find((message) => supportMessageSide(message) === 'desk')
    if (!latestDeskMessage?.id) return

    const acknowledgementKey = `${activeRequest.id}:${/** @type {string} */ (latestDeskMessage.id)}`
    if (acknowledgedMessagesRef.current.has(acknowledgementKey)) return
    acknowledgedMessagesRef.current.add(acknowledgementKey)

    markSupportRequestRead(authenticatedUser.lodge_id, activeRequest.id, 'manager', /** @type {string | null} */ (latestDeskMessage.id))
      .then(() => {
        updateConversation(activeRequest.id, {
          manager_has_unread: false,
          manager_read_message_id: latestDeskMessage.id,
          manager_read_at: new Date().toISOString()
        })
        markPwaNotificationReadBySourceKey(
          authenticatedUser.lodge_id,
          getFrontDeskNotificationSourceKey(activeRequest)
        )
      })
      .catch(() => {
        acknowledgedMessagesRef.current.delete(acknowledgementKey)
      })
  }, [activeMessages, activeRequest, updateConversation, manager?.lodge_id])

  useEffect(() => {
    if (activeRequest) {
      window.setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
      }, 80)
    }
  }, [activeMessages.length, activeRequest, pendingMessages.length])

  if (pwaDisabled) {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center px-6">
        <div className="w-full max-w-md text-center">
          <div className="text-5xl mb-4">🔒</div>
          <h1 className="text-xl font-bold text-white">Pro Plan Required</h1>
          <p className="text-sm text-gray-400 mt-2">Inbox is part of the Manager Mobile App, which requires the Pro plan.</p>
        </div>
      </div>
    )
  }

  /** @param {string} [source] @returns {Record<string, unknown>} */
  function buildRequestAuthorPayload(source = 'manager_pwa') {
    const author = buildSupportAuthorFromUser(manager, 'manager_pwa')
    return {
      source,
      ...author,
      requester_name: author.sender_name,
      requester_role: author.sender_role,
      requester_user_id: author.sender_user_id,
      requester_surface: author.sender_surface
    }
  }

  async function startConversation() {
    const body = newMessage.trim()
    if (!body) return
    setSending(true)
    try {
      const authorPayload = buildRequestAuthorPayload('manager_pwa_inbox_message')
      const result = /** @type {SupportMutationResultView} */ (await createSupportTicket(authenticatedUser.lodge_id, {
        lodge_name: authenticatedUser.lodge_display_name,
        title: conversationTitle(body, authenticatedUser),
        description: body,
        category: 'Front Desk Request',
        priority: 'Normal',
        ...authorPayload
      }))
      setNewMessage('')
      setStartingNew(false)
      if (result?.id) setSelectedId(result.id)
      showToast({
        title: result?.queued ? 'Message saved offline' : 'Message sent',
        message: result?.queued
          ? 'It will appear in the inbox when the device reconnects.'
          : `${supportTeam} can now see this conversation.`,
        tone: result?.queued ? 'queued' : 'success'
      })
      refreshFresh()
    } catch (error) {
      showToast({
        title: 'Message was not sent',
        message: supportErrorMessage(error) || 'Please try again.',
        tone: 'error'
      })
    } finally {
      setSending(false)
    }
  }

  async function sendReply() {
    if (!activeRequest) return
    const body = replyDraft.trim()
    if (!body) return
    setSending(true)
    try {
      const author = buildSupportAuthorFromUser(user, 'manager_pwa')
      const result = /** @type {SupportMutationResultView} */ (await addSupportTicketMessage(authenticatedUser.lodge_id, activeRequest.id, {
        body,
        status: ['resolved', 'closed'].includes(String(activeRequest.status || '').toLowerCase()) ? 'in_progress' : null,
        ...author,
        metadata: {
          source: 'manager_pwa_inbox_reply',
          requestTitle: activeRequest.title || ''
        }
      }))
      setReplyDraft('')
      showToast({
        title: result?.queued ? 'Reply saved offline' : 'Reply sent',
        message: result?.queued
          ? `It will reach ${supportTeam.toLowerCase()} when the internet returns.`
          : `${supportTeam} can now see your latest message.`,
        tone: result?.queued ? 'queued' : 'success'
      })
      refreshFresh()
    } catch (error) {
      showToast({
        title: 'Reply was not sent',
        message: supportErrorMessage(error) || 'Please try again.',
        tone: 'error'
      })
    } finally {
      setSending(false)
    }
  }

  async function syncNow() {
    if (barOnly) {
      showToast({ title: 'Bar sync unavailable', message: 'The verified local Bar upload is not connected. Queued messages have been left untouched.', tone: 'error' })
      return
    }
    try {
      const result = /** @type {{processed: number}} */ (await flushOfflineQueue(authenticatedUser.lodge_id))
      refreshFresh()
      showToast({
        title: Number(result?.remaining || 0) > 0 ? 'Sync needs review' : 'Sync finished',
        message: result?.processed > 0
          ? `Sent ${result.processed} saved item${result.processed === 1 ? '' : 's'}.${Number(result?.remaining || 0) > 0 ? ' ' + result.remaining + ' still need review.' : ''}`
          : Number(result?.remaining || 0) > 0
            ? `${result.remaining} saved item${Number(result.remaining) === 1 ? '' : 's'} still need review. Keep them in the queue and export a copy before making a replacement.`
            : 'There was nothing waiting to send.',
        tone: Number(result?.remaining || 0) === 0 ? 'success' : 'error'
      })
    } catch (error) {
      showToast({
        title: 'Sync could not finish',
        message: supportErrorMessage(error) || 'Please try again when the connection is stable.',
        tone: 'error'
      })
    }
  }

  function exportQueue() {
    try {
      const exported = /** @type {{filename: string, json: string, count: unknown}} */ (exportPwaOfflineQueue(authenticatedUser.lodge_id))
      const blob = new Blob([exported.json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = exported.filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      showToast({
        title: 'Queue exported',
        message: `Saved ${/** @type {number} */ (exported.count)} waiting item${/** @type {number} */ (exported.count) === 1 ? '' : 's'} to a file. Send it to support before clearing.`,
        tone: 'success'
      })
    } catch (error) {
      showToast({
        title: 'Export failed',
        message: supportErrorMessage(error) || 'Could not export the waiting queue.',
        tone: 'error'
      })
    }
  }

  async function clearBlocked() {
    if (!window.confirm('Remove blocked items that can never send? Export first if support needs them.')) return
    try {
      const result = /** @type {{removed: unknown}} */ (clearPwaBlockedOperations(authenticatedUser.lodge_id))
      load()
      showToast({
        title: 'Blocked items cleared',
        message: /** @type {number} */ (result.removed) > 0 ? `Removed ${/** @type {number} */ (result.removed)} item${/** @type {number} */ (result.removed) === 1 ? '' : 's'}.` : 'Nothing blocked to clear.',
        tone: 'success'
      })
    } catch (error) {
      showToast({
        title: 'Clear failed',
        message: supportErrorMessage(error) || 'Could not clear blocked items.',
        tone: 'error'
      })
    }
  }

  const showThread = activeRequest || startingNew

  return (
    <div className="min-h-screen bg-gray-950 pb-24">
      {showThread ? (
        <div className="min-h-screen bg-gray-950 flex flex-col">
          <div className="bg-gray-900 px-3 pt-2 pb-3 border-b border-white/10">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => { setSelectedId(''); setStartingNew(false); setReplyDraft(''); }}
                className="p-2 text-gray-400 rounded-full hover:bg-white/5"
                aria-label="Back to conversations"
              >
                <ArrowLeft size={18} />
              </button>
              <div className="min-w-0 flex-1">
                {startingNew ? (
                  <p className="text-sm font-semibold text-white">New chat</p>
                ) : activeRequest ? (
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{activeRequest.title}</p>
                    <p className="text-[10px] text-gray-500">
                      {activeRequest.requester_name ? `${activeRequest.requester_name} · ` : ''}{shortDateTime(/** @type {string|number|null|undefined} */ (conversationTimestamp(activeRequest)))}
                    </p>
                  </div>
                ) : null}
              </div>
              {!startingNew && activeRequest && (
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${statusTone(activeRequest.status)}`}>
                  {titleCase(activeRequest.status || 'open')}
                </span>
              )}
            </div>
          </div>

          {startingNew ? (
            <div className="flex-1 flex flex-col">
              <div className="flex-1 overflow-y-auto px-4 py-6">
                <div className="text-center text-sm text-gray-500">
                  <MessageCircle size={28} className="mx-auto text-gray-600 mb-3" />
                  <p className="font-semibold text-white mb-1">Start a new conversation</p>
                  <p className="text-xs">Write your first message below. {supportTeam} will see it on desktop.</p>
                </div>
              </div>
              <div className="border-t border-white/10 bg-gray-900 p-3">
                <div className="rounded-2xl border border-white/10 bg-gray-950 p-2">
                  <textarea
                    ref={textareaRef}
                    className="w-full resize-none rounded-xl border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-white placeholder-gray-500 min-h-[40px] max-h-[120px]"
                    style={{ height: 'auto' }}
                    onInput={(e) => { (/** @type {HTMLTextAreaElement} */ (e.target)).style.height = 'auto'; (/** @type {HTMLTextAreaElement} */ (e.target)).style.height = Math.min((/** @type {HTMLTextAreaElement} */ (e.target)).scrollHeight, 120) + 'px'; }}
                    placeholder="Message front desk..."
                    value={newMessage}
                    onChange={(event) => setNewMessage(event.target.value)}
                    maxLength={1200}
                    rows={1}
                  />
                  <div className="mt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={startConversation}
                      disabled={sending || !newMessage.trim()}
                      className="inline-flex items-center gap-2 rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                    >
                      <Send size={14} /> {sending ? 'Sending...' : 'Send'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : activeRequest ? (
            <div className="flex-1 flex flex-col">
              <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
                {activeMessages.map((message) => (
                  <ChatBubble key={/** @type {string | number} */ (message.id)} message={message} request={activeRequest} />
                ))}
                {pendingMessages.map((item) => (
                  <PendingMessageBubble key={`pending-${item.id}`} item={item} />
                ))}
                <div ref={messagesEndRef} />
              </div>

              <div className="border-t border-white/10 bg-gray-900 p-3">
                <div className="rounded-2xl border border-white/10 bg-gray-950 p-2">
                  <textarea
                    ref={textareaRef}
                    className="w-full resize-none rounded-xl border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-white placeholder-gray-500 min-h-[40px] max-h-[120px]"
                    style={{ height: 'auto' }}
                    onInput={(e) => { (/** @type {HTMLTextAreaElement} */ (e.target)).style.height = 'auto'; (/** @type {HTMLTextAreaElement} */ (e.target)).style.height = Math.min((/** @type {HTMLTextAreaElement} */ (e.target)).scrollHeight, 120) + 'px'; }}
                    placeholder="Reply to front desk..."
                    value={replyDraft}
                    onChange={(event) => setReplyDraft(event.target.value)}
                    maxLength={1000}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault()
                        sendReply()
                      }
                    }}
                    rows={1}
                  />
                  <div className="mt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={sendReply}
                      disabled={sending || !replyDraft.trim()}
                      className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-green-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      <Send size={14} /> {sending ? 'Sending...' : 'Send'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <>
          <div className="bg-gray-900 px-4 pt-2 pb-3">
            <div className="flex items-center justify-between gap-3">
              <h1 className="text-lg font-bold text-white">Inbox</h1>
              <button type="button" onClick={() => refreshFresh()} className="p-2 text-gray-400" aria-label="Refresh inbox">
                <RefreshCw size={18} className={inboxLoading ? 'animate-spin' : ''} />
              </button>
            </div>
            <div className="mt-2 relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
              <input
                type="text"
                placeholder="Search chats..."
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                className="w-full rounded-xl bg-gray-950 border border-white/10 pl-9 pr-3 py-2.5 text-sm text-white placeholder-gray-500"
              />
              {searchQuery && (
                <button onClick={() => setSearchQuery('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          <div className="px-4 py-3">
            {(loadError || inboxError) && (
              <div className="mb-3 rounded-2xl border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-200">
                {loadError || inboxError}
              </div>
            )}

            <div className="flex items-center justify-between mb-2">
              <p className="text-xs text-gray-500">{filteredConversations.length + pendingNewConversations.length} conversation{(filteredConversations.length + pendingNewConversations.length) === 1 ? '' : 's'}</p>
              <button
                type="button"
                onClick={() => { setStartingNew(true); setSelectedId(''); }}
                className="inline-flex items-center gap-1.5 rounded-full bg-green-700 px-3 py-1.5 text-xs font-semibold text-white"
              >
                <Plus size={13} /> New chat
              </button>
            </div>

            {inboxLoading && conversations.length === 0 ? (
              <div className="flex justify-center py-12">
                <div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" />
              </div>
            ) : filteredConversations.length > 0 || pendingNewConversations.length > 0 ? (
              <div className="rounded-2xl border border-white/10 bg-gray-900 overflow-hidden">
                {pendingNewConversations.map((item) => (
                  <div key={`pending-new-${item.id}`} className="px-3 py-3 border-b border-white/5">
                    <PendingConversationBubble item={item} />
                  </div>
                ))}
                {filteredConversations.map((request) => (
                  <ConversationRow
                    key={request.id}
                    request={request}
                    onSelect={() => {
                      setStartingNew(false)
                      setSelectedId(request.id)
                      setReplyDraft('')
                    }}
                  />
                ))}
              </div>
            ) : searchQuery ? (
              <div className="text-center py-12">
                <Search size={28} className="mx-auto text-gray-600 mb-3" />
                <p className="text-sm font-semibold text-white">No results</p>
                <p className="text-xs text-gray-500 mt-1">Try a different search term.</p>
              </div>
            ) : (
              <div className="text-center py-12">
                <MessageCircle size={28} className="mx-auto text-gray-600 mb-3" />
                <p className="text-sm font-semibold text-white">No chats yet</p>
                <p className="text-xs text-gray-500 mt-1 mb-4">Start a message and {supportTeam} will see it on desktop.</p>
                <button
                  type="button"
                  onClick={() => { setStartingNew(true); setSelectedId(''); }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-green-700 px-4 py-2 text-xs font-semibold text-white"
                >
                  <Plus size={13} /> Start a chat
                </button>
              </div>
            )}

            <section className="mt-4 rounded-2xl border border-white/10 bg-gray-900 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-semibold text-white">
                    {navigator.onLine ? <Wifi size={16} className="text-green-400" /> : <WifiOff size={16} className="text-red-400" />}
                    {navigator.onLine ? 'Online' : 'Offline'}
                  </p>
                  <p className="mt-1 text-xs text-gray-500">
                    {/** @type {number} */ (queueHealth?.queueLength) > 0
                      ? `${/** @type {number} */ (queueHealth?.queueLength)} saved item${/** @type {number} */ (queueHealth?.queueLength) === 1 ? '' : 's'} waiting to send`
                      : 'No saved messages waiting to send'}
                  </p>
                  <p className="mt-0.5 text-[10px] text-gray-600">this device only</p>
                  {storageHealth?.warn && (
                    <p className="mt-1 text-[11px] text-amber-300">
                      Waiting list is getting large ({/** @type {number} */ (storageHealth.queueLength)} items). Sync soon or export a copy.
                    </p>
                  )}
                </div>
                {/** @type {number} */ (queueHealth?.queueLength) > 0 && (
                  <button
                    type="button"
                    onClick={syncNow}
                    className="shrink-0 rounded-xl border border-white/10 bg-gray-800 px-3 py-2 text-xs font-semibold text-white"
                  >
                    Sync now
                  </button>
                )}
              </div>
              {/** @type {number} */ (queueHealth?.queueLength) > 0 && (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={exportQueue}
                    className="rounded-xl border border-white/10 bg-gray-800 px-3 py-2 text-xs font-semibold text-gray-200"
                  >
                    Export queue
                  </button>
                  {(queueHealth?.blockedCount || 0) > 0 && (
                    <button
                      type="button"
                      onClick={clearBlocked}
                      className="rounded-xl border border-white/10 bg-gray-800 px-3 py-2 text-xs font-semibold text-gray-200"
                    >
                      Clear blocked ({queueHealth?.blockedCount})
                    </button>
                  )}
                </div>
              )}
              {queueHealth != null && (queueHealth.deadLetterCount || 0) > 0 && (
                <div className="mt-3 space-y-2 rounded-xl border border-amber-800 bg-amber-950/30 p-3" role="alert">
                  <p className="text-xs font-semibold text-amber-200">{queueHealth.deadLetterCount} saved item{queueHealth.deadLetterCount === 1 ? '' : 's'} need review on this device.</p>
                  {queueHealth.unresolvedItems.map((item) => (
                    <div key={item.id || item.type} className="border-t border-amber-900 pt-2">
                      <p className="text-xs font-medium text-white">{item.label}</p>
                      <p className="mt-1 text-[11px] text-amber-100">
                        {item.manualReviewRequired && item.lastErrorCode === 'DAY_USE_CREATE_DELETED'
                          ? 'The original Day Use entry was deleted. Check the booking ledger before creating a replacement.'
                          : item.manualReviewRequired
                            ? 'This saved item is parked for manual review. Keep it in the queue and export a copy before acting.'
                            : 'This saved item could not sync. Keep it in the queue and export a copy before clearing it.'}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  )
}
