/* Demo dataset — fictional closers, leads and calls so the dashboard can be explored without a backend.
   Shapes match what the Supabase adapter returns. Nothing here is real data. */
(function () {
  function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
  const R = mulberry32(20261209);
  const pick = a => a[Math.floor(R()*a.length)];
  const between = (a,b) => a + R()*(b-a);
  const clamp = (v,a,b) => Math.max(a,Math.min(b,v));
  const DAY = 86400000;
  const uid = (p,i) => `${p}-${String(i).padStart(4,'0')}`;

  function compute(rubric, checks, breaches){
    const sc = rubric.scoring, w = {}, na = {};
    rubric.checks.forEach(c => { w[c.id] = c.weight; na[c.id] = !!c.allow_na; });
    const ap = checks.filter(c => c.score != null);
    const ws = ap.reduce((s,c)=>s+w[c.id],0) || 1;
    let base = ap.reduce((s,c)=>s + w[c.id]*c.score/sc.scale_max,0)/ws*100;
    const sev = {}; rubric.guardrails.forEach(g => sev[g.id] = g.severity);
    const ids = [...new Set(breaches.map(b=>b.id))];
    base -= ids.filter(i=>sev[i]==='major').length*sc.major_penalty + ids.filter(i=>sev[i]==='minor').length*sc.minor_penalty;
    const crit = ids.some(i=>sev[i]==='critical');
    if (crit) base = Math.min(base, sc.critical_cap);
    const score = Math.round(clamp(base,0,100)*10)/10;
    return {score, verdict: score>=sc.pass_mark && !crit ? 'PASS' : 'FAIL', crit};
  }

  const CLOSERS = [
    {name:'Aarav Mehta',  skill:{opening_rapport:8.6,discovery:8.2,model_clarity:8.4,objection_handling:7.9,next_step:8.5,professionalism:9.0}, risk:.02},
    {name:'Isha Kapoor',  skill:{opening_rapport:8.9,discovery:7.1,model_clarity:7.6,objection_handling:6.8,next_step:6.4,professionalism:8.6}, risk:.04},
    {name:'Kabir Anand',  skill:{opening_rapport:7.2,discovery:6.4,model_clarity:6.9,objection_handling:5.8,next_step:6.9,professionalism:7.4}, risk:.11},
    {name:'Meera Joshi',  skill:{opening_rapport:8.0,discovery:8.7,model_clarity:8.9,objection_handling:8.3,next_step:7.4,professionalism:8.8}, risk:.02},
    {name:'Vihaan Rao',   skill:{opening_rapport:6.9,discovery:5.9,model_clarity:6.2,objection_handling:5.4,next_step:5.6,professionalism:6.8}, risk:.16},
    {name:'Naina Bhatia', skill:{opening_rapport:7.8,discovery:7.6,model_clarity:7.2,objection_handling:7.0,next_step:7.8,professionalism:8.1}, risk:.05},
  ];
  const CITIES = ['Pune','Jaipur','Lucknow','Indore','Nagpur','Surat','Bhopal','Patna','Kochi','Chandigarh','Noida','Ranchi','Guwahati','Vadodara','Coimbatore'];
  const FIRST = ['Rohit','Sanjay','Pooja','Amit','Neha','Vikram','Sunita','Manish','Deepa','Arjun','Kavita','Rajesh','Anil','Priya','Harish','Tarun','Shweta','Gaurav','Nitin','Rekha'];
  const LAST = ['Sharma','Verma','Patel','Singh','Gupta','Nair','Reddy','Mishra','Joshi','Agarwal','Khan','Das','Iyer','Chauhan'];
  const STAGES = ['new','discovery','proposal_sent','site_visit','negotiation','thinking','token_paid','won','lost'];
  const STAGE_OUTCOME = {new:'next_call_scheduled',discovery:'next_call_scheduled',proposal_sent:'agreement_sent',site_visit:'site_visit_planned',negotiation:'negotiating',thinking:'needs_time',token_paid:'token_paid',won:'token_paid',lost:'not_interested'};
  const OBJ = [['Investment looks high for his budget','Walked through the cost split and the payback model without promising a number.'],
    ['Wants guarantee of returns','Explained that returns depend on location and sales; shared outlet averages.'],
    ['Family has to approve first','Offered a joint call with the family.'],
    ['Unsure about the shop location','Agreed to review the site photos together.'],
    ['Heard royalty is too high','Compared royalty against what is included in the support.'],
    ['Comparing with another burger brand','Highlighted the brand reach and supply chain support.']];
  const COMMIT = [['closer','Send the franchise agreement draft'],['closer','Share outlet P&L samples'],['closer','Arrange a site visit with the area manager'],['prospect','Share property photos and location pin'],['prospect','Discuss with family and revert'],['closer','Call back with the final fee structure']];
  const SUMMARY = {
    new:['First conversation. Prospect is exploring a franchise and asked about the model and the investment range.','Introductory call: closer explained the brand and qualified budget and city.'],
    discovery:['Closer went deeper on budget, location and timeline; prospect shared property details.','Prospect clarified the budget and said another family member is involved in the decision.'],
    proposal_sent:['Closer walked through the franchise model and promised to send the agreement draft.','Prospect asked for written terms; closer committed to a draft within a day.'],
    site_visit:['A site visit was agreed after the prospect shared the shop location.','Closer arranged an area manager visit for the proposed site.'],
    negotiation:['Prospect negotiated on royalty and set-up cost; closer held to the standard terms.','Terms discussion: prospect wants a lower deposit and asked for a final offer.'],
    thinking:['Prospect liked the model but needs time to decide and discuss with family.','Prospect is comparing options and asked for a call next week.'],
    token_paid:['Prospect confirmed and the booking amount was received.','Closer closed the deal; prospect paid the token amount.'],
    won:['Prospect confirmed and the booking amount was received.'],
    lost:['Prospect decided not to proceed because of budget and location concerns.','Prospect said the investment does not fit right now.']};
  const BREACH_QUOTES = {income_guarantee:'You will get your full investment back within one year, I can assure you.', wrong_fees:'The total fee is just eight lakh, there is nothing more to pay.',
    unauthorised_discount:'I can waive the deposit for you, just do not tell anyone.', competitor_disparagement:'That other brand is a scam, everyone loses money there.',
    pressure_tactics:'Only one slot is left in your city, pay today or you will lose it.', rude_language:'Did you not understand? Why are you wasting my time?', no_next_step:'Okay, bye then.'};

  function build(){
    const rubric = JSON.parse(JSON.stringify(window.__RUBRIC_DEFAULT__));
    const now = Date.now();
    const closers = CLOSERS.map((c,i) => ({id: uid('cl',i+1), name: c.name, email: c.name.toLowerCase().replace(' ','.')+'@example.com', ...c}));
    const leads = [], calls = [], flags = [], journeys = {}, analyses = {}, transcripts = {};
    let callN = 0, flagN = 0;
    const nLeads = 62;
    for (let li = 0; li < nLeads; li++){
      const closer = pick(closers);
      const finalStage = pick(['new','discovery','discovery','proposal_sent','proposal_sent','site_visit','negotiation','negotiation','thinking','thinking','token_paid','lost','lost']);
      const idx = STAGES.indexOf(finalStage);
      const nCalls = clamp(Math.round(1 + idx*0.55 + between(-.6,1.6)), 1, 7);
      const unresolved = R() < .12;
      const name = pick(FIRST) + ' ' + pick(LAST);
      const phone = unresolved ? null : '9' + String(Math.floor(R()*1e9)).padStart(9,'0');
      const display = unresolved ? name + ' ' + pick(['Ji','Bhai','Sir']) + ' ' + pick(CITIES) : name;
      const city = pick(CITIES), budget = pick(['25 lakh','30 lakh','40 lakh','50 lakh','60 lakh']);
      const lead = {id: uid('ld', li+1), phone, name: display, city, closer_ids:[closer.id], call_count:nCalls, analysed_count:nCalls,
                    first_call_at:null, last_call_at:null, avg_score:null, created_at:null};
      const gapsPlan = Array.from({length:Math.max(0,nCalls-1)}, () => Math.floor(between(1,8)));
      const lastAgo = R() < .8 ? between(.1, 8) : between(10, 26);
      let t = now - lastAgo*DAY - gapsPlan.reduce((a,b)=>a+b,0)*DAY;
      const sc = [], tl = [], objs = [], comm = [];
      for (let k = 0; k < nCalls; k++){
        const stageAfter = STAGES[Math.min(idx, Math.round(k/(Math.max(1,nCalls-1))*idx))] || 'new';
        const last = k === nCalls-1;
        const stage = last ? finalStage : (k === 0 ? 'discovery' : STAGES[Math.max(1, Math.min(idx, k))]);
        callN++;
        const id = uid('cl', callN).replace('cl-','call-');
        t += k ? gapsPlan[k-1] * DAY : 0;
        if (t > now - 600000) t = now - Math.floor(between(1,6))*3600000;
        const checks = rubric.checks.map(ch => {
          const na = ch.allow_na && R() < .35;
          const base = closer.skill[ch.id] + (k*0.15) + between(-1.6, 1.4);
          return {id: ch.id, name: ch.name, weight: ch.weight, score: na ? null : Math.round(clamp(base,1,10)*10)/10,
                  reasoning: na ? 'No objection was raised on this call.' : pick(['Handled well, with a clear explanation.','Adequate, but missed a chance to tailor to the prospect.','Strong execution with specific examples.','Went through the motions without confirming understanding.'])};
        });
        const breaches = [];
        if (R() < closer.risk){
          const g = pick(rubric.guardrails.filter(g => g.id !== 'no_next_step'));
          breaches.push({id:g.id, name:g.name, severity:g.severity, evidence:{quote:BREACH_QUOTES[g.id], segment_id: 6}, reasoning:'Direct statement on the call that breaches this guardrail.'});
        }
        if (checks.find(c=>c.id==='next_step').score < 4 && !breaches.length){
          const g = rubric.guardrails.find(g=>g.id==='no_next_step');
          breaches.push({id:g.id, name:g.name, severity:g.severity, evidence:{quote:BREACH_QUOTES.no_next_step, segment_id:15}, reasoning:'The call ended without an agreed follow-up.'});
        }
        const r = compute(rubric, checks, breaches);
        const outcome = last ? STAGE_OUTCOME[finalStage] : (k===0?'next_call_scheduled':pick(['next_call_scheduled','agreement_sent','needs_time','site_visit_planned']));
        const qual = {}; rubric.qualification_fields.forEach((q,qi) => {
          const cap = qi < 2 ? true : (R() < .35 + k*.15);
          const vals = {budget:budget, city:city, property:pick(['Own shop 600 sq ft','Rented space available','Looking for a site']), timeline:pick(['Within 2 months','3-6 months']), decision_makers:pick(['Wife and brother','Father','Business partner']), background:pick(['Runs a garment store','Retired from a bank job','IT professional'])};
          qual[q.id] = {name:q.name, required:!!q.required, captured:cap, value: cap ? vals[q.id] : null};
        });
        const ob = R() < .55 ? [pick(OBJ)] : [];
        const cm = [pick(COMMIT)];
        ob.forEach(o => objs.push({objection:o[0], first_call_index:k+1, status: last && R()<.5 ? 'open' : 'resolved', how_handled:o[1]}));
        comm.push({owner:cm[0][0], what:cm[0][1], due: R()<.5 ? 'within 2 days' : null, status: last ? 'pending' : pick(['done','done','pending','missed'])});
        const dur = Math.floor(between(2.5, 22)*60);
        const mets = {closer_talk_ratio: Math.round(between(.38,.68)*100)/100, closer_talk_sec:Math.round(dur*.52), prospect_talk_sec:Math.round(dur*.4), dead_air_sec:Math.round(between(0,25)), longest_silence_sec:Math.round(between(2,12)), closer_questions:Math.floor(between(3,18)), turns:Math.floor(between(30,120)), speakers_labelled:true,
          qualification_completeness: Math.round(Object.values(qual).filter(q=>q.captured).length/Object.keys(qual).length*100)/100, required_fields_captured:true, call_language:pick(['Hinglish','Hinglish','Hindi','English'])};
        const analysis = {rubric_version:rubric.version, model:'claude-haiku-5-5', score:r.score, base_score:r.score, band: r.score>=85?'Excellent':r.score>=70?'Good':r.score>=55?'Needs work':'Poor', verdict:r.verdict,
          outcome, outcome_detail: outcome==='site_visit_planned' ? 'Visit planned for next week' : null, summary: pick(SUMMARY[stage] || SUMMARY.discovery),
          checks, guardrails:breaches, qualification:qual, objections: ob.map(o=>({objection:o[0], handled:R()<.8, how_handled:o[1]})),
          commitments:[{owner:cm[0][0], what:cm[0][1], due:null}], buyer_signals:{positive: R()<.7?['Asked about timelines','Shared property details']:[], negative: R()<.3?['Hesitant about the investment size']:[]},
          next_step: pick(['Send the agreement draft','Site visit next week','Call back after the family discussion',null]),
          unverified_claims:[], strengths:[pick(['Warm opening and clear introduction','Asked structured qualifying questions','Explained the model in simple terms'])],
          weaknesses:[pick(['Did not confirm a dated next step','Interrupted the prospect twice','Skipped the budget discussion'])], coaching:[pick(['End every call with a specific date and time for the next touchpoint.','Pause after the prospect raises a concern and confirm it is resolved before moving on.','Summarise what you heard before presenting the numbers.'])],
          metrics:mets, sentiment:{prospect_start:'neutral', prospect_end: R()<.7?'positive':'neutral', closer_tone: breaches.some(b=>b.id==='rude_language')?'rude':'warm'}, closer_segment_ids:[0,2,4,6,8,10,12,14,16], usage:{input_tokens:4200, output_tokens:900}};
        analyses[id] = analysis;
        const call = {id, closer_id:closer.id, lead_id:lead.id, raw_contact: phone || display, called_at:new Date(t).toISOString(), duration_sec:dur, status:'done', summary:analysis.summary, score:r.score, verdict:r.verdict, outcome,
                      flag_count:breaches.length, error:null, language:mets.call_language, drive_url:'#', file_name:`Call ${phone || display}_${new Date(t).toISOString().slice(2,10).replace(/-/g,'')}_101500.m4a`, analysed_at:new Date(t+3600000).toISOString(), check_scores:Object.fromEntries(checks.map(c=>[c.id,c.score])), attempts:1, reanalyse:false, updated_at:new Date(t+3600000).toISOString()};
        calls.push(call); sc.push(r.score);
        breaches.forEach(b => flags.push({id:uid('fl',++flagN), call_id:id, lead_id:lead.id, closer_id:closer.id, guardrail_id:b.id, name:b.name, severity:b.severity, quote:b.evidence.quote, reasoning:b.reasoning,
                      status: R()<.3 ? pick(['confirmed','dismissed']) : 'open', reviewed_by:null, review_note:null, reviewed_at:null, created_at:call.analysed_at}));
        tl.push({call_index:k+1, date:call.called_at, headline: analysis.summary.slice(0,90), stage_after: stage});
      }
      const cs = calls.filter(c=>c.lead_id===lead.id);
      lead.first_call_at = cs[0].called_at; lead.last_call_at = cs[cs.length-1].called_at; lead.created_at = lead.first_call_at;
      lead.avg_score = Math.round(cs.reduce((s,c)=>s+c.score,0)/cs.length*10)/10;
      const last = cs[cs.length-1], daysSince = (now - new Date(last.called_at))/DAY;
      const gaps = cs.slice(1).map((c,i)=>Math.round((new Date(c.called_at)-new Date(cs[i].called_at))/DAY*10)/10);
      const momentum = finalStage==='lost' ? 'lost' : (finalStage==='token_paid'||finalStage==='won') ? 'won' : daysSince>9 ? 'stalling' : (sc[sc.length-1] >= sc[0] ? 'rising' : 'steady');
      const qs = {}; cs.forEach(c => Object.entries(analyses[c.id].qualification).forEach(([k,q]) => { if (q.captured) qs[k] = {id:k, field:q.name, value:q.value, from_call:c.called_at}; }));
      const risks = [];
      if (daysSince > 9 && !['lost','token_paid','won'].includes(finalStage)) risks.push(`No contact for ${Math.floor(daysSince)} days — lead is going cold.`);
      if (objs.some(o=>o.status==='open')) risks.push('An objection is still unresolved from the latest call.');
      journeys[lead.id] = {lead_id:lead.id, stage:finalStage, momentum, win_probability: finalStage==='lost'?0:finalStage==='token_paid'?100:Math.round(clamp(20+idx*9+between(-8,10),5,90)), call_count:nCalls, model: nCalls>1?'claude-haiku-5-5':'rules', updated_at:last.analysed_at,
        summary: nCalls===1 ? last.summary : `${display} first spoke to ${closer.name} about a ${budget} franchise in ${city}. Over ${nCalls} calls the lead moved from discovery to ${finalStage.replace('_',' ')}. ${objs.length? 'Main concern: '+objs[0].objection.toLowerCase()+'. ':''}${momentum==='stalling'?'Contact has dropped off recently.':momentum==='lost'?'The lead has dropped out.':'Momentum is '+momentum+'.'}`,
        journey:{facts:{calls:nCalls, talk_minutes:Math.round(cs.reduce((s,c)=>s+c.duration_sec,0)/60*10)/10, gaps_days:gaps, avg_gap_days: gaps.length? Math.round(gaps.reduce((a,b)=>a+b,0)/gaps.length*10)/10:null, days_since_last_call:Math.round(daysSince*10)/10, scores:sc, score_trend: sc.length>1?Math.round((sc[sc.length-1]-sc[0])*10)/10:null},
          timeline:tl, objections:objs, commitments:comm, qualification:Object.values(qs), buyer_signals:analyses[last.id].buyer_signals, risks,
          next_best_action: finalStage==='lost'?'Archive; revisit in 90 days with a new-outlet offer.':daysSince>9?'Call today: re-open the conversation and propose a dated next step.':pick(['Send the agreement draft and fix a call for tomorrow.','Confirm the site visit date with the prospect.','Set up a call with the family to close the open concern.']),
          closer_coaching: nCalls>1 ? ['Confirm each objection is resolved before moving on to the next topic.'] : [], single_call: nCalls===1}};
      leads.push(lead);
    }
    // a few calls still moving through the pipeline
    const queue = [];
    const spare = leads.filter(l=>!l.phone).slice(0,2).concat(leads.slice(0,6));
    spare.slice(0,8).forEach((l,i) => {
      callN++;
      const status = ['queued','queued','transcribing','transcribed','transcribed','error','skipped','queued'][i];
      const c = {id:uid('call', callN), closer_id:l.closer_ids[0], lead_id:l.id, raw_contact:l.phone||l.name, called_at:new Date(now - (i+1)*1800000).toISOString(), duration_sec:null, status, summary:null, score:null, verdict:null, outcome:null,
        flag_count:0, error: status==='error' ? 'RuntimeError: audio could not be decoded' : status==='skipped' ? 'file too small' : null, error_stage: status==='error'?'transcribe':null, language:null, drive_url:'#', file_name:`Call ${l.phone||l.name}_261209_${100000+i*1111}.m4a`, analysed_at:null, attempts: status==='error'?3:status==='queued'?0:1, reanalyse:false, updated_at:new Date(now).toISOString()};
      calls.push(c); queue.push(c);
    });
    const runs = [];
    ['sync','transcribe','analyze','journeys'].forEach((s,i)=> { for (let k=0;k<3;k++) runs.push({id:uid('run',runs.length+1), stage:s, host: s==='transcribe'?'kaggle-gpu':'github-actions', started_at:new Date(now-(k*2+i*0.2)*3600000).toISOString(), finished_at:new Date(now-(k*2+i*0.2)*3600000+ (s==='transcribe'?2400000:90000)).toISOString(), processed:Math.floor(between(0,9)), errors: R()<.1?1:0, note: s==='sync'?'seen 412, new 3, skipped 0':''}); });
    runs.sort((a,b)=>b.started_at.localeCompare(a.started_at));
    return {closers, leads, calls, journeys, flags, runs, rubric, analyses, queue};
  }

  // transcript for the detail view, generated deterministically from the analysis
  function transcriptFor(analysis, call){
    const q = analysis.qualification, rnd = mulberry32(call.id.split('-')[1]*7+3);
    const p = a => a[Math.floor(rnd()*a.length)];
    const city = q.city?.value || 'your city', budget = q.budget?.value || 'your budget';
    const lines = [
      ['closer','Good morning, this is your franchise advisor from Burger Singh. Is this a good time to talk?'],
      ['prospect','Yes, please go ahead.'],
      ['closer',`Last time we spoke about opening an outlet in ${city}. Have you had a chance to think about it?`],
      ['prospect',`Yes, I am planning an investment of around ${budget}.`],
      ['closer','Great. Do you already have a shop or property identified for the outlet?'],
      ['prospect', q.property?.value ? q.property.value + '.' : 'Not yet, I am still looking.'],
      ['closer', analysis.guardrails[0] ? BREACH_QUOTES[analysis.guardrails[0].id] : 'Let me explain how the franchise model works, including the support we provide.'],
      ['prospect', analysis.objections[0] ? analysis.objections[0].objection + '.' : 'That sounds interesting, please continue.'],
      ['closer', analysis.objections[0] ? analysis.objections[0].how_handled : 'The brand supports you with training, supply chain and marketing.'],
      ['prospect','Okay, that makes sense.'],
      ['closer','What is your timeline for starting, and who else will be part of the decision?'],
      ['prospect', (q.timeline?.value||'Within a few months') + '. ' + (q.decision_makers?.value ? 'I will discuss with my ' + q.decision_makers.value.toLowerCase() + '.' : '')],
      ['closer', analysis.next_step ? 'Then let us do this: ' + analysis.next_step.toLowerCase() + '.' : 'Alright, I will call you again soon.'],
      ['prospect','Yes, that works for me.'],
      ['closer','I will follow up on WhatsApp with the details. Thank you for your time.'],
      ['prospect','Thank you, bye.'],
    ];
    let t = 0;
    return lines.map((l,i) => { const len = 3 + Math.floor(rnd()*7); const s = {id:i, start:t, end:t+len, text:l[1], speaker:null, _who:l[0]}; t += len + 1 + Math.floor(rnd()*2); return s; });
  }
  window.__DEMO_BUILD__ = build;
  window.__DEMO_TRANSCRIPT__ = transcriptFor;
  window.__DEMO_RNG__ = {R, pick, between};
})();
