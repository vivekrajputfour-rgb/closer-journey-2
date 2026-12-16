/* =====================================================================================
   views.js — every page of the dashboard. Views return HTML strings; clicks are handled
   centrally through data-act attributes (see main.js).
   ===================================================================================== */
const ICON = {
  overview:'<path d="M3 13h4v8H3zM10 8h4v13h-4zM17 3h4v18h-4z"/>',
  closers:'<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.6"/><path d="M16 14.2c2.9.2 5 2.6 5 5.8"/>',
  leads:'<path d="M4 6h16M4 12h16M4 18h10"/><circle cx="19" cy="18" r="2"/>',
  calls:'<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
  flags:'<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>', link:'<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  pipeline:'<path d="M4 6h6v4H4zM14 6h6v4h-6zM9 14h6v4H9zM7 10v2h10v-2M12 12v2"/>',
  rubric:'<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  check:'<path d="M5 12.5l4.5 4.5L19 7.5"/>', x:'<path d="M6 6l12 12M18 6L6 18"/>', alert:'<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17.5v.01"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>', up:'<path d="M12 19V5M6 11l6-6 6 6"/>', down:'<path d="M12 5v14M6 13l6 6 6-6"/>', flat:'<path d="M5 12h14"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon:'<path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z"/>', back:'<path d="M15 5l-7 7 7 7"/>', bulb:'<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.7.5 1 1.2 1 2.1h5c0-.9.3-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
  ext:'<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>', star:'<path d="M12 3l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 16.9 6.4 20l1.3-6.2L3 9.5l6.3-.7z"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  concerns:'<path d="M4 5h16v11H9l-5 4z"/><path d="M9 9h6M9 12h4"/>', train:'<path d="M12 3l9 5-9 5-9-5z"/><path d="M7 11v5c0 1.5 2.2 3 5 3s5-1.5 5-3v-5"/>'
};
const ic = (n, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${ICON[n]}</svg>`;

const S = { leads: { q: '', stage: '', bucket: '', source: '', momentum: '', cold: false, sort: 'last', dir: -1, page: 0 },
            calls: { q: '', status: '', verdict: '', outcome: '', page: 0 },
            flagTab: 'open', flagSev: '', openCalls: new Set(), detail: {}, loading: new Set(), ruleErr: '' };

/* ---------------- small components ---------------- */
const SEV = { critical: { cls: 'p-critical', label: 'Critical' }, major: { cls: 'p-major', label: 'Major' }, minor: { cls: 'p-minor', label: 'Minor' } };
const sevPill = s => `<span class="pill ${SEV[s]?.cls || 'p-neutral'}">${ic('alert')}${SEV[s]?.label || s}</span>`;
const verdictPill = v => !v ? '<span class="pill p-neutral">–</span>' : v === 'PASS' ? `<span class="pill p-pass">${ic('check')}Pass</span>` : `<span class="pill p-fail">${ic('x')}Fail</span>`;
const stagePill = s => !s ? '<span class="pill p-neutral">–</span>' : `<span class="pill ${s === 'lost' ? 'p-lost' : ['won','token_paid'].includes(s) ? 'p-won' : 'p-stage'}">${label(s)}</span>`;
const momPill = m => { if (!m) return '<span class="muted">–</span>'; const i = { rising: 'up', steady: 'flat', stalling: 'down', lost: 'down', won: 'up' }[m]; return `<span class="mom ${m}">${ic(i, 'width="14" height="14"')}${label(m)}</span>`; };
const scoreTone = (s, pass = D.rubric?.scoring?.pass_mark ?? 65) => s == null ? 'p-neutral' : s >= pass + 10 ? 'p-pass' : s >= pass ? 'p-blue' : s >= pass - 15 ? 'p-minor' : 'p-fail';
const scorePill = s => `<span class="pill ${scoreTone(s)}">${f0(s)}</span>`;
const avatar = n => `<span class="avatar">${esc(initials(n))}</span>`;
const kpi = (lbl, val, sub = '', unit = '') => `<div class="card kpi"><div class="lbl">${lbl}</div><div class="val">${val}<small>${unit}</small></div><div class="delta">${sub}</div></div>`;
const delta = (cur, prv, unit = '', invert = false, digits = 1) => {
  if (cur == null || prv == null) return '<span class="muted">no prior period</span>';
  const d = cur - prv; if (Math.abs(d) < 0.05) return '<span class="muted">no change vs prior</span>';
  const good = invert ? d < 0 : d > 0;
  return `<span class="${good ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${digits ? f1(Math.abs(d)) : f0(Math.abs(d))}${unit}</span> <span class="muted">vs prior period</span>`;
};
const empty = msg => `<div class="empty">${msg}</div>`;
const closerOptions = sel => `<option value="">All closers</option>` + D.closers.map(c => `<option value="${c.id}" ${sel === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');

function hbars(items, { max, fmt = f1, color = 'var(--s1)', mark } = {}) {
  max = max || Math.max(...items.map(i => i.value), 1);
  return `<div class="hbars">${items.map(i => `<div class="hbar ${i.href ? 'click' : ''}" ${i.href ? `data-go="${i.href}" style="cursor:pointer"` : ''} data-tip="${esc(i.tip || '')}">
    <span class="lab">${i.label}</span><span class="num">${fmt(i.value)}</span>
    <div class="track"><div class="fill" style="width:${Math.max(1, i.value / max * 100)}%;background:${i.color || color}"></div>${mark != null ? `<div style="position:absolute;top:-3px;bottom:-3px;left:${mark / max * 100}%;border-left:1px dashed var(--ink-3)"></div>` : ''}</div></div>`).join('')}</div>`;
}

function lineChart(points, { mark, yMin = 0, yMax = 100, h = 220, unit = '' } = {}) {
  if (points.length < 2) return empty('Not enough data in this period yet.');
  const W = 760, pad = { l: 34, r: 12, t: 10, b: 24 }, iw = W - pad.l - pad.r, ih = h - pad.t - pad.b;
  const x = i => pad.l + (points.length === 1 ? iw / 2 : i / (points.length - 1) * iw), y = v => pad.t + ih - (clamp01((v - yMin) / (yMax - yMin))) * ih;
  const ticks = [yMin, (yMin + yMax) / 2, yMax];
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const every = Math.ceil(points.length / 8);
  return `<div class="chart"><svg viewBox="0 0 ${W} ${h}" width="100%" role="img" aria-label="Trend chart">
    ${ticks.map(t => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}" stroke="var(--grid)"/><text x="${pad.l - 6}" y="${y(t) + 4}" text-anchor="end">${Math.round(t)}</text>`).join('')}
    ${mark != null ? `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(mark)}" y2="${y(mark)}" stroke="var(--ink-3)" stroke-dasharray="4 4"/><text x="${W - pad.r}" y="${y(mark) - 5}" text-anchor="end">pass ${mark}</text>` : ''}
    <path d="${path}" fill="none" stroke="var(--s1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    ${points.map((p, i) => `<g><circle cx="${x(i)}" cy="${y(p.v)}" r="${points.length > 40 ? 0 : 3}" fill="var(--surface)" stroke="var(--s1)" stroke-width="2"/>
      <rect x="${x(i) - iw / points.length / 2}" y="${pad.t}" width="${Math.max(8, iw / points.length)}" height="${ih}" fill="transparent" data-tip="<b>${esc(p.label)}</b><div class='row'><span>Avg score</span><span>${f1(p.v)}</span></div><div class='row'><span>Calls</span><span>${p.n}</span></div>"/></g>
      ${i % every === 0 ? `<text x="${x(i)}" y="${h - 6}" text-anchor="middle">${esc(p.label)}</text>` : ''}`).join('')}
  </svg></div>`;
}
const clamp01 = v => Math.max(0, Math.min(1, v));
function sparkline(vals) {
  if (vals.length < 2) return '';
  const W = 200, H = 46, mx = Math.max(...vals) + 3, mn = Math.min(...vals) - 3;
  const pts = vals.map((v, i) => `${(i / (vals.length - 1) * (W - 8) + 4).toFixed(1)},${(H - 6 - (v - mn) / (mx - mn || 1) * (H - 12)).toFixed(1)}`);
  return `<svg class="sparkline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="${pts.join(' ')}" fill="none" stroke="var(--s1)" stroke-width="2"/>${pts.map(p => `<circle cx="${p.split(',')[0]}" cy="${p.split(',')[1]}" r="3" fill="var(--surface)" stroke="var(--s1)" stroke-width="2"/>`).join('')}</svg>`;
}
function heatStyle(v) { // diverging around 7/10: red below, blue above, never green
  if (v == null) return 'class="cell na"';
  const d = v - 7, steps = d >= 1.5 ? ['--d-pos3', '#fff'] : d >= .5 ? ['--d-pos2', 'var(--heat-ink)'] : d > -.5 ? ['--d-mid', 'var(--ink)'] : d > -1.5 ? ['--d-neg2', 'var(--heat-ink)'] : ['--d-neg3', '#fff'];
  return `class="cell" style="background:var(${steps[0]});color:${steps[1]}"`;
}

/* =====================================================================================
   OVERVIEW
   ===================================================================================== */
function viewOverview() {
  const cs = scopedDone(), pv = prevDone(), n = cs.length;
  const avg = mean(cs.map(c => c.score)), pavg = mean(pv.map(c => c.score));
  const pass = n ? cs.filter(c => c.verdict === 'PASS').length / n : null;
  const leadsActive = new Set(scopedCalls().map(c => c.lead_id)).size;
  const flags = D.flags.filter(f => f.status === 'open' && (!F.closer || f.closer_id === F.closer));
  const crit = flags.filter(f => f.severity === 'critical').length;
  const waiting = D.calls.filter(c => ['queued', 'transcribing', 'transcribed', 'analyzing'].includes(c.status)).length;
  const lastRun = D.runs[0];

  // trend (daily, or weekly for long ranges)
  const weekly = F.range === 'all' || +F.range > 45, bucket = c => { const d = dt(c.called_at); if (weekly) { d.setDate(d.getDate() - d.getDay()); } return d.toISOString().slice(0, 10); };
  const m = new Map(); cs.forEach(c => { const k = bucket(c); (m.get(k) || m.set(k, []).get(k)).push(c.score); });
  const pts = [...m.entries()].sort().map(([k, a]) => ({ label: (weekly ? 'Wk ' : '') + fmtDate(k), v: mean(a), n: a.length }));

  // funnel
  const stages = STAGE_ORDER(), cnt = {};
  D.leads.forEach(l => { if (F.closer && !l.closer_ids?.includes(F.closer)) return; const j = D.journeys[l.id]; if (j) cnt[j.stage] = (cnt[j.stage] || 0) + 1; });
  const funnel = stages.filter(s => cnt[s]).map(s => ({ label: label(s), value: cnt[s], color: s === 'lost' ? 'var(--crit)' : ['won', 'token_paid'].includes(s) ? 'var(--good)' : 'var(--s1)', href: `#/leads?stage=${s}` }));

  // closers
  const board = D.closers.map(c => { const k = cs.filter(x => x.closer_id === c.id); return { c, n: k.length, avg: mean(k.map(x => x.score)) }; }).filter(x => x.n).sort((a, b) => b.avg - a.avg);

  // attention list
  const attention = D.leads.filter(l => (!F.closer || l.closer_ids?.includes(F.closer))).map(l => ({ l, j: D.journeys[l.id] })).filter(x => x.j && !['lost', 'won', 'token_paid'].includes(x.j.stage))
    .map(x => { const ds = daysAgo(x.l.last_call_at); const reasons = []; if (ds > 7) reasons.push(`No contact for ${Math.floor(ds)} days`); (x.j.journey?.risks || []).filter(r => !/No contact/.test(r)).slice(0, 1).forEach(r => reasons.push(r));
      const c = (X.callsByLead[x.l.id] || []).some(c => c.flag_count && D.flags.some(f => f.call_id === c.id && f.status === 'open' && f.severity === 'critical')); if (c) reasons.push('Open critical flag');
      return { ...x, reasons, w: (x.j.win_probability ?? 30) + (c ? 40 : 0) + (ds > 7 ? 15 : 0) }; })
    .filter(x => x.reasons.length).sort((a, b) => b.w - a.w).slice(0, 7);

  const outcomes = {}; cs.forEach(c => outcomes[c.outcome] = (outcomes[c.outcome] || 0) + 1);
  const outcomeBars = Object.entries(outcomes).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: esc(outcomeLabel(k)), value: v }));
  const feed = D.calls.filter(isDone).filter(c => !F.closer || c.closer_id === F.closer).sort((a, b) => String(b.analysed_at).localeCompare(String(a.analysed_at))).slice(0, 7);

  return `
  ${rubricBanner()}
  <div class="grid g-kpi">
    ${kpi('Calls analysed', f0(n), delta(n, pv.length || null, '', false, 0))}
    ${kpi('Average score', f1(avg), delta(avg, pavg), '/100')}
    ${kpi('Pass rate', pass == null ? '–' : Math.round(pass * 100), '', '%')}
    ${kpi('Leads contacted', f0(leadsActive), '<span class="muted">unique leads in period</span>')}
    ${kpi('Open flags', f0(flags.length), crit ? `<span class="down">${crit} critical</span>` : '<span class="muted">none critical</span>')}
    ${kpi('In pipeline', f0(waiting), `<span class="muted">${lastRun ? 'last run ' + rel(lastRun.started_at) : 'no runs yet'}</span>`)}
  </div>
  <div class="grid g-2-1 mt">
    <div class="card"><h2>Score trend</h2><p class="sub">Average call score per ${weekly ? 'week' : 'day'} · dashed line is the pass mark</p>${lineChart(pts, { mark: D.rubric?.scoring?.pass_mark, h: 300 })}</div>
    <div class="card"><h2>Where leads are now</h2><p class="sub">Current stage from each lead's journey</p>${funnel.length ? hbars(funnel, { fmt: f0 }) : empty('Journeys appear once calls are analysed.')}</div>
  </div>
  ${overviewCrmRow()}
  <div class="grid g-1-1 mt">
    <div class="card"><div class="card-head"><div><h2>Leads that need attention</h2><p class="sub">Going cold, open risks or critical flags · highest win chance first</p></div></div>
      ${attention.length ? `<div class="feed">${attention.map(x => `<div class="feed-item" data-go="#/lead/${x.l.id}">${avatar(leadName(x.l))}
        <div><b>${esc(leadName(x.l))}</b> <span class="muted small">· ${esc(x.l.closer_ids?.map(closerName).join(', '))}</span><div class="small muted">${esc(x.reasons.join(' · '))}</div></div>
        <div style="text-align:right">${stagePill(x.j.stage)}<div class="small muted" style="margin-top:4px">${x.j.win_probability != null ? x.j.win_probability + '% win' : ''}</div></div></div>`).join('')}</div>` : empty('Nothing needs attention right now.')}</div>
    <div class="card"><div class="card-head"><div><h2>Live activity</h2><p class="sub">Newest analysed calls · updates in real time</p></div><span class="ai-badge">LIVE</span></div>
      ${feed.length ? `<div class="feed">${feed.map(c => `<div class="feed-item" data-go="#/call/${c.id}">${avatar(closerName(c.closer_id))}
        <div><b>${esc(leadName(X.lead[c.lead_id]))}</b> <span class="muted small">· ${esc(closerName(c.closer_id))}</span><div class="small muted" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.summary || '')}</div></div>
        <div style="text-align:right">${scorePill(c.score)}<div class="small muted" style="margin-top:4px">${rel(c.analysed_at)}</div></div></div>`).join('')}</div>` : empty('No analysed calls yet.')}</div>
  </div>
  <div class="grid g-1-1 mt">
    <div class="card"><h2>Closer leaderboard</h2><p class="sub">Average score in period · dashed line is the pass mark</p>
      ${board.length ? hbars(board.map(b => ({ label: `${esc(b.c.name)} <span class="muted small">${b.n} calls</span>`, value: b.avg, href: `#/closer/${b.c.id}` })), { max: 100, mark: D.rubric?.scoring?.pass_mark }) : empty('No scored calls in this period.')}</div>
    <div class="card"><h2>Call outcomes</h2><p class="sub">What the analysed calls ended in</p>${outcomeBars.length ? hbars(outcomeBars, { fmt: f0 }) : empty('No data yet.')}</div>
  </div>`;
}
function overviewCrmRow() {
  const fn = crmFunnel(), ts = topicStats().slice(0, 6), total = fn.rows.reduce((a, r) => a + r.n, 0);
  const rows = fn.rows.map(r => ({ label: BUCKET[r.bucket].label, value: r.n, color: BUCKET[r.bucket].cls === 'lost' ? 'var(--crit)' : BUCKET[r.bucket].cls === 'won' ? 'var(--good)' : 'var(--s1)', href: `#/leads?bucket=${r.bucket}` }));
  return `<div class="grid g-1-1 mt">
    <div class="card"><h2>Zoho funnel</h2><p class="sub">Where leads sit in Zoho CRM${fn.unsynced ? ` · ${fn.unsynced} not synced yet` : ''}${fn.notIn ? ` · ${fn.notIn} not found in Zoho` : ''}${fn.unknown ? ` · ${fn.unknown} unmapped` : ''}</p>${total ? hbars(rows, { fmt: f0 }) : empty('Zoho stages appear after the first CRM sync.')}</div>
    <div class="card"><div class="card-head"><div><h2>Top concerns</h2><p class="sub">Most raised by prospects · share still unresolved</p></div><a class="btn" href="#/concerns">See all</a></div>${ts.length ? hbars(ts.map(s => ({ label: `${esc(topicName(s.topic))} <span class="muted small">${s.n}</span>`, value: s.badPct * 100, color: s.hard ? 'var(--crit)' : 'var(--s1)', href: `#/concern/${s.topic}` })), { max: 100, fmt: v => Math.round(v) + '%' }) : empty('No concerns captured yet.')}</div></div>`;
}
const outcomeLabel = id => (D.rubric?.outcomes || []).find(o => o.id === id)?.label || label(id);
function rubricBanner() {   // kept under the old name: every page calls it
  if (!D.loaded) return '';
  if (typeof trainBanner === 'function') { const b = trainBanner(); return b ? b.replace(/<a href="#\/rubric"/g, '<a href="#/train"') : ''; }
  return '';
}

/* =====================================================================================
   CLOSERS
   ===================================================================================== */
function viewClosers() {
  const cs = scopedDone(), by = {}; cs.forEach(c => (by[c.closer_id] ||= []).push(c));
  const rows = D.closers.map(cl => {
    const k = by[cl.id] || [], all = (X.callsByCloser[cl.id] || []);
    return { cl, n: k.length, avg: mean(k.map(c => c.score)), pass: k.length ? k.filter(c => c.verdict === 'PASS').length / k.length : null, leads: new Set(all.filter(inRange).map(c => c.lead_id)).size,
      flags: D.flags.filter(f => f.closer_id === cl.id && f.status === 'open').length };
  }).sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1));
  return `${rubricBanner()}<div class="agents-grid">${rows.map(r => `<div class="card agent-card" data-go="#/closer/${r.cl.id}">
      <div class="who">${avatar(r.cl.name)}<div>${esc(r.cl.name)}<div class="small muted" style="font-weight:400">${esc(r.cl.email)}</div></div></div>
      <div style="display:flex;align-items:baseline;gap:8px;margin-top:14px"><span class="big">${f1(r.avg)}</span><span class="muted">avg score</span><span style="margin-left:auto">${r.avg != null ? verdictPill(r.avg >= (D.rubric?.scoring?.pass_mark ?? 65) ? 'PASS' : 'FAIL') : ''}</span></div>
      <div class="stat-row"><div><b>${r.n}</b>calls</div><div><b>${r.leads}</b>leads</div><div><b>${r.pass == null ? '–' : Math.round(r.pass * 100) + '%'}</b>pass rate</div><div><b>${r.flags}</b>open flags</div></div></div>`).join('') || empty('No closers yet — they appear automatically from the Drive file owners once the first sync has run.')}</div>
  ${closersHeatmap(rows.filter(r => r.n))}`;
}

function closersHeatmap(rows) {
  const checks = D.rubric?.checks || []; if (!rows.length || !checks.length) return '';
  return `<div class="card mt"><h2>Skill heatmap</h2><p class="sub">Average score per check (0-${D.rubric.scoring.scale_max}) · blue is above a solid call (7), red is below</p><div class="tbl-wrap"><table class="heat"><thead><tr><th></th>${checks.map(c => `<th>${esc(c.name)}</th>`).join('')}</tr></thead><tbody>
  ${rows.map(r => `<tr><td class="agent">${esc(r.cl.name)}</td>${checks.map(ch => { const v = mean((X.callsByCloser[r.cl.id] || []).filter(c => inRange(c) && isDone(c)).map(c => c.check_scores?.[ch.id])); return `<td><div ${heatStyle(v)} data-tip="<b>${esc(r.cl.name)}</b><div class='row'><span>${esc(ch.name)}</span><span>${f1(v)}</span></div>">${v == null ? '–' : f1(v)}</div></td>`; }).join('')}</tr>`).join('')}</tbody></table></div></div>`;
}

function viewCloser(id) {
  const cl = X.closer[id]; if (!cl) return empty('Closer not found.');
  const all = (X.callsByCloser[id] || []), cs = all.filter(c => inRange(c) && isDone(c));
  const leads = [...new Set(all.map(c => c.lead_id))].map(i => X.lead[i]).filter(Boolean);
  const avg = mean(cs.map(c => c.score)), team = mean(D.calls.filter(c => inRange(c) && isDone(c)).map(c => c.score));
  const m = new Map(); cs.forEach(c => { const d = dt(c.called_at); d.setDate(d.getDate() - d.getDay()); const k = d.toISOString().slice(0, 10); (m.get(k) || m.set(k, []).get(k)).push(c.score); });
  const pts = [...m.entries()].sort().map(([k, a]) => ({ label: 'Wk ' + fmtDate(k), v: mean(a), n: a.length }));
  const fl = D.flags.filter(f => f.closer_id === id && f.status !== 'dismissed').sort((a, b) => ['critical', 'major', 'minor'].indexOf(a.severity) - ['critical', 'major', 'minor'].indexOf(b.severity)).slice(0, 6);
  const stageCount = {}; leads.forEach(l => { const j = D.journeys[l.id]; if (j) stageCount[j.stage] = (stageCount[j.stage] || 0) + 1; });
  const checkRows = checkMeansFor(id);
  return `<a class="back" href="#/closers">${ic('back', 'width="16" height="16"')} All closers</a>
  <div class="card"><div class="call-head">${avatar(cl.name)}<div><h2 style="font-size:20px;margin:0">${esc(cl.name)}</h2><div class="muted small">${esc(cl.email)} · ${leads.length} leads · ${all.length} recordings</div></div>
    <div style="margin-left:auto;text-align:right"><div class="score-big">${f1(avg)}</div><div class="small muted">team ${f1(team)}</div></div></div></div>
  <div class="grid g-1-1 mt">
    <div class="card"><h2>Strengths and weaknesses</h2><p class="sub">Average per check (out of 10) · marker shows the team average</p>${checkRows}</div>
    <div class="card"><h2>Score trend</h2><p class="sub">Weekly average</p>${lineChart(pts, { mark: D.rubric?.scoring?.pass_mark })}
      <h2 style="margin-top:18px">Lead stages</h2><p class="sub">Where this closer's leads currently are</p>${Object.keys(stageCount).length ? hbars(STAGE_ORDER().filter(s => stageCount[s]).map(s => ({ label: label(s), value: stageCount[s] })), { fmt: f0 }) : empty('No journeys yet.')}</div>
  </div>
  <div class="grid g-1-1 mt">
    <div class="card"><h2>Flags</h2><p class="sub">Open and confirmed guardrail breaches</p>${fl.length ? fl.map(flagCard).join('') : empty('No flags.')}</div>
    <div class="card"><h2>Leads</h2><p class="sub">Most recent first</p>${leadsTable(leads.sort((a, b) => String(b.last_call_at).localeCompare(String(a.last_call_at))).slice(0, 10), true)}</div>
  </div>`;
}
function checkMeansFor(id) {
  const rows = D.rubric?.checks || [];
  const mine = (X.callsByCloser[id] || []).filter(c => inRange(c) && isDone(c)), team = D.calls.filter(c => inRange(c) && isDone(c));
  const avg = (calls, cid) => mean(calls.map(c => c.check_scores?.[cid]));
  if (!rows.length || !mine.some(c => c.check_scores)) return empty('Per-check scores appear after the next analysis run.');
  return `<div class="cmp">${rows.map(ch => { const v = avg(mine, ch.id), t = avg(team, ch.id); return `<div class="cmp-row"><div class="top-line"><span>${esc(ch.name)}</span><b>${f1(v)}</b></div>
    <div class="track"><div class="fill" style="width:${(v || 0) * 10}%"></div>${t != null ? `<div class="mark" style="left:calc(${t * 10}% - 1px)"></div>` : ''}</div></div>`; }).join('')}</div>`;
}

/* =====================================================================================
   LEADS
   ===================================================================================== */
function leadsTable(list, compact = false) {
  if (!list.length) return empty('No leads match.');
  return `<div class="tbl-wrap"><table><thead><tr><th>Lead</th>${compact ? '' : '<th>Closer</th>'}<th class="num">Calls</th><th>Last call</th><th>Stage</th>${compact ? '' : '<th>Zoho</th>'}${compact ? '' : '<th>Source</th>'}<th>Momentum</th>${compact ? '' : '<th class="num">Win %</th><th class="num">Avg score</th>'}</tr></thead><tbody>
  ${list.map(l => { const j = D.journeys[l.id]; return `<tr class="click" data-go="#/lead/${l.id}"><td><div class="who">${avatar(leadName(l))}<div>${esc(leadName(l))}<div class="small muted" style="font-weight:400">${esc(leadSub(l))}</div></div></div></td>
    ${compact ? '' : `<td>${esc((l.closer_ids || []).map(closerName).join(', '))}</td>`}<td class="num">${l.call_count}</td><td>${rel(l.last_call_at)}</td><td>${stagePill(j?.stage)}</td>${compact ? '' : `<td>${l.crm_bucket ? bucketPill(l.crm_bucket, l.crm_status || '') : '<span class="muted small">–</span>'}</td>`}${compact ? '' : `<td class="small">${l.lead_source ? esc(l.lead_source) : '<span class="muted">–</span>'}</td>`}<td>${momPill(j?.momentum)}</td>
    ${compact ? '' : `<td class="num">${j?.win_probability ?? '–'}</td><td class="num">${l.avg_score != null ? scorePill(l.avg_score) : '–'}</td>`}</tr>`; }).join('')}</tbody></table></div>`;
}
function filteredLeads() {
  const q = S.leads.q.toLowerCase().replace(/\s+/g, ' ').trim();
  let list = D.leads.filter(l => (!F.closer || l.closer_ids?.includes(F.closer)) && (F.range === 'all' || !l.last_call_at || dt(l.last_call_at) >= rangeStart() || true));
  if (q) list = list.filter(l => (leadName(l) + ' ' + (l.phone || '')).toLowerCase().includes(q));
  if (S.leads.stage) list = list.filter(l => D.journeys[l.id]?.stage === S.leads.stage);
  if (S.leads.bucket) list = list.filter(l => l.crm_bucket === S.leads.bucket);
  if (S.leads.source) list = list.filter(l => sourceKey(l) === S.leads.source);
  if (S.leads.momentum) list = list.filter(l => D.journeys[l.id]?.momentum === S.leads.momentum);
  if (S.leads.cold) list = list.filter(l => daysAgo(l.last_call_at) > 7 && !['lost', 'won', 'token_paid'].includes(D.journeys[l.id]?.stage));
  const key = { last: l => l.last_call_at || '', calls: l => l.call_count, score: l => l.avg_score ?? -1, win: l => D.journeys[l.id]?.win_probability ?? -1, name: l => leadName(l).toLowerCase() }[S.leads.sort];
  return list.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0) * S.leads.dir);
}
function viewLeads(params) {
  if (params.stage !== undefined) { S.leads.stage = params.stage; S.leads.page = 0; }
  if (params.bucket !== undefined) { S.leads.bucket = params.bucket; S.leads.page = 0; }
  if (S.leads._sig !== location.hash) { S.leads._sig = location.hash; if (params.source !== undefined) { S.leads.source = params.source; S.leads.page = 0; } }
  const list = filteredLeads(), per = 40, pages = Math.max(1, Math.ceil(list.length / per)), pg = Math.min(S.leads.page, pages - 1);
  return `<div class="filters">
    <input type="search" id="leadQ" placeholder="Search name or phone…" value="${esc(S.leads.q)}">
    <select id="leadStage"><option value="">All stages</option>${STAGE_ORDER().map(s => `<option value="${s}" ${S.leads.stage === s ? 'selected' : ''}>${label(s)}</option>`).join('')}</select>
    <select id="leadBucket"><option value="">Any Zoho stage</option>${BUCKETS.filter(b => !['ignore'].includes(b.id)).map(b => `<option value="${b.id}" ${S.leads.bucket === b.id ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select>
    <select id="leadSource"><option value="">Any lead source</option>${sourceCounts().map(([s, n]) => `<option value="${esc(s)}" ${S.leads.source === s ? 'selected' : ''}>${esc(s)} (${n})</option>`).join('')}</select>
    <select id="leadMom"><option value="">Any momentum</option>${['rising', 'steady', 'stalling', 'lost', 'won'].map(s => `<option value="${s}" ${S.leads.momentum === s ? 'selected' : ''}>${label(s)}</option>`).join('')}</select>
    <button class="chip-btn ${S.leads.cold ? 'on' : ''}" data-act="toggleCold">Going cold (7d+)</button>
    <select id="leadSort"><option value="last" ${S.leads.sort === 'last' ? 'selected' : ''}>Sort: last call</option><option value="win" ${S.leads.sort === 'win' ? 'selected' : ''}>Sort: win chance</option><option value="score" ${S.leads.sort === 'score' ? 'selected' : ''}>Sort: avg score</option><option value="calls" ${S.leads.sort === 'calls' ? 'selected' : ''}>Sort: calls</option><option value="name" ${S.leads.sort === 'name' ? 'selected' : ''}>Sort: name</option></select>
    <span class="muted small" style="margin-left:auto">${list.length} leads</span></div>
  <div class="card">${leadsTable(list.slice(pg * per, pg * per + per))}
  <div class="pager"><span>Page ${pg + 1} of ${pages}</span><span><button class="btn" data-act="leadPage" data-d="-1" ${pg === 0 ? 'disabled' : ''}>Previous</button> <button class="btn" data-act="leadPage" data-d="1" ${pg >= pages - 1 ? 'disabled' : ''}>Next</button></span></div></div>`;
}

/* =====================================================================================
   LEAD JOURNEY
   ===================================================================================== */
function viewLead(id) {
  const l = X.lead[id]; if (!l) return empty('Lead not found — it may have been merged into another lead.');
  const j = D.journeys[id], jj = j?.journey || {}, calls = X.callsByLead[id] || [], done = calls.filter(isDone);
  const stages = STAGE_ORDER().filter(s => s !== 'lost' || j?.stage === 'lost'), cur = stages.indexOf(j?.stage);
  const reached = new Set((jj.timeline || []).map(t => t.stage_after));
  const stageBar = j ? `<div class="stagebar">${stages.map((s, i) => `<div class="st ${s === j.stage ? (s === 'lost' ? 'lost' : 'now') : (reached.has(s) || i < cur) && s !== 'lost' ? 'done' : ''}">${label(s)}</div>`).join('')}</div>` : '';
  const q = jj.qualification || [], facts = jj.facts || {};
  const commits = jj.commitments || [];
  const scores = done.map(c => c.score);
  return `<a class="back" href="#/leads">${ic('back', 'width="16" height="16"')} All leads</a>
  <div class="card"><div class="call-head">${avatar(leadName(l))}<div><h2 style="font-size:20px;margin:0">${esc(leadName(l))}</h2>
    <div class="meta"><span>${esc(leadSub(l))}</span><span>Closer <b>${esc((l.closer_ids || []).map(closerName).join(', '))}</b></span><span><b>${calls.length}</b> calls</span><span>${fmtDate(l.first_call_at)} → ${fmtDate(l.last_call_at)}</span>${facts.talk_minutes != null ? `<span><b>${f1(facts.talk_minutes)}</b> min talk time</span>` : ''}</div></div>
    <div style="margin-left:auto;display:flex;gap:18px;align-items:center">${j ? `<div style="text-align:right"><div class="small muted">Stage</div>${stagePill(j.stage)}</div><div style="text-align:right"><div class="small muted">Momentum</div>${momPill(j.momentum)}</div>
      <div style="text-align:right"><div class="small muted">Win chance</div><b>${j.win_probability ?? '–'}${j.win_probability != null ? '%' : ''}</b> ${j.win_probability != null ? `<span class="meter"><i style="width:${j.win_probability}%"></i></span>` : ''}</div>` : ''}</div></div>
    ${!l.phone ? `<div class="banner" style="margin:14px 0 0">This lead only has a saved contact name. <a href="#/unresolved" style="text-decoration:underline">Add the phone number</a> to merge it with the rest of the lead's history.</div>` : ''}</div>
  ${!j ? `<div class="card mt">${empty('The journey is being prepared — it appears as soon as the first call has been analysed.')}</div>` : ''}
  <div class="grid g-call mt">
    <div style="display:flex;flex-direction:column;gap:16px;min-width:0">
      ${j ? `<div class="card"><div class="card-head"><div><h2>Journey summary</h2><p class="sub">Updated ${rel(j.updated_at)} · ${j.model === 'rules' ? 'single call, no AI roll-up needed' : 'AI analysis across all calls'}</p></div><span class="ai-badge">${j.model === 'rules' ? 'RULES' : 'AI'}</span></div>
        <p class="headline" style="margin-bottom:16px">${esc(j.summary)}</p>${stageBar}</div>` : ''}
      <div class="card"><h2>Call timeline</h2><p class="sub">Every recorded call, oldest first. Open a call to read its transcript and scorecard.</p>
        <div class="tl">${calls.map((c, i) => callCard(c, i, calls[i - 1])).join('') || empty('No calls.')}</div></div>
    </div>
    <div style="display:flex;flex-direction:column;gap:16px;min-width:0">
      ${leadFollowupCard(l)}
      ${leadPersonaCard(l)}
      ${leadCrmCard(l)}
      ${leadNotesCard(l)}
      ${jj.next_best_action ? `<div class="callout"><h3>Next best action</h3><p>${esc(jj.next_best_action)}</p></div>` : ''}
      ${(jj.risks || []).length ? `<div class="card"><h2>Risks</h2><ul class="list-tight" style="margin-top:8px">${jj.risks.map(r => `<li><span>${ic('alert', 'width="14" height="14" style="color:var(--crit);vertical-align:-2px"')} ${esc(r)}</span></li>`).join('')}</ul></div>` : ''}
      ${leadConcernsCard(l, jj)}
      <div class="card"><h2>Commitments</h2><p class="sub">Promises made by either side</p>${commits.length ? `<ul class="list-tight">${commits.map(c => `<li><span><b>${label(c.owner)}</b>: ${esc(c.what)}${c.due ? `<div class="small muted">Due ${esc(c.due)}</div>` : ''}</span><span class="pill ${c.status === 'done' ? 'p-pass' : c.status === 'missed' ? 'p-fail' : 'p-neutral'}">${label(c.status)}</span></li>`).join('')}</ul>` : '<div class="muted small">None recorded.</div>'}</div>
      <div class="card"><h2>What we know about the lead</h2><p class="sub">Merged from all calls, latest value wins</p>${q.length ? `<dl class="kv">${q.map(x => `<dt>${esc(x.field)}</dt><dd>${esc(x.value)}</dd>`).join('')}</dl>` : '<div class="muted small">Nothing captured yet.</div>'}</div>
      ${(jj.buyer_signals?.positive?.length || jj.buyer_signals?.negative?.length) ? `<div class="card"><h2>Buying signals</h2><ul class="list-tight" style="margin-top:8px">${(jj.buyer_signals.positive || []).map(s => `<li><span>${ic('up', 'width="14" height="14" style="color:var(--good-ink);vertical-align:-2px"')} ${esc(s)}</span></li>`).join('')}${(jj.buyer_signals.negative || []).map(s => `<li><span>${ic('down', 'width="14" height="14" style="color:var(--crit-ink);vertical-align:-2px"')} ${esc(s)}</span></li>`).join('')}</ul></div>` : ''}
      ${scores.length > 1 ? `<div class="card"><h2>Closer score across calls</h2><p class="sub">${scores.map(f0).join(' → ')}${facts.score_trend != null ? ` · <b class="${facts.score_trend >= 0 ? 'up' : 'down'}">${facts.score_trend >= 0 ? '+' : ''}${f1(facts.score_trend)}</b>` : ''}</p>${sparkline(scores)}</div>` : ''}
      ${(jj.closer_coaching || []).length ? `<div class="card"><h2>Coaching for this lead</h2><ul class="list-tight" style="margin-top:8px">${jj.closer_coaching.map(t => `<li><span>${ic('bulb', 'width="14" height="14" style="vertical-align:-2px"')} ${esc(t)}</span></li>`).join('')}</ul></div>` : ''}
    </div></div>`;
}
function callCard(c, i, prev) {
  const gap = prev ? Math.round((dt(c.called_at) - dt(prev.called_at)) / DAY * 10) / 10 : null;
  const tone = !isDone(c) ? '' : c.score >= 75 ? 'good' : c.score >= 60 ? 'mid' : 'bad';
  const open = S.openCalls.has(c.id), d = S.detail[c.id], a = d?.analysis;
  const cc = X.concernsByCall?.[c.id] || [], objs = a?.objections || [], cms = a?.commitments || [];
  return `${gap != null ? `<div class="tl-gap">${gap < 1 ? 'same day' : gap + (gap === 1 ? ' day' : ' days') + ' later'}</div>` : ''}
  <div class="tl-item ${tone}"><div class="callcard"><div class="hd"><span class="when">Call ${i + 1} · ${fmtDT(c.called_at)}</span><span class="muted small">${esc(closerName(c.closer_id))} · ${mmss(c.duration_sec)}</span>
    <span style="margin-left:auto;display:flex;gap:6px;align-items:center">${c.status !== 'done' ? `<span class="pill p-neutral">${label(c.status)}</span>` : `${c.outcome ? `<span class="pill p-stage">${esc(outcomeLabel(c.outcome))}</span>` : ''}${scorePill(c.score)}${c.flag_count ? `<span class="pill p-major">${ic('alert')}${c.flag_count}</span>` : ''}`}</span></div>
    ${c.summary ? `<p>${esc(c.summary)}</p>` : `<p class="muted">${c.status === 'error' ? 'Processing failed: ' + esc(c.error || '') : 'Waiting to be transcribed and analysed…'}</p>`}
    ${[...(cc.length ? cc.map(k => `<span class="tag ${k.status === 'resolved' ? 'ok' : 'open'}">${k.status === 'resolved' ? '✓' : '!'} ${esc(topicName(k.topic))}</span>`) : objs.map(o => `<span class="tag ${o.handled ? 'ok' : 'open'}">${o.handled ? '✓' : '!'} ${esc(o.objection)}</span>`)), ...(a ? cms.map(m => `<span class="tag">${label(m.owner)}: ${esc(m.what)}</span>`) : [])].join('')}
    ${c.status === 'done' || c.status === 'transcribed' ? `<div class="more row-actions"><button class="btn" data-act="toggleCall" data-id="${c.id}">${open ? 'Hide' : 'Show'} transcript</button><a class="btn" href="#/call/${c.id}">Full scorecard</a>${c.drive_url && c.drive_url !== '#' ? `<a class="btn" href="${esc(c.drive_url)}" target="_blank" rel="noopener">Recording ${ic('ext', 'width="12" height="12"')}</a>` : ''}</div>` : ''}
    ${open ? (d ? `<div class="mini-transcript">${transcriptHtml(d.segments, a, false)}</div>` : '<div class="muted small" style="margin-top:10px">Loading transcript…</div>') : ''}</div></div>`;
}

/* =====================================================================================
   CALLS + CALL DETAIL
   ===================================================================================== */
function viewCalls(params) {
  const f = S.calls, q = f.q.toLowerCase();
  let list = scopedCalls();
  if (f.status) list = list.filter(c => c.status === f.status);
  if (f.verdict) list = list.filter(c => c.verdict === f.verdict);
  if (f.outcome) list = list.filter(c => c.outcome === f.outcome);
  if (q) list = list.filter(c => (leadName(X.lead[c.lead_id]) + ' ' + closerName(c.closer_id) + ' ' + (c.summary || '') + ' ' + (c.raw_contact || '')).toLowerCase().includes(q));
  list.sort((a, b) => String(b.called_at).localeCompare(String(a.called_at)));
  const per = 40, pages = Math.max(1, Math.ceil(list.length / per)), pg = Math.min(f.page, pages - 1);
  const outs = [...new Set(D.calls.map(c => c.outcome).filter(Boolean))];
  return `<div class="filters"><input type="search" id="callQ" placeholder="Search lead, closer or summary…" value="${esc(f.q)}">
    <select id="callStatus"><option value="">Any status</option>${['done', 'queued', 'transcribing', 'transcribed', 'analyzing', 'error', 'skipped'].map(s => `<option ${f.status === s ? 'selected' : ''} value="${s}">${label(s)}</option>`).join('')}</select>
    <select id="callVerdict"><option value="">Pass or fail</option><option value="PASS" ${f.verdict === 'PASS' ? 'selected' : ''}>Pass</option><option value="FAIL" ${f.verdict === 'FAIL' ? 'selected' : ''}>Fail</option></select>
    <select id="callOutcome"><option value="">Any outcome</option>${outs.map(o => `<option value="${o}" ${f.outcome === o ? 'selected' : ''}>${esc(outcomeLabel(o))}</option>`).join('')}</select><span class="muted small" style="margin-left:auto">${list.length} calls</span></div>
  <div class="card"><div class="tbl-wrap"><table><thead><tr><th>When</th><th>Lead</th><th>Closer</th><th>Outcome</th><th class="num">Duration</th><th class="num">Score</th><th>Result</th><th class="num">Flags</th></tr></thead><tbody>
  ${list.slice(pg * per, pg * per + per).map(c => `<tr class="click" data-go="#/call/${c.id}"><td>${fmtDT(c.called_at)}</td><td>${esc(leadName(X.lead[c.lead_id]))}</td><td>${esc(closerName(c.closer_id))}</td>
    <td>${c.status === 'done' ? esc(outcomeLabel(c.outcome)) : `<span class="pill p-neutral">${label(c.status)}</span>`}</td><td class="num">${mmss(c.duration_sec)}</td><td class="num">${c.score != null ? scorePill(c.score) : '–'}</td><td>${verdictPill(c.verdict)}</td><td class="num">${c.flag_count || ''}</td></tr>`).join('')}</tbody></table>
  ${list.length ? '' : empty('No calls match.')}</div><div class="pager"><span>Page ${pg + 1} of ${pages}</span><span><button class="btn" data-act="callPage" data-d="-1" ${pg === 0 ? 'disabled' : ''}>Previous</button> <button class="btn" data-act="callPage" data-d="1" ${pg >= pages - 1 ? 'disabled' : ''}>Next</button></span></div></div>`;
}
function transcriptHtml(segs, a, ids = true) {
  if (!segs?.length) return '<div class="muted small">No transcript.</div>';
  const cl = new Set(a?.closer_segment_ids || []), crit = new Set((a?.guardrails || []).map(g => g.evidence?.segment_id).filter(x => x != null));
  const ev = new Set((a?.checks || []).map(c => c.evidence?.segment_id).filter(x => x != null));
  return segs.map(s => { const who = s.speaker === 'closer' || cl.has(s.id) ? 'agent' : 'customer';
    return `<div class="seg-line ${who} ${crit.has(s.id) ? 'hit-crit' : ''} ${ev.has(s.id) ? 'hit-ev' : ''}" ${ids ? `id="seg-${s.id}"` : ''}><span class="ts">${mmss(s.start)}</span><div class="bubble"><span class="spk">${who === 'agent' ? 'Closer' : 'Prospect'}</span>${esc(s.text)}</div></div>`; }).join('');
}
function viewCall(id) {
  const c = X.call[id]; if (!c) return empty('Call not found.');
  const l = X.lead[c.lead_id], d = S.detail[id], a = d?.analysis;
  if (!d && !S.loading.has(id)) { S.loading.add(id); api.callDetail(id).then(r => { S.detail[id] = r; S.loading.delete(id); rerender(); }).catch(e => { S.loading.delete(id); S.detail[id] = { segments: [], analysis: null }; rerender(); console.error(e); }); }
  const sibs = X.callsByLead[c.lead_id] || [], idx = sibs.findIndex(x => x.id === id);
  const flags = X.flagsByCall[id] || [], pass = D.rubric?.scoring?.pass_mark ?? 65;
  const head = `<a class="back" href="#/lead/${c.lead_id}">${ic('back', 'width="16" height="16"')} ${esc(leadName(l))} journey</a>
  <div class="card"><div class="call-head"><div class="score-big">${f0(c.score)}</div><div><h2 style="font-size:18px;margin:0">${esc(leadName(l))} <span class="muted" style="font-weight:400">· call ${idx + 1} of ${sibs.length}</span></h2>
    <div class="meta"><span>${fmtDT(c.called_at)}</span><span>Closer <b>${esc(closerName(c.closer_id))}</b></span><span>${mmss(c.duration_sec)}</span>${c.language ? `<span>${esc(c.language)}</span>` : ''}${a ? `<span>Rubric ${esc(a.rubric_version)}</span><span>${esc(a.model)}</span>` : ''}</div>
    <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">${verdictPill(c.verdict)}${c.outcome ? `<span class="pill p-stage">${esc(outcomeLabel(c.outcome))}</span>` : ''}${a?.band ? `<span class="pill p-neutral">${esc(a.band)}</span>` : ''}</div></div>
    <div style="margin-left:auto" class="row-actions">${c.drive_url && c.drive_url !== '#' ? `<a class="btn" href="${esc(c.drive_url)}" target="_blank" rel="noopener">Open recording ${ic('ext', 'width="12" height="12"')}</a>` : ''}${c.status === 'done' ? `<button class="btn" data-act="reanalyse" data-id="${c.id}">${c.reanalyse ? 'Re-analysis queued' : 'Re-analyse'}</button>` : ''}</div></div>
    ${c.summary ? `<p class="headline" style="margin:16px 0 0">${esc(c.summary)}</p>` : ''}${c.status === 'error' ? `<div class="banner err" style="margin-top:14px">Processing failed at ${esc(c.error_stage || 'unknown')}: ${esc(c.error || '')}</div>` : ''}</div>`;
  if (!a) return head + `<div class="card mt">${empty(d ? (c.status === 'done' ? 'No analysis stored for this call.' : 'This call has not been analysed yet.') : 'Loading…')}</div>` + (d?.segments?.length ? `<div class="card mt"><h2>Transcript</h2><div class="transcript">${transcriptHtml(d.segments, null)}</div></div>` : '');
  const m = a.metrics || {};
  return head + `<div class="grid g-call mt">
    <div class="card sticky-col"><h2>Transcript</h2><p class="sub">${esc(d.asr || '')} · highlighted lines are guardrail evidence, dots mark scorecard evidence</p><div class="transcript" id="transcript">${transcriptHtml(d.segments, a)}</div></div>
    <div style="display:flex;flex-direction:column;gap:16px;min-width:0">
      ${callConcernsCard(id)}
      ${a.guardrails?.length ? `<div class="card"><h2>Guardrail breaches</h2><p class="sub">Each needs a human decision</p>${a.guardrails.map(g => { const fl = flags.find(f => f.guardrail_id === g.id); return `<div class="check"><div class="check-top">${sevPill(g.severity)}<span class="name">${esc(g.name)}</span>${fl ? `<span class="pill p-neutral">${label(fl.status)}</span>` : ''}</div>
        ${g.evidence?.quote ? `<div class="quote crit">“${esc(g.evidence.quote)}”</div>` : ''}<p>${esc(g.reasoning)}</p>${g.evidence?.segment_id != null ? `<span class="ev" data-act="goseg" data-seg="${g.evidence.segment_id}">Jump to line</span>` : ''}
        ${fl && fl.status === 'open' ? `<div class="row-actions" style="margin-top:8px"><button class="btn bad" data-act="flag" data-id="${fl.id}" data-st="confirmed">Confirm breach</button><button class="btn" data-act="flag" data-id="${fl.id}" data-st="dismissed">Dismiss</button></div>` : ''}</div>`; }).join('')}</div>` : ''}
      <div class="card"><h2>Scorecard</h2><p class="sub">Base ${f1(a.base_score)} · penalties applied for guardrails · pass mark ${pass}</p>${a.checks.map(ch => `<div class="check"><div class="check-top"><span class="name">${esc(ch.name)} <span class="muted small" style="font-weight:400">weight ${ch.weight}</span></span>
        <div class="bar-cell" style="min-width:90px"><div class="bar-track"><div class="bar-fill" style="width:${(ch.score ?? 0) * 10}%;background:${(ch.score ?? 10) < 5 ? 'var(--crit)' : (ch.score ?? 10) < 7 ? 'var(--warn)' : 'var(--s1)'}"></div></div></div><span class="sc">${ch.score == null ? 'N/A' : f1(ch.score)}</span></div>
        <p>${esc(ch.reasoning)}</p>${ch.evidence?.quote ? `<div class="quote">“${esc(ch.evidence.quote)}”</div>${ch.evidence.segment_id != null ? `<span class="ev" data-act="goseg" data-seg="${ch.evidence.segment_id}">Jump to line</span>` : ''}` : ''}</div>`).join('')}</div>
      <div class="card"><h2>Captured from the prospect</h2><div class="qual-grid">${Object.values(a.qualification || {}).map(q => `<div class="qual-row"><span class="${q.captured ? 'ok' : 'no'}">${ic(q.captured ? 'check' : 'x', 'width="16" height="16"')}</span><span>${esc(q.name)}${q.required ? ' <span class="muted small">(required)</span>' : ''}</span><span class="${q.value ? '' : 'muted'}">${esc(q.value || 'Not captured')}</span></div>`).join('')}</div></div>
      <div class="card"><h2>Commitments and next step</h2>
        <div style="margin-top:2px">${(a.commitments || []).map(m => `<span class="tag">${label(m.owner)}: ${esc(m.what)}${m.due ? ' · ' + esc(m.due) : ''}</span>`).join('')}</div>${a.next_step ? `<p style="margin-top:10px"><b>Next step:</b> ${esc(a.next_step)}</p>` : ''}</div>
      <div class="card"><h2>Coaching</h2><div class="ins-cols" style="grid-template-columns:1fr 1fr 1fr"><div><h3 class="up">Strengths</h3>${(a.strengths || []).map(s => `<div class="ins-item"><span>${esc(s)}</span></div>`).join('')}</div><div><h3 class="down">To improve</h3>${(a.weaknesses || []).map(s => `<div class="ins-item"><span>${esc(s)}</span></div>`).join('')}</div><div><h3>Try next time</h3>${(a.coaching || []).map(s => `<div class="ins-item"><span>${esc(s)}</span></div>`).join('')}</div></div></div>
      <div class="card"><h2>Conversation metrics</h2><div class="metric-grid"><div class="metric"><div class="lbl">Closer talk share</div><div class="v">${pct(m.closer_talk_ratio)}</div></div><div class="metric"><div class="lbl">Questions asked</div><div class="v">${m.closer_questions ?? '–'}</div></div><div class="metric"><div class="lbl">Dead air</div><div class="v">${m.dead_air_sec ?? '–'}s</div></div><div class="metric"><div class="lbl">Fields captured</div><div class="v">${pct(m.qualification_completeness)}</div></div></div></div>
    </div></div>`;
}

/* =====================================================================================
   FLAGS
   ===================================================================================== */
function flagCard(f) {
  const call = X.call[f.call_id];
  return `<div class="flag-card"><div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${sevPill(f.severity)}<b>${esc(f.name || label(f.guardrail_id))}</b><span class="muted small">· ${esc(closerName(f.closer_id))} · ${esc(leadName(X.lead[f.lead_id]))} · ${fmtDT(call?.called_at)}</span></div>
    ${f.quote ? `<div class="quote crit">“${esc(f.quote)}”</div>` : ''}<div class="small muted">${esc(f.reasoning || '')}</div>${f.status !== 'open' ? `<div class="small muted" style="margin-top:4px">${label(f.status)}${f.reviewed_by ? ' by ' + esc(f.reviewed_by) : ''}</div>` : ''}</div>
    <div class="flag-actions"><a class="btn" href="#/call/${f.call_id}">Open call</a>${f.status === 'open' ? `<button class="btn bad" data-act="flag" data-id="${f.id}" data-st="confirmed">Confirm</button><button class="btn" data-act="flag" data-id="${f.id}" data-st="dismissed">Dismiss</button>` : `<button class="btn" data-act="flag" data-id="${f.id}" data-st="open">Reopen</button>`}</div></div>`;
}
function viewFlags() {
  let list = D.flags.filter(f => (!F.closer || f.closer_id === F.closer) && f.status === S.flagTab && (!S.flagSev || f.severity === S.flagSev));
  list.sort((a, b) => ['critical', 'major', 'minor'].indexOf(a.severity) - ['critical', 'major', 'minor'].indexOf(b.severity) || String(b.created_at).localeCompare(String(a.created_at)));
  const cnt = s => D.flags.filter(f => f.status === s && (!F.closer || f.closer_id === F.closer)).length;
  return `<div class="tabs">${['open', 'confirmed', 'dismissed'].map(t => `<button class="${S.flagTab === t ? 'on' : ''}" data-act="flagTab" data-t="${t}">${label(t)} (${cnt(t)})</button>`).join('')}</div>
  <div class="filters">${['', 'critical', 'major', 'minor'].map(s => `<button class="chip-btn ${S.flagSev === s ? 'on' : ''}" data-act="flagSev" data-s="${s}">${s ? label(s) : 'All severities'}</button>`).join('')}</div>
  <div class="card">${list.length ? list.slice(0, 60).map(flagCard).join('') : empty('Nothing here.')}</div>`;
}

/* =====================================================================================
   UNRESOLVED CONTACTS
   ===================================================================================== */
function viewUnresolved() {
  const list = D.leads.filter(l => !l.phone && !/^unknown caller/i.test(l.name || '') ).sort((a, b) => b.call_count - a.call_count);
  const unknown = D.leads.filter(l => !l.phone && /^unknown caller/i.test(l.name || '')).length;
  return `<div class="banner" style="background:var(--s1-soft);border-color:transparent;color:var(--ink)">Some recordings are named after a contact saved in the closer's phone instead of a number. Enter the phone number once and every past and future call from that contact joins the right lead.</div>
  <div class="card"><h2>${list.length} contacts waiting for a phone number</h2><p class="sub">${unknown ? `${unknown} more are "Unknown caller" recordings with no number or name; they cannot be linked.` : 'Most calls per contact first.'}</p>
  ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Saved contact name</th><th>Closer</th><th class="num">Calls</th><th>Last call</th><th>Phone number</th></tr></thead><tbody>${list.map(l => `<tr><td><a href="#/lead/${l.id}"><b>${esc(l.name)}</b></a></td><td>${esc((l.closer_ids || []).map(closerName).join(', '))}</td><td class="num">${l.call_count}</td><td>${rel(l.last_call_at)}</td>
    <td><span class="row-actions"><input class="phone" type="tel" inputmode="numeric" placeholder="10-digit mobile" id="ph-${l.id}"><button class="btn primary" data-act="link" data-id="${l.id}">Link</button></span></td></tr>`).join('')}</tbody></table></div>` : empty('Every lead has a phone number.')}</div>`;
}

/* =====================================================================================
   PIPELINE
   ===================================================================================== */
function viewPipeline() {
  const by = {}; D.calls.forEach(c => by[c.status] = (by[c.status] || 0) + 1);
  const order = ['queued', 'transcribing', 'transcribed', 'analyzing', 'done', 'error', 'skipped'], total = D.calls.length || 1;
  const errs = D.calls.filter(c => c.status === 'error'), re = D.calls.filter(c => c.reanalyse).length;
  return `<div class="grid g-kpi" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">${order.map(s => `<div class="card kpi"><div class="lbl">${label(s)}</div><div class="val" style="${s === 'error' && by[s] ? 'color:var(--crit-ink)' : ''}">${f0(by[s] || 0)}</div></div>`).join('')}</div>
  <div class="card mt"><h2>Progress</h2><p class="sub">${f0(by.done || 0)} of ${f0(total)} recordings analysed${re ? ` · ${re} queued for re-analysis` : ''}</p><div class="bar-track" style="height:10px"><div class="bar-fill" style="width:${(by.done || 0) / total * 100}%"></div></div></div>
  <div class="grid g-1-1 mt">
    <div class="card"><div class="card-head"><div><h2>Errors</h2><p class="sub">Failed after 3 attempts</p></div>${errs.length ? `<button class="btn" data-act="retry">Retry all</button>` : ''}</div>
      ${errs.length ? `<ul class="list-tight">${errs.slice(0, 12).map(c => `<li><span><a href="#/call/${c.id}">${esc(c.file_name)}</a><div class="small muted">${esc(c.error_stage || '')}: ${esc(c.error || '')}</div></span><span class="muted small">${rel(c.updated_at)}</span></li>`).join('')}</ul>` : empty('No errors.')}</div>
    <div class="card"><h2>Recent worker runs</h2><p class="sub">Sync and analysis run on GitHub Actions; transcription runs on a free Kaggle GPU</p>
      ${D.runs.length ? `<div class="tbl-wrap"><table><thead><tr><th>Stage</th><th>Host</th><th>Started</th><th class="num">Done</th><th class="num">Errors</th><th>Note</th></tr></thead><tbody>${D.runs.slice(0, 12).map(r => `<tr><td>${label(r.stage)}</td><td class="small">${esc(r.host || '')}</td><td>${rel(r.started_at)}</td><td class="num">${r.processed}</td><td class="num ${r.errors ? 'down' : ''}">${r.errors}</td><td class="small muted">${esc(r.note || (r.finished_at ? '' : 'running…'))}</td></tr>`).join('')}</tbody></table></div>` : empty('No worker has run yet.')}</div></div>`;
}
