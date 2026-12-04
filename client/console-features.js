// MediVault admin console: team & sign-in security, roles, paging, support conversations, content and
// provider editing, GST invoices, refunds, plan changes and emergency health loan requests.
// Loaded after the main script in index.html and uses its helpers (apiFetch, esc, jsArg, liveState...).

// ---- Shared form dialog ---------------------------------------------------------------------

const FIELD_CLASS = 'w-full bg-[#F6F9FC] dark:bg-[#111922] border border-[#DFE8F0] dark:border-[#2B3D4E] rounded-xl px-3.5 py-2.5';

/**
 * Opens the shared dialog. fields: [{ name, label, type: text|number|date|textarea|select|checkbox|password,
 * value, options: [[value, label]], required, help, min, max }]. onSubmit(values) may throw to keep it open.
 */
function openFormModal({ title, intro = '', fields, submitLabel = 'Save', danger = false, onSubmit }) {
  document.getElementById('form-modal-title').textContent = title;
  const introEl = document.getElementById('form-modal-intro');
  introEl.textContent = intro;
  introEl.classList.toggle('hidden', !intro);
  const form = document.getElementById('form-modal-form');
  form.innerHTML = fields.map((f) => {
    const id = `fm-${f.name}`;
    const req = f.required ? 'required' : '';
    const val = f.value ?? '';
    let input;
    if (f.type === 'textarea') input = `<textarea id="${id}" name="${f.name}" rows="${f.rows || 3}" ${req} class="${FIELD_CLASS}">${esc(val)}</textarea>`;
    else if (f.type === 'select') input = `<select id="${id}" name="${f.name}" ${req} class="${FIELD_CLASS}">${(f.options || []).map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(val) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    else if (f.type === 'checkbox') input = `<label class="flex items-start gap-2"><input type="checkbox" id="${id}" name="${f.name}" ${val ? 'checked' : ''} class="mt-0.5"> <span>${esc(f.checkboxLabel || f.label)}</span></label>`;
    else input = `<input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${esc(val)}" ${req} ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max !== undefined ? `max="${f.max}"` : ''} ${f.autocomplete ? `autocomplete="${f.autocomplete}"` : ''} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''} class="${FIELD_CLASS}">`;
    return `<div>${f.type === 'checkbox' ? '' : `<label for="${id}" class="block text-[#65727B] dark:text-slate-400 mb-1 font-medium">${esc(f.label)}</label>`}${input}${f.help ? `<p class="text-[11px] text-[#65727B] mt-1">${esc(f.help)}</p>` : ''}</div>`;
  }).join('') + `
    <div class="flex justify-end space-x-2 pt-2">
      <button type="button" onclick="closeModal('form-modal')" class="px-4 py-2 rounded-xl font-semibold text-[#65727B]">Cancel</button>
      <button type="submit" class="px-4 py-2 rounded-xl font-semibold text-white ${danger ? 'bg-[#963A2A]' : 'bg-[#07576B]'}">${esc(submitLabel)}</button>
    </div>`;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const values = {};
    for (const f of fields) {
      const el = document.getElementById(`fm-${f.name}`);
      values[f.name] = f.type === 'checkbox' ? el.checked : f.type === 'number' ? (el.value === '' ? '' : Number(el.value)) : el.value.trim();
    }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await onSubmit(values);
      closeModal('form-modal');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  };
  openModal('form-modal');
  setTimeout(() => form.querySelector('input,textarea,select')?.focus(), 30);
}

// Shows a value the admin must copy now (temporary passwords). Never stored in the page.
function showSecret(title, intro, value) {
  openFormModal({
    title,
    intro,
    fields: [{ name: 'secret', label: 'Copy this now', value }],
    submitLabel: 'Done',
    onSubmit: async () => {},
  });
}

// ---- Roles ----------------------------------------------------------------------------------

const ROLE_LABELS = { SUPER_ADMIN: 'Super Admin', SUPPORT: 'Support', VIEWER: 'Viewer' };

function onAdminLoaded(admin) {
  if (!admin) return;
  liveState.me = admin;
  document.body.dataset.role = admin.role;
  const roleEl = document.getElementById('header-admin-name')?.nextElementSibling;
  if (roleEl) roleEl.textContent = ROLE_LABELS[admin.role] || admin.role;
  renderMySecurity();
  if (admin.role === 'SUPER_ADMIN') loadAdmins();
  if (admin.mustChangePassword) {
    setTimeout(() => changeMyPassword(true), 300);
  }
}

// ---- Paging ---------------------------------------------------------------------------------

const PAGED = {
  users: { path: '/users', key: 'users', state: 'users', render: () => renderUsers(liveState.users) },
  records: { path: '/records', key: 'records', state: 'records', render: () => renderRecords(liveState.records) },
  orders: { path: () => `/orders?status=${encodeURIComponent(document.getElementById('orders-status-filter')?.value || 'all')}`, key: 'orders', state: 'orders', render: () => renderOrders(liveState.orders) },
  tickets: { path: '/tickets', key: 'tickets', state: 'tickets', render: () => renderTickets(liveState.tickets) },
  billing: { path: '/billing', key: 'transactions', state: 'transactions', render: () => renderBilling(liveState.transactions) },
  audit: { path: '/audit', key: 'logs', state: 'auditLogs', render: () => renderAuditLogs(liveState.auditLogs) },
  loans: { path: () => `/loans?status=${encodeURIComponent(document.getElementById('loans-status-filter')?.value || 'all')}`, key: 'requests', state: 'loans', render: () => renderLoans(liveState.loans) },
};

function setPaging(kind, data) {
  liveState.paging = liveState.paging || {};
  liveState.paging[kind] = { page: data?.page || 1, pages: data?.pages || 1, total: data?.total };
  const btn = document.getElementById(`more-${kind}`);
  if (btn) {
    const more = (data?.page || 1) < (data?.pages || 1);
    btn.classList.toggle('hidden', !more);
    if (more && data.total != null) btn.textContent = `Load more (${Number(data.total).toLocaleString('en-IN')} in total)`;
  }
}

async function loadMore(kind) {
  const cfg = PAGED[kind];
  const p = liveState.paging?.[kind];
  if (!cfg || !p || !authToken) return;
  const base = typeof cfg.path === 'function' ? cfg.path() : cfg.path;
  const url = `${base}${base.includes('?') ? '&' : '?'}page=${p.page + 1}`;
  try {
    const data = await apiFetch(url);
    liveState[cfg.state] = (liveState[cfg.state] || []).concat(data[cfg.key] || []);
    setPaging(kind, data);
    cfg.render();
  } catch (err) {
    showToast(err.message);
  }
}

// ---- Your sign-in security ------------------------------------------------------------------

function renderMySecurity() {
  const me = liveState.me;
  const el = document.getElementById('my-security');
  if (!el || !me) return;
  el.innerHTML = `
    <div class="flex justify-between"><span>Signed in as</span><strong class="text-[#122331] dark:text-white">${esc(me.email)}</strong></div>
    <div class="flex justify-between"><span>Role</span><strong class="text-[#122331] dark:text-white">${esc(ROLE_LABELS[me.role] || me.role)}</strong></div>
    <div class="flex justify-between"><span>Two-factor sign-in</span><strong class="${me.totpEnabled ? 'text-[#1B654E]' : 'text-[#963A2A]'}">${me.totpEnabled ? 'On' : 'Off'}</strong></div>
    ${me.totpEnabled ? '' : '<p class="text-[11px] text-[#825122]">Turn on two-factor sign-in so a stolen password alone cannot open the console.</p>'}`;
  const btn = document.getElementById('twofa-btn');
  if (btn) btn.textContent = me.totpEnabled ? 'Turn off two-factor sign-in' : 'Turn on two-factor sign-in';
}

function adoptToken(data) {
  if (data?.token) {
    authToken = data.token;
    safeStorage.setItem('medivault_admin_token', authToken);
  }
  if (data?.admin) {
    liveState.me = data.admin;
    renderMySecurity();
  }
}

function changeMyPassword(required = false) {
  if (!authToken) return showToast('Sign in first');
  openFormModal({
    title: required ? 'Choose a new password' : 'Change password',
    intro: required ? 'You signed in with a temporary password. Choose your own before you continue.' : 'Your other signed-in sessions will end.',
    fields: [
      { name: 'currentPassword', label: required ? 'Temporary password' : 'Current password', type: 'password', required: true, autocomplete: 'current-password' },
      { name: 'newPassword', label: 'New password', type: 'password', required: true, autocomplete: 'new-password', help: 'At least 10 characters, with upper- and lower-case letters and a number.' },
      { name: 'confirm', label: 'Repeat new password', type: 'password', required: true, autocomplete: 'new-password' },
    ],
    submitLabel: 'Change password',
    onSubmit: async (v) => {
      if (v.newPassword !== v.confirm) throw new Error('The new passwords do not match.');
      adoptToken(await apiFetch('/auth/password', { method: 'POST', body: JSON.stringify({ currentPassword: v.currentPassword, newPassword: v.newPassword }) }));
      showToast('Password changed');
    },
  });
}

async function toggleTwoFactor() {
  if (!authToken || !liveState.me) return showToast('Sign in first');
  if (liveState.me.totpEnabled) {
    openFormModal({
      title: 'Turn off two-factor sign-in',
      intro: 'Anyone with your password could then sign in. This is recorded in the audit log.',
      fields: [
        { name: 'password', label: 'Password', type: 'password', required: true, autocomplete: 'current-password' },
        { name: 'code', label: 'Code from your authenticator app', required: true, autocomplete: 'one-time-code' },
      ],
      submitLabel: 'Turn off',
      danger: true,
      onSubmit: async (v) => {
        adoptToken(await apiFetch('/auth/2fa/disable', { method: 'POST', body: JSON.stringify(v) }));
        showToast('Two-factor sign-in is off');
      },
    });
    return;
  }
  try {
    const setup = await apiFetch('/auth/2fa/setup', { method: 'POST' });
    openFormModal({
      title: 'Turn on two-factor sign-in',
      intro: 'In your authenticator app (Google Authenticator, Microsoft Authenticator, 1Password...), add an account with this setup key, then enter the 6-digit code it shows.',
      fields: [
        { name: 'secret', label: 'Setup key', value: setup.secret, help: 'Account: your admin email. Type: time-based.' },
        { name: 'uri', label: 'Or paste this link into an app that accepts otpauth links', value: setup.otpauthUri },
        { name: 'code', label: '6-digit code', required: true, autocomplete: 'one-time-code' },
      ],
      submitLabel: 'Turn on',
      onSubmit: async (v) => {
        adoptToken(await apiFetch('/auth/2fa/enable', { method: 'POST', body: JSON.stringify({ code: v.code }) }));
        showToast('Two-factor sign-in is on');
      },
    });
  } catch (err) {
    showToast(err.message);
  }
}

// ---- Admin team (Super Admin) ---------------------------------------------------------------

async function loadAdmins() {
  try {
    const data = await apiFetch('/admins');
    liveState.admins = data.admins || [];
    renderAdmins();
  } catch {
    /* not a Super Admin */
  }
}

function renderAdmins() {
  const el = document.getElementById('admins-list');
  if (!el) return;
  const me = liveState.me;
  el.innerHTML = (liveState.admins || []).map((a) => {
    const self = me && String(a.id) === String(me.id);
    return `
      <div class="p-3 rounded-xl bg-[#F6F9FC] dark:bg-[#202E3C] flex flex-wrap items-center justify-between gap-2">
        <div>
          <strong class="text-[#122331] dark:text-white">${esc(a.name)}</strong> ${self ? '<span class="text-[11px]">(you)</span>' : ''}<br>
          <span class="text-[11px]">${esc(a.email)} · ${esc(ROLE_LABELS[a.role] || a.role)} · 2FA ${a.totpEnabled ? 'on' : 'off'}${a.isActive ? '' : ' · <span class="text-[#963A2A]">turned off</span>'}${a.lastLoginAt ? ' · last sign-in ' + esc(fmtDateTime(a.lastLoginAt)) : ''}</span>
        </div>
        ${self ? '' : `<div class="flex gap-1.5">
          <button onclick="editAdmin('${jsArg(a.id)}')" class="px-2.5 py-1 rounded-lg bg-white dark:bg-[#18232E] font-semibold text-[#07576B]">Role</button>
          <button onclick="setAdminActive('${jsArg(a.id)}', ${!a.isActive})" class="px-2.5 py-1 rounded-lg bg-white dark:bg-[#18232E] font-semibold ${a.isActive ? 'text-[#963A2A]' : 'text-[#1B654E]'}">${a.isActive ? 'Turn off' : 'Turn on'}</button>
          <button onclick="resetAdmin('${jsArg(a.id)}')" class="px-2.5 py-1 rounded-lg bg-white dark:bg-[#18232E] font-semibold text-[#825122]">Reset</button>
        </div>`}
      </div>`;
  }).join('') || '<p>No admins.</p>';
}

const ROLE_OPTIONS = [['SUPPORT', 'Support'], ['VIEWER', 'Viewer (read-only)'], ['SUPER_ADMIN', 'Super Admin']];

function addAdmin() {
  openFormModal({
    title: 'Add admin',
    intro: 'They get a temporary password to change at first sign-in. Share it privately.',
    fields: [
      { name: 'name', label: 'Name', required: true },
      { name: 'email', label: 'Work email', type: 'email', required: true },
      { name: 'role', label: 'Role', type: 'select', value: 'SUPPORT', options: ROLE_OPTIONS },
    ],
    submitLabel: 'Add admin',
    onSubmit: async (v) => {
      const data = await apiFetch('/admins', { method: 'POST', body: JSON.stringify(v) });
      await loadAdmins();
      setTimeout(() => showSecret('Temporary password', `For ${data.admin.email}. It is shown only once.`, data.temporaryPassword), 50);
    },
  });
}

function editAdmin(id) {
  const a = (liveState.admins || []).find((x) => String(x.id) === String(id));
  if (!a) return;
  openFormModal({
    title: `Role for ${a.name}`,
    intro: 'They are signed out and see the new permissions at their next sign-in.',
    fields: [{ name: 'role', label: 'Role', type: 'select', value: a.role, options: ROLE_OPTIONS }],
    onSubmit: async (v) => {
      await apiFetch(`/admins/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ role: v.role }) });
      await loadAdmins();
      showToast('Role updated');
    },
  });
}

async function setAdminActive(id, isActive) {
  if (!isActive && !confirm('Turn off this admin? They are signed out at once.')) return;
  try {
    await apiFetch(`/admins/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ isActive }) });
    await loadAdmins();
    showToast(isActive ? 'Admin turned on' : 'Admin turned off');
  } catch (err) {
    showToast(err.message);
  }
}

async function resetAdmin(id) {
  if (!confirm('Give this admin a new temporary password? Their two-factor sign-in is also reset.')) return;
  try {
    const data = await apiFetch(`/admins/${encodeURIComponent(id)}/reset`, { method: 'POST' });
    await loadAdmins();
    showSecret('Temporary password', `For ${data.admin.email}. It is shown only once.`, data.temporaryPassword);
  } catch (err) {
    showToast(err.message);
  }
}

// ---- Support conversations ------------------------------------------------------------------

async function openTicket(id) {
  if (!authToken) return showToast('Sign in to the API to open a case');
  try {
    const { ticket } = await apiFetch(`/tickets/${encodeURIComponent(id)}`);
    liveState.activeTicketId = ticket._id;
    setText('support-ticket-id', `Case #${ticket.caseCode} · ${ticket.status}`);
    setText('support-customer-name', ticket.customerName);
    setText('support-source', ticket.source === 'app' ? '(from the app)' : '(added by an admin; replies are not delivered)');
    setText('support-subject', ticket.subject);
    const msgs = [{ from: 'user', authorName: ticket.customerName, body: ticket.description, createdAt: ticket.createdAt }, ...(ticket.messages || [])];
    document.getElementById('support-thread').innerHTML = msgs.map((m) => `
      <div class="${m.from === 'support' ? 'ml-8 bg-[#DCEEFB] dark:bg-sky-950/40' : 'mr-8 bg-white dark:bg-[#18232E]'} rounded-xl p-2.5">
        <div class="text-[11px] text-[#65727B] mb-0.5">${esc(m.authorName || (m.from === 'support' ? 'Support' : 'Family'))} · ${esc(fmtDateTime(m.createdAt))}</div>
        <div class="whitespace-pre-wrap">${esc(m.body)}</div>
      </div>`).join('');
    document.getElementById('support-notes').innerHTML = (ticket.internalNotes || []).map((n) => `<div>Note by ${esc(n.author)} · ${esc(fmtDateTime(n.createdAt))}: ${esc(n.note)}</div>`).join('');
    document.getElementById('support-reply').value = '';
    document.getElementById('support-note').value = '';
    openModal('support-modal');
    const thread = document.getElementById('support-thread');
    thread.scrollTop = thread.scrollHeight;
  } catch (err) {
    showToast(err.message);
  }
}

async function refreshTickets() {
  const d = await apiFetch('/tickets');
  setPaging('tickets', d);
  liveState.tickets = d.tickets || [];
  renderTickets(liveState.tickets);
  renderAdminNotifications(liveState);
}

async function sendTicketReply() {
  const body = document.getElementById('support-reply').value.trim();
  if (!body) return showToast('Write a reply first');
  try {
    const data = await apiFetch(`/tickets/${encodeURIComponent(liveState.activeTicketId)}/reply`, { method: 'POST', body: JSON.stringify({ body }) });
    showToast(data.delivered ? 'Reply sent to the family' : 'Reply saved (this case has no app user to notify)');
    await refreshTickets();
    await openTicket(liveState.activeTicketId);
  } catch (err) {
    showToast(err.message);
  }
}

async function saveTicketNote() {
  const note = document.getElementById('support-note').value.trim();
  if (!note) return showToast('Write a note first');
  try {
    await apiFetch(`/tickets/${encodeURIComponent(liveState.activeTicketId)}`, { method: 'PATCH', body: JSON.stringify({ internalNote: note }) });
    showToast('Note saved');
    await openTicket(liveState.activeTicketId);
  } catch (err) {
    showToast(err.message);
  }
}

// ---- Advisories & offers --------------------------------------------------------------------

function commActions(item) {
  const live = item.status === 'Published';
  return `<div class="needs-super flex gap-3 pt-1 text-[11px] font-semibold">
    <button onclick="editCommunication('${jsArg(item._id)}')" class="text-[#07576B] dark:text-teal-300">Edit</button>
    ${live ? `<button onclick="expireCommunication('${jsArg(item._id)}')" class="text-[#825122]">Stop showing now</button>` : `<button onclick="republishCommunication('${jsArg(item._id)}')" class="text-[#1B654E]">Publish again</button>`}
    <button onclick="deleteCommunication('${jsArg(item._id)}')" class="text-[#963A2A]">Delete</button>
  </div>`;
}

function findCommunication(id) {
  return [...(liveState.advisories || []), ...(liveState.offers || [])].find((x) => x._id === id);
}

function editCommunication(id) {
  const item = findCommunication(id);
  if (!item) return;
  const fields = [
    { name: 'title', label: 'Title', value: item.title, required: true },
    { name: 'body', label: 'Message', type: 'textarea', value: item.body, required: true },
    { name: 'audience', label: 'Audience', value: item.audience },
    { name: 'expiresAt', label: 'Show until', type: 'date', value: String(item.expiresAt || '').slice(0, 10), required: true },
  ];
  if (item.type === 'offer') {
    fields.push({ name: 'partnerName', label: 'Partner', value: item.partnerName }, { name: 'promoCode', label: 'Promo code', value: item.promoCode });
  }
  openFormModal({
    title: item.type === 'offer' ? 'Edit partner offer' : 'Edit health advisory',
    intro: 'Changes show in the app straight away.',
    fields,
    onSubmit: async (v) => {
      await apiFetch(`/communications/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(v) });
      await hydrateAllFromAPI();
      showToast('Saved');
    },
  });
}

async function expireCommunication(id) {
  if (!confirm('Stop showing this in the app now?')) return;
  try {
    await apiFetch(`/communications/${encodeURIComponent(id)}/expire`, { method: 'POST' });
    await hydrateAllFromAPI();
    showToast('No longer shown in the app');
  } catch (err) {
    showToast(err.message);
  }
}

function republishCommunication(id) {
  const item = findCommunication(id);
  if (!item) return;
  openFormModal({
    title: 'Publish again',
    fields: [{ name: 'expiresAt', label: 'Show until', type: 'date', required: true, value: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10) }],
    submitLabel: 'Publish',
    onSubmit: async (v) => {
      await apiFetch(`/communications/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'Published', expiresAt: v.expiresAt }) });
      await hydrateAllFromAPI();
      showToast('Published');
    },
  });
}

async function deleteCommunication(id) {
  if (!confirm('Delete this permanently? It cannot be restored.')) return;
  try {
    await apiFetch(`/communications/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await hydrateAllFromAPI();
    showToast('Deleted');
  } catch (err) {
    showToast(err.message);
  }
}

// ---- Providers ------------------------------------------------------------------------------

const PROVIDER_CATEGORIES = ['Diagnostic Centre', 'General Clinic', 'Dental Clinic', '24/7 Emergency', 'Pharmacy', 'Hospital'];

function editProvider(id) {
  const p = liveState.providers.find((x) => x._id === id);
  if (!p) return;
  openFormModal({
    title: 'Edit provider',
    fields: [
      { name: 'name', label: 'Name', value: p.name, required: true },
      { name: 'category', label: 'Type', type: 'select', value: p.category, options: PROVIDER_CATEGORIES.map((c) => [c, c]) },
      { name: 'address', label: 'Address', value: p.address, required: true },
      { name: 'phone', label: 'Phone', value: p.phone, required: true },
      { name: 'hours', label: 'Hours', value: p.hours },
    ],
    onSubmit: async (v) => {
      await apiFetch(`/providers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(v) });
      await hydrateAllFromAPI();
      showToast('Provider updated');
    },
  });
}

async function removeProvider(id) {
  const p = liveState.providers.find((x) => x._id === id);
  if (!p || !confirm(`Remove ${p.name} from the directory? Families will no longer see it.`)) return;
  try {
    await apiFetch(`/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await hydrateAllFromAPI();
    showToast('Provider removed');
  } catch (err) {
    showToast(err.message);
  }
}

// ---- Billing: GST invoice, refunds, plan changes --------------------------------------------

async function openInvoice(id) {
  const w = window.open('', '_blank');
  if (!w) return showToast('Allow pop-ups to open the invoice');
  try {
    const { invoice: inv } = await apiFetch(`/billing/${encodeURIComponent(id)}/invoice`);
    const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const line = inv.lines[0];
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Tax invoice ${esc(inv.invoiceNumber)}</title>
      <style>body{font-family:system-ui,sans-serif;color:#122331;max-width:760px;margin:32px auto;padding:0 24px;font-size:13px}
      h1{font-size:18px;margin:0}h2{font-size:13px;margin:0 0 4px;color:#07576B}.muted{color:#65727B}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:20px 0}table{width:100%;border-collapse:collapse;margin-top:8px}
      th,td{padding:8px;border-bottom:1px solid #E6EEF5;text-align:left}th{background:#F6F9FC;font-size:11px}td.r,th.r{text-align:right}
      .tot td{font-weight:700;font-size:14px;border-bottom:none}</style></head><body>
      <div style="display:flex;justify-content:space-between;align-items:flex-start">
        <div><h1>${esc(inv.seller.name)}</h1><div class="muted">${esc(inv.seller.address)}</div><div>GSTIN: <strong>${esc(inv.seller.gstin)}</strong> · State: ${esc(inv.seller.state)} (${esc(inv.seller.stateCode)})</div></div>
        <div style="text-align:right"><h1>TAX INVOICE</h1><div>No. <strong>${esc(inv.invoiceNumber)}</strong></div><div>Date: ${esc(new Date(inv.invoiceDate).toLocaleDateString('en-IN'))}</div></div>
      </div>
      <div class="grid">
        <div><h2>Bill to</h2><div><strong>${esc(inv.buyer.name)}</strong></div><div class="muted">${esc(inv.buyer.contact)}${inv.buyer.accountCode ? ' · ' + esc(inv.buyer.accountCode) : ''}</div><div>Place of supply: ${esc(inv.buyer.placeOfSupply)}</div></div>
        <div><h2>Payment</h2><div>Transaction: ${esc(inv.payment.transactionId)}</div>${inv.payment.orderId ? `<div>Order: ${esc(inv.payment.orderId)}</div>` : ''}<div>Status: ${esc(inv.payment.status)}</div><div>Reverse charge: ${esc(inv.reverseCharge)}</div></div>
      </div>
      <table><thead><tr><th>Description</th><th>SAC</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Taxable value</th></tr></thead>
        <tbody><tr><td>${esc(line.description)}</td><td>${esc(line.sac)}</td><td class="r">${esc(line.quantity)} ${esc(line.unit)}</td><td class="r">${money(line.unitPriceInr)}</td><td class="r">${money(line.taxableValueInr)}</td></tr>
        ${inv.taxes.map((t) => `<tr><td colspan="4" class="r">${esc(t.name)} @ ${esc(t.ratePct)}%</td><td class="r">${money(t.amountInr)}</td></tr>`).join('')}
        <tr class="tot"><td colspan="4" class="r">Total (incl. GST)</td><td class="r">${money(inv.totalInr)}</td></tr>
        ${inv.refundedInr ? `<tr><td colspan="4" class="r">Refunded</td><td class="r">−${money(inv.refundedInr)}</td></tr>` : ''}</tbody></table>
      <p class="muted" style="margin-top:28px">This is a computer-generated invoice and does not need a signature.</p>
      <script>window.onload=()=>window.print()<\/script></body></html>`);
    w.document.close();
  } catch (err) {
    w.close();
    showToast(err.message);
  }
}

function refundTransaction(id) {
  const tx = (liveState.transactions || []).find((t) => t._id === id);
  if (!tx) return;
  const remaining = tx.amountInr - (tx.refundedAmountInr || 0);
  openFormModal({
    title: `Refund ${tx.transactionId}`,
    intro: `Up to ₹${remaining.toLocaleString('en-IN')} can be refunded. A full refund moves the family to the Free plan. The family is notified.`,
    fields: [
      { name: 'amountInr', label: 'Amount (₹)', type: 'number', value: remaining, min: 1, max: remaining, required: true },
      { name: 'reason', label: 'Reason (sent to the family)', type: 'textarea', rows: 2, required: true },
    ],
    submitLabel: 'Refund',
    danger: true,
    onSubmit: async (v) => {
      if (!confirm(`Refund ₹${v.amountInr} to ${tx.customerName}? This cannot be undone.`)) throw new Error('Refund cancelled');
      await apiFetch(`/billing/${encodeURIComponent(id)}/refund`, { method: 'POST', body: JSON.stringify(v) });
      await hydrateAllFromAPI();
      showToast('Refund started');
    },
  });
}

function changeUserPlan() {
  const user = liveState.activeUser;
  if (!user) return;
  const members = (user.familyMembers || []).filter((m) => !m.archived);
  openFormModal({
    title: `Plan for ${user.name}`,
    intro: 'For goodwill upgrades or moving a family back to Free. Paid upgrades happen in the app. The family is notified.',
    fields: [
      { name: 'plan', label: 'Plan', type: 'select', value: user.plan, options: [['family_premium', 'Family Care Premium (complimentary)'], ['free', 'Free Health Locker']] },
      ...members.map((m) => ({ name: `m_${m.memberId}`, type: 'checkbox', label: m.name, checkboxLabel: `Include ${m.name} (${m.relation})`, value: (user.subscription?.memberIds || []).includes(m.memberId) || user.plan !== 'family_premium' })),
      { name: 'months', label: 'Months (complimentary)', type: 'number', value: 1, min: 1, max: 24 },
      { name: 'reason', label: 'Reason', type: 'textarea', rows: 2, required: true },
    ],
    onSubmit: async (v) => {
      const memberIds = members.filter((m) => v[`m_${m.memberId}`]).map((m) => m.memberId);
      await apiFetch(`/users/${encodeURIComponent(user._id)}/plan`, { method: 'PATCH', body: JSON.stringify({ plan: v.plan, memberIds, months: v.months, reason: v.reason }) });
      await refreshActiveUser();
      showToast('Plan updated');
    },
  });
}

// ---- Emergency health loans & early-access interest -----------------------------------------

const LOAN_NEXT = { submitted: ['in_review', 'declined'], in_review: ['referred', 'declined'], referred: ['approved', 'declined'] };
const LOAN_LABEL = { submitted: 'Submitted', in_review: 'In review', referred: 'Referred to partner', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn' };
const LOAN_ACTION = { in_review: 'Start review', referred: 'Refer to partner', approved: 'Mark approved', declined: 'Decline' };
const FEATURE_LABEL = { health_fund: 'Health Fund', emergency_health_loan: 'Emergency Health Loan', online_consultation: 'Online consultation', medicine_delivery: 'Medicine delivery' };

async function loadLoans() {
  if (!authToken) return;
  try {
    const status = document.getElementById('loans-status-filter')?.value || 'all';
    const [data, wl] = await Promise.all([apiFetch(`/loans?status=${encodeURIComponent(status)}`), apiFetch('/loans/waitlist')]);
    liveState.loans = data.requests || [];
    setPaging('loans', data);
    renderLoans(liveState.loans);
    const el = document.getElementById('waitlist-summary');
    if (el) {
      el.innerHTML = (wl.waitlist || []).length
        ? wl.waitlist.map((w) => `<div class="p-3 rounded-xl bg-[#F6F9FC] dark:bg-[#202E3C]"><div class="text-lg font-bold text-[#122331] dark:text-white">${esc(w.count)}</div><div class="text-[#65727B]">${esc(FEATURE_LABEL[w.feature] || w.feature)}</div></div>`).join('')
        : '<p class="text-[#65727B]">No one has joined a waitlist yet.</p>';
    }
  } catch (err) {
    showToast(err.message);
  }
}

function renderLoans(items) {
  const tbody = document.getElementById('loans-table-body');
  if (!tbody) return;
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="py-6 px-5 text-center text-[#65727B]">No requests in this view.</td></tr>';
    return;
  }
  tbody.innerHTML = items.map((l) => `
    <tr>
      <td class="py-4 px-5"><strong class="text-[#07576B] dark:text-teal-300">${esc(l.requestCode)}</strong><br><span class="text-[11px] text-[#65727B]">${esc(fmtDateTime(l.createdAt))}</span></td>
      <td class="py-4 px-5"><strong>${esc(l.customerName)}</strong><br><span class="text-[11px] text-[#65727B]">${esc(l.userCode)} · for ${esc(l.memberName)} · ${esc(l.contactPhone)}</span></td>
      <td class="py-4 px-5"><strong>₹${Number(l.amountInr).toLocaleString('en-IN')}</strong><br><span class="text-[11px] text-[#65727B]">${esc(l.purpose)}${l.hospital ? ' · ' + esc(l.hospital) : ''}${l.treatmentDate ? ' · ' + esc(fmtDate(l.treatmentDate)) : ''}${l.monthlyIncomeInr ? ' · income ₹' + Number(l.monthlyIncomeInr).toLocaleString('en-IN') + '/mo' : ''}</span></td>
      <td class="py-4 px-5"><span class="px-2.5 py-1 rounded-full bg-[#F3F8FC] dark:bg-[#202E3C] text-[11px] font-semibold">${esc(LOAN_LABEL[l.status] || l.status)}</span>${l.partnerName ? `<br><span class="text-[11px] text-[#65727B]">${esc(l.partnerName)}</span>` : ''}</td>
      <td class="py-4 px-5 text-right space-x-1 whitespace-nowrap">${(LOAN_NEXT[l.status] || []).map((n) => `<button onclick="updateLoan('${jsArg(l._id)}', '${n}')" class="needs-write px-3 py-1.5 rounded-xl ${n === 'declined' ? 'bg-[#FFEBE5] text-[#963A2A]' : 'bg-[#07576B] text-white'} font-semibold">${LOAN_ACTION[n]}</button>`).join('') || '<span class="text-[#65727B]">Closed</span>'}</td>
    </tr>`).join('');
}

function updateLoan(id, status) {
  const l = (liveState.loans || []).find((x) => x._id === id);
  if (!l) return;
  const fields = [];
  if (status === 'referred') fields.push({ name: 'partnerName', label: 'Lending partner', value: l.partnerName, required: true });
  fields.push({ name: 'note', label: 'Message to the family (optional)', type: 'textarea', rows: 2 });
  openFormModal({
    title: `${LOAN_ACTION[status]}: ${l.requestCode}`,
    intro: 'The family gets a notification with this update.',
    fields,
    submitLabel: LOAN_ACTION[status],
    danger: status === 'declined',
    onSubmit: async (v) => {
      await apiFetch(`/loans/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status, ...v }) });
      await loadLoans();
      showToast('Request updated');
    },
  });
}
