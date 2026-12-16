/* =====================================================================================
   views2.js — Train the model, Concerns insights, and the small panels that show concerns and
   Zoho stage on call / lead pages. Handlers live in ACT2 (merged into ACT by main.js).
   ===================================================================================== */
const isAdmin = () => window.__ROLE__ === 'admin';
const stackBar = c => {
  const t = (c.resolved + c.partial + c.unresolved + c.not_addressed) || 1;
  const seg = (n, col, lab) => n ? `<i style="width:${n / t * 100}%;background:${col}" data-tip="${lab}: ${n}"></i>` : '';
  return `<div class="stack">${seg(c.resolved, 'var(--good)', 'Resolved')}${seg(c.partial, 'var(--warn)', 'Partly resolved')}${seg(c.unresolved, 'var(--serious)', 'Not resolved')}${seg(c.not_addressed, 'var(--crit)', 'Not addressed')}</div>`;
};
const stackLegend = () => `<div class="legend"><span><i style="background:var(--good)"></i>Resolved</span><span><i style="background:var(--warn)"></i>Partly</span><span><i style="background:var(--serious)"></i>Not resolved</span><span><i style="background:var(--crit)"></i>Not addressed</span></div>`;
const pctOf = v => v == null ? '–' : Math.round(v * 100) + '%';

/* =====================================================================================
   TRAIN THE MODEL
   ===================================================================================== */
const TRAIN_TABS = [
  { id: 'guardrail', label: 'Guardrails', kind: 'guardrail', one: 'guardrail', intro: 'Things a closer must never do or say. Every breach is flagged for a human decision and lowers the score.', addHint: 'Example: Promises a fixed monthly income.' },
  { id: 'rule', label: 'Rules', kind: 'rule', one: 'rule', intro: 'What a good call looks like. The AI scores each call 0-10 on every rule. Weight decides how much a rule counts toward the total.', addHint: 'Example: Asks about the prospect\'s own investment budget.' },
  { id: 'fact', label: 'Facts', kind: 'fact', one: 'fact', intro: 'True statements the closer is allowed to make: fees, terms, numbers, policies. The AI flags anything a closer says that contradicts these. Add only what is approved.', addHint: 'Example: The franchise agreement is for 5 years.' },
  { id: 'answer', label: 'Approved answers', kind: 'answer', one: 'approved answer', intro: 'The right way to answer a recurring concern. Once added, the AI judges closers against it and tells you when they say something different.', addHint: '' },
  { id: 'concern_topic', label: 'Concern topics', kind: 'concern_topic', one: 'concern topic', intro: 'The kinds of concern prospects raise. The AI sorts every concern into one of these, so the Concerns page can count them. Add a topic when you see a new pattern.', addHint: 'Example: Worried about licences and approvals.' },
  { id: 'qualification', label: 'Lead details', kind: 'qualification', one: 'lead detail', intro: 'What the closer should find out on the call (budget, city, property, timeline). The AI checks which were captured.', addHint: '' },
  { id: 'persona_rule', label: 'Lead scoring', kind: 'persona_rule', one: 'signal', intro: 'Signals that make a lead hot or cold. The AI uses these to set each lead\'s temperature (hot = low-hanging fruit). Higher weight = stronger signal. These do not change call scores.', addHint: 'Example: Says the money is arranged and ready — mark hotter.' },
  { id: 'crm_map', label: 'Zoho stages', kind: 'crm_map', one: 'Zoho stage', intro: 'Tells the dashboard which funnel step each Zoho status belongs to. Changes apply to all leads immediately and do not trigger re-analysis.', addHint: '' },
  { id: 'email', label: 'Email', kind: null, one: '', intro: '', addHint: '' },
  { id: 'more', label: 'Other', kind: null, one: '', intro: '', addHint: '' },
  { id: 'history', label: 'History', kind: null, one: '', intro: '', addHint: '' },
];
const trainItems = kind => D.training.filter(t => t.kind === kind).sort((a, b) => ((a.sort ?? 100) - (b.sort ?? 100)) || String(a.title).localeCompare(b.title));
const bucketSelect = (id, sel) => `<select id="${id}">${MAPPABLE_BUCKETS.map(b => `<option value="${b.id}" ${sel === b.id ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select>`;
const topicSelect = (id, sel) => `<select id="${id}">${trainItems('concern_topic').map(t => `<option value="${esc(t.key)}" ${sel === t.key ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select>`;

function trainBanner() {
  const stale = staleCalls().length, admin = isAdmin();
  const parts = [];
  if (!D.training.length) parts.push(`<div class="banner"><b>No training has been stored yet</b> — the system is using its built-in starter rubric. ${admin ? 'Add your first guardrail or fact below.' : ''}</div>`);
  else if (trainIsStarter()) parts.push(`<div class="banner info"><b>You are using the starter set.</b> Review each tab and change it to match how Burger Singh sells. Scores are indicative until you do.</div>`);
  if (stale) parts.push(`<div class="banner"><b>${stale} analysed call${stale === 1 ? '' : 's'} used older training.</b> Their scores and concerns do not reflect your latest changes. ${admin ? '<button class="btn primary" data-act="reanalyseStale" style="margin-left:8px">Re-analyse these calls</button>' : ''}</div>`);
  return parts.join('');
}

function trainForm(tab, item) {
  const k = tab.kind, o = item?.options || {}, isNew = !item?.id;
  const err = S.train.err ? `<div class="banner err">${esc(S.train.err)}</div>` : '';
  const f = (lbl, html, help = '') => `<label class="field"><span>${lbl}</span>${html}${help ? `<small>${help}</small>` : ''}</label>`;
  let body = '';
  if (k === 'guardrail') body = f('Name', `<input id="tf-title" value="${esc(item?.title || '')}" placeholder="Short name">`) +
    f('What counts as a breach', `<textarea id="tf-body" rows="3" placeholder="Describe exactly what the closer said or did that breaks this rule">${esc(item?.body || '')}</textarea>`) +
    f('How serious', `<select id="tf-sev">${[['critical', 'Critical — caps the score'], ['major', 'Major — big penalty'], ['minor', 'Minor — small penalty']].map(([v, l]) => `<option value="${v}" ${(item?.severity || 'major') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`);
  else if (k === 'rule') body = f('Name', `<input id="tf-title" value="${esc(item?.title || '')}" placeholder="Short name">`) +
    f('What a good call does', `<textarea id="tf-body" rows="3" placeholder="Describe what the AI should look for, and what a 9-10 looks like versus a 3-4">${esc(item?.body || '')}</textarea>`) +
    `<div class="two">${f('Weight (1-100)', `<input id="tf-weight" type="number" min="1" max="100" value="${item?.weight ?? 10}">`, 'Higher means it counts more in the total score.')}
      ${f('Not always relevant', `<label class="chk"><input id="tf-na" type="checkbox" ${o.allow_na ? 'checked' : ''}> The AI may mark it N/A (for example no objection was raised)</label>`)}</div>`;
  else if (k === 'fact') body = f('The fact', `<textarea id="tf-body" rows="3" placeholder="One clear, approved statement. Include the number or term.">${esc(item?.body || item?.title || '')}</textarea>`);
  else if (k === 'answer') body = f('Concern it answers', topicSelect('tf-topic', o.topic || S.train.topic || '')) +
    f('Approved answer', `<textarea id="tf-body" rows="6" placeholder="Write it the way a closer should say it, in plain words. Use only approved facts.">${esc(item?.body || '')}</textarea>`, 'The AI compares closers against this. It never invents numbers beyond what you write.');
  else if (k === 'concern_topic') body = f('Topic name', `<input id="tf-title" value="${esc(item?.title || '')}" placeholder="Short name, for example Worried about approvals">`) +
    f('What it covers', `<textarea id="tf-body" rows="3" placeholder="How a prospect would say it, so the AI sorts concerns into this topic correctly">${esc(item?.body || '')}</textarea>`) +
    f('Matching Zoho drop-out reasons (optional)', `<input id="tf-drop" value="${esc((o.crm_drop_reasons || []).join(', '))}" placeholder="Setup cost too high, Budget is too low">`, 'Comma separated. Used to connect lost leads in Zoho to this topic.');
  else if (k === 'qualification') body = f('Detail to capture', `<input id="tf-title" value="${esc(item?.title || '')}" placeholder="For example Preferred city">`) +
    f('Required', `<label class="chk"><input id="tf-req" type="checkbox" ${o.required ? 'checked' : ''}> The closer must capture this on the call</label>`);
  else if (k === 'persona_rule') body = f('Signal name', `<input id="tf-title" value="${esc(item?.title || '')}" placeholder="Short name, e.g. Funds ready in hand">`) +
    f('What the AI should look for', `<textarea id="tf-body" rows="3" placeholder="Describe what the prospect says or does that shows this signal">${esc(item?.body || '')}</textarea>`) +
    `<div class="two">${f('Makes the lead', `<select id="tf-dir"><option value="hot" ${(o.direction || 'hot') === 'hot' ? 'selected' : ''}>Hotter (more ready)</option><option value="cold" ${o.direction === 'cold' ? 'selected' : ''}>Colder (less ready)</option></select>`)}
      ${f('Strength (1-100)', `<input id="tf-weight" type="number" min="1" max="100" value="${item?.weight ?? 15}">`, 'Higher means the AI weighs it more.')}</div>`;
  else if (k === 'crm_map') body = `<div class="two">${f('Zoho field', `<select id="tf-zfield"><option ${o.zoho_field !== 'Stage' ? 'selected' : ''}>Lead_Status</option><option ${o.zoho_field === 'Stage' ? 'selected' : ''}>Stage</option></select>`)}${f('Exact Zoho value', `<input id="tf-title" value="${esc(item?.title || '')}" placeholder="For example Token Amount Received">`)}</div>` + f('Counts as', bucketSelect('tf-bucket', o.bucket || 'contacted'));
  const verb = isNew ? 'Add' : 'Save';
  return `<div class="card editor">${`<h2>${isNew ? 'Add a ' + tab.one : 'Edit ' + tab.one}</h2>`}<p class="sub">${isNew && tab.addHint ? esc(tab.addHint) : 'Changes apply to new analyses straight away.'}</p>${err}${body}
    <div class="row-actions" style="margin-top:12px"><button class="btn primary" data-act="trainSave">${verb}</button><button class="btn" data-act="trainCancel">Cancel</button></div></div>`;
}

function trainRow(tab, t, admin) {
  const off = t.active === false, o = t.options || {};
  const acts = admin ? `<span class="row-actions"><button class="btn" data-act="trainEdit" data-id="${t.id}">Edit</button><button class="btn" data-act="trainToggle" data-id="${t.id}">${off ? 'Turn on' : 'Turn off'}</button><button class="btn bad" data-act="trainDelete" data-id="${t.id}">Delete</button></span>` : '';
  let main = '';
  const cases = tab.kind === 'concern_topic' ? D.concerns.filter(c => c.topic === t.key).length : 0;
  if (tab.kind === 'guardrail') main = `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${sevPill(t.severity)}<b>${esc(t.title)}</b></div><div class="small muted">${esc(t.body || '')}</div>`;
  else if (tab.kind === 'rule') main = `<div><b>${esc(t.title)}</b>${o.allow_na ? ' <span class="muted small">(N/A allowed)</span>' : ''}</div><div class="small muted">${esc(t.body || '')}</div><div class="bar-cell" style="max-width:260px;margin-top:6px"><div class="bar-track"><div class="bar-fill" style="width:${t.weight}%"></div></div><b>${t.weight}</b></div>`;
  else if (tab.kind === 'fact') main = `<div>${esc(t.body || t.title)}</div>`;
  else if (tab.kind === 'answer') main = `<div><span class="tag">${esc(topicName(o.topic))}</span></div><div style="margin-top:6px">${esc(t.body || '')}</div>`;
  else if (tab.kind === 'concern_topic') main = `<div><b>${esc(t.title)}</b> <span class="muted small">· ${cases} case${cases === 1 ? '' : 's'}${approvedAnswer(t.key) ? ' · answer on file' : ''}</span></div><div class="small muted">${esc(t.body || '')}</div>${(o.crm_drop_reasons || []).map(r => `<span class="tag">Zoho: ${esc(r)}</span>`).join('')}`;
  else if (tab.kind === 'qualification') main = `<div><b>${esc(t.title)}</b> ${o.required ? '<span class="pill p-blue">Required</span>' : '<span class="muted small">optional</span>'}</div>`;
  else if (tab.kind === 'persona_rule') main = `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="pill ${o.direction === 'cold' ? 'p-neutral' : 'p-won'}">${o.direction === 'cold' ? 'Colder' : 'Hotter'}</span><b>${esc(t.title)}</b></div><div class="small muted">${esc(t.body || '')}</div><div class="bar-cell" style="max-width:220px;margin-top:6px"><div class="bar-track"><div class="bar-fill" style="width:${t.weight || 15}%"></div></div><b>${t.weight || 15}</b></div>`;
  return `<div class="tr-item ${off ? 'off' : ''}"><div style="min-width:0;flex:1">${main}${off ? '<div class="small" style="color:var(--ink-3);margin-top:4px">Turned off — the AI ignores this</div>' : ''}</div>${acts}</div>`;
}

function trainCrmTab(admin) {
  const items = trainItems('crm_map'), unmapped = unmappedZohoValues();
  const byBucket = {}; items.forEach(t => (byBucket[t.options?.bucket] ||= []).push(t));
  const known = [...new Set(D.leads.filter(l => l.crm_synced_at).flatMap(l => [l.crm_status, l.crm_stage]).filter(Boolean))];
  const counts = {}; D.leads.forEach(l => { if (l.crm_status) counts[l.crm_status] = (counts[l.crm_status] || 0) + 1; });
  const form = S.train.edit ? trainForm(TRAIN_TABS.find(t => t.id === 'crm_map'), S.train.edit) : '';
  return `${form}
  ${unmapped.length ? `<div class="card" style="margin-bottom:16px"><h2>Zoho values with no mapping</h2><p class="sub">These leads are shown as "Unmapped status". Pick a funnel step for each.</p>
    ${unmapped.map(([v, n]) => `<div class="tr-item"><div style="flex:1"><b>${esc(v)}</b> <span class="muted small">· ${n} lead${n === 1 ? '' : 's'}</span></div>${admin ? `<span class="row-actions">${bucketSelect('um-' + esc(v).replace(/\W/g, '_'), 'contacted')}<button class="btn primary" data-act="trainMapNew" data-v="${esc(v)}" data-sel="um-${esc(v).replace(/\W/g, '_')}">Map</button></span>` : ''}</div>`).join('')}</div>` : ''}
  <div class="card"><div class="card-head"><div><h2>Zoho status to funnel step</h2><p class="sub">Lead_Status is checked first, then Stage. Unlisted values show as "Unmapped status".</p></div>${admin ? '<button class="btn primary" data-act="trainAdd">Add mapping</button>' : ''}</div>
    ${MAPPABLE_BUCKETS.filter(b => byBucket[b.id]?.length).map(b => `<div class="bucket-group"><div class="bucket-head">${bucketPill(b.id)}</div>${byBucket[b.id].map(t => `<div class="tr-item slim"><div style="flex:1"><b>${esc(t.title)}</b> <span class="muted small">${esc(t.options?.zoho_field || 'Lead_Status')}${counts[t.title] ? ' · ' + counts[t.title] + ' leads' : ''}</span></div>${admin ? `<span class="row-actions"><select data-change="trainRemap" data-id="${t.id}">${MAPPABLE_BUCKETS.map(x => `<option value="${x.id}" ${x.id === b.id ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select><button class="btn bad" data-act="trainDelete" data-id="${t.id}">Delete</button></span>` : ''}</div>`).join('')}</div>`).join('') || empty('No mappings yet.')}</div>`;
}

function trainEmailTab(admin) {
  const e = D.config.email || {}, fu = D.config.followups || {}, st = D.config.email_state || {};
  const dis = admin ? '' : 'disabled';
  const chk = (id, on, lbl) => `<label class="chk"><input id="${id}" type="checkbox" ${on ? 'checked' : ''} ${dis}> ${lbl}</label>`;
  const fld = (lbl, html, help = '') => `<label class="field"><span>${lbl}</span>${html}${help ? `<small>${help}</small>` : ''}</label>`;
  return `<div class="card intro"><b>Daily morning e-mail.</b> Each closer gets their follow-ups (overdue, due today, next 3 days) and their hot leads. Managers get a team summary. Sent through your company Gmail at the send hour. The e-mail only goes out once the sending mailbox is set up in GitHub (GMAIL_USER and GMAIL_APP_PASSWORD) — see the setup guide.</div>
  <div class="grid g-1-1">
    <div class="card"><h2>Sending</h2><p class="sub">${st.last_sent_date ? `Last sent ${esc(st.last_sent_date)} (${st.sent || 0} e-mails).` : 'Not sent yet.'}</p>
      ${chk('em-enabled', e.enabled, 'Send the daily e-mail')}
      <div style="height:8px"></div>${chk('em-test', e.test_mode !== false, 'Test mode — send everything to one address instead of the closers and managers')}
      ${fld('Test / preview recipient', `<input id="em-testto" type="email" value="${esc(e.test_to || '')}" placeholder="you@burgersinghonline.com" ${dis}>`, 'While test mode is on, every e-mail goes here so you can check it first.')}
      ${fld('Send hour (IST, 24h)', `<input id="em-hour" type="number" min="0" max="12" value="${e.send_hour_ist ?? 8}" ${dis}>`, 'The scheduled run on or after this hour sends the e-mail. GitHub may start it up to an hour late.')}
      ${admin ? '<div class="row-actions"><button class="btn primary" data-act="saveEmail">Save e-mail settings</button></div>' : ''}</div>
    <div class="card"><h2>Recipients</h2><p class="sub">Closers are e-mailed at their own address (the Google Drive owner of their recordings). Add the managers who should get the team summary.</p>
      ${fld('Manager e-mails', `<textarea id="em-managers" rows="3" ${dis} placeholder="manager1@burgersinghonline.com, manager2@...">${esc((e.managers || []).join(', '))}</textarea>`, 'Comma separated. Each manager gets one team summary.')}
      ${fld('Sender name', `<input id="em-sender" value="${esc(e.sender_name || 'Burger Singh Franchise')}" ${dis}>`, 'Shown as the From name. The address is the GMAIL_USER mailbox.')}
      ${fld('Reply-to', `<input id="em-replyto" type="email" value="${esc(e.reply_to || '')}" placeholder="you@burgersinghonline.com" ${dis}>`, 'Replies go here.')}
      ${fld('Default follow-up gap (days)', `<input id="em-fudays" type="number" min="1" max="30" value="${fu.default_days ?? 2}" ${dis}>`, 'When a call or note gives no date, follow up this many days after the last contact.')}
      ${admin ? '<div class="row-actions"><button class="btn primary" data-act="saveEmailRecipients">Save recipients</button></div>' : ''}</div>
  </div>`;
}

function trainMoreTab(admin) {
  const sc = D.training.find(t => t.kind === 'setting' && t.key === 'scoring'), goal = D.training.find(t => t.kind === 'setting' && t.key === 'call_goal');
  const o = sc?.options || {}, num = (id, lbl, v, help) => `<label class="field"><span>${lbl}</span><input id="${id}" type="number" value="${v ?? ''}" ${admin ? '' : 'disabled'}><small>${help}</small></label>`;
  const ins = trainItems('instruction'), gl = trainItems('glossary');
  const form = S.train.edit && ['instruction', 'glossary'].includes(S.train.edit.kind) ? `<div class="card editor"><h2>${S.train.edit.id ? 'Edit' : 'Add'} ${S.train.edit.kind === 'glossary' ? 'glossary term' : 'instruction'}</h2>${S.train.err ? `<div class="banner err">${esc(S.train.err)}</div>` : ''}
    <label class="field"><span>${S.train.edit.kind === 'glossary' ? 'Term' : 'Short title'}</span><input id="tf-title" value="${esc(S.train.edit.title || '')}"></label>
    <label class="field"><span>${S.train.edit.kind === 'glossary' ? 'What it means' : 'Instruction to the AI'}</span><textarea id="tf-body" rows="3">${esc(S.train.edit.body || '')}</textarea></label>
    <div class="row-actions"><button class="btn primary" data-act="trainSave">Save</button><button class="btn" data-act="trainCancel">Cancel</button></div></div>` : '';
  const list = (arr, kind, title, sub) => `<div class="card"><div class="card-head"><div><h2>${title}</h2><p class="sub">${sub}</p></div>${admin ? `<button class="btn" data-act="trainAdd" data-kind="${kind}">Add</button>` : ''}</div>${arr.length ? arr.map(t => `<div class="tr-item ${t.active === false ? 'off' : ''}"><div style="flex:1"><b>${esc(t.title)}</b><div class="small muted">${esc(t.body || '')}</div></div>${admin ? `<span class="row-actions"><button class="btn" data-act="trainEdit" data-id="${t.id}">Edit</button><button class="btn" data-act="trainToggle" data-id="${t.id}">${t.active === false ? 'Turn on' : 'Turn off'}</button><button class="btn bad" data-act="trainDelete" data-id="${t.id}">Delete</button></span>` : ''}</div>`).join('') : '<div class="muted small">None yet.</div>'}</div>`;
  return `${form}<div class="grid g-1-1">
    <div class="card"><h2>Scoring</h2><p class="sub">How the 0-100 score is calculated and what counts as a pass.</p>
      <label class="field"><span>What this call is for</span><textarea id="ts-goal" rows="4" ${admin ? '' : 'disabled'}>${esc(goal?.body || '')}</textarea><small>One paragraph describing the job of a closer. The AI uses it to judge every call.</small></label>
      <div class="two">${num('ts-pass', 'Pass mark', o.pass_mark, 'Score needed to pass (0-100).')}${num('ts-crit', 'Cap on critical breach', o.critical_cap, 'Highest possible score if a critical guardrail is breached.')}
      ${num('ts-major', 'Penalty per major breach', o.major_penalty, 'Points removed.')}${num('ts-minor', 'Penalty per minor breach', o.minor_penalty, 'Points removed.')}</div>
      ${admin ? '<div class="row-actions"><button class="btn primary" data-act="trainSettings">Save scoring</button></div>' : ''}</div>
    <div style="display:flex;flex-direction:column;gap:16px;min-width:0">${list(ins, 'instruction', 'Extra instructions', 'Free-form guidance for the AI, for example how to treat a certain kind of call.')}${list(gl, 'glossary', 'Glossary', 'Words your team uses, so the AI understands them (Hindi, Hinglish and slang included).')}</div></div>`;
}

function trainHistoryTab() {
  if (!D.trainLog.length) return `<div class="card">${empty('No changes recorded yet.')}</div>`;
  return `<div class="card"><h2>Recent changes</h2><p class="sub">Who changed what, newest first.</p><div class="tbl-wrap"><table><thead><tr><th>When</th><th>Who</th><th>Change</th><th>Item</th></tr></thead><tbody>${D.trainLog.map(e => { const it = e.after || e.before || {}; return `<tr><td>${rel(e.at)}</td><td class="small">${esc(e.by_email || '')}</td><td><span class="pill ${e.action === 'delete' ? 'p-fail' : e.action === 'create' ? 'p-pass' : 'p-neutral'}">${label(e.action)}</span> <span class="muted small">${esc(label(e.kind))}</span></td><td>${esc(String(it.title || '').slice(0, 90))}</td></tr>`; }).join('')}</tbody></table></div></div>`;
}

function viewTrain(params = {}) {
  S.train ||= { tab: 'guardrail', edit: null, err: '', topic: '' };
  if (params.tab && TRAIN_TABS.some(t => t.id === params.tab) && params.tab !== S.train._lastParam) { S.train.tab = params.tab; S.train._lastParam = params.tab; if (params.topic) S.train.topic = params.topic; }
  const admin = isAdmin(), tab = TRAIN_TABS.find(t => t.id === S.train.tab) || TRAIN_TABS[0];
  const count = t => t.kind ? D.training.filter(x => x.kind === t.kind).length : (t.id === 'more' ? D.training.filter(x => ['instruction', 'glossary'].includes(x.kind)).length + 2 : '');
  const tabs = `<div class="tabs scroll">${TRAIN_TABS.map(t => `<button class="${tab.id === t.id ? 'on' : ''}" data-act="trainTab" data-t="${t.id}">${t.label}${count(t) !== '' ? ` <span class="muted small">${count(t)}</span>` : ''}</button>`).join('')}</div>`;
  let content = '';
  if (tab.id === 'crm_map') content = trainCrmTab(admin);
  else if (tab.id === 'email') content = trainEmailTab(admin);
  else if (tab.id === 'more') content = trainMoreTab(admin);
  else if (tab.id === 'history') content = trainHistoryTab();
  else {
    const items = trainItems(tab.kind);
    content = `${S.train.edit && S.train.edit.kind === tab.kind ? trainForm(tab, S.train.edit) : ''}
    <div class="card"><div class="card-head"><div><h2>${tab.label}</h2><p class="sub">${esc(tab.intro)}</p></div>${admin ? `<button class="btn primary" data-act="trainAdd">Add ${tab.one}</button>` : ''}</div>
    ${items.length ? items.map(t => trainRow(tab, t, admin)).join('') : empty(`No ${tab.label.toLowerCase()} yet.${admin ? ' Use the Add button.' : ''}`)}</div>`;
  }
  return `${trainBanner()}${!admin ? '<div class="banner info">You can read the training. Only admins can change it.</div>' : ''}
  <div class="card intro"><b>How this works.</b> The AI judges every call using what you enter here. Add or edit anything and the next analysis uses it. Calls already analysed keep their old score until you press Re-analyse. Version <code>${esc(D.trainVersion || '–')}</code>.</div>${tabs}${content}`;
}

/* ---------------- Train handlers ---------------- */
const $v = id => document.getElementById(id)?.value ?? '';
function trainCollect(edit) {
  const k = edit.kind, o = { ...(edit.options || {}) }, p = { id: edit.id || undefined, kind: k };
  if (k === 'guardrail') Object.assign(p, { title: $v('tf-title'), body: $v('tf-body'), severity: $v('tf-sev') });
  else if (k === 'rule') { o.allow_na = !!document.getElementById('tf-na')?.checked; Object.assign(p, { title: $v('tf-title'), body: $v('tf-body'), weight: +$v('tf-weight') || 0, options: o }); }
  else if (k === 'fact') { const b = $v('tf-body').trim(); Object.assign(p, { title: b.slice(0, 80), body: b }); }
  else if (k === 'answer') { o.topic = $v('tf-topic'); Object.assign(p, { title: 'Answer: ' + topicName(o.topic), body: $v('tf-body'), options: o, key: edit.id ? undefined : 'answer_' + o.topic }); }
  else if (k === 'concern_topic') { o.crm_drop_reasons = $v('tf-drop').split(',').map(s => s.trim()).filter(Boolean); Object.assign(p, { title: $v('tf-title'), body: $v('tf-body'), options: o }); }
  else if (k === 'qualification') { o.required = !!document.getElementById('tf-req')?.checked; Object.assign(p, { title: $v('tf-title'), options: o }); }
  else if (k === 'persona_rule') { o.direction = $v('tf-dir') || 'hot'; Object.assign(p, { title: $v('tf-title'), body: $v('tf-body'), weight: +$v('tf-weight') || 15, options: o }); }
  else if (k === 'crm_map') { o.zoho_field = $v('tf-zfield') || 'Lead_Status'; o.bucket = $v('tf-bucket'); Object.assign(p, { title: $v('tf-title').trim(), options: o }); }
  else Object.assign(p, { title: $v('tf-title'), body: $v('tf-body') });
  return p;
}
const ACT2 = {
  trainTab: el => { S.train.tab = el.dataset.t; S.train._lastParam = null; S.train.edit = null; S.train.err = ''; location.hash = '#/train'; render(); },
  trainAdd: el => { const tab = TRAIN_TABS.find(t => t.id === S.train.tab); S.train.edit = { kind: el.dataset.kind || tab.kind, options: {} }; S.train.err = ''; render(); setTimeout(() => document.querySelector('.editor input,.editor textarea,.editor select')?.focus(), 30); },
  trainEdit: el => { S.train.edit = JSON.parse(JSON.stringify(D.training.find(t => t.id === el.dataset.id))); S.train.err = ''; render(); document.querySelector('.editor')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); },
  trainCancel: () => { S.train.edit = null; S.train.err = ''; render(); },
  async trainSave() {
    const edit = S.train.edit; if (!edit) return;
    try {
      const p = trainCollect(edit);
      if (!String(p.title || '').trim()) throw new Error(edit.kind === 'fact' ? 'Write the fact first.' : 'Please fill in the name.');
      if (edit.kind === 'answer' && !String(p.body || '').trim()) throw new Error('Write the answer first.');
      await api.saveTraining(p); S.train.edit = null; S.train.err = '';
      const n = staleCalls().length; toast(edit.kind === 'crm_map' ? 'Saved. Lead stages are being re-mapped.' : `Saved. New analyses will use it${n ? ` · ${n} older calls can be re-analysed` : ''}.`); render();
    } catch (e) { S.train.err = e.message; render(); }
  },
  async trainToggle(el) { const t = D.training.find(x => x.id === el.dataset.id); try { await api.saveTraining({ id: t.id, kind: t.kind, title: t.title, active: t.active === false }); render(); } catch (e) { toast(e.message); } },
  async trainDelete(el) { const t = D.training.find(x => x.id === el.dataset.id); if (!confirm(`Delete "${String(t.title).slice(0, 60)}"? This cannot be undone (it is kept in History).`)) return; try { await api.deleteTraining(t.id); toast('Deleted'); render(); } catch (e) { toast(e.message); } },
  async trainMapNew(el) { try { await api.saveTraining({ kind: 'crm_map', title: el.dataset.v, options: { zoho_field: 'Lead_Status', bucket: $v(el.dataset.sel) } }); toast('Mapped. Leads are being re-mapped.'); render(); } catch (e) { toast(e.message); } },
  async trainSettings() {
    const sc = D.training.find(t => t.kind === 'setting' && t.key === 'scoring'), goal = D.training.find(t => t.kind === 'setting' && t.key === 'call_goal');
    try {
      const o = { ...(sc?.options || {}), pass_mark: +$v('ts-pass'), critical_cap: +$v('ts-crit'), major_penalty: +$v('ts-major'), minor_penalty: +$v('ts-minor') };
      if ([o.pass_mark, o.critical_cap, o.major_penalty, o.minor_penalty].some(x => isNaN(x) || x < 0 || x > 100)) throw new Error('Scoring numbers must be between 0 and 100.');
      await api.saveTraining({ id: sc?.id, kind: 'setting', key: 'scoring', title: 'Scoring settings', options: o });
      await api.saveTraining({ id: goal?.id, kind: 'setting', key: 'call_goal', title: 'Call goal', body: $v('ts-goal') });
      toast('Scoring saved'); render();
    } catch (e) { toast(e.message); }
  },
  async reanalyseStale() { if (!confirm(`Re-analyse ${staleCalls().length} calls with the latest training? This uses Claude Haiku for each call.`)) return; try { const n = await api.reanalyseStale(); toast(`${n} calls queued. New results appear here automatically.`); render(); } catch (e) { toast(e.message); } },
  async useDraft(el) {
    const topic = el.dataset.topic, ins = D.insights[topic]; if (!ins) return;
    if (approvedAnswer(topic) && !confirm('This replaces the approved answer already on file for this topic. Continue?')) return;
    try { await api.saveTraining({ kind: 'answer', key: 'answer_' + topic, title: 'Answer: ' + topicName(topic), body: ins.data.recommended_answer, options: { topic } }); toast('Saved as the approved answer. Edit it in Train if needed.'); render(); } catch (e) { toast(e.message); }
  },
  editAnswer: el => { const a = approvedAnswer(el.dataset.topic); S.train ||= { tab: 'answer', edit: null, err: '' }; S.train.tab = 'answer'; S.train.topic = el.dataset.topic; S.train.edit = a ? JSON.parse(JSON.stringify(a)) : { kind: 'answer', options: { topic: el.dataset.topic } }; location.hash = '#/train'; },
  async saveEmail() {
    const e = { ...(D.config.email || {}) };
    e.enabled = !!document.getElementById('em-enabled')?.checked;
    e.test_mode = !!document.getElementById('em-test')?.checked;
    e.test_to = $v('em-testto').trim();
    e.send_hour_ist = Math.max(0, Math.min(12, +$v('em-hour') || 8));
    try { await api.setConfig('email', e); toast('E-mail settings saved'); render(); } catch (err) { toast(err.message); }
  },
  async saveEmailRecipients() {
    const e = { ...(D.config.email || {}) };
    e.managers = $v('em-managers').split(',').map(s => s.trim()).filter(s => s.includes('@'));
    e.sender_name = $v('em-sender').trim() || 'Burger Singh Franchise';
    e.reply_to = $v('em-replyto').trim();
    const fu = { ...(D.config.followups || {}), default_days: Math.max(1, Math.min(30, +$v('em-fudays') || 2)) };
    try { await api.setConfig('email', e); await api.setConfig('followups', fu); toast('Recipients saved'); render(); } catch (err) { toast(err.message); }
  },
};
const CHANGE2 = {
  async trainRemap(t) { const it = D.training.find(x => x.id === t.dataset.id); try { await api.saveTraining({ id: it.id, kind: 'crm_map', title: it.title, options: { ...it.options, bucket: t.value } }); toast('Re-mapped'); render(); } catch (e) { toast(e.message); } },
};

/* =====================================================================================
   CONCERNS — insights across all calls
   ===================================================================================== */
function viewConcerns() {
  const rows = scopedConcerns();
  if (!rows.length) return `<div class="card">${empty('No concerns have been captured yet. They appear as soon as calls are analysed — each call lists what the prospect worried about and whether the closer settled it.')}</div>`;
  const stats = topicStats(rows), base = crmBaseline();
  const callsWith = new Set(rows.map(k => k.call_id)).size, doneCalls = scopedDone().length;
  const fin = leadTopicOutcomes(rows), openLeads = new Set(fin.filter(k => isBad(k.status)).map(k => k.lead_id)).size;
  const resolvedN = rows.filter(k => k.status === 'resolved').length;
  const deadWithOpen = (() => { const ls = [...new Set(fin.filter(k => isBad(k.status)).map(k => k.lead_id))].map(i => X.lead[i]).filter(l => l && l.crm_synced_at && l.crm_bucket !== 'not_in_crm'); return ls.length ? ls.filter(deadBucket).length / ls.length : null; })();
  const hard = stats.filter(s => s.hard).sort((a, b) => b.score - a.score);
  const gaps = stats.slice().sort((a, b) => b.score - a.score).slice(0, 4);
  const drops = dropReasonStats(), mat = closerTopicMatrix(stats), unmappedN = D.leads.filter(l => l.crm_bucket === 'unknown').length;
  const syncedN = D.leads.filter(l => l.crm_synced_at).length;
  return `${trainBanner()}
  <div class="grid g-kpi">
    ${kpi('Concerns raised', f0(rows.length), `<span class="muted">${f0(callsWith)} of ${f0(doneCalls)} calls</span>`)}
    ${kpi('Settled on the call', pctOf(resolvedN / rows.length), '<span class="muted">resolved</span>')}
    ${kpi('Leads with an open concern', f0(openLeads), '<span class="muted">latest mention not resolved</span>')}
    ${kpi('Hard-to-handle topics', f0(hard.length), hard.length ? `<span class="down">${esc(topicName(hard[0].topic))}</span>` : '<span class="muted">none flagged</span>')}
    ${kpi('Dead in Zoho when open', deadWithOpen == null ? '–' : Math.round(deadWithOpen * 100), base.deadRate != null ? `<span class="muted">${Math.round(base.deadRate * 100)}% across all leads</span>` : '<span class="muted">needs Zoho sync</span>', deadWithOpen == null ? '' : '%')}
    ${kpi('Answers on file', `${stats.filter(s => approvedAnswer(s.topic)).length}/${stats.length}`, '<span class="muted">topics with an approved answer</span>')}
  </div>
  ${!syncedN ? '<div class="banner" style="margin-top:16px">Zoho has not synced yet, so the "turns leads negative" columns stay empty. Add the Zoho secrets in GitHub Actions (see the setup guide).</div>' : ''}
  ${unmappedN ? `<div class="banner" style="margin-top:16px">${unmappedN} leads have a Zoho status that is not mapped to a funnel step. <a href="#/train?tab=crm_map" style="text-decoration:underline">Map them in Train</a>.</div>` : ''}
  <div class="card mt"><div class="card-head"><div><h2>What prospects worry about</h2><p class="sub">Most frequent first. Open a topic to see the evidence, the best answer and a draft for the sales pitch.</p></div>${stackLegend()}</div>
    <div class="tbl-wrap"><table class="concern-tbl"><thead><tr><th>Concern</th><th class="num">Raised</th><th class="num">Leads</th><th style="min-width:180px">Outcome on the call</th><th class="num">Weak answers</th><th class="num">Dead in Zoho<br><span class="muted small" style="font-weight:400">if still open</span></th><th>Answer</th></tr></thead><tbody>
    ${stats.map(s => `<tr class="click" data-go="#/concern/${esc(s.topic)}"><td><b>${esc(topicName(s.topic))}</b>${s.hard ? ' <span class="pill p-fail">' + ic('alert') + 'Hard to handle</span>' : ''}${s.dealBreakers ? `<div class="small muted">${s.dealBreakers} said as a deal-breaker</div>` : ''}</td>
      <td class="num">${s.n}</td><td class="num">${s.leads}</td><td>${stackBar(s.cnt)}<div class="small muted">${pctOf(s.resolvedPct)} resolved</div></td><td class="num">${pctOf(s.weakPct)}</td>
      <td class="num">${s.deadUnres.v == null ? '<span class="muted">–</span>' : `<b>${pctOf(s.deadUnres.v)}</b>${s.lift != null ? `<div class="small ${s.lift >= 1.3 ? 'down' : 'muted'}">${s.lift.toFixed(1)}× average</div>` : ''}`}</td>
      <td>${approvedAnswer(s.topic) ? '<span class="pill p-pass">' + ic('check') + 'On file</span>' : D.insights[s.topic] ? '<span class="pill p-blue">Draft ready</span>' : '<span class="pill p-warn">Needed</span>'}</td></tr>`).join('')}</tbody></table></div></div>
  <div class="grid g-1-1 mt">
    <div class="card"><h2>Build these answers first</h2><p class="sub">Ranked by how often the concern is raised and how often it is left unsettled.</p>
      ${gaps.map((s, i) => `<div class="gap-item click" data-go="#/concern/${esc(s.topic)}"><span class="rank">${i + 1}</span><div style="flex:1"><b>${esc(topicName(s.topic))}</b><div class="small muted">${s.n} cases · ${pctOf(s.badPct)} not fully settled${s.deadUnres.v != null ? ` · ${pctOf(s.deadUnres.v)} of those leads are dead in Zoho` : ''}</div></div>${approvedAnswer(s.topic) ? '<span class="pill p-pass">On file</span>' : '<span class="pill p-warn">Write answer</span>'}</div>`).join('')}</div>
    <div class="card"><h2>Why leads die in Zoho</h2><p class="sub">Drop-out reason recorded in Zoho, with the concern most often left unresolved on those leads.</p>
      ${drops.length ? `<ul class="list-tight">${drops.slice(0, 8).map(d => `<li><span><b>${esc(d.reason)}</b>${d.topTopic ? `<div class="small muted">Most often unresolved: ${esc(topicName(d.topTopic))} (${d.topN})</div>` : ''}</span><b>${d.n}</b></li>`).join('')}</ul>` : empty('No dead leads synced from Zoho yet.')}</div>
  </div>
  ${mat.closers.length ? `<div class="card mt"><h2>Who handles which concern best</h2><p class="sub">Share of each closer's cases that ended resolved. Blue is good, red needs coaching. Blank means fewer than 2 cases.</p><div class="tbl-wrap"><table class="heat"><thead><tr><th></th>${mat.topics.map(t => `<th>${esc(topicName(t))}</th>`).join('')}</tr></thead><tbody>${mat.closers.map(r => `<tr><td class="agent">${esc(r.c.name)}</td>${r.cells.map((c, i) => `<td><div ${heatStyle(c.v == null ? null : c.v * 10)} data-tip="<b>${esc(r.c.name)}</b><div class='row'><span>${esc(topicName(mat.topics[i]))}</span><span>${c.v == null ? '–' : pctOf(c.v)} of ${c.n}</span></div>">${c.v == null ? '–' : pctOf(c.v)}</div></td>`).join('')}</tr>`).join('')}</tbody></table></div></div>` : ''}`;
}

function viewConcernTopic(topic) {
  const stats = topicStats(scopedConcerns()), s = stats.find(x => x.topic === topic);
  const all = D.concerns.filter(k => k.topic === topic);
  if (!s && !all.length) return `<a class="back" href="#/concerns">${ic('back', 'width="16" height="16"')} All concerns</a>${empty('No cases for this topic in the selected period.')}`;
  const st = s || topicStats(all)[0], ins = D.insights[topic], d = ins?.data || {}, ans = approvedAnswer(topic), admin = isAdmin();
  const good = st.rows.filter(k => k.status === 'resolved' && k.response_quality === 'strong').slice(-3).reverse();
  const bad = st.rows.filter(k => isBad(k.status) && k.better_response).slice(-3).reverse();
  const handlers = handlersFor(topic), leadsOpen = st.unresolvedLeads.slice(0, 8);
  const tp = X.topic[topic];
  const caseCard = k => `<div class="case"><div class="small muted">${esc(closerName(k.closer_id))} · ${esc(leadName(X.lead[k.lead_id]))} · ${fmtDate(k.called_at)} <a href="#/call/${k.call_id}" style="margin-left:6px">Open call</a></div>
    <div class="quote">“${esc(k.quote || k.concern)}”</div><div class="small"><b>Closer:</b> ${esc(k.closer_response || '–')}</div>${k.status !== 'resolved' && k.better_response ? `<div class="small" style="margin-top:4px"><b>Better:</b> ${esc(k.better_response)}</div>` : ''}<div style="margin-top:6px">${cPill(k.status)}</div></div>`;
  return `<a class="back" href="#/concerns">${ic('back', 'width="16" height="16"')} All concerns</a>
  <div class="card"><div class="call-head"><div><h2 style="font-size:20px;margin:0">${esc(topicName(topic))} ${st.hard ? '<span class="pill p-fail" style="vertical-align:middle">' + ic('alert') + 'Hard to handle</span>' : ''}</h2><div class="muted small">${esc(tp?.body || '')}</div></div></div>
    <div class="statgrid" style="margin-top:14px"><div class="stat"><div class="n">${st.n}</div><div class="l">times raised</div></div><div class="stat"><div class="n">${st.leads}</div><div class="l">leads</div></div><div class="stat"><div class="n">${pctOf(st.resolvedPct)}</div><div class="l">settled on the call</div></div><div class="stat"><div class="n">${pctOf(st.weakPct)}</div><div class="l">weak or no answer</div></div><div class="stat"><div class="n">${st.deadUnres.v == null ? '–' : pctOf(st.deadUnres.v)}</div><div class="l">dead in Zoho if left open${st.deadUnres.n ? ` (${st.deadUnres.n} leads)` : ''}</div></div><div class="stat"><div class="n">${st.deadRes.v == null ? '–' : pctOf(st.deadRes.v)}</div><div class="l">dead in Zoho if settled${st.deadRes.n ? ` (${st.deadRes.n} leads)` : ''}</div></div></div>
    <div style="margin-top:12px">${stackBar(st.cnt)}${stackLegend()}</div></div>
  <div class="grid g-1-1 mt">
    <div style="display:flex;flex-direction:column;gap:16px;min-width:0">
      <div class="card"><div class="card-head"><div><h2>Approved answer</h2><p class="sub">What the AI judges closers against.</p></div>${admin ? `<button class="btn" data-act="editAnswer" data-topic="${esc(topic)}">${ans ? 'Edit' : 'Write one'}</button>` : ''}</div>
        ${ans ? `<p style="margin:0;font-size:14px">${esc(ans.body)}</p><div class="small muted" style="margin-top:8px">Set by ${esc(ans.updated_by || ans.created_by || '?')} ${rel(ans.updated_at)}</div>` : '<div class="muted small">No approved answer yet. Until one exists the AI judges by general sense and your facts.</div>'}</div>
      <div class="card"><div class="card-head"><div><h2>AI playbook draft</h2><p class="sub">${ins ? `Written from ${ins.based_on} real cases · ${rel(ins.generated_at)} · a suggestion, not used until you approve it` : 'Created automatically once there are 5 or more cases.'}</p></div>${ins ? '<span class="ai-badge">AI</span>' : ''}</div>
        ${ins ? `<h3 class="mini-h">What prospects really mean</h3><p class="small">${esc(d.what_prospects_mean)}</p><h3 class="mini-h">Why it loses deals</h3><p class="small">${esc(d.why_it_loses_deals)}</p>
          <h3 class="mini-h">Suggested answer</h3><div class="draft">${esc(d.recommended_answer)}</div>
          ${(d.key_points || []).length ? `<h3 class="mini-h">Key points</h3><ul class="clean">${d.key_points.map(x => `<li>${ic('check', 'class="ok"')}${esc(x)}</li>`).join('')}</ul>` : ''}
          ${(d.avoid || []).length ? `<h3 class="mini-h">Avoid</h3><ul class="clean">${d.avoid.map(x => `<li>${ic('x', 'class="no"')}${esc(x)}</li>`).join('')}</ul>` : ''}
          ${(d.proof_needed || []).length ? `<h3 class="mini-h">Prepare these proofs</h3><ul class="clean">${d.proof_needed.map(x => `<li>${ic('info')}${esc(x)}</li>`).join('')}</ul>` : ''}
          ${admin ? `<div class="row-actions" style="margin-top:12px"><button class="btn primary" data-act="useDraft" data-topic="${esc(topic)}">Use as the approved answer</button></div>` : ''}` : empty('Not enough cases yet.')}</div>
    </div>
    <div style="display:flex;flex-direction:column;gap:16px;min-width:0">
      ${handlers.length ? `<div class="card"><h2>Who handles it best</h2><p class="sub">Share resolved, closers with 2 or more cases.</p>${hbars(handlers.map(h => ({ label: `${esc(closerName(h.id))} <span class="muted small">${h.n} cases</span>`, value: h.v * 100, href: `#/closer/${h.id}` })), { max: 100, fmt: v => Math.round(v) + '%' })}</div>` : ''}
      <div class="card"><h2>Handled well</h2><p class="sub">Strong answers that settled the concern. Learn from these.</p>${good.length ? good.map(caseCard).join('') : '<div class="muted small">No strong examples yet.</div>'}</div>
      <div class="card"><h2>Left unsettled</h2><p class="sub">Where the concern stayed open, with a better answer.</p>${bad.length ? bad.map(caseCard).join('') : '<div class="muted small">None.</div>'}</div>
      <div class="card"><h2>Leads still carrying this concern</h2>${leadsOpen.length ? `<ul class="list-tight">${leadsOpen.map(l => `<li><span><a href="#/lead/${l.id}"><b>${esc(leadName(l))}</b></a><div class="small muted">${esc((l.closer_ids || []).map(closerName).join(', '))}</div></span>${bucketPill(l.crm_bucket)}</li>`).join('')}</ul>` : '<div class="muted small">None.</div>'}</div>
    </div></div>`;
}

/* ---------------- small panels used by call and lead pages ---------------- */
function callConcernsCard(callId) {
  const list = X.concernsByCall?.[callId] || [];
  const raised = list.length, ok = list.filter(k => k.status === 'resolved').length;
  return `<div class="card"><div class="card-head"><div><h2>Concerns raised by the prospect</h2><p class="sub">${raised ? `${raised} raised · ${ok} resolved · ${raised - ok} still open` : 'Nothing the prospect worried about on this call.'}</p></div>${raised ? '<span class="ai-badge">AI</span>' : ''}</div>
    ${list.map(k => `<div class="concern"><div class="c-top"><span class="tag" style="margin:0">${esc(topicName(k.topic))}${k.topic === 'other' && k.topic_label ? ': ' + esc(k.topic_label) : ''}</span>${k.intensity ? `<span class="muted small">${INTENSITY[k.intensity] || ''}</span>` : ''}<span style="margin-left:auto">${cPill(k.status)}</span></div>
      <div style="font-weight:550;margin-top:6px">${esc(k.concern)}</div>
      ${k.quote ? `<div class="quote">“${esc(k.quote)}”</div>` : ''}${k.segment_id != null ? `<span class="ev" data-act="goseg" data-seg="${k.segment_id}">Jump to line</span>` : ''}
      <div class="small" style="margin-top:6px"><b>Closer's answer:</b> ${esc(k.closer_response || 'No answer given.')} ${k.response_quality && k.response_quality !== 'none' ? `<span class="muted">(${label(k.response_quality)})</span>` : ''}</div>
      ${k.resolution_quote ? `<div class="small muted" style="margin-top:3px">Prospect afterwards: “${esc(k.resolution_quote)}”</div>` : ''}
      ${k.matches_answer === false ? '<div class="small down" style="margin-top:4px">Differs from the approved answer.</div>' : k.matches_answer === true ? '<div class="small up" style="margin-top:4px">Matches the approved answer.</div>' : ''}
      ${k.status !== 'resolved' && k.better_response ? `<div class="better"><b>A stronger answer:</b> ${esc(k.better_response)}</div>` : ''}</div>`).join('')}</div>`;
}

function leadConcernsCard(l, jj) {
  const roll = jj?.concerns?.length ? jj.concerns : null;
  if (!roll) {
    const own = X.concernsByLead?.[l.id] || [];
    if (!own.length) { const old = jj?.objections || []; return `<div class="card"><h2>Concerns raised</h2><p class="sub">Across all calls</p>${old.length ? `<ul class="list-tight">${old.map(o => `<li><span>${esc(o.objection)}<div class="small muted">${esc(o.how_handled || '')}</div></span>${cPill(o.status === 'resolved' ? 'resolved' : 'open')}</li>`).join('')}</ul>` : '<div class="muted small">None raised.</div>'}</div>`; }
  }
  const rows = roll || [];
  const open = rows.filter(r => r.status !== 'resolved').length;
  return `<div class="card"><h2>Concerns raised</h2><p class="sub">${rows.length ? `${rows.length} topics across all calls · ${open ? `<b class="down">${open} still open</b>` : '<b class="up">all resolved</b>'}` : 'Across all calls'}</p>
    ${rows.length ? `<ul class="list-tight">${rows.map(r => `<li><span><b>${esc(topicName(r.topic))}</b>${r.times_raised > 1 ? ` <span class="muted small">raised ${r.times_raised}×</span>` : ''}<div class="small muted">${(r.history || []).map(h => `<a href="#/call/${h.call_id}" title="${fmtDate(h.at)}">${CSTATUS[h.status]?.label || label(h.status)}</a>`).join(' → ')}</div></span>${cPill(r.status)}</li>`).join('')}</ul>` : '<div class="muted small">None raised.</div>'}</div>`;
}

function leadCrmCard(l) {
  if (!l.phone) return '';
  if (!l.crm_synced_at) return `<div class="card"><h2>Zoho CRM</h2><p class="sub">Not synced yet. The stage appears after the next sync (within 30 to 60 minutes).</p></div>`;
  if (l.crm_error) return `<div class="card"><h2>Zoho CRM</h2><div class="banner err" style="margin:0">Last sync failed: ${esc(l.crm_error)}</div></div>`;
  if (l.crm_bucket === 'not_in_crm') return `<div class="card"><h2>Zoho CRM</h2><p class="sub">Synced ${rel(l.crm_synced_at)}</p><div class="muted small">No lead with this phone number was found in Zoho.</div></div>`;
  const kv = (a, b) => b ? `<dt>${a}</dt><dd>${esc(b)}</dd>` : '';
  const money = v => v ? '₹' + Number(v).toLocaleString('en-IN') : '';
  return `<div class="card"><div class="card-head"><div><h2>Zoho CRM</h2><p class="sub">Synced ${rel(l.crm_synced_at)}${l.crm_matches > 1 ? ` · ${l.crm_matches} Zoho records share this number, newest shown` : ''}</p></div>${bucketPill(l.crm_bucket)}</div>
    <dl class="kv">${kv('Lead status', l.crm_status)}${kv('Franchise lead source', l.lead_source)}${kv('Stage', l.crm_stage)}${kv('Drop-out reason', l.crm_drop_reason)}${kv('Token amount', money(l.crm_token_amount))}${kv('Franchise fee received', money(l.crm_fee_received))}${kv('Owner', l.crm_owner)}${kv('Closer in Zoho', l.crm_closer)}${kv('Status changed', l.crm_status_at ? fmtDate(l.crm_status_at) : '')}</dl>
    ${l.crm_bucket === 'unknown' ? `<div class="banner" style="margin:12px 0 0">This Zoho status is not mapped yet. <a href="#/train?tab=crm_map" style="text-decoration:underline">Map it in Train</a>.</div>` : ''}</div>`;
}
