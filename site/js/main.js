/* =====================================================================================
   main.js — boot, auth, router, event handling
   ===================================================================================== */
const ROUTES = {
  overview:   { title: 'Overview',            icon: 'overview', filters: true,  view: () => viewOverview() },
  closers:    { title: 'Closers',             icon: 'closers',  filters: true,  view: () => viewClosers() },
  closer:     { title: 'Closer',              nav: 'closers',   filters: true,  view: p => viewCloser(p.id) },
  leads:      { title: 'Leads',               icon: 'leads',    filters: true,  view: p => viewLeads(p) },
  lead:       { title: 'Lead journey',        nav: 'leads',     filters: false, view: p => viewLead(p.id) },
  followups:  { title: 'Follow-ups',          icon: 'followups', filters: false, view: () => viewFollowups() },
  persona:    { title: 'Lead persona',        icon: 'persona',  filters: true,  view: () => viewPersona() },
  calls:      { title: 'Calls',               icon: 'calls',    filters: true,  view: p => viewCalls(p) },
  call:       { title: 'Call review',         nav: 'calls',     filters: false, view: p => viewCall(p.id) },
  flags:      { title: 'Flags',               icon: 'flags',    filters: true,  view: () => viewFlags() },
  unresolved: { title: 'Unresolved contacts', icon: 'link',     filters: false, view: () => viewUnresolved() },
  pipeline:   { title: 'Pipeline',            icon: 'pipeline', filters: false, view: () => viewPipeline() },
  sources:    { title: 'Lead sources',        icon: 'sources',  filters: true,  view: () => viewSources() },
  reports:    { title: 'Weekly reports',      icon: 'reports',  filters: false, view: () => viewReports() },
  concerns:   { title: 'Concerns',            icon: 'concerns', filters: true,  view: () => viewConcerns() },
  concern:    { title: 'Concern',             nav: 'concerns',  filters: true,  view: p => viewConcernTopic(p.id) },
  train:      { title: 'Train the model',     icon: 'train',    filters: false, view: p => viewTrain(p) },
};
let current = { name: 'overview', params: {} };

function parseHash() {
  const [path, qs] = (location.hash.replace(/^#\/?/, '') || 'overview').split('?');
  let [name, id] = path.split('/'); if (name === 'rubric') name = 'train';
  const params = Object.fromEntries(new URLSearchParams(qs || ''));
  if (id) params.id = decodeURIComponent(id);
  return { name: ROUTES[name] ? name : 'overview', params };
}

function renderNav() {
  const openCrit = D.flags.filter(f => f.status === 'open' && f.severity === 'critical').length;
  const unres = D.leads.filter(l => !l.phone && !/^unknown caller/i.test(l.name || '')).length;
  const overdueFu = D.followups.filter(f => fuState(f) === 'overdue').length;
  const badge = { flags: openCrit, unresolved: unres, followups: overdueFu };
  const html = Object.entries(ROUTES).filter(([, r]) => r.icon).map(([k, r]) =>
    `<a href="#/${k}" class="${(ROUTES[current.name].nav || current.name) === k ? 'on' : ''}">${ic(r.icon)}${r.title}${badge[k] ? `<span class="count" style="${k === 'unresolved' ? 'background:var(--warn);color:#2a1f00' : ''}">${badge[k]}</span>` : ''}</a>`).join('');
  $('#nav').innerHTML = html;
  const mob = $('#mobileNav'); if (mob) mob.innerHTML = Object.entries(ROUTES).filter(([, r]) => r.icon).map(([k, r]) => `<a href="#/${k}" class="${(ROUTES[current.name].nav || current.name) === k ? 'on' : ''}">${r.title}</a>`).join('');
  const w = D.calls.filter(c => ['queued', 'transcribing', 'transcribed', 'analyzing'].includes(c.status)).length, last = D.runs[0];
  $('#pipeline').innerHTML = `<div><span>Waiting</span><b>${w}</b></div><div><span>Last run</span><b>${last ? rel(last.started_at) : '–'}</b></div><div><span>Calls</span><b>${D.calls.length}</b></div>`;
}

function renderTop() {
  const r = ROUTES[current.name];
  $('#title').textContent = r.title;
  $('#range').style.display = r.filters ? '' : 'none';
  $('#closerSel').style.display = r.filters ? '' : 'none';
  $('#range').innerHTML = [['7', '7d'], ['30', '30d'], ['90', '90d'], ['all', 'All']].map(([v, l]) => `<button data-act="range" data-v="${v}" class="${F.range === v ? 'on' : ''}">${l}</button>`).join('');
  $('#closerSel').innerHTML = closerOptions(F.closer);
}

function render() {
  const r = ROUTES[current.name], y = window.scrollY;
  renderTop(); renderNav();
  try { $('#view').innerHTML = D.loaded ? r.view(current.params) : '<div class="empty">Loading…</div>'; }
  catch (e) { console.error(e); $('#view').innerHTML = `<div class="banner err">Something went wrong drawing this page: ${esc(e.message)}</div>`; }
  window.scrollTo(0, y);
  if (S._focus) { const el = document.getElementById(S._focus.id); if (el) { el.focus(); try { el.setSelectionRange(S._focus.pos, S._focus.pos); } catch (_) {} } S._focus = null; }
}
function rerender() { const ae = document.activeElement; if (ae && ae.closest && ae.closest('#view') && ['INPUT', 'TEXTAREA'].includes(ae.tagName)) return; render(); }
function navigate() { current = parseHash(); window.scrollTo(0, 0); render(); api?.setPresenceView?.(current.name); }

/* ---------------- theme ---------------- */
function setTheme(t) { document.documentElement.dataset.theme = t; LS.set('cj.theme', t); $('#themeBtn').innerHTML = ic(t === 'dark' ? 'sun' : 'moon', 'width="16" height="16"'); }

/* ---------------- actions ---------------- */
const ACT = {
  ...ACT2,
  ...ACT3,
  range: el => { F.range = el.dataset.v; LS.set('cj.range', F.range); render(); },
  toggleCold: () => { S.leads.cold = !S.leads.cold; S.leads.page = 0; render(); },
  leadPage: el => { S.leads.page += +el.dataset.d; render(); },
  callPage: el => { S.calls.page += +el.dataset.d; render(); },
  flagTab: el => { S.flagTab = el.dataset.t; render(); },
  flagSev: el => { S.flagSev = el.dataset.s; render(); },
  async toggleCall(el) {
    const id = el.dataset.id;
    if (S.openCalls.has(id)) S.openCalls.delete(id); else { S.openCalls.add(id); if (!S.detail[id]) { api.callDetail(id).then(d => { S.detail[id] = d; rerender(); }); } }
    render();
  },
  async flag(el) { try { await api.reviewFlag(el.dataset.id, el.dataset.st); render(); } catch (e) { toast('Could not update: ' + e.message); } },
  async link(el) {
    const v = $('#ph-' + el.dataset.id)?.value || '';
    try { await api.linkPhone(el.dataset.id, v); toast('Linked — the lead history has been merged'); render(); } catch (e) { toast(e.message.includes('10 digits') ? 'Enter a 10-digit mobile number' : 'Could not link: ' + e.message); }
  },
  async reanalyse(el) { try { await api.reanalyse(el.dataset.id); X.call[el.dataset.id].reanalyse = true; toast('Queued — the new analysis appears here automatically'); render(); } catch (e) { toast(e.message); } },
  async retry() { try { const n = await api.retryErrors(); toast(`${n} calls re-queued`); render(); } catch (e) { toast(e.message); } },
  goseg(el) {
    const t = document.getElementById('seg-' + el.dataset.seg); if (!t) return;
    t.scrollIntoView({ behavior: 'smooth', block: 'center' }); t.classList.add('flash'); setTimeout(() => t.classList.remove('flash'), 1800);
  },
};
document.addEventListener('click', e => {
  const a = e.target.closest('[data-act]');
  if (a && ACT[a.dataset.act]) { e.preventDefault(); ACT[a.dataset.act](a); return; }
  const g = e.target.closest('[data-go]');
  if (g && !e.target.closest('a,button,input,select')) location.hash = g.dataset.go;
});
document.addEventListener('input', e => {
  const t = e.target, map = { leadQ: v => S.leads.q = v, callQ: v => S.calls.q = v, fuQ: v => { S.fu.q = v; S.fu.page = 0; } };
  if (map[t.id]) { map[t.id](t.value); S.leads.page = 0; S.calls.page = 0; S._focus = { id: t.id, pos: t.selectionStart }; render(); }
});
document.addEventListener('change', e => {
  const t = e.target;
  const m = { leadStage: v => S.leads.stage = v, leadBucket: v => S.leads.bucket = v, leadMom: v => S.leads.momentum = v, leadSource: v => S.leads.source = v, leadSort: v => { S.leads.sort = v; S.leads.dir = v === 'name' ? 1 : -1; },
              callStatus: v => S.calls.status = v, callVerdict: v => S.calls.verdict = v, callOutcome: v => S.calls.outcome = v };
  const ch = CHANGE2[t.dataset?.change] || CHANGE3[t.dataset?.change];
  if (ch) { ch(t); return; }
  if (m[t.id]) { m[t.id](t.value); S.leads.page = 0; S.calls.page = 0; render(); }
  if (t.id === 'closerSel') { F.closer = t.value; render(); }
});
document.addEventListener('mouseover', e => {
  const t = e.target.closest('[data-tip]'), tip = $('#tip'); if (!t || !t.dataset.tip) { tip.style.opacity = 0; return; }
  tip.innerHTML = t.dataset.tip; tip.style.opacity = 1;
});
document.addEventListener('mousemove', e => { const tip = $('#tip'); if (tip.style.opacity === '1') { tip.style.left = Math.min(e.clientX + 14, innerWidth - 220) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; } });

/* ---------------- boot + auth ---------------- */
function showLogin(msg = '') {
  $('#app').hidden = true; const l = $('#login'); l.hidden = false;
  l.innerHTML = `<div class="card"><div class="logo" style="padding:0 0 16px"><div class="logo-mark">CJ</div><div><b>Closer Journey</b><span>Burger Singh franchise sales</span></div></div>
    <h1>Sign in</h1><p class="muted small" style="margin:0 0 14px">Use the e-mail address your admin added.</p>${msg ? `<div class="banner err">${esc(msg)}</div>` : ''}
    <label class="small muted">E-mail</label><input type="email" id="lgEmail" autocomplete="username"><label class="small muted">Password</label><input type="password" id="lgPass" autocomplete="current-password">
    <div class="row-actions"><button class="btn primary" id="lgGo">Sign in</button><button class="btn" id="lgLink">E-mail me a sign-in link</button></div></div>`;
  const go = async () => { try { await api.signIn($('#lgEmail').value.trim(), $('#lgPass').value); location.reload(); } catch (e) { showLogin(e.message); } };
  $('#lgGo').onclick = go; $('#lgPass').onkeydown = e => { if (e.key === 'Enter') go(); };
  $('#lgLink').onclick = async () => { try { await api.magicLink($('#lgEmail').value.trim()); showLogin('Check your inbox for the sign-in link.'); } catch (e) { showLogin(e.message); } };
}
function showDenied(email) {
  $('#app').hidden = true; const l = $('#login'); l.hidden = false;
  l.innerHTML = `<div class="card"><h1>Access pending</h1><p class="muted">You are signed in as <b>${esc(email)}</b>, but this address has not been added to the team yet. Ask an admin to add it, then reload.</p><button class="btn" id="so">Sign out</button></div>`;
  $('#so').onclick = async () => { await api.signOut(); location.reload(); };
}

async function boot() {
  setTheme(LS.get('cj.theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  $('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  if (LIVE) { await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js'; s.onload = res; s.onerror = () => rej(new Error('Could not load the Supabase library')); document.head.appendChild(s); }); }
  api = LIVE ? liveApi() : demoApi();
  const session = await api.session();
  if (!session) return showLogin();
  const email = session.user.email;
  window.__ROLE__ = await api.role();
  if (window.__ROLE__ === 'none') return showDenied(email);
  $('#login').hidden = true; $('#app').hidden = false;
  $('#demoPill').hidden = LIVE;
  $('#userMenu').innerHTML = `<span class="small">${esc(email)}</span>${LIVE ? '<button class="btn" id="signout">Sign out</button>' : ''}`;
  if (LIVE) $('#signout').onclick = async () => { await api.signOut(); location.reload(); };
  current = parseHash(); render();
  try { await api.loadAll(); } catch (e) { $('#view').innerHTML = `<div class="banner err">Could not load data: ${esc(e.message)}</div>`; return; }
  render();
  on('data', rerender);
  on('live', ok => { $('#live').className = 'live' + (ok ? '' : ' off'); $('#live span').textContent = ok ? 'Live' : 'Reconnecting…'; });
  on('presence', list => { $('#online').innerHTML = list.slice(0, 5).map(e => `<span class="avatar" title="${esc(e)}">${esc(initials(e.split('@')[0].replace('.', ' ')))}</span>`).join('') + (list.length > 5 ? `<span class="small muted" style="margin-left:6px">+${list.length - 5}</span>` : ''); $('#live span').textContent = `Live · ${list.length} online`; });
  api.realtime(email);
  window.addEventListener('hashchange', navigate);
  setInterval(() => { renderNav(); }, 60000);
}
boot().catch(e => { console.error(e); $('#view').innerHTML = `<div class="banner err">${esc(e.message)}</div>`; });
