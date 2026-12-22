// @ts-check
import { AlertTriangle, CreditCard } from 'lucide-react';
import { createNoticeState, listNotices, noticeSeverityRank } from '../../../../shared/noticeCenter';

/**
 * Consolidated operator notices (W06): renders the noticeCenter state fed
 * by the System Health producers through noticeCenterAdapter. Summary
 * only — the detailed producer lists below stay authoritative. There is
 * deliberately no dismiss control: noticeCenter defines resolution only
 * from verified evidence, and an unresolved payment is never hideable.
 * Mounted by HposSystemHealth (page top, and the recovery tab).
 *
 * @param {{state?: {notices: Record<string, unknown>[]},
 *   onAction?: (notice: Record<string, unknown>) => void}} props
 */
export default function HposNoticeCenter({ state, onAction }) {
  const notices = listNotices(state && Array.isArray(state.notices) ? state : createNoticeState());
  if (!notices.length) return null;

  const severityLabel = (/** @type {unknown} */ severity) => {
    if (severity === 'unresolved-money') return 'Unresolved payment';
    if (severity === 'blocked-action') return 'Needs attention';
    if (severity === 'degraded') return 'Check needed';
    return 'Notice';
  };

  return (
    <section className="hpos-sync-desk" aria-label="Notices needing attention">
      <div className="hpos-sync-list">
        {notices.map((notice) => {
          const money = notice.severity === 'unresolved-money';
          const tone = noticeSeverityRank(String(notice.severity || 'info')) >= 2 ? 'danger' : 'warning';
          const Icon = money ? CreditCard : AlertTriangle;
          // NEXT-05 typed fields: occurrences coalesce repeated polls into
          // one notice; diagnosticId (fingerprint-derived, never message
          // text) is exposed only as a support reference attribute.
          const occurrences = Number(notice.occurrences ?? notice.count) || 1;
          const diagnosticId = typeof notice.diagnosticId === 'string' && notice.diagnosticId ? notice.diagnosticId : null;
          return (
            <article key={String(notice.key)} role={money ? 'alert' : undefined} data-diagnostic-id={diagnosticId || undefined}>
              <span className={`hpos-health-icon is-${tone}`}><Icon size={17} /></span>
              <div>
                <strong>{String(notice.subsystem || 'system').replaceAll('_', ' ').replaceAll('-', ' ')}</strong>
                <p>{String(notice.message || '')}{occurrences > 1 ? ` Seen ${occurrences} times.` : ''}</p>
                {!!notice.actionLabel && typeof onAction === 'function' && (
                  <button
                    type="button"
                    className="hpos-secondary-action"
                    onClick={() => onAction(notice)}
                  >
                    {String(notice.actionLabel)}
                  </button>
                )}
              </div>
              <span className={`hpos-status-badge is-${tone}`}>{severityLabel(notice.severity)}</span>
            </article>
          );
        })}
      </div>
    </section>
  );
}
