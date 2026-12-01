import { useState, useEffect, useCallback } from 'react';
import { Check, Clock, RefreshCw } from 'lucide-react';
import { createLegacyLocalDisplayApis } from './legacyLocalDisplayApis.js';

function formatElapsed(value, now = Date.now()) {
  const started = new Date(value || now).getTime();
  if (!Number.isFinite(started)) return '0m';
  const minutes = Math.max(0, Math.floor((now - started) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function statusTone(status) {
  if (status === 'ready') return 'border-emerald-400 bg-emerald-500 text-white';
  if (status === 'preparing') return 'border-blue-400 bg-blue-500 text-white';
  return 'border-amber-400 bg-amber-400 text-slate-950';
}

export default function KitchenDisplay() {
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [authority, setAuthority] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [busyTicketId, setBusyTicketId] = useState('');

  const loadTickets = useCallback(async () => {
    try {
      const currentAuthority = await window.api.barLocal.getStatus();
      setAuthority(currentAuthority);
      if (currentAuthority?.authority_mode === 'bar_local'
          && (currentAuthority.configured !== true || currentAuthority.restart_required === true)) {
        throw new Error('Restart or repair this paired local Bar till before refreshing tickets. Cloud ticket reads are blocked.')
      }
      if (!['bar_local', 'cloud'].includes(currentAuthority?.authority_mode)) {
        throw new Error('The active POS authority could not be verified. Retry before treating the board as clear.')
      }
      if (currentAuthority.authority_mode === 'bar_local' && currentAuthority.session_active !== true) {
        throw new Error('Sign in to the local Bar authority to load its prep tickets.')
      }
      const data = currentAuthority.authority_mode === 'bar_local'
        ? await createLegacyLocalDisplayApis(window.api.barLocal, currentAuthority).kitchen.listTickets({ station: 'all', status: 'active' })
        : await window.api.pos.getTickets({ station: 'all' });
      setTickets((data || []).filter((t) => !['served', 'cancelled'].includes(String(t.status || '').toLowerCase())));
      setLoadError('');
    } catch (cause) {
      const error = /** @type {{message?: unknown}|null|undefined} */ (cause);
      setLoadError(typeof error?.message === 'string' ? error.message : 'Prep tickets could not be verified. Retry before treating this board as clear.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTickets();
    const interval = setInterval(() => { setNow(Date.now()); loadTickets(); }, 15000);
    return () => clearInterval(interval);
  }, [loadTickets]);

  const handleStatus = async (ticket, newStatus) => {
    if (busyTicketId) return;
    setBusyTicketId(ticket.id);
    setLoadError('');
    try {
      const currentAuthority = await window.api.barLocal.getStatus();
      setAuthority(currentAuthority);
      if (currentAuthority?.authority_mode === 'bar_local') {
        if (currentAuthority.configured !== true || currentAuthority.restart_required === true || currentAuthority.session_active !== true) {
          throw new Error('The local Bar session or paired authority changed. Refresh and sign in before updating this ticket.')
        }
        const result = await createLegacyLocalDisplayApis(window.api.barLocal, currentAuthority).kitchen.setTicketStatus({
          ticketId: ticket.id,
          status: newStatus,
          version: ticket.version
        });
        if (result?.success !== true) throw new Error(result?.error || 'The local authority did not confirm this ticket update.');
      } else if (currentAuthority?.authority_mode === 'cloud') {
        await window.api.pos.updateTicketStatus({ ticketId: ticket.id, status: newStatus });
      } else {
        throw new Error('The active POS authority could not be verified. The ticket was not updated.')
      }
      await loadTickets();
    } catch (cause) {
      const error = /** @type {{message?: unknown}|null|undefined} */ (cause);
      setLoadError(typeof error?.message === 'string' ? error.message : 'The ticket update could not be confirmed. Refresh and retry the same ticket action.');
    } finally {
      setBusyTicketId('');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <div className="flex min-h-screen flex-col">
        <header className="flex shrink-0 items-center justify-between border-b border-white/10 bg-slate-900 px-8 py-5">
          <div>
            <p className="text-sm font-bold uppercase tracking-[0.22em] text-emerald-300">Tsa Bonno POS Legacy</p>
            <h1 className="mt-1 text-4xl font-bold">Kitchen Display</h1>
            <p className="mt-1 text-base text-slate-300">{tickets.length} active ticket(s){authority?.authority_mode === 'bar_local' ? ' · local Bar authority' : ''}</p>
          </div>
          <div className="text-right text-sm text-slate-300">
            {new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-auto p-6">
          {loading ? (
            <div className="flex min-h-[70vh] items-center justify-center text-slate-300">
              <RefreshCw className="mr-3 animate-spin" /> Loading tickets...
            </div>
          ) : loadError ? (
            <div role="alert" className="mx-auto flex min-h-[70vh] max-w-3xl flex-col items-center justify-center rounded-3xl border border-amber-300/40 bg-amber-500/10 p-8 text-center text-amber-100">
              <h2 className="text-2xl font-bold">The prep board could not be verified.</h2>
              <p className="mt-3 text-base">{loadError}</p>
              <button type="button" onClick={loadTickets} className="mt-5 rounded-xl bg-white px-5 py-3 font-bold text-slate-950">Retry refresh</button>
            </div>
          ) : tickets.length === 0 ? (
            <div className="flex min-h-[70vh] flex-col items-center justify-center text-center">
              <Check size={58} className="text-emerald-300" />
              <h2 className="mt-5 text-4xl font-bold">All Clear</h2>
              <p className="mt-3 text-xl text-slate-300">No pending prep tickets.</p>
            </div>
          ) : (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {tickets.map((ticket) => {
                const status = String(ticket.status || 'new').toLowerCase();
                return (
                  <article key={ticket.id} className={`flex min-h-[22rem] flex-col rounded-3xl border-2 p-5 shadow-2xl ${statusTone(status)}`}>
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <p className="truncate text-3xl font-black">
                          {ticket.table_name || ticket.tab_name || (ticket.room_id ? 'Room order' : 'POS order')}
                        </p>
                        <p className="mt-2 flex items-center gap-2 text-base font-bold opacity-80">
                          <Clock size={18} /> {formatElapsed(ticket.created_at, now)}
                        </p>
                      </div>
                      <span className="rounded-full bg-black/20 px-4 py-2 text-sm font-black uppercase tracking-[0.16em]">{status}</span>
                    </div>
                    {ticket.waiter_name && (
                      <p className="mt-3 text-base font-bold opacity-80">Served by {ticket.waiter_name}</p>
                    )}
                    <div className="mt-5 flex-1 space-y-3">
                      {(ticket.items || []).map((item, index) => (
                        <div key={`${item.item_name}-${index}`} className="rounded-2xl bg-black/18 px-4 py-3">
                          <div className="flex justify-between gap-4">
                            <span className="text-2xl font-black">{item.item_name}</span>
                            <span className="text-2xl font-black">x{item.quantity}</span>
                          </div>
                          {(item.modifiers?.length > 0 || item.item_notes) && (
                            <p className="mt-2 text-lg font-black text-white">
                              {[...(item.modifiers || []).map((mod) => mod.name), item.item_notes].filter(Boolean).join(' - ')}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                    {ticket.notes && (
                      <p className="mt-4 rounded-2xl bg-black/18 px-4 py-3 text-lg font-bold">{ticket.notes}</p>
                    )}
                    <div className="mt-5 grid grid-cols-2 gap-3">
                      {status !== 'preparing' && (
                      <button type="button" disabled={Boolean(busyTicketId)} onClick={() => handleStatus(ticket, 'preparing')}
                          className="rounded-2xl bg-white px-5 py-4 text-lg font-black text-slate-950 shadow-lg active:scale-[0.99]">
                          Preparing
                        </button>
                      )}
                      {status !== 'ready' && (
                      <button type="button" disabled={Boolean(busyTicketId)} onClick={() => handleStatus(ticket, 'ready')}
                          className="rounded-2xl bg-white px-5 py-4 text-lg font-black text-emerald-700 shadow-lg active:scale-[0.99]">
                          Ready
                        </button>
                      )}
                      <button type="button" disabled={Boolean(busyTicketId)} onClick={() => handleStatus(ticket, 'served')}
                        className="rounded-2xl bg-slate-950 px-5 py-4 text-lg font-black text-white shadow-lg active:scale-[0.99]">
                        <Check className="mr-2 inline" size={20} /> Close
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
