// @ts-check
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSelfHealingRetry } from '../../utils/selfHealingRetry';
import {
  Mail,
  Megaphone,
  Pencil,
  Phone,
  Plus,
  Search,
  Star,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react';
import { useAccess, useAuth, useSettings } from '../../app-context';
import { loadCompleteBarList } from '../../../../shared/barLocalPagination.js';
import { submitLocalCustomer } from './bar-local/hposCustomerApi.js';
import { canAccessCapability } from '../../../../shared/accessControl';
import { isBarOnlyMode } from '../../../../shared/propertyTypes';
import { loadCompleteBarList } from '../../../../shared/barLocalPagination.js';
import { readPendingCustomerIntent, submitLocalCustomer } from './bar-local/hposCustomerApi.js';
import {
  HposButton,
  HposEmptyState,
  HposNotice,
  HposPageHero,
  HposStatusBadge,
} from './HposUi';

const EMPTY_CUSTOMER = {
  name: '',
  phone: '',
  email: '',
  notes: '',
  marketing_opt_in: false,
};

const readCustomerRecoveryState = () => {
  try { return { intent: readPendingCustomerIntent(window.localStorage), error: '' }; }
  catch (cause) { return { intent: null, error: cause?.message || 'A saved customer change could not be verified. Keep it and contact the owner.' }; }
};

export default function HposCustomers() {
  const access = useAccess();
  const { user } = useAuth();
  const localAuthority = user?.localAuthority === true;
  const { settings } = useSettings();
  const { user } = useAuth();
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true;
  const listCustomers = () => localAuthority
    ? loadCompleteBarList((name, filters) => window.api.barLocal.query(name, filters), 'customers.list', {})
    : window.api?.pos?.getCustomers?.();
  const currency = settings?.currency || '';
  const barOnly = isBarOnlyMode(settings);
  const canManage = canAccessCapability(access, 'pos.manage');
  const canManageLocal = canAccessCapability(access, 'customers.manage');
  const [customers, setCustomers] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState(EMPTY_CUSTOMER);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [customerRecovery, setCustomerRecovery] = useState(readCustomerRecoveryState);
  const pendingLocalCustomer = customerRecovery.intent;
  const pendingCustomerError = customerRecovery.error;
  const pendingCustomerLocked = Boolean(pendingLocalCustomer || pendingCustomerError);

  const loadCustomers = async () => {
    const data = (await listCustomers()) ?? [];
    setCustomers(Array.isArray(data) ? data : []);
  };

  const loadInitial = useCallback(async () => {
    try {
      const data = (await listCustomers()) ?? [];
      setCustomers(Array.isArray(data) ? data : []);
      setError('');
    } catch (loadError) {
      setError(loadError?.message || 'Customer accounts could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [localAuthority]);

  useEffect(() => { void loadInitial(); }, [loadInitial]);

  // Self-heal a failed first load until the operator starts editing/saving.
  useSelfHealingRetry({ active: Boolean(error) && !saving && !editing, retry: loadInitial });

  const openCreate = () => {
    setEditing({});
    setDraft(EMPTY_CUSTOMER);
    setError('');
  };

  const openEdit = (customer) => {
    setEditing(customer);
    setDraft({
      name: customer.name || '',
      phone: customer.phone || '',
      email: customer.email || '',
      notes: customer.notes || '',
      marketing_opt_in: customer.marketing_opt_in === true,
    });
    setError('');
  };

  const saveCustomer = async (event) => {
    event.preventDefault();
    if (localAuthority) {
      if (!canManageLocal || pendingCustomerLocked) return;
      if (!draft.name.trim()) { setError('A customer name is required.'); return; }
      const isUpdate = Boolean(editing?.id);
      if (isUpdate && (!Number.isSafeInteger(editing?.version) || editing.version < 1)) {
        setError('This customer record has no current version for a safe update. Refresh the list before saving.');
        return;
      }
      setSaving(true); setError(''); setNotice('');
      try {
        const payload = isUpdate ? {
          customer_id: String(editing.id),
          expected_version: editing.version,
          name: draft.name.trim(),
          phone: draft.phone.trim() || null,
          email: draft.email.trim() || null,
          notes: draft.notes.trim() || null,
          marketing_opt_in: draft.marketing_opt_in === true,
        } : {
          name: draft.name.trim(),
          ...(draft.phone.trim() ? { phone: draft.phone.trim() } : {}),
          ...(draft.email.trim() ? { email: draft.email.trim() } : {}),
          notes: draft.notes.trim() || null,
          marketing_opt_in: draft.marketing_opt_in === true,
        };
        await submitLocalCustomer({ storage: window.localStorage, command: (intent) => window.api.barLocal.command(intent), operationCommand: isUpdate ? 'customer.profile.update' : 'customer.create', payload });
        setCustomerRecovery({ intent: null, error: '' });
        setNotice(isUpdate ? 'Customer account updated in the local Bar database.' : 'Customer account saved in the local Bar database.');
        setEditing(null); setDraft(EMPTY_CUSTOMER);
        await loadCustomers();
      } catch (saveError) {
        setCustomerRecovery(readCustomerRecoveryState());
        setError(saveError?.message || 'The local authority did not confirm the customer account.');
      } finally { setSaving(false); }
      return;
    }
    if (!draft.name.trim()) {
      setError('A customer name is required.');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (localAuthority) {
        const payload = editing?.id
          ? { customer_id: editing.id, expected_version: Number(editing.version), name: draft.name.trim(),
              phone: draft.phone.trim() || null, email: draft.email.trim() || null, notes: draft.notes.trim() || null,
              marketing_opt_in: draft.marketing_opt_in === true }
          : { name: draft.name.trim(), phone: draft.phone.trim() || null, email: draft.email.trim() || null,
              notes: draft.notes.trim() || null, marketing_opt_in: draft.marketing_opt_in === true };
        await submitLocalCustomer({
          storage: window.localStorage,
          operationCommand: editing?.id ? 'customer.profile.update' : 'customer.create',
          payload,
          command: (intent) => window.api.barLocal.command({ command: intent.command, operation_id: intent.operation_id, payload: intent.payload })
        });
        setNotice(editing?.id ? 'Customer account updated.' : 'Customer account created.');
        setEditing(null);
        setDraft(EMPTY_CUSTOMER);
        await loadCustomers();
        return;
      }
      const result = await window.api?.pos?.saveCustomer?.({
        id: editing?.id || null,
        name: draft.name.trim(),
        phone: draft.phone.trim() || null,
        email: draft.email.trim() || null,
        notes: draft.notes.trim() || null,
        marketing_opt_in: draft.marketing_opt_in,
      });
      if (!result?.success) throw new Error(result?.error || 'Could not save customer.');
      setNotice(editing?.id ? 'Customer account updated.' : 'Customer account created.');
      setEditing(null);
      setDraft(EMPTY_CUSTOMER);
      await loadCustomers();
    } catch (saveError) {
      setError(saveError?.message || 'Could not save customer.');
    } finally {
      setSaving(false);
    }
  };

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return customers.filter(
      (customer) =>
        !query ||
        String(customer.name || '').toLowerCase().includes(query) ||
        String(customer.phone || '').toLowerCase().includes(query) ||
        String(customer.email || '').toLowerCase().includes(query),
    );
  }, [customers, search]);

  const loyaltyMembers = customers.filter((row) => Number(row.loyalty_points || 0) > 0).length;
  const returningCustomers = customers.filter((row) => Number(row.total_visits || 0) > 1).length;

  return (
    <div className="hpos-page-frame hpos-customers-page">
      <HposPageHero
        eyebrow={barOnly ? 'Bar customer growth' : 'Guest relationships'}
        title="Customers & loyalty"
        description={barOnly ? 'Recognise regular customers, manage loyalty details, and keep useful service notes without slowing the till.' : 'Recognise returning guests, keep useful service notes, and find contact details without leaving the POS.'}
        actions={localAuthority ? canManageLocal && !pendingCustomerLocked ? <HposButton tone="primary" icon={Plus} onClick={openCreate}>Add customer</HposButton> : null : canManage ? <HposButton tone="primary" icon={Plus} onClick={openCreate}>Add customer</HposButton> : null}
      />
      {localAuthority && <HposNotice tone="warning">Customer records are read from the local Bar database. You can create and edit names, contact details, service notes and explicitly recorded marketing permission. History, loyalty changes and credit changes remain unavailable in this local workflow.</HposNotice>}
      {localAuthority && pendingCustomerError && <HposNotice tone="error">{pendingCustomerError} New customer changes are blocked so the saved operation cannot be overwritten.</HposNotice>}
      {localAuthority && pendingLocalCustomer && <section className="hpos-money-ledger" aria-live="polite"><strong>Saved customer {pendingLocalCustomer.command === 'customer.profile.update' ? 'update' : 'submission'} needs resolution</strong><p>The original customer details and operation ID {pendingLocalCustomer.operation_id} remain saved on this device. Retry resolves that same operation; do not create or edit another account.</p><HposButton tone="primary" disabled={saving} onClick={async () => { setSaving(true); setError(''); try { await submitLocalCustomer({ storage: window.localStorage, command: (intent) => window.api.barLocal.command(intent) }); setCustomerRecovery({ intent: null, error: '' }); setEditing(null); setDraft(EMPTY_CUSTOMER); setNotice('Saved customer change was confirmed by the local authority.'); await loadCustomers(); } catch (cause) { setError(cause?.message || 'The saved customer result remains unresolved.'); setCustomerRecovery(readCustomerRecoveryState()); } finally { setSaving(false); } }}>{saving ? 'Checking saved change…' : 'Retry saved customer change'}</HposButton></section>}
      {error && !editing && <HposNotice tone="error">{error}</HposNotice>}
      {notice && <HposNotice>{notice}</HposNotice>}

      <section className="hpos-customer-summary">
        <article><UsersRound size={19} /><small>Customer accounts</small><strong>{loading ? '—' : customers.length}</strong></article>
        <article><Star size={19} /><small>Loyalty members</small><strong>{loading ? '—' : loyaltyMembers}</strong></article>
        <article><UserRound size={19} /><small>{barOnly ? 'Regular customers' : 'Returning guests'}</small><strong>{loading ? '—' : returningCustomers}</strong></article>
        <label className="hpos-customer-search">
          <Search size={17} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name, phone or email" />
        </label>
      </section>

      {loading ? (
        <div className="hpos-list-loading">Loading customer accounts…</div>
      ) : filtered.length === 0 ? (
        <HposEmptyState
          icon={UserRound}
          title={search ? 'No matching customer' : 'No customer accounts yet'}
          description={search ? 'Try a different name, phone number, or email address.' : 'Customer accounts created here can be selected during service.'}
        />
      ) : (
        <section className="hpos-customer-grid">
          {filtered.map((customer) => (
            <article key={customer.id} className="hpos-customer-card">
              <div className="hpos-customer-card-head">
                <span className="hpos-customer-avatar">{customer.name?.charAt(0)?.toUpperCase() || '?'}</span>
                <div>
                  <strong>{customer.name || 'Unnamed customer'}</strong>
                  <span>{Number(customer.total_visits || 0) > 1 ? (barOnly ? 'Regular customer' : 'Returning guest') : 'Customer account'}</span>
                </div>
                {(localAuthority ? canManageLocal && !pendingCustomerLocked : canManage) && (
                  <button type="button" className="hpos-icon-action" onClick={() => openEdit(customer)} aria-label={`Edit ${customer.name}`} title="Edit customer">
                    <Pencil size={15} />
                  </button>
                )}
              </div>
              <div className="hpos-customer-contact">
                {customer.phone ? <span><Phone size={14} />{customer.phone}</span> : <span className="is-muted"><Phone size={14} />No phone</span>}
                {customer.email ? <span><Mail size={14} />{customer.email}</span> : <span className="is-muted"><Mail size={14} />No email</span>}
              </div>
              {customer.notes && <p className="hpos-customer-note">{customer.notes}</p>}
              <footer>
                <div><small>Visits</small><strong>{customer.total_visits || 0}</strong></div>
                <div><small>Recorded spend</small><strong>{currency} {Number(customer.total_spent || 0).toFixed(2)}</strong></div>
                {localAuthority && <div><small>Outstanding credit</small><strong>{currency} {Number(customer.outstanding || 0).toFixed(2)}</strong></div>}
                <HposStatusBadge tone={Number(customer.loyalty_points || 0) > 0 ? 'warning' : 'neutral'}>
                  <Star size={11} /> {Number(customer.loyalty_points || 0)} points
                </HposStatusBadge>
              </footer>
            </article>
          ))}
        </section>
      )}

      {editing && (
        <div className="hpos-modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setEditing(null)}>
          <form className="hpos-customer-modal" onSubmit={saveCustomer} role="dialog" aria-modal="true" aria-labelledby="customer-dialog-title">
            <button type="button" className="hpos-modal-close" onClick={() => setEditing(null)} aria-label="Close"><X size={18} /></button>
            <p className="hpos-eyebrow">Customer account</p>
            <h2 id="customer-dialog-title">{editing.id ? 'Edit customer' : 'New customer'}</h2>
            <p>Keep only details that help the team serve this customer well.</p>
            <div className="hpos-form-grid">
              <label className="is-wide">Name<input autoFocus required value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="Customer name" /></label>
              <label>Phone<input type="tel" value={draft.phone} onChange={(event) => setDraft({ ...draft, phone: event.target.value })} placeholder="+267 …" /></label>
              <label>Email<input type="email" value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} placeholder="customer@example.com" /></label>
              <label className="is-wide">Service notes<textarea rows="3" value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} placeholder="Preferences or useful service context" /></label>
            </div>
            <label className="hpos-consent-row">
              <input type="checkbox" checked={draft.marketing_opt_in} onChange={(event) => setDraft({ ...draft, marketing_opt_in: event.target.checked })} />
              <Megaphone size={17} />
              <span><strong>Marketing permission recorded</strong><small>Enable only when the customer has explicitly opted in.</small></span>
            </label>
            {error && <HposNotice tone="error">{error}</HposNotice>}
            <div className="hpos-modal-actions">
              <HposButton onClick={() => setEditing(null)}>Cancel</HposButton>
              <HposButton type="submit" tone="primary" disabled={saving || (localAuthority && (!canManageLocal || pendingCustomerLocked))}>{saving ? 'Saving…' : 'Save customer'}</HposButton>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
