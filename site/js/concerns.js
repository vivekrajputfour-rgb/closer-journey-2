/* =====================================================================================
   concerns.js — aggregation helpers for prospect concerns (pure functions over D / X)
   ===================================================================================== */
const CSTATUS = {
  resolved: { label: 'Resolved', cls: 'p-pass', icon: 'check' }, partial: { label: 'Partly resolved', cls: 'p-warn', icon: 'alert' },
  unresolved: { label: 'Not resolved', cls: 'p-fail', icon: 'x' }, not_addressed: { label: 'Not addressed', cls: 'p-fail', icon: 'x' },
  recurring: { label: 'Keeps coming back', cls: 'p-fail', icon: 'alert' }, open: { label: 'Open', cls: 'p-warn', icon: 'alert' },
};
const INTENSITY = { question: 'Question', hesitation: 'Hesitation', deal_breaker: 'Deal-breaker' };
const cPill = s => `<span class="pill ${CSTATUS[s]?.cls || 'p-neutral'}">${CSTATUS[s] ? ic(CSTATUS[s].icon) : ''}${CSTATUS[s]?.label || label(s)}</span>`;
const topicName = id => X.topic?.[id]?.title || (id === 'other' ? 'Other' : label(id));
const isBad = s => s !== 'resolved';
const deadBucket = l => l?.crm_bucket === 'dead';
const wonBucket = l => ['token_received', 'won'].includes(l?.crm_bucket);

const scopedConcerns = () => D.concerns.filter(k => inRange(k) && (!F.closer || k.closer_id === F.closer));

/* last case per (lead, topic) decides whether that lead's concern ended resolved */
function leadTopicOutcomes(rows) {
  const m = new Map();
  rows.slice().sort((a, b) => String(a.called_at).localeCompare(String(b.called_at))).forEach(k => m.set(k.lead_id + '|' + k.topic, k));
  return [...m.values()];
}

function crmBaseline() {
  const known = D.leads.filter(l => l.crm_bucket && !['not_in_crm', 'unknown', 'ignore'].includes(l.crm_bucket) && (!F.closer || l.closer_ids?.includes(F.closer)));
  const dead = known.filter(deadBucket).length, won = known.filter(wonBucket).length;
  return { n: known.length, dead, won, deadRate: known.length ? dead / known.length : null, wonRate: known.length ? won / known.length : null };
}

function topicStats(rows = scopedConcerns()) {
  const base = crmBaseline(), by = {};
  rows.forEach(k => (by[k.topic] ||= []).push(k));
  const out = Object.entries(by).map(([topic, arr]) => {
    const cnt = { resolved: 0, partial: 0, unresolved: 0, not_addressed: 0 }; arr.forEach(k => cnt[k.status]++);
    const leads = new Set(arr.map(k => k.lead_id)), fin = leadTopicOutcomes(arr);
    const unresolvedLeads = fin.filter(k => isBad(k.status)).map(k => X.lead[k.lead_id]).filter(Boolean);
    const resolvedLeads = fin.filter(k => !isBad(k.status)).map(k => X.lead[k.lead_id]).filter(Boolean);
    const rate = (list, f) => { const known = list.filter(l => l.crm_bucket && !['not_in_crm', 'unknown', 'ignore'].includes(l.crm_bucket)); return known.length >= 3 ? { n: known.length, v: known.filter(f).length / known.length } : { n: known.length, v: null }; };
    const deadUnres = rate(unresolvedLeads, deadBucket), deadRes = rate(resolvedLeads, deadBucket);
    const dealBreakers = arr.filter(k => k.intensity === 'deal_breaker').length;
    const bad = cnt.partial + cnt.unresolved + cnt.not_addressed, weak = arr.filter(k => ['weak', 'none'].includes(k.response_quality)).length;
    const lift = deadUnres.v != null && base.deadRate ? deadUnres.v / base.deadRate : null;
    const hard = arr.length >= 5 && ((bad / arr.length >= .4) || (lift != null && lift >= 1.3 && deadUnres.n >= 4));
    return { topic, n: arr.length, leads: leads.size, cnt, resolvedPct: cnt.resolved / arr.length, badPct: bad / arr.length, weakPct: weak / arr.length, dealBreakers,
             deadUnres, deadRes, lift, hard, score: arr.length * (bad / arr.length) * (1 + (lift && lift > 1 ? lift - 1 : 0)), unresolvedLeads, rows: arr };
  });
  return out.sort((a, b) => b.n - a.n);
}

/* Zoho drop reasons of dead leads, with the unresolved concern topic most common among them */
function dropReasonStats() {
  const dead = D.leads.filter(l => deadBucket(l) && (!F.closer || l.closer_ids?.includes(F.closer)));
  const by = {};
  dead.forEach(l => { const r = l.crm_drop_reason || 'No reason recorded in Zoho'; (by[r] ||= []).push(l); });
  return Object.entries(by).map(([reason, leads]) => {
    const tc = {}; leads.forEach(l => leadTopicOutcomes(D.concerns.filter(k => k.lead_id === l.id)).filter(k => isBad(k.status)).forEach(k => tc[k.topic] = (tc[k.topic] || 0) + 1));
    const top = Object.entries(tc).sort((a, b) => b[1] - a[1])[0];
    return { reason, n: leads.length, topTopic: top?.[0] || null, topN: top?.[1] || 0 };
  }).sort((a, b) => b.n - a.n);
}

/* closer x topic: share of that closer's cases that ended resolved */
function closerTopicMatrix(stats) {
  const rows = scopedConcerns(), topics = stats.slice(0, 8).map(s => s.topic);
  return { topics, closers: D.closers.map(c => { const mine = rows.filter(k => k.closer_id === c.id);
    return { c, total: mine.length, cells: topics.map(t => { const a = mine.filter(k => k.topic === t); return a.length >= 2 ? { n: a.length, v: a.filter(k => k.status === 'resolved').length / a.length } : { n: a.length, v: null }; }) }; }).filter(r => r.total) };
}

/* best handlers for one topic */
function handlersFor(topic) {
  const by = {}; scopedConcerns().filter(k => k.topic === topic).forEach(k => (by[k.closer_id] ||= []).push(k));
  return Object.entries(by).map(([id, a]) => ({ id, n: a.length, v: a.filter(k => k.status === 'resolved').length / a.length })).filter(x => x.n >= 2).sort((a, b) => b.v - a.v);
}

/* approved answer for a topic, from Train */
const approvedAnswer = topic => D.training.find(t => t.kind === 'answer' && t.active !== false && t.options?.topic === topic);

/* funnel of Zoho buckets for the (closer-filtered) leads */
function crmFunnel() {
  const order = ['new', 'not_reached', 'contacted', 'qualified', 'meeting_set', 'meeting_successful', 'meeting_failed', 'negotiation', 'token_received', 'won', 'parked', 'dead'];
  const cnt = {}; let unsynced = 0, notIn = 0, unknown = 0;
  D.leads.forEach(l => { if (F.closer && !l.closer_ids?.includes(F.closer)) return; if (!l.crm_synced_at) { unsynced++; return; } if (l.crm_bucket === 'not_in_crm') { notIn++; return; } if (l.crm_bucket === 'unknown') { unknown++; return; } if (l.crm_bucket) cnt[l.crm_bucket] = (cnt[l.crm_bucket] || 0) + 1; });
  return { rows: order.filter(b => cnt[b]).map(b => ({ bucket: b, n: cnt[b] })), unsynced, notIn, unknown };
}

/* Zoho values seen on leads that no mapping covers (Train -> Zoho stage map) */
function unmappedZohoValues() {
  const seen = {};
  D.leads.filter(l => l.crm_bucket === 'unknown').forEach(l => { const k = (l.crm_status || l.crm_stage || '(blank)'); seen[k] = (seen[k] || 0) + 1; });
  return Object.entries(seen).sort((a, b) => b[1] - a[1]);
}
