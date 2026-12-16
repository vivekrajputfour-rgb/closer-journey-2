/* Demo extras #2: lead persona + temperature, Zoho notes, follow-ups, and the Lead-scoring / email config.
   Wraps window.__DEMO_BUILD__ again so the base demo stays untouched. Nothing here is real. */
(function () {
  const base = window.__DEMO_BUILD__;
  const DAY = 86400000;

  const PERSONA_RULES = [
    ['funds_ready', 'Funds ready in hand', 'Prospect says the investment money is arranged and available now.', 'hot', 25],
    ['location_ready', 'Property or location ready', 'Prospect already has a shop, site or specific location in mind.', 'hot', 20],
    ['clear_timeline', 'Wants to start soon', 'Prospect gives a near-term timeline and sounds decisive.', 'hot', 15],
    ['asked_next_steps', 'Asks about agreement / token / next steps', 'Prospect asks about the agreement, token amount or how to proceed.', 'hot', 20],
    ['budget_below', 'Budget clearly below requirement', "Prospect's budget is well under what the model needs.", 'cold', 20],
    ['wants_foco', 'Only wants company-run (FOCO)', 'Prospect only wants a company-operated outlet.', 'cold', 15],
    ['just_enquiring', 'Only casually enquiring', 'Prospect is comparing many options with no intent to commit.', 'cold', 15],
  ];
  const PROFESSIONS = [
    ['runs a garment shop', 'business_owner', 'retail'], ['IT professional in a software firm', 'salaried', 'software'],
    ['owns a wholesale distribution business', 'business_owner', 'wholesale'], ['chartered accountant', 'professional', 'finance'],
    ['runs a medical store', 'business_owner', 'pharmacy'], ['real estate dealer', 'self_employed', 'real estate'],
    ['bank manager', 'salaried', 'banking'], ['runs a coaching institute', 'business_owner', 'education'],
    ['NRI investor', 'investor', 'investment'], ['restaurant owner', 'business_owner', 'food'],
    ['government officer', 'salaried', 'government'], ['runs a mobile and electronics shop', 'business_owner', 'retail'],
  ];
  const INTERESTS = ['wants a second income', 'passionate about food and QSR', 'expanding the family business', 'wants to be his own boss',
    'investing retirement savings', 'wants a brand with supply-chain support', 'looking for a semi-passive business', 'first-time entrepreneur'];
  const HOT_REASONS = ['Funds are arranged and ready to deploy.', 'Already has a shop location in mind.', 'Asked directly about the token amount and agreement.', 'Wants to open within the next two months.', 'Sounded decisive and positive on the last call.'];
  const WARM_REASONS = ['Interested but still arranging funds.', 'Likes the model, needs a family discussion.', 'Wants to see a site before deciding.', 'Comparing with one other brand.'];
  const COLD_REASONS = ['Budget is well below the requirement.', 'Only wants a company-operated outlet.', 'Just gathering information for now.', 'No contact for a while; gone quiet.'];
  const BUDGETS = ['Less than 30 lakhs', '26 to 60 Lacs', '60 Lacs to 1 Crore', '36-44 lacs', 'More than 44 lacs'];
  const FUNDS = ['Own Funds', 'Loan', 'Friends & Family'];
  const OCC = ['Businessman', 'Salaried', 'Self-Employed', 'Seasoned Business Owner (Running an established business)', 'First-Time Business Owner (Starting first business)'];
  const NOTE_TEXT = ['Discussed BS Franchise, shared the model and investment. Will follow up.',
    'Prospect wants a site visit before deciding. Sharing location options.',
    'Explained ROI and payback, prospect asked for franchisee references.',
    'Spoke to prospect, he will discuss with family and revert this week.',
    'Sent the agreement draft, awaiting review. Follow up for sign-off.',
    'Prospect negotiating on the deposit. Sent revised numbers.'];

  function enrich(built) {
    const { R, pick, between } = window.__DEMO_RNG__;
    const now = Date.now();
    // Lead-scoring signals in Train
    const t0 = new Date(now - 18 * DAY).toISOString();
    PERSONA_RULES.forEach(([key, title, body, dir, w], i) => built.training.push({ id: 'tr-pr-' + key, kind: 'persona_rule', key, title, body, severity: null, weight: w, options: { direction: dir }, active: true, sort: 100 + i * 10, created_by: 'starter set', updated_by: null, created_at: t0, updated_at: t0 }));

    const followups = [];
    built.leads.forEach(l => {
      const j = built.journeys[l.id]; if (!j) return;
      const win = j.win_probability ?? 30;
      const stage = j.stage;
      const temp = ['token_paid', 'won'].includes(stage) || win >= 58 ? 'hot' : (stage === 'lost' || win <= 22 ? 'cold' : 'warm');
      const [prof, emp, work] = pick(PROFESSIONS);
      const reasons = (temp === 'hot' ? HOT_REASONS : temp === 'cold' ? COLD_REASONS : WARM_REASONS).slice();
      const rpick = []; for (let i = 0; i < (temp === 'warm' ? 2 : 3) && reasons.length; i++) rpick.push(reasons.splice(Math.floor(R() * reasons.length), 1)[0]);
      const interests = []; for (let i = 0; i < 1 + Math.floor(R() * 2); i++) interests.push(pick(INTERESTS));
      const fromCrm = l.phone && l.crm_synced_at && l.crm_bucket !== 'not_in_crm'
        ? { occupation: pick(OCC), budget: pick(BUDGETS), age: String(28 + Math.floor(R() * 25)), city: l.city, funds_source: pick(FUNDS), qsr_experience: R() < .25 ? 'Yes' : 'No', location_in_mind: R() < .5 ? 'Yes' : 'No' }
        : {};
      j.temperature = temp;
      j.persona = { profession: prof, employment: emp, work_type: work, interests: [...new Set(interests)], investment_capacity: fromCrm.budget || pick(BUDGETS),
                    buying_intent: temp === 'hot' ? 'ready' : temp === 'warm' ? 'exploring' : pick(['comparing', 'not_now']), decision_role: pick(['sole decision maker', 'needs family approval', 'with a business partner']),
                    reasons: rpick, temperature_score: win, from_crm: fromCrm };
      j.journey.temperature_reasons = rpick;

      // Zoho notes on synced, open leads
      const active = !['won', 'dead', 'token_received', 'ignore'].includes(l.crm_bucket) && !['won', 'lost', 'token_paid'].includes(stage);
      if (l.phone && l.crm_synced_at && l.crm_bucket !== 'not_in_crm' && R() < .75) {
        const nN = 1 + Math.floor(R() * 3), notes = [];
        for (let i = 0; i < nN; i++) notes.push({ content: pick(NOTE_TEXT), by: (l.closer_ids || []).map(id => built.closers.find(c => c.id === id)?.name).filter(Boolean)[0] || 'Closer', by_email: null, at: new Date(new Date(l.last_call_at).getTime() + (i + 1) * between(.2, 1.5) * DAY).toISOString(), title: null });
        notes.sort((a, b) => b.at.localeCompare(a.at));
        l.crm_notes = notes; l.crm_last_note_at = notes[0].at; l.crm_last_note_by = notes[0].by;
      }
      l.crm_profile = Object.keys(fromCrm).length ? fromCrm : null;

      // Follow-up for active leads
      if (!active) return;
      const roll = R();
      let due, autoStatus = null, autoReason = null, status = 'pending', assumed = R() < .4, confirmedBy = null;
      if (roll < .3) due = now - between(1, 10) * DAY;             // overdue
      else if (roll < .45) due = now + between(0, 0.4) * DAY;      // today
      else if (roll < .85) due = now + between(1, 6) * DAY;        // upcoming
      else if (roll < .93) { due = now - between(1, 5) * DAY; status = 'done'; confirmedBy = 'demo@example.com'; } // done by hand
      else { due = now - between(1, 5) * DAY; autoStatus = 'done_auto'; autoReason = 'A new CRM note was added on ' + new Date(now - between(0, 2) * DAY).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ', so contact was likely made.'; }
      const action = j.journey.next_best_action || pick(['Confirm the agreement and fix the token date.', 'Set up the site visit.', 'Share franchisee references and book a call.']);
      followups.push({ lead_id: l.id, closer_id: (l.closer_ids || [])[0], due_at: new Date(due).toISOString(),
        due_text: assumed ? null : pick(['call after the weekend', 'Thursday evening', 'after Diwali', 'next week', null]),
        date_assumed: assumed, reason: (j.summary || '').slice(0, 160), action, source: assumed ? 'default' : pick(['call', 'note']),
        source_call_id: null, source_sig: 'demo', confidence: pick(['high', 'medium', 'low']), baseline_note_at: l.crm_last_note_at || null,
        auto_status: autoStatus || (due < now ? 'overdue' : 'open'), auto_done_reason: autoReason, status,
        confirmed_by: confirmedBy, confirmed_at: confirmedBy ? new Date().toISOString() : null,
        created_at: new Date(now - between(1, 6) * DAY).toISOString(), updated_at: new Date(now).toISOString() });
    });
    built.followups = followups;
    built.config = {
      email: { enabled: false, test_mode: true, test_to: '', managers: [], send_hour_ist: 8, sender_name: 'Burger Singh Franchise', reply_to: '' },
      followups: { default_days: 2, active_buckets: ['new', 'not_reached', 'contacted', 'qualified', 'meeting_set', 'meeting_successful', 'meeting_failed', 'negotiation'] },
    };
    return built;
  }
  window.__DEMO_BUILD__ = () => enrich(base());
})();
