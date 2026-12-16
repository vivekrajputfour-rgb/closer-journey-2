/* =====================================================================================
   reports.js — (1) Lead sources: call quality and funnel result per Zoho "Franchise Lead Source"
                (2) Weekly closer reports: two A4 pages per closer, print to PDF from the browser
   ===================================================================================== */
ICON.reports = '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>';
ICON.sources = '<path d="M4 20V11M10 20V5M16 20v-6M22 20H2"/>';

/* =====================================================================================
   LEAD SOURCES
   ===================================================================================== */
const MEETING_PLUS = new Set(['meeting_set', 'meeting_successful', 'meeting_failed', 'negotiation', 'token_received', 'won']);
const WON_SET = new Set(['token_received', 'won']);
const sourceKey = l => l.lead_source || (l.crm_bucket === 'not_in_crm' ? '(Not in Zoho)' : l.crm_synced_at ? '(No source in Zoho)' : '(Not synced yet)');
const sourceCounts = () => { const m = {}; D.leads.forEach(l => { const k = sourceKey(l); m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };

function sourceStats() {
  const calls = scopedCalls(), leadIds = new Set(calls.map(c => c.lead_id).filter(Boolean));
  const by = {};
  for (const id of leadIds) {
    const l = X.lead[id]; if (!l) continue;
    const k = sourceKey(l); (by[k] ||= { source: k, leads: [], calls: [], done: [] });
    by[k].leads.push(l);
  }
  for (const c of calls) { const l = X.lead[c.lead_id]; if (!l) continue; const s = by[sourceKey(l)]; s.calls.push(c); if (isDone(c)) s.done.push(c); }
  return Object.values(by).map(s => {
    const inCrm = s.leads.filter(l => l.crm_bucket && l.crm_bucket !== 'not_in_crm');
    const n = inCrm.length || null;
    const share = set => n ? inCrm.filter(l => set(l.crm_bucket)).length / n : null;
    const reasons = {}; s.leads.forEach(l => { if (l.crm_bucket === 'dead' && l.crm_drop_reason) reasons[l.crm_drop_reason] = (reasons[l.crm_drop_reason] || 0) + 1; });
    return { ...s, inCrm: inCrm.length, avgScore: mean(s.done.map(c => c.score)), win: mean(s.leads.map(l => D.journeys[l.id]?.win_probability)),
             meet: share(b => MEETING_PLUS.has(b)), won: share(b => WON_SET.has(b)), dead: share(b => b === 'dead'),
             callsPer: s.leads.length ? s.calls.length / s.leads.length : null,
             reasons: Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 2) };
  }).sort((a, b) => b.leads.length - a.leads.length);
}
const rateCell = (v, good) => v == null ? '<span class="muted small">–</span>' : `<div class="rate"><b>${pctOf(v)}</b><span class="meter"><i style="width:${Math.round(v * 100)}%;background:${good ? 'var(--good)' : 'var(--serious)'}"></i></span></div>`;

function viewSources() {
  const rows = sourceStats();
  const unsynced = D.leads.filter(l => l.phone && !l.crm_synced_at).length;
  if (!rows.length) return empty('No leads with calls in this period yet.');
  const total = rows.reduce((s, r) => s + r.leads.length, 0);
  return `<div class="banner info" style="margin-bottom:16px">Each lead takes its <b>Franchise Lead Source</b> from Zoho (matched by phone number). Funnel percentages use each lead's <b>current Zoho stage</b>, counted over leads that exist in Zoho. Use the range and closer filters above to compare periods or closers.${unsynced ? ` <b>${unsynced}</b> leads have not been synced from Zoho yet; they appear as "(Not synced yet)".` : ''}</div>
  <div class="card"><div class="card-head"><div><h2>Source quality</h2><p class="sub">${f0(total)} leads with calls in this period. Click a row to see the leads.</p></div></div>
    <div class="tbl-wrap"><table><thead><tr><th>Franchise lead source</th><th class="num">Leads</th><th class="num">Calls</th><th class="num">Calls / lead</th><th class="num">Avg call score</th><th class="num">Avg win chance</th><th>Meeting set or later</th><th>Token / won</th><th>Dead</th><th>Top drop-out reasons</th></tr></thead><tbody>
    ${rows.map(r => `<tr class="click" data-go="#/leads?source=${encodeURIComponent(r.source)}"><td><b>${esc(r.source)}</b></td><td class="num">${r.leads.length}</td><td class="num">${r.calls.length}</td><td class="num">${f1(r.callsPer)}</td>
      <td class="num">${r.avgScore != null ? scorePill(r.avgScore) : '–'}</td><td class="num">${r.win != null ? f0(r.win) + '%' : '–'}</td>
      <td>${rateCell(r.meet, true)}</td><td>${rateCell(r.won, true)}</td><td>${rateCell(r.dead, false)}</td>
      <td class="small">${r.reasons.length ? r.reasons.map(([t, n]) => `${esc(t)} <span class="muted">(${n})</span>`).join('<br>') : '<span class="muted">–</span>'}</td></tr>`).join('')}
    </tbody></table></div></div>
  <div class="card mt"><h2>How to read this</h2><ul class="list-tight" style="margin-top:8px">
    <li><span><b>Avg call score</b> is how well closers handled calls from this source. A low score on a good source means a coaching problem; a low score on a weak source may simply be hard prospects.</span></li>
    <li><span><b>Meeting set or later</b> and <b>Token / won</b> show how far leads from the source travelled in Zoho. A source with many leads but a high <b>Dead</b> share is low quality.</span></li>
    <li><span>Small sources (a handful of leads) swing a lot. Judge a source once it has 20 or more leads.</span></li></ul></div>`;
}

/* =====================================================================================
   WEEKLY CLOSER REPORTS
   ===================================================================================== */
const RPT = { week: null, closer: 'all', an: {}, loading: false, err: '' };
const WEEK = 7 * DAY;
const mondayOf = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
const weekOptions = () => { const cur = mondayOf(Date.now()); return Array.from({ length: 12 }, (_, i) => cur - i * WEEK); };
const dShort = t => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const weekLabel = s => `${dShort(s)} – ${dShort(s + 6 * DAY)} ${new Date(s + 6 * DAY).getFullYear()}`;
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const dayName = t => new Date(t).toLocaleDateString('en-IN', { weekday: 'short' });

function reportData(closerId, ws) {
  const we = ws + WEEK, ts = c => dt(c.called_at)?.getTime();
  const mine = D.calls.filter(c => c.closer_id === closerId && isDone(c) && c.called_at);
  const cur = mine.filter(c => ts(c) >= ws && ts(c) < we), prv = mine.filter(c => ts(c) >= ws - WEEK && ts(c) < ws);
  const ids = new Set(cur.map(c => c.id));
  const checks = (D.rubric?.checks || []).map(ch => ({ ...ch, avg: mean(cur.map(c => c.check_scores?.[ch.id])), prev: mean(prv.map(c => c.check_scores?.[ch.id])) })).filter(c => c.avg != null);
  const byAvg = [...checks].sort((a, b) => b.avg - a.avg);
  const byScore = [...cur].sort((a, b) => b.score - a.score);
  const days = Array.from({ length: 7 }, (_, i) => { const s = ws + i * DAY, cs = cur.filter(c => ts(c) >= s && ts(c) < s + DAY); return { t: s, n: cs.length, avg: mean(cs.map(c => c.score)) }; });
  const open = D.concerns.filter(k => ids.has(k.call_id) && k.status !== 'resolved');
  const byTopic = {}; open.forEach(k => (byTopic[k.topic] ||= []).push(k));
  const concerns = Object.entries(byTopic).map(([topic, arr]) => ({ topic, arr, label: X.topic[topic]?.title || arr[0].topic_label || label(topic) })).sort((a, b) => b.arr.length - a.arr.length);
  const raised = D.concerns.filter(k => ids.has(k.call_id));
  // forward-looking: this closer's current active leads, hot leads to chase, and follow-up discipline
  const active = D.leads.filter(l => (l.closer_ids || []).includes(closerId) && D.journeys[l.id] && !['won', 'dead', 'token_received', 'ignore'].includes(l.crm_bucket) && !['won', 'lost', 'token_paid'].includes(D.journeys[l.id]?.stage));
  const hot = active.filter(l => D.journeys[l.id]?.temperature === 'hot').sort((a, b) => (D.journeys[b.id]?.win_probability ?? 0) - (D.journeys[a.id]?.win_probability ?? 0));
  const tempMix = { hot: hot.length, warm: active.filter(l => D.journeys[l.id]?.temperature === 'warm').length, cold: active.filter(l => D.journeys[l.id]?.temperature === 'cold').length };
  const pastDue = D.followups.filter(f => f.closer_id === closerId && dt(f.due_at) && dt(f.due_at).getTime() < Date.now());
  const fuDone = pastDue.filter(f => f.status === 'done' || f.auto_status === 'done_auto').length;
  return { closerId, ws, cur, prv, checks, strong: byAvg.slice(0, 3), weak: byAvg.slice(-3).reverse().filter(c => !byAvg.slice(0, 3).includes(c) || byAvg.length <= 3), byScore, days, concerns,
           raised: raised.length, resolved: raised.filter(k => k.status === 'resolved').length,
           flags: D.flags.filter(f => ids.has(f.call_id)).sort((a, b) => ['critical', 'major', 'minor'].indexOf(a.severity) - ['critical', 'major', 'minor'].indexOf(b.severity)),
           avg: mean(cur.map(c => c.score)), prevAvg: mean(prv.map(c => c.score)), pass: cur.length ? cur.filter(c => c.verdict === 'PASS').length / cur.length : null,
           leads: new Set(cur.map(c => c.lead_id)).size, minutes: cur.reduce((s, c) => s + (c.duration_sec || 0), 0) / 60,
           hot, tempMix, active: active.length, fuPast: pastDue.length, fuDone, fuRate: pastDue.length ? fuDone / pastDue.length : null };
}

function reportVerdict(r, name) {
  if (!r.cur.length) return `No calls were analysed for ${name} this week.`;
  const up = (r.avg != null && r.prevAvg != null) ? r.avg - r.prevAvg : null;
  const head = r.avg >= 78 ? 'Excellent week' : r.avg >= 68 ? 'Solid week' : r.avg >= 58 ? 'Mixed week' : 'Tough week';
  const parts = [];
  if (up != null && Math.abs(up) >= 2) parts.push(`average ${up > 0 ? 'up' : 'down'} ${f1(Math.abs(up))}`);
  if (r.pass != null) parts.push(`${pctOf(r.pass)} of calls passed`);
  if (r.flags.length) parts.push(`${r.flags.length} guardrail flag${r.flags.length > 1 ? 's' : ''}`);
  if (r.fuRate != null && r.fuPast >= 2) parts.push(`${pctOf(r.fuRate)} of due follow-ups done`);
  if (r.hot.length) parts.push(`${r.hot.length} hot lead${r.hot.length > 1 ? 's' : ''} to chase`);
  const focus = r.weak[0]?.name;
  return `<b>${head}.</b> ${parts.join(' · ')}.${focus ? ` This week's focus: <b>${esc(focus)}</b>.` : ''}`;
}

function neededAnalyses(ws, closerIds) { return closerIds.flatMap(id => reportData(id, ws).cur.map(c => c.id)).filter(id => !(id in RPT.an)); }
async function loadReportAnalyses(ws, closerIds) {
  const need = neededAnalyses(ws, closerIds); if (!need.length || RPT.loading) return;
  RPT.loading = true; RPT.err = '';
  try { const got = await api.analysesFor(need); need.forEach(id => RPT.an[id] = got[id] || null); }
  catch (e) { RPT.err = e.message; need.forEach(id => RPT.an[id] = null); }
  RPT.loading = false; render();
}

const arrow = (cur, prv, inv = false) => cur == null || prv == null || Math.abs(cur - prv) < .05 ? '' : `<span class="${(cur > prv) !== inv ? 'rup' : 'rdn'}">${cur > prv ? '▲' : '▼'} ${f1(Math.abs(cur - prv))}</span>`;
const callRef = c => `${esc(leadName(X.lead[c.lead_id]))} · ${dShort(c.called_at)} · score ${f0(c.score)}`;

function reportCloserPages(r) {
  const cl = X.closer[r.closerId], A = id => RPT.an[id];
  const header = pg => `<div class="rp-head"><div><div class="rp-brand">Burger Singh · Franchise sales</div><h1>${esc(cl?.name || 'Closer')}: weekly call review</h1></div>
    <div class="rp-meta"><b>${weekLabel(r.ws)}</b><span>Page ${pg} of 2</span></div></div>`;
  if (!r.cur.length) return `<section class="rp-page">${header(1)}<div class="rp-none">No analysed calls for ${esc(cl?.name || 'this closer')} in this week.</div></section>`;

  const best = r.byScore[0], worst = r.byScore.length > 1 ? r.byScore[r.byScore.length - 1] : null;
  const top3 = r.byScore.slice(0, 3), bot3 = [...r.byScore].reverse().slice(0, 3).filter(c => c !== best || r.byScore.length === 1);
  const good = top3.map(c => ({ c, t: (A(c.id)?.strengths || [])[0] })).filter(x => x.t);
  const bad = bot3.map(c => ({ c, t: (A(c.id)?.weaknesses || [])[0] })).filter(x => x.t && x.c !== best);
  const checkRow = ch => `<div class="rp-chk"><span class="n">${esc(ch.name)}</span><span class="bar"><i style="width:${Math.round(ch.avg * 10)}%;background:${ch.avg >= 7 ? '#0aac23' : ch.avg >= 5.5 ? '#fbb315' : '#dc3c3d'}"></i></span><b>${f1(ch.avg)}</b><span class="d">${arrow(ch.avg, ch.prev)}</span></div>`;
  const maxN = Math.max(...r.days.map(d => d.n), 1);
  const chart = `<div class="rp-days">${r.days.map(d => `<div class="dcol"><div class="bars">${d.n ? `<i style="height:${Math.max(6, (d.avg || 0))}%;background:${d.avg >= 75 ? '#0aac23' : d.avg >= 60 ? '#257de0' : '#dc3c3d'}"></i>` : ''}</div><b>${d.n ? f0(d.avg) : '–'}</b><span>${dayName(d.t)}</span><em>${d.n} call${d.n === 1 ? '' : 's'}</em></div>`).join('')}</div>`;
  const kp = (l, v, s) => `<div class="rp-kpi"><span>${l}</span><b>${v}</b><em>${s || '&nbsp;'}</em></div>`;
  const crit = r.flags.filter(f => f.severity === 'critical').length;

  const ev = (q, reason) => q ? `<blockquote>“${esc(clip(q, 170))}”</blockquote>${reason ? `<p class="why">${esc(clip(reason, 200))}</p>` : ''}` : '';
  const bestA = A(best.id), worstA = worst && A(worst.id);
  const bestCheck = (bestA?.checks || []).filter(x => x.evidence?.quote).sort((a, b) => b.score - a.score)[0];
  const worstBreach = (worstA?.guardrails || []).filter(g => g.evidence?.quote)[0];
  const worstCheck = (worstA?.checks || []).filter(x => x.evidence?.quote).sort((a, b) => a.score - b.score)[0];
  const tips = []; [...r.byScore].reverse().slice(0, 5).forEach(c => (A(c.id)?.coaching || []).forEach(t => { if (!tips.some(x => x.slice(0, 30).toLowerCase() === t.slice(0, 30).toLowerCase())) tips.push(t); }));
  const weak = r.weak.length ? r.weak : [];
  const callBox = (tone, title, c, a, bullets, quoteHtml) => `<div class="rp-box ${tone}"><h3>${title}</h3><div class="ref">${callRef(c)}</div>
    <p>${esc(clip(a?.summary || c.summary, 260))}</p>${bullets.length ? `<ul>${bullets.map(b => `<li>${esc(clip(b, 150))}</li>`).join('')}</ul>` : ''}${quoteHtml}</div>`;

  return `<section class="rp-page">${header(1)}
    <div class="rp-verdict">${reportVerdict(r, (cl?.name || '').split(' ')[0])}</div>
    <div class="rp-kpis six">${kp('Calls analysed', r.cur.length, `${r.leads} lead${r.leads === 1 ? '' : 's'} · ${f1(r.minutes / 60)} h talk`)}
      ${kp('Average score', f1(r.avg), arrow(r.avg, r.prevAvg) ? arrow(r.avg, r.prevAvg) + ' vs last wk' : 'no prior week')}
      ${kp('Pass rate', pctOf(r.pass), `pass mark ${D.rubric?.scoring?.pass_mark ?? 65}`)}
      ${kp('Guardrail flags', r.flags.length, crit ? `${crit} critical` : 'none critical')}
      ${kp('Follow-ups on time', r.fuRate == null ? '–' : pctOf(r.fuRate), r.fuPast ? `${r.fuDone} of ${r.fuPast} due` : 'none due yet')}
      ${kp('Hot leads now', r.hot.length, `${r.tempMix.warm} warm · ${r.tempMix.cold} cold`)}</div>
    <h2>Score by day</h2>${chart}
    <div class="rp-two"><div><h2>Where ${esc((cl?.name || '').split(' ')[0])} is strongest</h2>${r.strong.map(checkRow).join('') || '<p class="muted">–</p>'}</div>
      <div><h2>Lowest-scoring areas</h2>${weak.map(checkRow).join('') || '<p class="muted">–</p>'}</div></div>
    <div class="rp-two"><div><h2>What went well</h2><ul class="rp-list good">${good.map(x => `<li>${esc(clip(x.t, 150))}<em>${callRef(x.c)}</em></li>`).join('') || '<li class="muted">No written strengths yet for this week.</li>'}</ul></div>
      <div><h2>What needs work</h2><ul class="rp-list bad">${bad.map(x => `<li>${esc(clip(x.t, 150))}<em>${callRef(x.c)}</em></li>`).join('') || '<li class="muted">No written weaknesses yet for this week.</li>'}</ul></div></div>
    <h2>Calls this week</h2>
    <table class="rp-tbl"><thead><tr><th>Date</th><th>Lead</th><th>Score</th><th>Result</th><th>Outcome</th><th>Zoho stage</th></tr></thead><tbody>
    ${[...r.cur].sort((a, b) => String(a.called_at).localeCompare(String(b.called_at))).slice(0, 9).map(c => { const l = X.lead[c.lead_id]; return `<tr><td>${dShort(c.called_at)}</td><td>${esc(clip(leadName(l), 30))}</td><td><b>${f0(c.score)}</b></td><td>${c.verdict === 'PASS' ? 'Pass' : 'Fail'}</td><td>${esc(label(c.outcome))}</td><td>${esc(l?.crm_bucket ? (BUCKET[l.crm_bucket]?.label || label(l.crm_bucket)) : '–')}</td></tr>`; }).join('')}</tbody></table>
    ${r.cur.length > 9 ? `<p class="muted s">${r.cur.length - 9} more calls this week are in the dashboard.</p>` : ''}
    <div class="rp-foot">Scores come from AI analysis of the call recording against the current rubric and are a coaching aid, not a final judgement. Open the call in the dashboard to read the transcript.</div>
  </section>
  <section class="rp-page">${header(2)}
    <div class="rp-two">${callBox('good', 'Call to learn from', best, bestA, (bestA?.strengths || []).slice(0, 2), ev(bestCheck?.evidence?.quote, bestCheck ? `${bestCheck.name}: ${bestCheck.reasoning}` : ''))}
      ${worst ? callBox('bad', 'Call to review together', worst, worstA, (worstA?.weaknesses || []).slice(0, 2),
        worstBreach ? ev(worstBreach.evidence.quote, `Flag: ${worstBreach.name}. ${worstBreach.reasoning || ''}`) : ev(worstCheck?.evidence?.quote, worstCheck ? `${worstCheck.name}: ${worstCheck.reasoning}` : '')) : '<div class="rp-box"><h3>Call to review together</h3><p class="muted">Only one analysed call this week.</p></div>'}</div>
    ${r.hot.length ? `<h2>Leads to chase next week</h2><table class="rp-tbl"><tbody>${r.hot.slice(0, 4).map(l => { const j = D.journeys[l.id], f = X.followupByLead[l.id], reason = (j?.journey?.temperature_reasons || (typeof j?.persona === 'object' ? j.persona.reasons : []) || [])[0];
        return `<tr><td class="rp-cnt" style="color:#0a7a1a">${j?.win_probability ?? '–'}%</td><td><b>${esc(leadName(l))}</b> <span class="rp-small">${esc(BUCKET[l.crm_bucket]?.label || label(j?.stage) || '')}${f && dt(f.due_at) ? ' · due ' + dShort(f.due_at) : ''}</span>${reason ? `<br><span class="rp-small">${esc(clip(reason, 110))}</span>` : ''}${f?.action ? `<br><span class="rp-better">Next: ${esc(clip(f.action, 120))}</span>` : ''}</td></tr>`; }).join('')}</tbody></table>` : ''}
    ${r.flags.length ? `<h2>Guardrail flags this week</h2><table class="rp-tbl"><tbody>${r.flags.slice(0, 3).map(f => `<tr><td class="rp-sev ${f.severity}">${label(f.severity)}</td><td><b>${esc(f.name || f.guardrail_id)}</b> · ${esc(leadName(X.lead[f.lead_id]))}<br><span class="rp-q">“${esc(clip(f.quote, 140))}”</span></td></tr>`).join('')}</tbody></table>${r.flags.length > 3 ? `<p class="muted s">${r.flags.length - 3} more in the dashboard.</p>` : ''}` : ''}
    <h2>Concerns left open by prospects</h2>${r.concerns.length ? `<table class="rp-tbl"><tbody>${r.concerns.slice(0, 2).map(t => { const k = t.arr[0]; return `<tr><td class="rp-cnt">${t.arr.length}×</td><td><b>${esc(t.label)}</b><br><span class="rp-q">“${esc(clip(k.quote || k.concern, 130))}”</span>${k.better_response ? `<br><span class="rp-better">Stronger answer: ${esc(clip(k.better_response, 160))}</span>` : ''}</td></tr>`; }).join('')}</tbody></table>` : '<p class="muted">Every concern raised this week was resolved, or none were raised.</p>'}
    <div class="rp-plan"><h2>Coaching plan for next week</h2><ol>
      ${weak.slice(0, 3).map((ch, i) => `<li><b>Improve “${esc(ch.name)}”</b> (${f1(ch.avg)}/10 this week${ch.prev != null ? `, ${f1(ch.prev)} last week` : ''}). ${esc(clip(ch.description, 170))}${tips[i] ? ` <em>Try: ${esc(clip(tips[i], 150))}</em>` : ''}</li>`).join('')}
      ${tips.slice(weak.length ? Math.min(3, weak.length) : 0, 3).map(t => `<li>${esc(clip(t, 180))}</li>`).join('')}
    </ol></div>
    <div class="rp-foot">${esc(cl?.name || '')} · ${weekLabel(r.ws)} · generated ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</div>
  </section>`;
}

function reportTeamPage(ws, rowsData) {
  const rows = rowsData.filter(r => r.cur.length).sort((a, b) => b.avg - a.avg);
  const all = rowsData.flatMap(r => r.cur);
  return `<section class="rp-page"><div class="rp-head"><div><div class="rp-brand">Burger Singh · Franchise sales</div><h1>Team summary: weekly call review</h1></div><div class="rp-meta"><b>${weekLabel(ws)}</b><span>All closers</span></div></div>
    <div class="rp-kpis">${[['Calls analysed', all.length, ''], ['Team average', f1(mean(all.map(c => c.score))), ''], ['Pass rate', all.length ? pctOf(all.filter(c => c.verdict === 'PASS').length / all.length) : '–', ''], ['Guardrail flags', rows.reduce((s, r) => s + r.flags.length, 0), ''], ['Closers active', rows.length, '']].map(([l, v, s]) => `<div class="rp-kpi"><span>${l}</span><b>${v}</b><em>&nbsp;</em></div>`).join('')}</div>
    <h2>Closer ranking by average score</h2>
    <table class="rp-tbl wide"><thead><tr><th>Closer</th><th>Calls</th><th>Avg</th><th>vs last wk</th><th>Pass</th><th>Flags</th><th>FU on time</th><th>Hot</th><th>Focus area</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td><b>${esc(closerName(r.closerId))}</b></td><td>${r.cur.length}</td><td><b>${f1(r.avg)}</b></td><td>${arrow(r.avg, r.prevAvg) || '–'}</td><td>${pctOf(r.pass)}</td><td>${r.flags.length}</td><td>${r.fuRate == null ? '–' : pctOf(r.fuRate)}</td><td style="color:#0a7a1a;font-weight:600">${r.hot.length}</td><td>${esc(r.weak[0]?.name || '–')}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">No analysed calls this week.</td></tr>'}</tbody></table>
    ${(() => { const hotAll = rows.flatMap(r => r.hot.map(l => ({ l, r }))).sort((a, b) => (D.journeys[b.l.id]?.win_probability ?? 0) - (D.journeys[a.l.id]?.win_probability ?? 0)).slice(0, 6);
      return hotAll.length ? `<h2>Team's hottest leads to close</h2><table class="rp-tbl"><tbody>${hotAll.map(({ l, r }) => `<tr><td class="rp-cnt" style="color:#0a7a1a">${D.journeys[l.id]?.win_probability ?? '–'}%</td><td><b>${esc(leadName(l))}</b> <span class="rp-small">${esc(closerName(r.closerId))} · ${esc(BUCKET[l.crm_bucket]?.label || '')}</span></td></tr>`).join('')}</tbody></table>` : ''; })()}
    <div class="rp-foot">The next pages hold one two-page report per closer.</div></section>`;
}

function viewReports() {
  const weeks = weekOptions();
  if (RPT.week == null) RPT.week = weeks[1] ?? weeks[0];          // default: last full week
  const closers = D.closers.filter(c => (X.callsByCloser[c.id] || []).some(isDone));
  const ids = RPT.closer === 'all' ? closers.map(c => c.id) : [RPT.closer];
  const datas = ids.map(id => reportData(id, RPT.week));
  const active = datas.filter(d => d.cur.length);
  const toolbar = `<div class="filters rp-tools"><label class="small muted">Week</label><select data-change="rptWeek">${weeks.map((w, i) => `<option value="${w}" ${w === RPT.week ? 'selected' : ''}>${weekLabel(w)}${i === 0 ? ' (this week, so far)' : i === 1 ? ' (last week)' : ''}</option>`).join('')}</select>
    <label class="small muted">Closer</label><select data-change="rptCloser"><option value="all" ${RPT.closer === 'all' ? 'selected' : ''}>All closers (team page + one report each)</option>${closers.map(c => `<option value="${c.id}" ${RPT.closer === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    <button class="btn primary" data-act="rptPrint" ${active.length ? '' : 'disabled'}>Download PDF</button><span class="muted small">In the print window choose <b>Save as PDF</b>, paper <b>A4</b>, and turn <b>Background graphics</b> on.</span></div>`;
  if (!closers.length) return toolbar + empty('Reports appear after the first calls have been analysed.');
  loadReportAnalyses(RPT.week, ids);
  const loading = neededAnalyses(RPT.week, ids).length > 0;
  const pages = (RPT.closer === 'all' ? reportTeamPage(RPT.week, datas) : '') + active.map(safeCloserPages).join('');
  return `${toolbar}${RPT.err ? `<div class="banner err">Could not load call details: ${esc(RPT.err)}</div>` : ''}${loading ? '<div class="banner info">Preparing the report from the call analyses…</div>' : ''}
    <div class="rp-stack ${loading ? 'rp-wait' : ''}">${pages || empty('No analysed calls in this week.')}</div>`;
}
function safeCloserPages(r) {
  try { return reportCloserPages(r); }
  catch (e) { console.error(e); return `<section class="rp-page"><div class="rp-none">Could not draw this report: ${esc(e.message)}</div></section>`; }
}

Object.assign(ACT2, {
  rptPrint: () => { document.title = 'Weekly closer report ' + weekLabel(RPT.week); window.print(); },
});
Object.assign(CHANGE2, {
  rptWeek: t => { RPT.week = +t.value; render(); },
  rptCloser: t => { RPT.closer = t.value; render(); },
});
