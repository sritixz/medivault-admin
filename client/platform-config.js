// MediVault admin console: platform settings (doc M22) — notification templates, record categories,
// nearby discovery, and storage & processing monitoring. Uses apiFetch, esc, showToast from index.html.

const PLATFORM = { config: null, options: null, storage: null };
const PILL = 'px-2.5 py-1 rounded-full text-[11px] font-semibold';
const CARD = 'bg-white dark:bg-[#18232E] card-gentle border border-[#E6EEF5] dark:border-[#243442] p-6 space-y-4';
const INPUT = 'bg-[#F6F9FC] dark:bg-[#111922] border border-[#DFE8F0] dark:border-[#2B3D4E] rounded-xl px-3 py-2 text-xs';

async function loadPlatform() {
  if (!authToken) return;
  try {
    const [cfg, storage] = await Promise.all([apiFetch('/platform/config'), apiFetch('/platform/storage')]);
    PLATFORM.config = cfg.config;
    PLATFORM.options = cfg.options;
    PLATFORM.storage = storage;
    renderPlatform();
  } catch (err) {
    showToast(err.message);
  }
}

function renderPlatform() {
  const el = document.getElementById('platform-body');
  if (!el || !PLATFORM.config) return;
  const c = PLATFORM.config;
  const s = PLATFORM.storage;
  const mb = (n) => `${Number(n || 0).toLocaleString('en-IN')} MB`;
  el.innerHTML = `
    <div class="${CARD}">
      <div class="flex items-center justify-between"><div>
        <h3 class="text-sm font-bold text-[#0D5877] dark:text-sky-300">Storage &amp; processing</h3>
        <p class="text-xs text-[#65727B]">Uploaded files, the heaviest accounts, and how report reading is going.</p></div>
        <button onclick="loadPlatform()" class="px-3 py-1.5 rounded-xl bg-[#F3F8FC] dark:bg-[#202E3C] text-xs font-semibold">Refresh</button></div>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
        ${[
          ['Files stored', Number(s.totals.files).toLocaleString('en-IN')],
          ['Total size', mb(s.totals.mb)],
          ['Added in 24 h', `${s.totals.last24h.files} · ${mb(s.totals.last24h.mb)}`],
          ['Waiting for review', s.processing.pendingReview],
        ].map(([l, v]) => `<div class="p-3 rounded-xl bg-[#F6F9FC] dark:bg-[#202E3C]"><div class="text-lg font-bold text-[#122331] dark:text-white">${esc(v)}</div><div class="text-[#65727B]">${esc(l)}</div></div>`).join('')}
      </div>
      <div class="grid md:grid-cols-3 gap-4 text-xs">
        <div><h4 class="font-semibold mb-2">By file type</h4>${s.byPurpose.map((p) => `<div class="flex justify-between py-1 border-b border-[#F0F4F8] dark:border-[#243442]"><span>${esc(p.purpose)}</span><span>${p.files} · ${mb(p.mb)}</span></div>`).join('') || '<p class="text-[#65727B]">No files yet.</p>'}
          ${s.byDriver.map((d) => `<div class="mt-2 text-[#65727B]">Stored on ${esc(d.driver)}: ${d.files} files · ${mb(d.mb)}</div>`).join('')}</div>
        <div><h4 class="font-semibold mb-2">Report reading</h4>${Object.entries(s.processing.records).map(([k, v]) => `<div class="flex justify-between py-1 border-b border-[#F0F4F8] dark:border-[#243442]"><span>${esc(k.replace(/_/g, ' '))}</span><span>${v}</span></div>`).join('')}
          ${Object.keys(s.processing.ocrJobs).length ? `<div class="mt-2 text-[#65727B]">Queue: ${Object.entries(s.processing.ocrJobs).map(([k, v]) => `${esc(k)} ${v}`).join(' · ')}</div>` : ''}</div>
        <div><h4 class="font-semibold mb-2">Heaviest accounts</h4>${s.topUsers.map((u) => `<div class="flex justify-between py-1 border-b border-[#F0F4F8] dark:border-[#243442]"><span>${esc(u.name)} <span class="text-[#65727B]">${esc(u.userCode)}</span></span><span class="${u.pct >= 90 ? 'text-[#963A2A] font-semibold' : ''}">${mb(u.usedMb)}${u.pct != null ? ` · ${u.pct}%` : ''}</span></div>`).join('') || '<p class="text-[#65727B]">No uploads yet.</p>'}</div>
      </div>
      ${s.processing.recentFailures.length ? `<div class="text-xs"><h4 class="font-semibold mb-2 text-[#963A2A]">Recent reading failures</h4>${s.processing.recentFailures.map((f) => `<div class="py-1">${esc(f.title)} <span class="text-[#65727B]">· ${esc(f.category)} · ${esc(f.error || 'no detail')} · ${esc(fmtDateTime(f.at))}</span></div>`).join('')}</div>` : ''}
    </div>

    <div class="${CARD}">
      <div><h3 class="text-sm font-bold text-[#0D5877] dark:text-sky-300">Notification templates</h3>
      <p class="text-xs text-[#65727B]">Switch a notification type off, or change the lock-screen text sent when a family hides details. Lock-screen text must never include medicine names or results.</p></div>
      <div class="overflow-x-auto"><table class="w-full text-xs min-w-[720px]"><thead class="text-[#65727B] text-[11px]"><tr><th class="text-left py-2">Type</th><th>In app</th><th>Push</th><th class="text-left">Lock-screen title</th><th class="text-left">Lock-screen text</th></tr></thead>
      <tbody>${c.notificationTemplates.map((t, i) => `<tr class="border-t border-[#F0F4F8] dark:border-[#243442]">
        <td class="py-2">${esc(t.label)}${t.locked ? ` <span class="${PILL} bg-[#F3F8FC] dark:bg-[#202E3C]">Always on</span>` : ''}</td>
        <td class="text-center"><input type="checkbox" id="nt-en-${i}" ${t.enabled ? 'checked' : ''} ${t.locked ? 'disabled' : ''} class="needs-write"></td>
        <td class="text-center"><input type="checkbox" id="nt-push-${i}" ${t.pushEnabled ? 'checked' : ''} class="needs-write"></td>
        <td class="py-1 pr-2"><input id="nt-title-${i}" maxlength="60" value="${esc(t.pushTitle)}" placeholder="MediVault" class="${INPUT} w-full"></td>
        <td class="py-1"><input id="nt-body-${i}" maxlength="160" value="${esc(t.pushBody)}" placeholder="You have a new update in MediVault." class="${INPUT} w-full"></td></tr>`).join('')}</tbody></table></div>
      <div class="flex justify-end"><button onclick="savePlatformTemplates()" class="needs-write px-4 py-2 rounded-xl bg-[#07576B] text-white text-xs font-semibold">Save templates</button></div>
    </div>

    <div class="grid lg:grid-cols-2 gap-6">
      <div class="${CARD}">
        <div><h3 class="text-sm font-bold text-[#0D5877] dark:text-sky-300">Record categories</h3>
        <p class="text-xs text-[#65727B]">Choose which categories families see and in what order. Hidden categories keep their existing records.</p></div>
        <div id="cat-list" class="space-y-2 text-xs">${c.recordCategories.map((cat, i) => `
          <div class="flex items-center gap-2 p-2 rounded-xl bg-[#F6F9FC] dark:bg-[#202E3C]" data-name="${esc(cat.name)}">
            <input type="checkbox" ${cat.enabled ? 'checked' : ''} class="cat-en needs-write">
            <span class="flex-1 font-semibold">${esc(cat.name)}</span>
            <button onclick="moveCategory(${i}, -1)" class="needs-write px-2" ${i === 0 ? 'disabled' : ''} title="Move up">↑</button>
            <button onclick="moveCategory(${i}, 1)" class="needs-write px-2" ${i === c.recordCategories.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
          </div>`).join('')}</div>
        <div class="flex justify-end"><button onclick="savePlatformCategories()" class="needs-write px-4 py-2 rounded-xl bg-[#07576B] text-white text-xs font-semibold">Save categories</button></div>
      </div>

      <div class="${CARD}">
        <div><h3 class="text-sm font-bold text-[#0D5877] dark:text-sky-300">Nearby discovery</h3>
        <p class="text-xs text-[#65727B]">How "Find care near you" searches. Leave every category unticked to offer all of them.</p></div>
        <div class="grid grid-cols-2 gap-3 text-xs">
          <label>Search radius (km)<input id="nb-radius" type="number" min="1" max="50" value="${esc(c.nearby.defaultRadiusKm)}" class="${INPUT} w-full mt-1"></label>
          <label>Verified listings shown<input id="nb-limit" type="number" min="0" max="50" value="${esc(c.nearby.curatedLimit)}" class="${INPUT} w-full mt-1"></label>
        </div>
        <label class="flex items-center gap-2 text-xs"><input id="nb-curated" type="checkbox" ${c.nearby.showCurated ? 'checked' : ''}> Show MediVault-verified providers first</label>
        <div class="flex flex-wrap gap-2 text-xs">${PLATFORM.options.nearbyCategories.map((n) => `<label class="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#F6F9FC] dark:bg-[#202E3C]"><input type="checkbox" class="nb-cat" value="${esc(n.id)}" ${c.nearby.enabledCategories.includes(n.id) ? 'checked' : ''}> ${esc(n.label)}</label>`).join('')}</div>
        <div class="flex justify-end"><button onclick="savePlatformNearby()" class="needs-write px-4 py-2 rounded-xl bg-[#07576B] text-white text-xs font-semibold">Save discovery</button></div>
      </div>
    </div>
    <p class="text-[11px] text-[#65727B]">${c.updatedAt ? `Last changed ${esc(fmtDateTime(c.updatedAt))}${c.updatedBy ? ' by ' + esc(c.updatedBy) : ''}.` : 'Using default settings.'} Changes reach the app within a minute.</p>`;
}

async function putPlatform(path, body, done) {
  try {
    const data = await apiFetch(`/platform/${path}`, { method: 'PUT', body: JSON.stringify(body) });
    PLATFORM.config = data.config;
    renderPlatform();
    showToast(done);
  } catch (err) {
    showToast(err.message);
  }
}

function savePlatformTemplates() {
  const templates = PLATFORM.config.notificationTemplates.map((t, i) => ({
    type: t.type,
    enabled: document.getElementById(`nt-en-${i}`).checked,
    pushEnabled: document.getElementById(`nt-push-${i}`).checked,
    pushTitle: document.getElementById(`nt-title-${i}`).value.trim(),
    pushBody: document.getElementById(`nt-body-${i}`).value.trim(),
  }));
  putPlatform('notification-templates', { templates }, 'Notification templates saved');
}

function readCategories() {
  return [...document.querySelectorAll('#cat-list > div')].map((row, i) => ({
    name: row.dataset.name,
    enabled: row.querySelector('.cat-en').checked,
    order: i,
  }));
}

function moveCategory(i, dir) {
  const cats = readCategories();
  const j = i + dir;
  if (j < 0 || j >= cats.length) return;
  [cats[i], cats[j]] = [cats[j], cats[i]];
  PLATFORM.config.recordCategories = cats.map((c, k) => ({ ...c, order: k }));
  renderPlatform();
}

function savePlatformCategories() {
  putPlatform('record-categories', { categories: readCategories() }, 'Record categories saved');
}

function savePlatformNearby() {
  putPlatform(
    'nearby',
    {
      defaultRadiusKm: Number(document.getElementById('nb-radius').value),
      curatedLimit: Number(document.getElementById('nb-limit').value),
      showCurated: document.getElementById('nb-curated').checked,
      enabledCategories: [...document.querySelectorAll('.nb-cat:checked')].map((x) => x.value),
    },
    'Nearby discovery saved'
  );
}
