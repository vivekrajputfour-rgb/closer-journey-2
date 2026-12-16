/* =====================================================================================
   core.js — utilities, state, data access (Supabase live / demo), realtime
   ===================================================================================== */
const LS = { get: k => { try { return localStorage.getItem(k); } catch (_) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} } };
const CFG = window.__CONFIG__ || {};
const LIVE = !!(CFG.supabaseUrl && CFG.supabaseAnonKey);

/* ---------------- tiny helpers ---------------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const mean = a => { a = a.filter(x => x != null && !isNaN(x)); return a.length ? a.reduce((s,x)=>s+x,0)/a.length : null; };
const f1 = v => v == null || isNaN(v) ? '–' : (Math.round(v*10)/10).toFixed(1);
const f0 = v => v == null || isNaN(v) ? '–' : Math.round(v).toLocaleString('en-IN');
const pct = v => v == null || isNaN(v) ? '–' : Math.round(v*100) + '%';
const label = s => s ? String(s).replace(/_/g,' ').replace(/^\w/, c => c.toUpperCase()) : '–';
const initials = n => (n||'?').split(/\s+/).map(w => w[0]).slice(0,2).join('').toUpperCase();
const mmss = s => s == null ? '–' : `${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}`;
const DAY = 86400000;
const dt = t => t ? new Date(t) : null;
const fmtDate = t => t ? dt(t).toLocaleDateString('en-IN', {day:'numeric', month:'short'}) : '–';
const fmtDT = t => t ? dt(t).toLocaleString('en-IN', {day:'numeric', month:'short', hour:'numeric', minute:'2-digit'}) : '–';
const daysAgo = t => t ? (Date.now() - dt(t)) / DAY : null;
const rel = t => {
  if (!t) return '–';
  const m = (Date.now() - dt(t)) / 60000;
  if (m < 1) return 'just now'; if (m < 60) return `${Math.floor(m)}m ago`;
  if (m < 1440) return `${Math.floor(m/60)}h ago`;
  const d = Math.floor(m/1440); return d < 45 ? `${d}d ago` : fmtDate(t);
};
const phoneFmt = p => p ? `+91 ${p.slice(0,5)} ${p.slice(5)}` : null;
const debounce = (fn, ms) => { let h; return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); }; };

/* ---------------- event bus ---------------- */
const bus = {};
const on = (e, fn) => (bus[e] ||= []).push(fn);
const emit = (e, p) => (bus[e] || []).forEach(fn => { try { fn(p); } catch (err) { console.error(err); } });

/* ---------------- dataset + indexes ---------------- */
const D = { closers: [], leads: [], calls: [], journeys: {}, flags: [], runs: [], rubric: null, loaded: false,
            concerns: [], training: [], insights: {}, trainLog: [], trainHash: '', followups: [], config: {} };
const X = {};      // indexes
function reindex() {
  X.closer = Object.fromEntries(D.closers.map(c => [c.id, c]));
  X.lead = Object.fromEntries(D.leads.map(l => [l.id, l]));
  X.call = Object.fromEntries(D.calls.map(c => [c.id, c]));
  X.followupByLead = Object.fromEntries(D.followups.map(f => [f.lead_id, f]));
  X.callsByLead = {}; X.callsByCloser = {}; X.flagsByCall = {}; X.concernsByCall = {}; X.concernsByLead = {};
  for (const k of D.concerns) { (X.concernsByCall[k.call_id] ||= []).push(k); (X.concernsByLead[k.lead_id] ||= []).push(k); }
  X.topic = Object.fromEntries(D.training.filter(t => t.kind === 'concern_topic').map(t => [t.key, t]));
  for (const c of D.calls) {
    (X.callsByLead[c.lead_id] ||= []).push(c);
    (X.callsByCloser[c.closer_id] ||= []).push(c);
  }
  for (const k in X.callsByLead) X.callsByLead[k].sort((a,b) => String(a.called_at).localeCompare(String(b.called_at)));
  for (const f of D.flags) (X.flagsByCall[f.call_id] ||= []).push(f);
}
const closerName = id => X.closer[id]?.name || 'Unknown closer';
const leadName = l => !l ? 'Unknown lead' : (l.name || l.display_name) || phoneFmt(l.phone) || 'Unnamed lead';
const leadSub = l => l.phone ? phoneFmt(l.phone) : 'No number yet (saved contact name)';
const isDone = c => c.status === 'done' && c.score != null;
/* Zoho funnel buckets (Train -> Zoho stage map decides which Zoho status lands where) */
const BUCKETS = [
  { id: 'new', label: 'New lead', tone: 'p-neutral', cls: 'early' }, { id: 'not_reached', label: 'Not reached', tone: 'p-neutral', cls: 'early' },
  { id: 'contacted', label: 'Contacted', tone: 'p-stage', cls: 'early' }, { id: 'qualified', label: 'Qualified', tone: 'p-stage', cls: 'early' },
  { id: 'meeting_set', label: 'Meeting set', tone: 'p-stage', cls: 'progress' }, { id: 'meeting_successful', label: 'Meeting successful', tone: 'p-blue', cls: 'progress' },
  { id: 'meeting_failed', label: 'Meeting failed', tone: 'p-warn', cls: 'progress' }, { id: 'negotiation', label: 'Negotiation / paperwork', tone: 'p-blue', cls: 'progress' },
  { id: 'token_received', label: 'Token received', tone: 'p-won', cls: 'won' }, { id: 'won', label: 'Won / signed', tone: 'p-won', cls: 'won' },
  { id: 'parked', label: 'Parked', tone: 'p-warn', cls: 'parked' }, { id: 'dead', label: 'Dead / lost', tone: 'p-lost', cls: 'lost' },
  { id: 'ignore', label: 'Ignore', tone: 'p-neutral', cls: 'none' }, { id: 'unknown', label: 'Unmapped status', tone: 'p-warn', cls: 'none' },
  { id: 'not_in_crm', label: 'Not in Zoho', tone: 'p-neutral', cls: 'none' },
];
const BUCKET = Object.fromEntries(BUCKETS.map(b => [b.id, b]));
const MAPPABLE_BUCKETS = BUCKETS.filter(b => !['unknown', 'not_in_crm'].includes(b.id));
const bucketPill = (id, title = '') => id ? `<span class="pill ${BUCKET[id]?.tone || 'p-neutral'}" ${title ? `title="${esc(title)}"` : ''}>${esc(BUCKET[id]?.label || label(id))}</span>` : '<span class="muted small">not synced</span>';
const outcomeClass = id => BUCKET[id]?.cls;                       // won | lost | progress | early | parked | none
const crmSynced = l => !!l.crm_synced_at;

const STAGE_ORDER = () => (D.rubric?.stages) || ['new','discovery','proposal_sent','site_visit','negotiation','thinking','token_paid','won','lost'];

/* ---------------- temperature (hot / warm / cold) ---------------- */
const TEMP = { hot: { label: 'Hot', cls: 'p-won', dot: 'var(--good)' }, warm: { label: 'Warm', cls: 'p-warn', dot: 'var(--warn)' }, cold: { label: 'Cold', cls: 'p-neutral', dot: 'var(--ink-3)' } };
const tempPill = t => t ? `<span class="pill ${TEMP[t]?.cls || 'p-neutral'}">${TEMP[t]?.label || label(t)}</span>` : '<span class="muted small">–</span>';
const leadTemp = l => D.journeys[l.id]?.temperature || null;
const personaOf = l => { const p = D.journeys[l.id]?.persona; return (typeof p === 'string' ? (() => { try { return JSON.parse(p); } catch (_) { return {}; } })() : p) || {}; };
const leadNotes = l => { const n = l.crm_notes; return (typeof n === 'string' ? (() => { try { return JSON.parse(n); } catch (_) { return []; } })() : n) || []; };

/* ---------------- follow-up effective status ---------------- */
const FU = { overdue: { label: 'Overdue', cls: 'p-fail' }, today: { label: 'Due today', cls: 'p-major' }, upcoming: { label: 'Upcoming', cls: 'p-blue' }, done: { label: 'Done', cls: 'p-pass' }, dismissed: { label: 'Not needed', cls: 'p-neutral' } };
function fuState(f) {
  if (!f) return null;
  if (f.status === 'done' || f.auto_status === 'done_auto') return 'done';
  if (f.status === 'dismissed') return 'dismissed';
  const due = dt(f.due_at); if (!due) return 'upcoming';
  const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
  const endToday = new Date(startToday.getTime() + DAY);
  if (due < startToday) return 'overdue';
  if (due < endToday) return 'today';
  return 'upcoming';
}
const fuAutoDone = f => f && f.status !== 'done' && f.auto_status === 'done_auto';

/* ---------------- rubric = starter file + Train items (mirror of worker/closerqa/training.py) ---------------- */
function buildRubric() {
  const r = JSON.parse(JSON.stringify(window.__RUBRIC_DEFAULT__ || {}));
  const act = D.training.filter(t => t.active !== false).sort((a, b) => ((a.sort ?? 100) - (b.sort ?? 100)) || String(a.title).localeCompare(b.title));
  const by = k => act.filter(t => t.kind === k);
  for (const s of by('setting')) { if (s.key === 'call_goal' && s.body) r.call_goal = s.body; if (s.key === 'scoring') r.scoring = { ...r.scoring, ...s.options }; }
  const rules = by('rule'); if (rules.length) r.checks = rules.map(i => ({ id: i.key, name: i.title, weight: i.weight || 10, allow_na: !!i.options?.allow_na, description: i.body || i.title }));
  const g = by('guardrail'); if (g.length) r.guardrails = g.map(i => ({ id: i.key, name: i.title, severity: i.severity, description: i.body || i.title }));
  r.approved_facts = by('fact').map(i => i.body || i.title);
  r.version = D.trainVersion || r.version;
  return r;
}
const trainIsStarter = () => D.training.length > 0 && D.training.every(t => (t.created_by === 'starter set') && (t.updated_by === 'starter set' || !t.updated_by));
const staleCalls = () => D.calls.filter(c => c.status === 'done' && c.score != null && c.rubric_version && D.trainVersion && c.rubric_version !== D.trainVersion);

/* ---------------- filters ---------------- */
const F = { range: LS.get('cj.range') || '30', closer: '' };
function rangeStart() { return F.range === 'all' ? 0 : Date.now() - (+F.range) * DAY; }
function inRange(c) { return !c.called_at || dt(c.called_at).getTime() >= rangeStart(); }
function scopedCalls() { return D.calls.filter(c => inRange(c) && (!F.closer || c.closer_id === F.closer)); }
function scopedDone() { return scopedCalls().filter(isDone); }
function prevDone() {
  if (F.range === 'all') return [];
  const n = +F.range, end = rangeStart(), start = end - n * DAY;
  return D.calls.filter(c => isDone(c) && (!F.closer || c.closer_id === F.closer) && dt(c.called_at) >= start && dt(c.called_at) < end);
}

/* =====================================================================================
   DATA ACCESS
   ===================================================================================== */
let api;
const CALL_COLS = 'id,closer_id,lead_id,raw_contact,called_at,duration_sec,status,summary,score,verdict,outcome,flag_count,error,error_stage,language,drive_url,file_name,analysed_at,attempts,reanalyse,updated_at,check_scores,rubric_version';

function normaliseLead(l) { return { ...l, name: l.display_name ?? l.name }; }

/* ---------------- LIVE (Supabase) ---------------- */
function liveApi() {
  const sb = supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  const sync = { calls: null, leads: null, journeys: null };
  let pending = new Set(), channel = null, presence = null;

  async function page(table, cols, build) {
    const out = []; let from = 0;
    for (;;) {
      let q = sb.from(table).select(cols).range(from, from + 999);
      if (build) q = build(q);
      const { data, error } = await q;
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
      from += 1000;
    }
  }
  const merge = (arr, rows) => { const m = new Map(arr.map(r => [r.id, r])); rows.forEach(r => m.set(r.id, { ...m.get(r.id), ...r })); return [...m.values()]; };

  async function refresh(tables) {
    const t0 = new Date(Date.now() - 15000).toISOString();
    const jobs = [];
    for (const t of tables) {
      if (t === 'calls') jobs.push((async () => {
        const rows = await page('calls', CALL_COLS, q => sync.calls ? q.gte('updated_at', sync.calls).order('updated_at') : q.order('updated_at'));
        D.calls = sync.calls ? merge(D.calls, rows) : rows; sync.calls = t0;
      })());
      if (t === 'leads') jobs.push((async () => {
        const rows = (await page('leads', '*', q => sync.leads ? q.gte('updated_at', sync.leads).order('updated_at') : q.order('updated_at'))).map(normaliseLead);
        D.leads = sync.leads ? merge(D.leads, rows) : rows; sync.leads = t0;
      })());
      if (t === 'lead_journeys') jobs.push((async () => {
        const rows = await page('lead_journeys', '*', q => sync.journeys ? q.gte('updated_at', sync.journeys).order('updated_at') : q.order('updated_at'));
        rows.forEach(r => D.journeys[r.lead_id] = r); sync.journeys = t0;
      })());
      if (t === 'flags') jobs.push(page('flags', '*', q => q.order('created_at')).then(r => D.flags = r));
      if (t === 'closers') jobs.push(page('closers', '*', q => q.order('name')).then(r => D.closers = r));
      if (t === 'worker_runs') jobs.push(sb.from('worker_runs').select('*').order('started_at', { ascending: false }).limit(40).then(({ data }) => D.runs = data || []));
      if (t === 'call_concerns') jobs.push(page('call_concerns', '*', q => q.order('called_at')).then(r => D.concerns = r));
      if (t === 'training_items') jobs.push(Promise.all([page('training_items', '*', q => q.order('sort')), sb.rpc('training_hash')]).then(([r, h]) => { D.training = r; D.trainHash = h.data || ''; D.trainVersion = 't' + D.trainHash; }));
      if (t === 'concern_insights') jobs.push(page('concern_insights', '*').then(r => D.insights = Object.fromEntries(r.map(x => [x.topic, x]))));
      if (t === 'training_events') jobs.push(sb.from('training_events').select('*').order('at', { ascending: false }).limit(60).then(({ data }) => D.trainLog = data || []));
      if (t === 'follow_ups') jobs.push(page('follow_ups', '*').then(r => D.followups = r));
      if (t === 'app_config') jobs.push(page('app_config', '*').then(r => D.config = Object.fromEntries(r.map(x => [x.key, x.value]))));
    }
    await Promise.all(jobs);
    if (tables.includes('training_items')) D.rubric = buildRubric();
    reindex();
  }

  return {
    mode: 'live',
    async session() { const { data } = await sb.auth.getSession(); return data.session; },
    onAuth(fn) { sb.auth.onAuthStateChange((_e, s) => fn(s)); },
    async signIn(email, password) { const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw error; },
    async magicLink(email) { const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin } }); if (error) throw error; },
    async signOut() { await sb.auth.signOut(); },
    async role() { const { data, error } = await sb.rpc('my_role'); if (error) throw error; return data; },
    async loadAll() {
      await refresh(['closers', 'leads', 'calls', 'lead_journeys', 'flags', 'worker_runs', 'training_items', 'call_concerns', 'concern_insights', 'training_events', 'follow_ups', 'app_config']);
      D.loaded = true;
    },
    refresh,
    async callDetail(id) {
      const [t, a] = await Promise.all([
        sb.from('call_transcripts').select('segments,text,engine,model').eq('call_id', id).maybeSingle(),
        sb.from('call_analyses').select('analysis').eq('call_id', id).maybeSingle()]);
      return { segments: t.data?.segments || [], analysis: a.data?.analysis || null, asr: t.data ? `${t.data.engine} · ${t.data.model}` : null };
    },
    async analysesFor(ids) {                                   // full analysis JSON for a set of calls (used by weekly reports)
      const out = {};
      for (let i = 0; i < ids.length; i += 40) {
        const { data, error } = await sb.from('call_analyses').select('call_id,analysis').in('call_id', ids.slice(i, i + 40));
        if (error) throw error;
        data.forEach(r => out[r.call_id] = r.analysis);
      }
      return out;
    },
    async reviewFlag(id, status, note) { const { error } = await sb.rpc('review_flag', { p_flag: id, p_status: status, p_note: note || null }); if (error) throw error; await refresh(['flags']); },
    async linkPhone(leadId, phone) { const { error } = await sb.rpc('link_lead_phone', { p_lead: leadId, p_phone: phone }); if (error) throw error; await refresh(['leads', 'calls', 'flags', 'lead_journeys']); await purgeMissingLeads(); },
    async reanalyse(callId) { const { error } = await sb.rpc('request_reanalysis', { p_call: callId }); if (error) throw error; },
    async retryErrors() { const { data, error } = await sb.rpc('retry_errors'); if (error) throw error; await refresh(['calls']); return data; },
    async reanalyseAll() { const { data, error } = await sb.rpc('reanalyse_all'); if (error) throw error; return data; },
    async saveTraining(item) { const { data, error } = await sb.rpc('save_training_item', { p: item }); if (error) throw new Error(error.message); await refresh(['training_items', 'training_events']); emit('data'); return data; },
    async deleteTraining(id) { const { error } = await sb.rpc('delete_training_item', { p_id: id }); if (error) throw new Error(error.message); await refresh(['training_items', 'training_events']); emit('data'); },
    async reanalyseStale() { const { data, error } = await sb.rpc('reanalyse_stale'); if (error) throw error; return data; },
    async setFollowUp(leadId, status, due, note) { const { error } = await sb.rpc('set_follow_up', { p_lead: leadId, p_status: status, p_due: due || null, p_note: note || null }); if (error) throw new Error(error.message); await refresh(['follow_ups']); emit('data'); },
    async setConfig(key, value) { const { error } = await sb.rpc('set_config', { p_key: key, p_value: value }); if (error) throw new Error(error.message); await refresh(['app_config']); emit('data'); },
    async refreshLeads() { await refresh(['leads']); },
    realtime(email) {
      const queue = debounce(async () => {
        const tables = [...pending]; pending = new Set();
        const before = new Set(D.calls.filter(isDone).map(c => c.id));
        try { await refresh(tables); } catch (e) { console.error(e); return; }
        const fresh = D.calls.filter(c => isDone(c) && !before.has(c.id));
        if (before.size && fresh.length) toast(fresh.length === 1 ? `New call analysed: ${closerName(fresh[0].closer_id)} · ${leadName(X.lead[fresh[0].lead_id])}` : `${fresh.length} new calls analysed`);
        emit('data');
      }, 700);
      channel = sb.channel('db-changes');
      for (const t of ['calls', 'leads', 'lead_journeys', 'flags', 'worker_runs', 'closers', 'call_concerns', 'training_items', 'concern_insights', 'follow_ups']) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, p => {
          if (p.eventType === 'DELETE' && t === 'leads') { D.leads = D.leads.filter(l => l.id !== p.old.id); delete D.journeys[p.old.id]; reindex(); }
          pending.add(t); queue();
        });
      }
      channel.subscribe(s => emit('live', s === 'SUBSCRIBED'));
      presence = sb.channel('presence:dash', { config: { presence: { key: email } } });
      presence.on('presence', { event: 'sync' }, () => emit('presence', Object.keys(presence.presenceState())));
      presence.subscribe(async s => { if (s === 'SUBSCRIBED') await presence.track({ email, at: Date.now() }); });
    },
    setPresenceView(v) { presence?.track({ email: Object.keys(presence.presenceState())[0], view: v }); },
  };
  async function purgeMissingLeads() { // after a merge the old lead row is gone on the server
    const { data } = await sb.from('leads').select('id'); const ids = new Set((data || []).map(r => r.id));
    D.leads = D.leads.filter(l => ids.has(l.id)); Object.keys(D.journeys).forEach(k => { if (!ids.has(k)) delete D.journeys[k]; }); reindex();
  }
}

/* ---------------- DEMO ---------------- */
function demoApi() {
  const built = window.__DEMO_BUILD__();
  const analyses = built.analyses;
  let timer = null;
  function fill() {
    D.closers = built.closers; D.leads = built.leads.map(normaliseLead); D.calls = built.calls; D.journeys = built.journeys;
    D.flags = built.flags; D.runs = built.runs; D.concerns = built.concerns; D.insights = built.insights;
    D.followups = built.followups || []; D.config = built.config || {};
    D.training = built.training; D.trainLog = []; setHash(); D.calls.forEach(c => { if (c.status === 'done') c.rubric_version = D.trainVersion; }); D.rubric = buildRubric(); D.loaded = true; reindex();
  }
  const setHash = () => { const sig = JSON.stringify(D.training.filter(t => t.kind !== 'crm_map').map(t => [t.id, t.updated_at, t.active])); let h = 2166136261; for (const ch of sig) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } D.trainHash = (h >>> 0).toString(16).padStart(8, '0'); D.trainVersion = 't' + D.trainHash; };
  const clone = o => JSON.parse(JSON.stringify(o));
  return {
    mode: 'demo',
    async session() { return { user: { email: 'demo@example.com' } }; },
    onAuth() {}, async signIn() {}, async magicLink() {}, async signOut() {},
    async role() { return 'admin'; },
    async loadAll() { fill(); },
    async refresh() { reindex(); },
    async callDetail(id) {
      const call = X.call[id], a = analyses[id];
      if (!a) return { segments: [], analysis: null };
      const raw = window.__DEMO_TRANSCRIPT__(a, call);
      const segments = raw.map(s => ({ id: s.id, start: s.start, end: s.end, text: s.text, speaker: null }));
      a.closer_segment_ids = raw.filter(s => s._who === 'closer').map(s => s.id);
      return { segments, analysis: clone(a), asr: 'demo · synthetic transcript' };
    },
    async analysesFor(ids) { const out = {}; ids.forEach(id => { if (analyses[id]) out[id] = clone(analyses[id]); }); return out; },
    async reviewFlag(id, status) { const f = D.flags.find(x => x.id === id); f.status = status; f.reviewed_by = 'demo@example.com'; f.reviewed_at = new Date().toISOString(); reindex(); },
    async linkPhone(leadId, phone) {
      const digits = phone.replace(/\D/g, '').slice(-10); if (digits.length !== 10) throw new Error('phone must contain 10 digits');
      const src = X.lead[leadId]; const target = D.leads.find(l => l.phone === digits);
      if (target) { D.calls.filter(c => c.lead_id === leadId).forEach(c => c.lead_id = target.id); D.leads = D.leads.filter(l => l.id !== leadId); delete D.journeys[leadId]; target.call_count += src.call_count; }
      else src.phone = digits;
      reindex();
    },
    async reanalyse(id) { X.call[id].reanalyse = true; setTimeout(() => { X.call[id].reanalyse = false; X.call[id].analysed_at = new Date().toISOString(); emit('data'); toast('Re-analysis finished (demo)'); }, 2500); },
    async retryErrors() { let n = 0; D.calls.forEach(c => { if (c.status === 'error') { c.status = 'queued'; c.error = null; c.attempts = 0; n++; } }); return n; },
    async reanalyseAll() { return D.calls.filter(c => c.status === 'done').length; },
    async saveTraining(item) {
      const now = new Date().toISOString(); let row = item.id ? D.training.find(t => t.id === item.id) : (item.key ? D.training.find(t => t.kind === item.kind && t.key === item.key) : null);
      if (!row) { row = { id: 'tr-new-' + Math.random().toString(36).slice(2, 8), kind: item.kind, key: item.key || (item.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || item.kind, active: true, sort: 500, options: {}, created_by: 'demo@example.com', created_at: now }; D.training.push(row); }
      Object.assign(row, { title: item.title, body: item.body ?? row.body, severity: item.severity ?? row.severity, weight: item.weight ?? row.weight, options: item.options ?? row.options, active: item.active ?? row.active, updated_by: 'demo@example.com', updated_at: now });
      D.trainLog.unshift({ id: Date.now(), kind: row.kind, action: item.id ? 'update' : 'create', by_email: 'demo@example.com', at: now, after: { ...row } });
      if (row.kind !== 'crm_map') setHash(); D.rubric = buildRubric(); reindex(); emit('data'); return row.id;
    },
    async deleteTraining(id) { const row = D.training.find(t => t.id === id); D.training = D.training.filter(t => t.id !== id); if (row) D.trainLog.unshift({ id: Date.now(), kind: row.kind, action: 'delete', by_email: 'demo@example.com', at: new Date().toISOString(), before: { ...row } }); if (row?.kind !== 'crm_map') setHash(); D.rubric = buildRubric(); reindex(); emit('data'); },
    async reanalyseStale() { const n = staleCalls().length; setTimeout(() => { D.calls.forEach(c => { if (c.rubric_version && c.rubric_version !== D.trainVersion) c.rubric_version = D.trainVersion; }); emit('data'); toast('Re-analysis finished (demo)'); }, 2500); return n; },
    async setFollowUp(leadId, status, due) { const f = D.followups.find(x => x.lead_id === leadId); if (f) { f.status = status; if (due) f.due_at = due; if (status !== 'pending') { f.confirmed_by = 'demo@example.com'; f.confirmed_at = new Date().toISOString(); f.auto_done_reason = null; } } reindex(); emit('data'); },
    async setConfig(key, value) { D.config[key] = value; emit('data'); },
    async refreshLeads() {},
    realtime() {
      emit('live', true);
      setTimeout(() => emit('presence', ['demo@example.com', 'isha.kapoor@example.com', 'vivek@example.com']), 400);
      // simulate the worker: every ~14 s a queued/transcribed call becomes analysed
      timer = setInterval(() => {
        const c = D.calls.find(x => ['transcribing', 'transcribed', 'queued'].includes(x.status));
        if (!c) return;
        const donor = D.calls.filter(isDone)[Math.floor(Math.random() * 50)];
        Object.assign(c, { status: 'done', score: Math.round((60 + Math.random() * 30) * 10) / 10, verdict: 'PASS', outcome: donor.outcome, summary: donor.summary, duration_sec: 400, analysed_at: new Date().toISOString() });
        analyses[c.id] = clone(analyses[donor.id]); analyses[c.id].score = c.score;
        reindex(); toast(`New call analysed: ${closerName(c.closer_id)} · ${leadName(X.lead[c.lead_id])}`); emit('data');
      }, 14000);
    },
    setPresenceView() {},
  };
}

/* ---------------- toast ---------------- */
function toast(msg) {
  const t = $('#toast'); if (!t) return;
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 3800);
}
