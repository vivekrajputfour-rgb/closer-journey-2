/* Demo extras: Zoho stages, per-call concerns, training items and AI playbooks for the fictional demo data.
   Wraps window.__DEMO_BUILD__ so the base demo dataset stays untouched. Nothing here is real. */
(function () {
  const base = window.__DEMO_BUILD__;
  const DAY = 86400000;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // topic -> [prospect concern, verbatim quote, closer answer, better answer, difficulty (0-1), weight]
  const T = {
    setup_cost_high: ['Total setup cost is more than expected', 'This setup cost looks far too high for me.', 'Explained the cost split between fit-out, equipment and deposit.', 'Show a line-by-line cost sheet and the lean-format option before the prospect has to ask.', .45, .30],
    budget_low: ['Own funds are lower than the requirement', 'I do not have this much budget right now.', 'Mentioned that financing is possible but gave no detail.', 'Offer the smaller format and the staged payment plan, with approved figures.', .35, .12],
    royalty_fee_high: ['Royalty and franchise fee look high', 'The royalty is very high, what profit will be left for me?', 'Said the royalty pays for brand, supply chain and support.', 'Break down what the royalty covers in rupees per month and compare with doing it alone.', .5, .18],
    roi_payback: ['Not clear how soon the money comes back', 'Tell me how long it will take to get my money back.', 'Gave a general answer that it depends on sales.', 'Share the approved payback range from live outlets and the assumptions behind it, never a guarantee.', .55, .28],
    location_fit: ['Unsure the proposed location will work', 'Will this work for my location or not?', 'Promised the area manager would check the site.', 'Ask for the pin and footfall photos on the call and give a dated site-visit slot.', .25, .15],
    rent_high: ['Rent at the proposed property is too high', 'The rent at this place is quite high.', 'Suggested negotiating with the landlord.', 'Share the rent-to-sales ratio the brand recommends and ask for the alternate site.', .3, .07],
    brand_demand: ['Doubts the brand will pull customers in a small city', 'Will the brand work in a small city?', 'Listed the cities with existing outlets.', 'Quote outlet sales from a comparable city using approved numbers.', .3, .06],
    competition: ['Comparing with another burger brand', "The other brand's offer is cheaper.", 'Highlighted brand reach and supply chain.', 'Ask what exactly the other offer includes, then compare like for like.', .3, .08],
    foco_model: ['Wants a company-operated or lower-involvement model', 'I am interested in the company-operated model.', 'Explained the franchise-owned model only.', 'State clearly which models are open today and the terms for each.', .5, .06],
    delivery_aggregators: ['Asks about Swiggy and Zomato availability', 'Will the outlet be available on Swiggy and Zomato?', 'Said it is available without detail.', 'Confirm onboarding timeline and commission range from approved facts.', .25, .05],
    operations_staff: ['Worried about hiring and managing staff', 'Who will manage the staff, I have no experience.', 'Mentioned training is provided.', 'Describe the staffing plan per shift and the training days, with an outlet manager example.', .3, .06],
    support_supply: ['Wants clarity on supply chain and support', 'Where will the raw material come from?', 'Said the supply chain is handled by the brand.', 'Explain the supply route, delivery frequency and escalation contact.', .2, .05],
    agreement_terms: ['Questions on agreement terms and lock-in', 'What does the agreement say about exit?', 'Offered to send the draft.', 'Walk through term, renewal and exit in plain words and send the draft the same day.', .35, .05],
    trust_proof: ['Wants proof from existing franchisees', 'Please connect me with an existing franchisee.', 'Promised to share references.', 'Arrange two franchisee calls within 48 hours.', .4, .10],
    family_approval: ['Family has to approve first', 'I have to ask at home first.', 'Asked the prospect to discuss and revert.', 'Offer a joint call with the family and send a one-page summary for them.', .4, .16],
    timing: ['Not ready to decide right now', 'I need a little more time.', 'Agreed to call after a few weeks.', 'Fix a dated follow-up and share what changes if they wait.', .3, .10],
    time_commitment: ['Cannot give full time to the outlet', 'I also have a job, I will not get the time.', 'Said a manager can run it.', 'Explain the owner time needed per week and the manager option with costs.', .3, .04],
  };
  const HARD = ['roi_payback', 'setup_cost_high', 'royalty_fee_high', 'foco_model', 'trust_proof'];
  const topicIds = Object.keys(T);

  function weightedPick(R, ids, w) { const tot = ids.reduce((s, i) => s + w(i), 0); let x = R() * tot; for (const i of ids) { x -= w(i); if (x <= 0) return i; } return ids[0]; }

  function enrich(built) {
    const { R, pick, between } = window.__DEMO_RNG__;
    const now = Date.now(), starter = window.__STARTER__ || [];
    const owners = ['Closer desk A', 'Closer desk B', 'Closer desk C'];

    // ---- training items (starter set with ids) ----
    const t0 = new Date(now - 20 * DAY).toISOString();
    built.training = starter.map((s, i) => ({ id: 'tr-' + String(i + 1).padStart(3, '0'), kind: s.kind, key: s.key, title: s.title, body: s.body, severity: s.severity, weight: s.weight, options: s.options || {}, active: true, sort: s.sort ?? 100, created_by: 'starter set', updated_by: null, created_at: t0, updated_at: t0 }));
    // two approved answers so the demo shows the feature working
    [['roi_payback', 'Payback depends on location, size and sales, so I will not give a promise. I can share the payback range seen at comparable live outlets with the assumptions behind it, and we can run your numbers together after the site visit.', 'Approved answer: ROI and payback'],
     ['family_approval', 'Of course, a decision like this should be taken with the family. Let us fix a short call with them this week; I will send a one-page summary of the model and the investment so everyone sees the same facts.', 'Approved answer: family approval']]
      .forEach(([topic, body, title], i) => built.training.push({ id: 'tr-ans-' + i, kind: 'answer', key: 'answer_' + topic, title, body, severity: null, weight: null, options: { topic }, active: true, sort: 400 + i, created_by: 'demo@example.com', updated_by: null, created_at: t0, updated_at: t0 }));
    built.training.push({ id: 'tr-fact-1', kind: 'fact', key: 'fact_1', title: 'Royalty covers brand, supply chain and support', body: 'The royalty covers the brand licence, central supply chain and ongoing operational support.', severity: null, weight: null, options: {}, active: true, sort: 300, created_by: 'demo@example.com', updated_by: null, created_at: t0, updated_at: t0 });

    // ---- Zoho stage per lead + concerns per call ----
    const byLead = {}; built.calls.forEach(c => { if (c.status === 'done') (byLead[c.lead_id] ||= []).push(c); });
    const concerns = []; let n = 0;
    const crmFor = (stage, momentum) => {
      const r = R();
      switch (stage) {
        case 'lost': return ['Dead Lead', 'Dead-Leads', 'dead'];
        case 'won': return [pick(['Full Franchise Fee Collected', 'Franchise Agreement Signed']), 'Closed Won', 'won'];
        case 'token_paid': return ['Token Amount Received', 'Meeting Successful', 'token_received'];
        case 'negotiation': return [r < .5 ? 'Term Sheet Signed' : 'Initial Closer Meeting Successful', 'Meeting Successful', r < .5 ? 'negotiation' : 'meeting_successful'];
        case 'site_visit': return ['Initial Closer Meeting Successful', 'Meeting Successful', 'meeting_successful'];
        case 'proposal_sent': return [r < .6 ? 'Initial Closer Meeting Successful' : 'Initial Closer Meeting Set', 'Meeting Successful', r < .6 ? 'meeting_successful' : 'meeting_set'];
        case 'thinking': return [r < .5 ? 'Initial Closer Meeting Successful' : 'Parked Lead', r < .5 ? 'Meeting Successful' : 'Parked Leads', r < .5 ? 'meeting_successful' : 'parked'];
        case 'discovery': return [r < .5 ? 'Qualified' : 'Initial Closer Meeting Set', 'Contacted Leads', r < .5 ? 'qualified' : 'meeting_set'];
        default: return ['2nd Contact Failed', 'Unanswered Leads', 'not_reached'];
      }
    };

    built.leads.forEach(l => {
      const j = built.journeys[l.id], cs = (byLead[l.id] || []).sort((a, b) => a.called_at.localeCompare(b.called_at));
      if (!j || !cs.length) return;
      const closer = built.closers.find(c => c.id === l.closer_ids[0]);
      const skill = closer?.skill?.objection_handling ?? 7;
      const lastIdx = cs.length - 1;
      const lost = j.stage === 'lost', won = ['won', 'token_paid'].includes(j.stage);
      let deathTopic = null;
      cs.forEach((c, k) => {
        const maxN = k === 0 ? 2 : 2, cnt = R() < .15 ? 0 : (R() < .55 ? 1 : (R() < .6 ? 2 : maxN));
        const used = new Set();
        const ids = [];
        for (let i = 0; i < cnt; i++) { const t = weightedPick(R, topicIds.filter(x => !used.has(x)), x => T[x][5]); used.add(t); ids.push(t); }
        if (lost && k === lastIdx) { deathTopic = pick(HARD); if (!used.has(deathTopic)) ids.push(deathTopic); }
        ids.forEach(t => {
          const tp = T[t];
          let p = clamp(.95 - tp[4] * .9 + (skill - 7) * .09 + k * .05, .08, .95);
          if (won) p = Math.min(.97, p + .25);
          if (lost && t === deathTopic && k === lastIdx) p = 0;
          const r = R();
          const status = r < p ? 'resolved' : r < p + (1 - p) * .35 ? 'partial' : r < p + (1 - p) * .8 ? 'unresolved' : 'not_addressed';
          const quality = status === 'resolved' ? (R() < .6 ? 'strong' : 'ok') : status === 'partial' ? 'ok' : status === 'unresolved' ? 'weak' : 'none';
          const approved = built.training.some(x => x.kind === 'answer' && x.options.topic === t);
          concerns.push({
            id: 'cc-' + String(++n).padStart(5, '0'), call_id: c.id, lead_id: l.id, closer_id: c.closer_id, called_at: c.called_at, topic: t, topic_label: null,
            concern: tp[0], quote: tp[1], segment_id: 7, intensity: (lost && t === deathTopic) ? 'deal_breaker' : pick(['question', 'question', 'hesitation']),
            status, closer_response: status === 'not_addressed' ? 'The closer moved on without answering.' : tp[2],
            resolution_quote: status === 'resolved' ? 'Okay, I understand, that is fine.' : status === 'unresolved' ? 'I still need to think about it.' : null,
            response_quality: quality, better_response: status === 'resolved' && quality === 'strong' ? null : tp[3], matches_answer: approved ? R() < .7 : null, created_at: c.analysed_at,
          });
        });
        // keep the per-call analysis in step so the old fields still make sense
        const a = built.analyses[c.id]; if (a) { const mine = concerns.filter(x => x.call_id === c.id); a.concerns = mine; a.objections = mine.map(x => ({ objection: x.concern, handled: x.status === 'resolved', how_handled: x.closer_response })); a.metrics.concerns_raised = mine.length; a.metrics.concerns_resolved = mine.filter(x => x.status === 'resolved').length; }
      });

      // ---- journey-level roll-up (same rules as worker/closerqa/journey.py rollup_concerns) ----
      const mine = concerns.filter(x => x.lead_id === l.id), by = {};
      mine.forEach(x => (by[x.topic] ||= []).push(x));
      j.journey.concerns = Object.entries(by).map(([topic, arr]) => {
        const last = arr[arr.length - 1].status; const raised = arr.length;
        const status = last === 'resolved' ? (raised > 1 ? 'resolved' : 'resolved') : raised > 1 ? 'recurring' : last === 'partial' ? 'partial' : 'open';
        return { topic, label: T[topic] ? T[topic][0] : topic, times_raised: raised, status, last_status: last, history: arr.map(x => ({ call_id: x.call_id, status: x.status, at: x.called_at })) };
      });
      j.journey.objections = j.journey.concerns.map(x => ({ objection: x.label, status: x.status === 'resolved' ? 'resolved' : 'open', how_handled: '' }));

      // ---- Zoho ----
      if (!l.phone) { l.crm_bucket = null; l.crm_synced_at = null; return; }
      if (R() < .06) { Object.assign(l, { crm_bucket: 'not_in_crm', crm_synced_at: new Date(now - between(.1, 5) * 3600000).toISOString() }); return; }
      const [status, stage, bucket] = crmFor(j.stage, j.momentum);
      const SRC = [['Facebook', 22], ['Instagram', 12], ['Google Ads', 18], ['Website', 14], ['Franchise India', 8], ['Franchise Discovery', 6], ['Incoming Call', 7], ['Franchise Referral', 5], ['WhatsApp', 8]];
      const GOOD_SRC = ['Franchise Referral', 'Incoming Call', 'Google Ads', 'Franchise India'], POOR_SRC = ['Facebook', 'Instagram', 'WhatsApp'];
      const pool = SRC.flatMap(([n, w]) => Array(w * (['won', 'token_received', 'negotiation', 'meeting_successful'].includes(bucket) && GOOD_SRC.includes(n) ? 2 : bucket === 'dead' && POOR_SRC.includes(n) ? 2 : 1)).fill(n));
      const lead_source = pool[Math.floor(R() * pool.length)];
      const reasons = deathTopic && !T[deathTopic] ? [] : null;
      Object.assign(l, {
        lead_source, zoho_id: '4' + String(Math.floor(R() * 1e15)).padStart(15, '0'), crm_status: status, crm_stage: stage, crm_bucket: bucket,
        crm_drop_reason: bucket === 'dead' ? ({ roi_payback: "ROI... Didn't understand the model", setup_cost_high: 'Setup cost too high', royalty_fee_high: 'Royalty or franchise fee too high', foco_model: 'Looking for FOCO', trust_proof: 'Invested somewhere else' }[deathTopic] || 'Budget is too low') : null,
        crm_owner: pick(owners), crm_closer: closer?.name || null, crm_token_amount: ['token_received', 'won'].includes(bucket) ? pick([100000, 200000, 250000]) : null,
        crm_fee_received: bucket === 'won' ? pick([500000, 800000]) : null, crm_status_at: new Date(new Date(l.last_call_at).getTime() + between(.2, 2) * DAY).toISOString(),
        crm_synced_at: new Date(now - between(.1, 5) * 3600000).toISOString(), crm_matches: 1, crm_error: null,
      });
    });
    built.concerns = concerns;

    // ---- AI playbooks (drafts) for topics with enough cases ----
    const insights = {};
    topicIds.forEach(t => {
      const arr = concerns.filter(x => x.topic === t); if (arr.length < 5) return;
      const tp = T[t];
      insights[t] = { topic: t, based_on: arr.length, model: 'claude-haiku-5-5', generated_at: new Date(now - 2 * 3600000).toISOString(), data: {
        what_prospects_mean: `${tp[0]}. Behind it is usually fear of committing a large sum without a clear picture of what comes back and who carries the risk.`,
        why_it_loses_deals: 'Leads where this concern stayed unresolved after the last call were far more likely to end dead in Zoho than leads where it was settled on the call.',
        recommended_answer: tp[3] + ' Use only approved figures; where a number is missing, say [FIGURE NEEDED] and promise a dated follow-up.',
        key_points: ['Acknowledge the concern before answering', 'Use one approved figure, not a range of guesses', 'Confirm with the prospect that it is settled', 'Fix a dated next step'],
        avoid: ['Changing the subject', 'Promising returns or profit', 'Saying "it depends" with nothing after it'],
        proof_needed: ['A one-page cost and payback sheet from live outlets', 'Two franchisee references prepared for calls'],
        best_example: 'The strongest handling restated the concern, gave one approved number and asked the prospect to confirm it made sense.' } };
    });
    built.insights = insights;
    return built;
  }

  window.__DEMO_BUILD__ = () => enrich(base());
  window.__DEMO_TOPICS__ = T;
})();
