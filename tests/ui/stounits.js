// The crew lead checks the storage units a move went into, at Finish job (batch 13f; Richie, Nov 29: "the office
// quotes 2 storage units but they fit it in one unit , the lead needs to be able to change what they will be
// charged for before closing the job out"). Run against either edition: node tests/ui/stounits.js <file> <label>
// The hosted edition then runs again as the crew lead on the shared store, where the phone reads only its own jobs
// and asks the server which other units are free (action sto_open; the server's side is tests/function/storage.ts).
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'stounits';
const L = (m) => label + ': ' + m;
const hosted = /supabase/.test(file);
const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const H = 36e5, WH = '900 Industrial Way, Portland, OR';

(async () => {
  const A = await load(file, {});
  const { w, $, $$, click, T } = A;
  const st = () => T.state(), S = () => st().settings;
  const today = iso(new w.Date());
  const flow = () => ($('#flow').hidden ? '' : $('#flow').textContent.replace(/\s+/g, ' '));
  const sheet = () => ($('#sheet') && !$('#sheet').hidden ? $('#sheet').textContent.replace(/\s+/g, ' ') : '');
  const toast = () => ($('#toast') ? $('#toast').textContent.trim() : '');
  const logs = (j) => JSON.stringify(j.log);
  const chips = (grp) => $$('#flow [aria-label="' + grp + '"] [data-act="flow:stou"]').map((b) => b.dataset.u + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')).join();
  const sum = () => ($('#flow .card b') ? $('#flow .card b').textContent : '');
  const tapU = async (u) => { click('#flow [data-act="flow:stou"][data-u="' + u + '"]'); await sleep(10); };
  S().sto.addr = WH; S().opt.forms = false;   // no forms to sign: Finish job goes straight to the payment
  // a move into storage on the job, done unloading, Marcus leading it
  const mk = (id, name, units, more) => {
    const m = T.newJob(Object.assign(T.blankDraft(), { name, phone: '5035550199', moveDate: today, time: '08:00', from: '418 Oak St, Portland, OR', to: WH, toSto: true, items: { sofa3: 1, boxm: 20 },
      stoPlan: { units, prices: Object.fromEntries(units.map((u) => [u, 150])), hand: true } }, more || {}), S(), 'booked');
    const t0 = Date.now() - 4 * H;
    Object.assign(m, { id, status: 'active', startedAt: t0, phases: { loadStart: t0 + 0.3 * H, loadEnd: t0 + 1.5 * H, unloadStart: t0 + 2.2 * H, unloadEnd: t0 + 3.6 * H } });
    m.assign = { truckId: 't20', crew: ['Marcus', 'Dee'] };
    st().jobs.push(m);
    return m;
  };
  const asLead = async () => { st().ui.role = 'lead'; st().ui.me = 'Marcus'; T.ui.tab = 'crew'; T.render(); await sleep(10); };
  const finish = async (id) => { click('[data-act="cr:finish"][data-id="' + id + '"]'); await sleep(20); };

  /* ---------------- on to start; the crew's card ---------------- */
  ok(T.stoCrewOn(), L('Options › Crew leads check storage units: on to start'));
  const M = mk('rosa', 'Rosa Diaz', ['v6', 'v7']);
  ok(T.stoAsk(M), L('a move into storage on the job: its units are checked at Finish job'));
  await asLead();
  const line = () => $('#view .crewcard[data-job="rosa"] .cc-sub') ? $$('#view .crewcard[data-job="rosa"] .cc-sub').map((e) => e.textContent).find((t) => /Into storage/.test(t)) || '' : '';
  ok(/Into storage: Unit #6, Unit #7/.test(line()) && $('#view .crewcard[data-job="rosa"] [data-act="sto:units"]'), L('the lead’s card: “Into storage: Unit #6, Unit #7”, and Change'));

  /* ---------------- Finish job: the units first ---------------- */
  await finish('rosa');
  ok(/Before you finish/.test(flow()) && /Storage units used/.test(flow()) && M.status === 'active', L('Finish job opens “Storage units used” first; the job is still open'));
  ok(chips('Booked for this move') === 'v6*,v7*' && chips('Other free units') === 'v1,v2,v3,v4,v5,v8,v9,v10,v11,v12', L('the two booked, on; the other free units, off'));
  ok(sum() === 'Unit #6, Unit #7: $300 a month, as booked.', L('“Unit #6, Unit #7: $300 a month, as booked.”'));
  await tapU('v7');
  ok(chips('Booked for this move') === 'v6*,v7' && sum() === 'Unit #6: $150 a month, instead of $300 for Unit #6, Unit #7.', L('Unit #7 tapped off: “Unit #6: $150 a month, instead of $300 for Unit #6, Unit #7.”'));
  await tapU('v6');
  ok(sum() === 'Tap the unit or units the things went into.', L('none on: it asks for one'));
  click('#flow [data-act="flow:stook"]'); await sleep(10);
  ok(/Tap the unit or units the things went into\./.test($('#flowErr').textContent) && M.status === 'active' && M.d.stoPlan.units.join() === 'v6,v7' && !M.d.stoPlan.checked, L('and won’t go on without one'));
  await tapU('v6');
  click('#flow [data-act="flow:stook"]'); await sleep(30);
  const P = M.d.stoPlan;
  ok(P.units.join() === 'v6' && P.prices.v6 === 150 && !('v7' in P.prices) && P.checked && P.checked.by === 'Marcus' && P.checked.was.join() === 'v6,v7' && P.checked.wasMo === 300,
    L('saved: Unit #6 at $150, checked by Marcus, with what was booked'));
  ok(logs(M).indexOf('Storage units used: Unit #6, $150 a month (booked: Unit #6, Unit #7, $300; Marcus)') >= 0, L('the activity: “Storage units used: Unit #6, $150 a month (booked: Unit #6, Unit #7, $300; Marcus)”'));
  ok(M.status === 'done' && /Payment|Done/.test(flow()) && !/Storage units used/.test(flow()), L('then the job finishes, and on to the payment'));
  click('#flow [data-act="flow:close"]'); await sleep(10);
  ok(!T.stoAsk(M), L('checked: not asked again'));

  /* ---------------- the office: the account opens with the one unit ---------------- */
  st().ui.role = 'owner'; T.ui.tab = 'jobs'; T.stoSweep(); T.render(); await sleep(10);
  const acc = st().jobs.find((j) => j.id === 'sirosa');
  ok(acc && acc.d.sto.vaults.join() === 'v6' && acc.d.sto.prices.v6 === 150 && M.d.stoIn && M.d.stoIn.id === 'sirosa', L('her storage account opens with Unit #6 only, $150 a month'));

  /* ---------------- another unit instead: its price from Setup, the inventory moves with it ---------------- */
  S().sto.units.find((u) => u.id === 'v9').rate = 175;
  const O = mk('omar', 'Omar Haddad', ['v8']);
  O.stoInv = [{ id: 'i1', n: 1, unit: 'v8', name: 'Desk', note: '', ph: '', ts: Date.now(), by: 'Marcus' }, { id: 'i2', n: 2, unit: 'v8', name: '', note: '', ph: '', ts: Date.now(), by: 'Marcus' }];
  await asLead();
  await finish('omar');
  ok(chips('Booked for this move') === 'v8*' && /v7/.test(chips('Other free units')) && !/v6/.test(chips('Other free units')), L('another move: Unit #7 is free again, Unit #6 isn’t (Rosa’s in it)'));
  await tapU('v8'); await tapU('v9');
  ok(sum() === 'Unit #9: $175 a month, instead of $150 for Unit #8.', L('Unit #9 instead: its price from Setup, $175'));
  click('#flow [data-act="flow:stook"]'); await sleep(30);
  ok(O.d.stoPlan.units.join() === 'v9' && O.d.stoPlan.prices.v9 === 175 && O.stoInv.every((x) => x.unit === 'v9'), L('saved: Unit #9 at $175, and what was put in Unit #8 is in Unit #9'));
  ok(logs(O).indexOf('Storage units used: Unit #9, $175 a month (booked: Unit #8, $150; Marcus). 2 items in its inventory moved to Unit #9.') >= 0, L('the activity says so'));
  click('#flow [data-act="flow:close"]'); await sleep(10);

  /* ---------------- Change on the card, while the job is on ---------------- */
  const N = mk('nadia', 'Nadia Farouk', ['v10', 'v11']);
  await asLead();
  click('#view [data-act="sto:units"][data-id="nadia"]'); await sleep(20);
  ok(/Storage units used/.test(flow()) && $('#flow [data-act="flow:stook"]').textContent === 'Save the units', L('Change: the same units, with Save the units'));
  await tapU('v11');
  click('#flow [data-act="flow:stook"]'); await sleep(20);
  ok(N.status === 'active' && $('#flow').hidden && N.d.stoPlan.units.join() === 'v10' && N.d.stoPlan.checked.by === 'Marcus' && toast() === 'Units: Unit #10, $150 a month.', L('saved: the job stays on, “Units: Unit #10, $150 a month.”'));
  ok(/Into storage: Unit #10 · checked by Marcus/.test($$('#view .crewcard[data-job="nadia"] .cc-sub').map((e) => e.textContent).join(' ')), L('the card: “Into storage: Unit #10 · checked by Marcus”'));
  // the office sees who changed them, and what was booked
  st().ui.role = 'owner'; T.ui.tab = 'jobs'; T.render(); T.openJob('nadia'); await sleep(10);
  ok(/Marcus changed the units on the job today \d+:\d\d [AP]M\. Booked: Unit #10, Unit #11, \$300 a month\./.test(sheet()), L('the office’s job sheet: “Marcus changed the units on the job today …. Booked: Unit #10, Unit #11, $300 a month.”'));
  // the office changing them after: the lead checks again at Finish job
  click('#sheet [data-act="sto:plan"][data-u="v12"]'); await sleep(10);
  ok(N.d.stoPlan.units.join() === 'v10,v12' && !N.d.stoPlan.checked && T.stoAsk(N), L('the office adds Unit #12: the lead checks again at Finish job'));
  click('#sheet [data-act="sheet:close"]'); await sleep(10);
  await asLead();
  await finish('nadia');
  ok(/Storage units used/.test(flow()) && chips('Booked for this move') === 'v10*,v12*', L('Finish job: asked again, with Unit #10 and Unit #12'));
  click('#flow [data-act="flow:stook"]'); await sleep(30);
  ok(N.status === 'done' && logs(N).indexOf('Storage units checked: Unit #10, Unit #12, $300 a month (Marcus)') >= 0, L('the same units: “Storage units checked: …”, and the job finishes'));
  click('#flow [data-act="flow:close"]'); await sleep(10);

  /* ---------------- Exit before saving: the job stays open ---------------- */
  const E = mk('eli', 'Eli Brooks', ['v3']);
  await asLead();
  await finish('eli');
  click('#flow [data-act="flow:close"]'); await sleep(10);
  ok(E.status === 'active' && !E.d.stoPlan.checked && toast() === 'The job stays open until you check the units and finish.', L('Exit: “The job stays open until you check the units and finish.”'));

  /* ---------------- with the drive back to the shop: the units, then the drive back, then it finishes ---------------- */
  S().shopAddress = '1200 Industrial Blvd, Austin'; S().nteCap = false;
  const D = mk('dana', 'Dana Wells', ['v4'], { milesOut: '10', miles: '8', milesBack: '15' });
  D.quote = T.calc(D.d, S());
  ok(D.quote.shopTravel && D.quote.kind === 'local', L('a move into storage billing the drive back to the shop'));
  await asLead();
  await finish('dana');
  ok(/Storage units used/.test(flow()), L('Finish job: the units first'));
  click('#flow [data-act="flow:stook"]'); await sleep(20);
  ok(/Drive back to the shop/.test(flow()) && D.status === 'active' && D.d.stoPlan.checked, L('then the drive back to the shop; the job is still open'));
  click('#flow [data-act="back:ok"]'); await sleep(30);
  ok(D.status === 'done' && D.back, L('then it finishes'));
  click('#flow [data-act="flow:close"]'); await sleep(10);
  S().shopAddress = '';

  /* ---------------- switched off ---------------- */
  S().opt.stoCrew = false;
  const F = mk('fay', 'Fay Lin', ['v5']);
  await asLead();
  ok(!$('#view [data-act="sto:units"][data-id="fay"]') && !T.stoAsk(F), L('Options › Crew leads check storage units off: no Change, nothing asked'));
  await finish('fay');
  ok(F.status === 'done' && !/Storage units used/.test(flow()) && F.d.stoPlan.units.join() === 'v5', L('Finish job goes straight on; the units stay as booked'));
  click('#flow [data-act="flow:close"]'); await sleep(10);
  S().opt.stoCrew = true;
  ok(!A.errors.length, L('no errors: ' + A.errors.join(' | ')));

  if (hosted) await shared();
  process.exit(summary(label) ? 1 : 0);
})();

/* ---------------- the crew lead on the shared store: the server says which other units are free ---------------- */
async function shared() {
  const ORG = 'org-1';
  const today = iso(new Date()), t0 = Date.now() - 4 * H;
  const units = Array.from({ length: 12 }, (_, i) => ({ id: 'v' + (i + 1), name: 'Unit #' + (i + 1), size: '5×7×8 ft', rate: 150 }));
  const docs = [], put = (path, data) => { const [collection, doc_id] = path.split('/'); docs.push({ org_id: ORG, path, collection, doc_id, data, updated_at: new Date().toISOString() }); };
  put('meta/init', { ts: 1, mode: 'fresh' });
  put('org/settings', { company: 'Ace Moving', crew: ['Marcus', 'Dee'], leads: ['Marcus'], office: [{ name: 'Owner', kind: 'owner' }], forms: [], opt: { forms: false },
    contacts: { Owner: '512-555-0100', Marcus: '512-555-0101', Dee: '512-555-0102' }, trucks: [{ id: 't20', name: 'Box 2 (20 ft)', cf: 1100 }], sto: { addr: WH, units } });
  const job = (id, name, plan) => ({ id, status: 'active', createdAt: Date.now() - 864e5, startedAt: t0, phases: { loadStart: t0 + 0.3 * H, loadEnd: t0 + 1.5 * H, unloadStart: t0 + 2.2 * H, unloadEnd: t0 + 3.6 * H },
    d: { name, phone: '5035550199', email: '', moveDate: today, time: '08:00', from: '418 Oak St, Portland, OR', to: WH, toSto: true, items: [{ id: 'boxm', q: 20 }], custom: {}, stoPlan: { units: plan, prices: Object.fromEntries(plan.map((u) => [u, 150])), hand: true } },
    quote: { kind: 'local', total: 465, lines: [{ label: '2 movers, 3 hr at $140/hr', amt: 420 }, { label: 'Truck and fuel', amt: 45 }], crew: 2, hours: 3, cf: 115 },
    items: [{ id: 'boxm', name: 'Medium box', qty: 20, cf: 3 }], assign: { truckId: 't20', crew: ['Marcus', 'Dee'] }, tally: {}, payments: {}, signed: {}, extras: {}, crewNotes: {}, photos: {}, materials: {}, costs: {}, log: {} });
  put('jobs/rosa', job('rosa', 'Rosa Diaz', ['v6', 'v7']));
  put('jobs/sam', job('sam', 'Sam Ortiz', ['v2']));
  const db = { docs, access_requests: [], comm_lines: [], comm_log: [],
    members: [{ org_id: ORG, user_id: 'u-owner', email: 'o@x', staff: 'Owner', role: 'owner', ts: 1 }, { org_id: ORG, user_id: 'u-marcus', email: 'm@x', staff: 'Marcus', role: 'lead', ts: 1 }] };
  let reply = () => ({ ok: true, open: ['v6', 'v7', 'v9', 'v12'] });
  const A = await load(file, { db, org: ORG, me: { uid: 'u-marcus', email: 'm@x' }, fnReply: (b) => (b.action === 'sto_open' ? reply(b) : { ok: true, sent: 0 }) });
  const { $, $$, click, T, calls } = A;
  await sleep(900);
  const flow = () => ($('#flow').hidden ? '' : $('#flow').textContent.replace(/\s+/g, ' '));
  const chips = (grp) => $$('#flow [aria-label="' + grp + '"] [data-act="flow:stou"]').map((b) => b.dataset.u + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')).join();
  const row = (p) => db.docs.find((r) => r.org_id === ORG && r.path === p);
  T.ui.tab = 'crew'; T.render(); await sleep(20);
  click('[data-act="cr:finish"][data-id="rosa"]'); await sleep(60);
  const ask = calls.fn.filter((c) => c.body.action === 'sto_open');
  ok(ask.length === 1 && ask[0].body.jobId === 'rosa' && ask[0].body.org === ORG, L('shared, the crew lead: Finish job asks the server which units are free for the move'));
  ok(chips('Booked for this move') === 'v6*,v7*' && chips('Other free units') === 'v9,v12' && !/Checking/.test(flow()), L('its two, and the two the server says are free (not the ones this phone can’t see)'));
  click('#flow [data-act="flow:stou"][data-u="v7"]'); await sleep(10);
  click('#flow [data-act="flow:stou"][data-u="v9"]'); await sleep(10);
  click('#flow [data-act="flow:stook"]'); await sleep(700);
  const rj = row('jobs/rosa');
  ok(rj && rj.data.status === 'done' && rj.data.d.stoPlan.units.join() === 'v6,v9' && rj.data.d.stoPlan.checked.by === 'Marcus' && rj.data.d.stoPlan.checked.was.join() === 'v6,v7',
    L('saved to the shared store by the lead: Unit #6 and Unit #9, checked by Marcus, and the job done'));
  click('#flow [data-act="flow:close"]'); await sleep(10);
  // the server can't be reached: only the move's own units, and it says so
  reply = () => ({ ok: false, message: 'Could not reach the server. Check your connection.' });
  click('[data-act="cr:finish"][data-id="sam"]'); await sleep(60);
  ok(chips('Booked for this move') === 'v2*' && chips('Other free units') === '' && /MoveCrew couldn’t check which other units are free\. The office can put it in another one\./.test(flow()),
    L('no answer from the server: only its own unit, and “MoveCrew couldn’t check which other units are free.”'));
  click('#flow [data-act="flow:stook"]'); await sleep(300);
  ok(row('jobs/sam').data.status === 'done' && row('jobs/sam').data.d.stoPlan.checked.by === 'Marcus', L('it can still be checked and finished'));
  ok(!A.errors.length, L('shared: no errors (' + A.errors.slice(0, 2).join(' | ') + ')'));
}
