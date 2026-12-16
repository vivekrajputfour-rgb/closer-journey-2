/* =====================================================================================
   views3.js — Follow-ups, Lead Persona, and the follow-up / persona / notes cards on the lead page.
   Handlers live in ACT3 / CHANGE3 (merged into ACT / CHANGE by main.js).
   ===================================================================================== */
ICON.followups = '<path d="M5 4h11l3 3v13H5z"/><path d="M9 12l2 2 4-4"/>';
ICON.persona = '<circle cx="12" cy="8" r="3.4"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/><path d="M19 3l1 2 2 1-2 1-1 2-1-2-2-1 2-1z"/>';

/* =====================================================================================
   FOLLOW-UPS
   ===================================================================================== */
const FU_TABS = [['overdue', 'Overdue'], ['today', 'Due today'], ['upcoming', 'Upcoming'], ['done', 'Done'], ['all', 'All']];

function fuRows() {
  return D.followups.map(f => ({ f, l: X.lead[f.lead_id], j: D.journeys[f.lead_id], st: fuState(f) }))
    .filter(x => x.l);
}
function fuFiltered() {
  let rows = fuRows();
  if (S.fu.closer) rows = rows.filter(x => x.f.closer_id === S.fu.closer || (x.l.closer_ids || []).includes(S.fu.closer));
  if (S.fu.temp) rows = rows.filter(x => (x.j?.temperature) === S.fu.temp);
  const q = S.fu.q.toLowerCase().replace(/\s+/g, ' ').trim();
  if (q) rows = rows.filter(x => (leadName(x.l) + ' ' + (x.l.phone || '')).toLowerCase().includes(q));
  if (S.fu.tab === 'done') rows = rows.filter(x => x.st === 'done' || x.st === 'dismissed');
  else if (S.fu.tab !== 'all') rows = rows.filter(x => x.st === S.fu.tab);
  const rank = { hot: 0, warm: 1, cold: 2 };
  rows.sort((a, b) => {
    if (S.fu.sort === 'temp') return (rank[a.j?.temperature] ?? 3) - (rank[b.j?.temperature] ?? 3) || String(a.f.due_at).localeCompare(String(b.f.due_at));
    if (S.fu.sort === 'win') return (b.j?.win_probability ?? -1) - (a.j?.win_probability ?? -1);
    return String(a.f.due_at || '').localeCompare(String(b.f.due_at || ''));
  });
  return rows;
}
function fuCount(tab) {
  const rows = fuRows().filter(x => !S.fu.closer || x.f.closer_id === S.fu.closer || (x.l.closer_ids || []).includes(S.fu.closer));
  if (tab === 'all') return rows.length;
  if (tab === 'done') return rows.filter(x => x.st === 'done' || x.st === 'dismissed').length;
  return rows.filter(x => x.st === tab).length;
}

function fuRow(x, admin) {
  const { f, l, j } = x, st = x.st;
  const due = dt(f.due_at);
  const dueCls = st === 'overdue' ? 'down' : '';
  const closerNm = f.closer_id ? closerName(f.closer_id) : (l.closer_ids || []).map(closerName).join(', ');
  const lastNote = l.crm_last_note_at;
  const auto = fuAutoDone(f);
  const actions = (st === 'done' || st === 'dismissed')
    ? `<button class="btn" data-act="fuReopen" data-id="${l.id}">Reopen</button>`
    : `<span class="row-actions"><button class="btn good" data-act="fuDone" data-id="${l.id}">Done</button><button class="btn" data-act="fuDismiss" data-id="${l.id}">Not needed</button>
       <input type="date" class="fu-date" id="fud-${l.id}"><button class="btn" data-act="fuResched" data-id="${l.id}">Reschedule</button></span>`;
  return `<div class="fu-card ${st}">
    <div class="fu-main">
      <div class="fu-head"><a href="#/lead/${l.id}" class="fu-name">${esc(leadName(l))}</a>${j?.temperature ? tempPill(j.temperature) : ''}
        <span class="muted small">${esc(leadSub(l))} · ${esc(closerNm)}</span>
        <span class="fu-due ${dueCls}">${due ? fmtDT(f.due_at) : '—'}${f.date_assumed ? ' <span class="muted">(assumed)</span>' : ''}</span></div>
      ${auto ? `<div class="fu-auto">${ic('info', 'width="13" height="13"')} Looks done: ${esc(f.auto_done_reason || 'a new CRM note appeared')}. <button class="link-btn" data-act="fuDone" data-id="${l.id}">Confirm done</button> · <button class="link-btn" data-act="fuReopen" data-id="${l.id}">Keep open</button></div>` : ''}
      <div class="fu-body"><b style="color:var(--s1)">Do:</b> ${esc(f.action || '—')}</div>
      <div class="fu-meta small muted">Why: ${esc(f.reason || '—')}</div>
      <div class="fu-meta small muted">${f.due_text ? `Said: “${esc(f.due_text)}” · ` : ''}Last call ${rel(l.last_call_at)}${lastNote ? ` · last note ${fmtDate(lastNote)}` : ''}${j?.win_probability != null ? ` · ${j.win_probability}% win` : ''}${f.confirmed_by ? ` · ${st === 'done' ? 'done' : st} by ${esc(f.confirmed_by)}` : ''}</div>
    </div>
    <div class="fu-actions">${actions}</div></div>`;
}

function viewFollowups() {
  S.fu ||= { tab: 'overdue', closer: '', q: '', temp: '', sort: 'due', page: 0 };
  if (!D.followups.length) return `<div class="banner info">No follow-ups yet. They are created automatically from each lead's latest call and Zoho notes, once calls are analysed.</div>`;
  const admin = isAdmin();
  const rows = fuFiltered(), per = 40, pages = Math.max(1, Math.ceil(rows.length / per)), pg = Math.min(S.fu.page, pages - 1);
  const overdueN = fuCount('overdue'), todayN = fuCount('today');
  const tabs = `<div class="tabs">${FU_TABS.map(([id, lbl]) => `<button class="${S.fu.tab === id ? 'on' : ''}" data-act="fuTab" data-t="${id}">${lbl} <span class="muted small">${fuCount(id)}</span></button>`).join('')}</div>`;
  const controls = `<div class="filters">
    <input type="search" id="fuQ" placeholder="Search lead name or phone…" value="${esc(S.fu.q)}">
    <select data-change="fuCloser"><option value="">All closers</option>${D.closers.map(c => `<option value="${c.id}" ${S.fu.closer === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    <select data-change="fuTemp"><option value="">Any temperature</option>${['hot', 'warm', 'cold'].map(t => `<option value="${t}" ${S.fu.temp === t ? 'selected' : ''}>${TEMP[t].label}</option>`).join('')}</select>
    <select data-change="fuSort"><option value="due" ${S.fu.sort === 'due' ? 'selected' : ''}>Sort: due date</option><option value="temp" ${S.fu.sort === 'temp' ? 'selected' : ''}>Sort: temperature</option><option value="win" ${S.fu.sort === 'win' ? 'selected' : ''}>Sort: win chance</option></select>
    <span class="muted small" style="margin-left:auto">${rows.length} shown</span></div>`;
  const banner = (overdueN || todayN) ? `<div class="banner" style="margin-bottom:14px"><b>${overdueN} overdue</b> and <b>${todayN} due today</b>${S.fu.closer ? ' for this closer' : ' across the team'}. Mark each one done, not needed, or reschedule it.</div>` : '';
  return `${banner}${tabs}${controls}
    <div class="fu-list">${rows.length ? rows.slice(pg * per, pg * per + per).map(x => fuRow(x, admin)).join('') : empty('Nothing in this tab.')}</div>
    ${pages > 1 ? `<div class="pager"><span>Page ${pg + 1} of ${pages}</span><span><button class="btn" data-act="fuPage" data-d="-1" ${pg === 0 ? 'disabled' : ''}>Previous</button> <button class="btn" data-act="fuPage" data-d="1" ${pg >= pages - 1 ? 'disabled' : ''}>Next</button></span></div>` : ''}`;
}

/* =====================================================================================
   LEAD PERSONA
   ===================================================================================== */
const ACTIVE_FOR_PERSONA = l => !['won', 'dead', 'token_received', 'ignore'].includes(l.crm_bucket) && !['won', 'lost', 'token_paid'].includes(D.journeys[l.id]?.stage);
const CONVERTED = l => ['meeting_successful', 'negotiation', 'token_received', 'won'].includes(l.crm_bucket) || ['site_visit', 'negotiation', 'token_paid', 'won'].includes(D.journeys[l.id]?.stage);

function personaLeads() {
  return D.leads.filter(l => D.journeys[l.id] && (!F.closer || (l.closer_ids || []).includes(F.closer)));
}
function profileVal(l, key) {
  const p = personaOf(l), fromCrm = p.from_crm || {};
  if (key === 'employment') return p.employment || null;
  if (key === 'profession') return p.profession || fromCrm.occupation || null;
  if (key === 'work_type') return p.work_type || null;
  return fromCrm[key] || p[key] || null;
}
function distribution(leads, key, labelFn) {
  const all = {}, conv = {};
  leads.forEach(l => { let v = profileVal(l, key); if (!v) return; v = labelFn ? labelFn(v) : v; all[v] = (all[v] || 0) + 1; if (CONVERTED(l)) conv[v] = (conv[v] || 0) + 1; });
  return Object.entries(all).map(([v, n]) => ({ v, n, conv: conv[v] || 0, rate: n ? (conv[v] || 0) / n : 0 })).sort((a, b) => b.n - a.n);
}
const empLabel = e => ({ business_owner: 'Business owner', salaried: 'Salaried', self_employed: 'Self-employed', professional: 'Professional', investor: 'Investor', unemployed: 'Not working', other: 'Other' }[e] || label(e));

function viewPersona() {
  const leads = personaLeads();
  if (!leads.length) return `<div class="banner info">Lead personas appear once calls are analysed. Each lead is scored hot, warm or cold from the call sentiment, buying signals and your Lead-scoring signals in Train.</div>`;
  const active = leads.filter(ACTIVE_FOR_PERSONA);
  const temp = t => active.filter(l => leadTemp(l) === t);
  const hot = temp('hot').sort((a, b) => (D.journeys[b.id]?.win_probability ?? 0) - (D.journeys[a.id]?.win_probability ?? 0));
  const warm = temp('warm'), cold = temp('cold');
  // low-hanging fruit = hot leads, with their supporting reasons
  const fruit = hot.slice(0, 12).map(l => { const j = D.journeys[l.id], p = personaOf(l); return { l, j, reasons: (j?.journey?.temperature_reasons || p.reasons || []).slice(0, 3) }; });
  // temperature by closer
  const byCloser = D.closers.map(c => { const mine = active.filter(l => (l.closer_ids || []).includes(c.id)); return { c, hot: mine.filter(l => leadTemp(l) === 'hot').length, warm: mine.filter(l => leadTemp(l) === 'warm').length, cold: mine.filter(l => leadTemp(l) === 'cold').length, n: mine.length }; }).filter(x => x.n).sort((a, b) => b.hot - a.hot);
  const convN = leads.filter(CONVERTED).length;

  const distCard = (title, key, labelFn) => { const d = distribution(leads, key, labelFn).slice(0, 7); if (!d.length) return ''; const max = Math.max(...d.map(x => x.n), 1);
    return `<div class="card"><h2>${title}</h2><p class="sub">Share of leads, and how many reached a meeting or beyond</p>
      <div class="dist">${d.map(x => `<div class="dist-row"><span class="dl">${esc(x.v)}</span><div class="dtrack"><div class="dfill" style="width:${x.n / max * 100}%"></div></div><span class="dn">${x.n}</span><span class="drate ${x.rate >= .4 ? 'up' : ''}" data-tip="${x.conv} of ${x.n} converted">${pctOf(x.rate)}</span></div>`).join('')}</div></div>`; };

  return `${rubricBanner()}
  <div class="grid g-kpi">
    ${kpi('Hot leads', f0(hot.length), '<span class="muted">ready to move — chase first</span>')}
    ${kpi('Warm leads', f0(warm.length), '<span class="muted">interested, need nurturing</span>')}
    ${kpi('Cold leads', f0(cold.length), '<span class="muted">unlikely or stalled</span>')}
    ${kpi('Avg win chance', f0(mean(active.map(l => D.journeys[l.id]?.win_probability))) , '', '%')}
    ${kpi('Reached a meeting+', f0(convN), `<span class="muted">of ${f0(leads.length)} leads</span>`)}
  </div>
  <div class="card mt"><div class="card-head"><div><h2>Low-hanging fruit${F.closer ? ' · ' + esc(closerName(F.closer)) : ''}</h2><p class="sub">Hot leads worth a call today, highest win chance first, with why each is ready.</p></div><a class="btn" href="#/followups">Follow-ups</a></div>
    ${fruit.length ? `<div class="fruit">${fruit.map(x => `<div class="fruit-card" data-go="#/lead/${x.l.id}">
      <div class="fruit-top">${avatar(leadName(x.l))}<div style="min-width:0"><b>${esc(leadName(x.l))}</b><div class="small muted">${esc((x.l.closer_ids || []).map(closerName).join(', '))} · ${esc(BUCKET[x.l.crm_bucket]?.label || label(D.journeys[x.l.id]?.stage) || '—')}</div></div>
        <div style="margin-left:auto;text-align:right"><div class="fruit-win">${x.j?.win_probability ?? '–'}%</div><div class="small muted">win</div></div></div>
      ${x.reasons.length ? `<ul class="fruit-why">${x.reasons.map(r => `<li>${ic('check', 'width="13" height="13" style="color:var(--good-ink)"')} ${esc(r)}</li>`).join('')}</ul>` : '<div class="small muted" style="margin-top:8px">Marked hot from the latest call.</div>'}</div>`).join('')}</div>` : empty('No hot leads right now. Warm and cold leads still appear on the Leads page.')}</div>
  <div class="grid g-1-1 mt">
    <div class="card"><h2>Temperature by closer</h2><p class="sub">Active leads only. Hot leads are each closer's priority list.</p>
      ${byCloser.length ? `<div class="tbl-wrap"><table><thead><tr><th>Closer</th><th class="num">Hot</th><th class="num">Warm</th><th class="num">Cold</th><th>Mix</th></tr></thead><tbody>
        ${byCloser.map(x => `<tr class="click" data-go="#/followups"><td>${esc(x.c.name)}</td><td class="num"><b class="up">${x.hot}</b></td><td class="num">${x.warm}</td><td class="num">${x.cold}</td>
          <td><div class="stack" style="max-width:160px">${x.hot ? `<i style="width:${x.hot / x.n * 100}%;background:var(--good)"></i>` : ''}${x.warm ? `<i style="width:${x.warm / x.n * 100}%;background:var(--warn)"></i>` : ''}${x.cold ? `<i style="width:${x.cold / x.n * 100}%;background:var(--ink-3)"></i>` : ''}</div></td></tr>`).join('')}</tbody></table></div>` : empty('No active leads.')}</div>
    ${distCard('Who they are', 'employment', empLabel)}
  </div>
  <div class="card mt"><div class="card-head"><div><h2>Look-alike profile for Meta targeting</h2><p class="sub">The traits most common among leads that reached a meeting or paid a token. Use the high-conversion values to build look-alike and interest audiences.</p></div><span class="ai-badge">PROFILE</span></div>
    <p class="small muted" style="margin-top:-6px">Based on ${f0(convN)} converted leads out of ${f0(leads.length)}. A high percentage next to a value means leads with that trait convert more often.</p></div>
  <div class="grid g-1-1 mt">
    ${distCard('Occupation', 'occupation', null)}
    ${distCard('Budget band (Zoho)', 'budget', null)}
  </div>
  <div class="grid g-1-1 mt">
    ${distCard('City', 'city', null)}
    ${distCard('Source of funds', 'funds_source', null)}
  </div>
  ${personaInterests(leads)}`;
}

function personaInterests(leads) {
  const all = {}, conv = {};
  leads.forEach(l => { (personaOf(l).interests || []).forEach(it => { const k = it.trim(); if (!k) return; all[k] = (all[k] || 0) + 1; if (CONVERTED(l)) conv[k] = (conv[k] || 0) + 1; }); });
  const rows = Object.entries(all).map(([v, n]) => ({ v, n, conv: conv[v] || 0 })).sort((a, b) => b.n - a.n).slice(0, 12);
  if (!rows.length) return '';
  return `<div class="card mt"><h2>Motivations and interests</h2><p class="sub">What prospects say drives them, pulled from the calls. Useful as interest and messaging angles for ads.</p>
    <div class="chips">${rows.map(r => `<span class="chip-tag" data-tip="${r.conv} of ${r.n} converted">${esc(r.v)} <b class="muted">${r.n}</b></span>`).join('')}</div></div>`;
}

/* =====================================================================================
   lead-page cards: follow-up, persona, notes
   ===================================================================================== */
function leadFollowupCard(l) {
  const f = X.followupByLead[l.id];
  if (!f) return '';
  const st = fuState(f), due = dt(f.due_at);
  const map = { overdue: ['Overdue', 'crit'], today: ['Due today', 'warn'], upcoming: ['Upcoming', 'blue'], done: ['Done', 'good'], dismissed: ['Not needed', 'neutral'] };
  const [lbl, tone] = map[st] || ['Upcoming', 'blue'];
  return `<div class="card fu-lead ${st}"><div class="card-head"><div><h2>Next follow-up</h2><p class="sub">${due ? fmtDT(f.due_at) : 'No date'}${f.date_assumed ? ' · date assumed' : ''}${f.due_text ? ` · “${esc(f.due_text)}”` : ''}</p></div><span class="pill p-${tone === 'crit' ? 'fail' : tone === 'warn' ? 'major' : tone === 'good' ? 'pass' : tone === 'blue' ? 'blue' : 'neutral'}">${lbl}</span></div>
    <div style="font-size:14px"><b style="color:var(--s1)">Do:</b> ${esc(f.action || '—')}</div>
    <div class="small muted" style="margin-top:4px">Why: ${esc(f.reason || '—')}</div>
    ${fuAutoDone(f) ? `<div class="fu-auto" style="margin-top:8px">${ic('info', 'width="13" height="13"')} ${esc(f.auto_done_reason || 'Looks done from a new note')}</div>` : ''}
    <div class="row-actions" style="margin-top:12px">${(st === 'done' || st === 'dismissed') ? `<button class="btn" data-act="fuReopen" data-id="${l.id}">Reopen</button>` : `<button class="btn good" data-act="fuDone" data-id="${l.id}">Mark done</button><button class="btn" data-act="fuDismiss" data-id="${l.id}">Not needed</button><input type="date" class="fu-date" id="fud-${l.id}"><button class="btn" data-act="fuResched" data-id="${l.id}">Reschedule</button>`}</div></div>`;
}

function leadPersonaCard(l) {
  const j = D.journeys[l.id]; if (!j || !j.temperature) return '';
  const p = personaOf(l), reasons = (j.journey?.temperature_reasons || p.reasons || []).slice(0, 4);
  const kv = (a, b) => b ? `<dt>${a}</dt><dd>${esc(b)}</dd>` : '';
  return `<div class="card"><div class="card-head"><div><h2>Lead persona</h2><p class="sub">How ready this lead is, and who they are</p></div>${tempPill(j.temperature)}</div>
    ${reasons.length ? `<ul class="list-tight" style="margin-top:4px">${reasons.map(r => `<li><span>${ic(j.temperature === 'cold' ? 'alert' : 'check', `width="13" height="13" style="color:${j.temperature === 'cold' ? 'var(--crit)' : 'var(--good-ink)'};vertical-align:-1px"`)} ${esc(r)}</span></li>`).join('')}</ul>` : ''}
    <dl class="kv" style="margin-top:10px">${kv('Profession', p.profession)}${kv('Employment', p.employment ? empLabel(p.employment) : '')}${kv('Sector', p.work_type)}${kv('Can invest', p.investment_capacity)}${kv('Buying intent', p.buying_intent ? label(p.buying_intent) : '')}${kv('Decision', p.decision_role)}</dl>
    ${(p.interests || []).length ? `<div class="chips" style="margin-top:4px">${p.interests.map(i => `<span class="chip-tag">${esc(i)}</span>`).join('')}</div>` : ''}</div>`;
}

function leadNotesCard(l) {
  const notes = leadNotes(l);
  if (!notes.length) return '';
  return `<div class="card"><h2>Zoho notes</h2><p class="sub">What the team wrote after calls · newest first</p>
    <div class="notes">${notes.slice(0, 6).map(n => `<div class="note"><div class="small muted">${esc(n.by || 'Unknown')} · ${n.at ? fmtDate(n.at) : ''}</div><div style="font-size:13px;margin-top:2px">${esc(n.content || '')}</div></div>`).join('')}</div></div>`;
}

/* ---------------- handlers ---------------- */
function fuDateValue(id) { const v = document.getElementById('fud-' + id)?.value; if (!v) return null; return new Date(v + 'T10:00:00').toISOString(); }
const ACT3 = {
  fuTab: el => { S.fu.tab = el.dataset.t; S.fu.page = 0; render(); },
  fuPage: el => { S.fu.page += +el.dataset.d; render(); },
  async fuDone(el) { try { await api.setFollowUp(el.dataset.id, 'done'); toast('Marked done'); } catch (e) { toast(e.message); } },
  async fuDismiss(el) { try { await api.setFollowUp(el.dataset.id, 'dismissed'); toast('Marked not needed'); } catch (e) { toast(e.message); } },
  async fuReopen(el) { try { await api.setFollowUp(el.dataset.id, 'pending'); toast('Reopened'); } catch (e) { toast(e.message); } },
  async fuResched(el) { const due = fuDateValue(el.dataset.id); if (!due) { toast('Pick a date first'); return; } try { await api.setFollowUp(el.dataset.id, 'pending', due); toast('Rescheduled'); } catch (e) { toast(e.message); } },
};
const CHANGE3 = {
  fuCloser: t => { S.fu.closer = t.value; S.fu.page = 0; render(); },
  fuTemp: t => { S.fu.temp = t.value; S.fu.page = 0; render(); },
  fuSort: t => { S.fu.sort = t.value; render(); },
};
