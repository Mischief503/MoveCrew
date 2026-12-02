// The overnight per diem (batch 19; Richie, Nov 30: "We need to add overnight per dm.. per a mover and tge company
// should have options with how this is used . Goes to company and they buy the motel or the employees get it straight
// to check and they pay for their motel themselfs"). Run against either edition: node tests/ui/perdiem.js <file> <label>
// The hosted edition then runs again on the shared store: the owner's settings are the company's, and the motel the
// office books is saved on the job for the crew's phones.
const { load, ok, sleep, summary, clone } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'perdiem';
const L = (m) => label + ': ' + m;
const hosted = /supabase/.test(file);
const H = 36e5;

(async () => {
  const A = await load(file, {});
  const { w, $, $$, click, T, go } = A;
  const st = () => T.state(), S = () => st().settings;
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const addDays = (day, n) => { const d = new w.Date(day + 'T12:00'); d.setDate(d.getDate() + n); return iso(d); };
  const today = iso(new w.Date());
  const view = () => $('#view').textContent.replace(/\s+/g, ' ');
  const sheet = () => ($('#sheet') && !$('#sheet').hidden ? $('#sheet').textContent.replace(/\s+/g, ' ') : '');
  const toast = () => ($('#toast') ? $('#toast').textContent : '');
  const type = (sel, v) => { const e = typeof sel === 'string' ? $(sel) : sel; e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
  const txt = (q) => q.lines.map((l) => l.label + ' ' + l.amt).join(' | ');
  const pdLine = (q) => q.lines.find((l) => /^Overnight per diem/.test(l.label));
  const D = addDays(today, 6), D2 = addDays(D, 1), D3 = addDays(D, 2);
  const big = { sofa3: 2, bedq: 2, dresser: 2, dintable: 1, fridge: 1, boxm: 40 };
  const draft = (o) => Object.assign(T.blankDraft(), { name: 'X', from: '418 Oak St, Austin, TX 78701', to: '77 Ridge Rd, Round Rock, TX 78664', miles: '22', moveDate: D, time: '08:00', items: clone(big) }, o || {});
  const md = (o) => draft(Object.assign({ days: [{ date: D2, time: '08:00' }, { date: D3, time: '08:00' }] }, o));

  /* ---------------- Options › Overnight per diem ---------------- */
  await go('settings', 'options'); await sleep(10);
  const sw = $('input[role="switch"][data-s="opt.perDiem"]'), row = () => sw.closest('.opt');
  ok(sw && !sw.checked && row().querySelector('.optn').hidden && /56 of 66 on/.test($('#optCount').textContent) && row().closest('.optgrp').dataset.g === 'price',
    L('Options › Quotes and pricing › Overnight per diem: off to start (56 of 66 on)'));
  ok(!T.calc(md({ stayOut: true }), S()).pd, L('off: no per diem on any quote'));
  sw.checked = true; sw.dispatchEvent(new w.Event('input', { bubbles: true })); await sleep(10);
  ok(S().opt.perDiem === true && !row().querySelector('.optn').hidden && $('[data-s="perDiem"]') && $('select[data-s="perDiemTo"]'), L('switched on: the amount and who gets it'));
  ok(!T.calc(md({ stayOut: true }), S()).pd, L('on with $0: still none'));
  type('[data-s="perDiem"]', '75');
  const sel = $('select[data-s="perDiemTo"]'), opts = Array.from(sel.options).map((o) => o.value + ': ' + o.textContent);
  ok(S().perDiem === 75 && sel.value === 'company' && opts.join(' | ') === 'company: Company books the motel | crew: On the crew’s paychecks',
    L('$75 each mover each night; who gets it: your company (it books the motel) to start, or the crew’s paychecks'));

  /* ---------------- which nights ---------------- */
  let q = T.calc(md({}), S());
  ok(!q.pd && !/per diem/.test(txt(q)), L('three days, the crew home each night: no per diem'));
  q = T.calc(md({ stayOut: true }), S());
  const q0 = T.calc(md({}), S());
  ok(q.pd && q.pd.nights === 2 && q.pd.n === q.crew && q.pd.rate === 75 && q.pd.to === 'company' && pdLine(q).amt === 150 * q.crew && pdLine(q).label === 'Overnight per diem: ' + q.crew + ' movers for 2 nights at $75 each a night' && q.total === q0.total + 150 * q.crew,
    L('the crew stays out: “' + pdLine(q).label + '” ' + pdLine(q).amt + ', on the total'));
  ok(T.calc(md({ stayOut: true, crew: '4' }), S()).pd.amt === 600 && T.calc(md({ stayOut: true, crew: '2' }), S()).pd.amt === 300, L('for the movers on the quote: 4 movers $600, 2 movers $300'));
  ok(T.calc(md({ stayOut: true, days: [{ date: D2, time: '08:00' }] }), S()).pd.nights === 1 && !T.calc(draft({ stayOut: true }), S()).pd, L('two days: one night; one day: none'));
  ok(!T.calc(md({ stayOut: true, jobType: 'labor' }), S()).pd, L('a labor-only job: none'));
  // a long-distance move: the crew drives straight there, to the window's first day, and back
  const ld = (o) => { const d = draft(Object.assign({ moveKind: 'long', from: 'Austin, TX 78701', to: 'Denver, CO 80202', miles: '920' }, o)); T.ldSync(d, S()); return d; };
  const dl = ld({});
  q = T.calc(dl, S());
  const drive = Math.ceil(920 / S().ldMiDay);
  ok(q.kind === 'long' && q.pd && q.pd.nights === drive * 2 && dl.ld.w0 === addDays(D, drive) && pdLine(q).amt === 75 * drive * 2 * q.crew,
    L('a long-distance move the crew goes with: ' + drive + ' days on the road there, to the window’s first day, and ' + drive + ' back: ' + q.pd.nights + ' nights'));
  dl.ld.day = addDays(D, 4); T.ldSync(dl, S());
  ok(T.calc(dl, S()).pd.nights === 4 + drive, L('the delivery day set: to it, and back (' + (4 + drive) + ' nights)'));
  dl.ld.crew = false; T.ldSync(dl, S());
  ok(!T.calc(dl, S()).pd, L('the crew doesn’t go with the truck: none'));

  /* ---------------- the quote ---------------- */
  click('#fab'); await sleep(15);
  type('[data-d="name"]', 'Hanley Ranch'); type('[data-d="moveDate"]', D); type('[data-d="time"]', '08:00');
  type('#qDays', '3'); await sleep(10);
  const so = $('[data-d="stayOut"]');
  ok(so && !so.checked && /The crew stays out overnight: a per diem of \$75 for each mover, each night/.test(so.closest('label').textContent), L('Days: 3 days, and “The crew stays out overnight: a per diem of $75 for each mover, each night”'));
  click(so); await sleep(10);
  st().draft.items = clone(big); st().draft.from = '418 Oak St, Austin, TX 78701'; st().draft.to = '77 Ridge Rd, Round Rock, TX 78664'; st().draft.miles = '22';
  click('[data-act="q:step"][data-s="3"]'); await sleep(20);
  const lines = $('#qLines').textContent.replace(/\s+/g, ' ');
  ok(st().draft.stayOut === true && /Overnight per diem: \d movers for 2 nights at \$75 each a night/.test(lines) && /The crew stays out 2 nights: the per diem goes to your company, which books their motel\./.test(lines),
    L('on the price, and under it: “The crew stays out 2 nights: the per diem goes to your company, which books their motel.”'));
  click('[data-act="q:book"]'); await sleep(30);
  const J = st().jobs.find((j) => j.d.name === 'Hanley Ranch');
  ok(J && J.status === 'booked' && J.quote.pd && J.quote.pd.to === 'company' && J.quote.pd.nights === 2 && J.quote.lines.some((l) => l.pd), L('booked: the quote keeps its per diem'));

  /* ---------------- the company books the motel ---------------- */
  J.assign = Object.assign({}, J.assign, { crew: ['Marcus', 'Luis'] });
  T.ui.allAlerts = true; await go('today'); await sleep(10);
  const alerts = () => $$('#view .alert').map((a) => a.querySelector('b').textContent + ' · ' + (a.querySelector('small') ? a.querySelector('small').textContent : ''));
  ok(alerts().some((a) => /^Book the crew’s motel: Hanley Ranch · 2 movers, 2 nights from \w{3}, \w{3} \d{1,2}$/.test(a)), L('Today: “Book the crew’s motel: Hanley Ranch · 2 movers, 2 nights from …”'));
  T.openJob(J.id); await sleep(10);
  ok(new RegExp('Overnight per diem: \\d movers for 2 nights at \\$75 each a night \\(\\$\\d+ on the quote\\)\\. Your company books their motel\\.').test(sheet()) && $('#sheet [data-pdmotel]') && !$('#sheet [data-pdmotel]').checked,
    L('the job sheet: the per diem, “Your company books their motel.”, and Motel booked'));
  click('#sheet [data-pdmotel]'); await sleep(10);
  type('#sheet [data-pdnote]', 'Super 8 · conf 4412'); await sleep(10);
  const ADDR = '1 Main St, Round Rock, TX 78664', GMAP = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(ADDR);
  ok(!$('#sheet .pdmap'), L('no address yet: nothing to open'));
  type('#sheet [data-pdaddr]', ADDR); await sleep(10);
  ok(J.motel && J.motel.booked && J.motel.note === 'Super 8 · conf 4412' && J.motel.addr === ADDR && J.log.some((e) => /^Motel booked/.test(e.ev)) && J.log.some((e) => /^Motel: Super 8/.test(e.ev)) && J.log.some((e) => e.ev.indexOf('Motel’s address: ' + ADDR) === 0),
    L('Motel booked, its name and confirmation, and its address, each in the activity'));
  ok($('#sheet .pdmap') && $('#sheet .pdmap').textContent === 'Open it in maps' && $('#sheet .pdmap').getAttribute('href') === GMAP && $('#sheet .pdmap').getAttribute('target') === '_blank',
    L('the job sheet: “Open it in maps”, for the office to check it'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);
  await go('today'); await sleep(10);
  ok(alerts().length > 0 && !alerts().some((a) => /Book the crew’s motel/.test(a)), L('off Today once it’s booked'));
  st().ui.role = 'lead'; st().ui.me = 'Marcus'; T.ui.tab = 'crew'; T.render(); await sleep(10);
  let card = $('#view .crewcard[data-job="' + J.id + '"]');
  ok(card && /Overnight: 2 nights away\. The office booked your motel: Super 8 · conf 4412/.test(card.textContent.replace(/\s+/g, ' ')), L('the crew’s card: “Overnight: 2 nights away. The office booked your motel: Super 8 · conf 4412”'));
  let ml = card.querySelector('.cc-pdmap');
  ok(ml && ml.textContent === ADDR && ml.getAttribute('href') === GMAP, L('and its address, a tap away from directions (Google Maps: what Android opens in its map app)'));
  // an iPhone: the address opens Apple Maps, and so do the pickup and delivery
  Object.defineProperty(w.navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', configurable: true });
  T.render(); await sleep(10);
  card = $('#view .crewcard[data-job="' + J.id + '"]'); ml = card.querySelector('.cc-pdmap');
  const route = Array.from(card.querySelectorAll('.cc-route a')).map((a) => a.getAttribute('href'));
  ok(ml.getAttribute('href') === 'https://maps.apple.com/?daddr=' + encodeURIComponent(ADDR) && route.length === 2 && route.every((h) => /^https:\/\/maps\.apple\.com\/\?daddr=/.test(h)) && T.mapHref('x') === 'https://maps.apple.com/?daddr=x',
    L('on an iPhone: Apple Maps, for the motel and for the pickup and delivery'));
  delete w.navigator.userAgent; T.render(); await sleep(5);
  ok(/^https:\/\/www\.google\.com\/maps\/dir\//.test(T.mapHref('x')), L('(back to this computer: Google Maps)'));
  st().ui.role = 'owner'; T.render(); await sleep(5);

  /* ---------------- or the crew's paychecks ---------------- */
  await go('settings', 'options'); await sleep(10);
  type('select[data-s="perDiemTo"]', 'crew'); await sleep(5);
  ok(S().perDiemTo === 'crew' && J.quote.pd.to === 'company', L('who gets it changed to the crew: a quote made before keeps its own'));
  const K = T.newJob(md({ name: 'Okafor Family', stayOut: true }), S(), 'booked');
  K.assign = { truckId: '', crew: ['Marcus', 'Luis'] }; st().jobs.push(K);
  ok(K.quote.pd.to === 'crew' && T.pdWords(K.quote) === 'The crew stays out 2 nights: the per diem goes on each mover’s paycheck, and they book their own motel.', L('a new quote: “The crew stays out 2 nights: the per diem goes on each mover’s paycheck, and they book their own motel.”'));
  ok(T.pdWords(T.calc(ld({}), S())) === 'The crew is away ' + drive * 2 + ' nights, on the road to the delivery (the window’s first day, until you set the day) and back: the per diem goes on each mover’s paycheck, and they book their own motel.',
    L('a long-distance quote says how the nights are counted'));
  await go('today'); await sleep(10);
  ok(alerts().length > 0 && !alerts().some((a) => /Book the crew’s motel/.test(a)), L('no motel for the office to book'));
  T.openJob(K.id); await sleep(10);
  ok(/It goes on each mover’s paycheck, in Payroll, and they book their own motel\./.test(sheet()) && !$('#sheet [data-pdmotel]'), L('the job sheet: “It goes on each mover’s paycheck, in Payroll, and they book their own motel.”'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);
  st().ui.role = 'lead'; st().ui.me = 'Marcus'; T.ui.tab = 'crew'; T.render(); await sleep(10);
  card = $('#view .crewcard[data-job="' + K.id + '"]');
  ok(card && /Overnight: 2 nights away\. Per diem \$75 a night on your paycheck; book your own motel\./.test(card.textContent.replace(/\s+/g, ' ')), L('the crew’s card: “Per diem $75 a night on your paycheck; book your own motel.”'));
  st().ui.role = 'owner'; T.render(); await sleep(5);

  /* ---------------- payroll ---------------- */
  const P0 = addDays(today, -12);
  const done = (name, to, crew) => {
    const j = T.newJob(Object.assign(md({ name, stayOut: true, crew: '2' }), { moveDate: P0, days: [{ date: addDays(P0, 1), time: '08:00' }, { date: addDays(P0, 2), time: '08:00' }] }), S(), 'done');
    j.quote.pd.to = to; j.assign = { truckId: '', crew }; j.startedAt = Date.now() - 12 * 864e5; j.finishedAt = j.startedAt + 50 * H; j.actualHours = 14; st().jobs.push(j); return j;
  };
  done('Reyes Move', 'crew', ['Marcus', 'Luis']);
  done('Booked Motel Move', 'company', ['Marcus', 'Dee']);
  const R = T.payrollData({ from: addDays(today, -14), to: addDays(today, -1) });
  const who = (n) => R.people.find((p) => p.name === n) || {};
  ok(who('Marcus').pd === 150 && who('Luis').pd === 150 && !who('Dee').pd && R.pd.length === 4 && R.tot.pd === 300 && R.pd.every((x) => x.j.d.name === 'Reyes Move'),
    L('payroll: $75 for each night to each mover on the crew’s-paycheck move (Marcus $150, Luis $150); none for the move the company booked the motel for'));
  ok(R.pd.map((x) => x.date).sort().join() === [P0, P0, addDays(P0, 1), addDays(P0, 1)].join(), L('the nights: after day 1 and after day 2'));
  const R1 = T.payrollData({ from: addDays(P0, 1), to: addDays(today, -1) });
  ok(R1.people.find((p) => p.name === 'Marcus').pd === 75, L('a pay period with only the second night: $75'));
  const sh = T.paySheets(R), sum = sh[0], head = sum.rows[3].map((c) => c.v);
  const pds = sh.find((s) => s.name === 'Per diem');
  const mrow = sum.rows.find((x) => x[0] === 'Marcus'), drow = sum.rows.find((x) => x[0] === 'Dee');
  ok(head[head.length - 1] === 'Per diem' && mrow[head.length - 1].v === 150 && (!drow || drow[head.length - 1].v === 0) && pds && pds.rows.length === 5 && pds.rows[0].map((c) => c.v).join() === 'Night,Employee,Move,Per diem' && pds.rows[1][2] === 'Reyes Move',
    L('the payroll file: a Per diem column, and a Per diem sheet with each night'));
  ok(sum.rows.some((r) => r[0] && /^Per diem: the overnight per diem/.test(r[0])), L('and a note on what it is'));

  /* ---------------- a bill by the clock: the movers on the job ---------------- */
  const B = T.newJob(md({ name: 'Clock Bill', stayOut: true, crew: '2', days: [{ date: D2, time: '08:00' }] }), S(), 'done');
  B.quote = Object.assign({}, B.quote, { shopTravel: false, flat: false, kind: 'local' });
  const t0 = Date.now() - 30 * H;
  B.startedAt = t0; B.phases = { loadStart: t0 + 0.5 * H, loadEnd: t0 + 6 * H, unloadStart: t0 + 25 * H, unloadEnd: t0 + 27 * H }; B.pauses = [{ from: t0 + 6.5 * H, to: t0 + 24 * H }]; B.finishedAt = t0 + 27.2 * H;
  B.assign = { truckId: '', crew: ['Marcus', 'Luis'] }; st().jobs.push(B);
  let c = T.clockBill(B), r = c.rows.find((x) => /^Overnight per diem/.test(x.label));
  const rsum = (cc) => Math.round(cc.rows.filter((x) => x.k !== 'floor').reduce((a, x) => a + x.amt, 0) * 100) / 100;
  ok(B.quote.pd.n === 2 && c.pd.n === 2 && r && r.amt === 150 && r.label === 'Overnight per diem: 2 movers for 1 night at $75 each a night' && !r.sub && rsum(c) === c.total, L('2 movers put on it, as quoted: the per diem as quoted (' + r.amt + ')'));
  B.assign.crew = ['Marcus', 'Luis', 'Dee'];
  c = T.clockBill(B); r = c.rows.find((x) => /^Overnight per diem/.test(x.label));
  ok(c.pd.n === 3 && r.amt === 225 && r.label === 'Overnight per diem: 3 movers for 1 night at $75 each a night' && r.sub === 'Quoted for 2 movers: the movers on the job' && rsum(c) === c.total,
    L('3 put on it: the per diem for 3 (' + r.amt + '), as the hours are, “Quoted for 2 movers: the movers on the job”'));

  /* ---------------- per diem extras (batch 21): the crew's own amount, and the motel's cost ---------------- */
  await go('settings', 'options'); await sleep(10);
  ok($('[data-s="perDiemCrew"]') && /On the crew’s paychecks, each mover each night/.test($('[data-s="perDiemCrew"]').closest('label, .fld, div').textContent), L('Options › Overnight per diem: the crew’s own amount, under who gets it'));
  S().perDiemCrew = 60; S().perDiemTo = 'crew';
  const X = T.newJob(Object.assign(md({ name: 'Crew Rate Move', stayOut: true, crew: '2' }), { moveDate: P0, days: [{ date: addDays(P0, 1), time: '08:00' }] }), S(), 'done');
  X.assign = { truckId: '', crew: ['Marcus', 'Luis'] }; X.startedAt = Date.now() - 12 * 864e5; X.finishedAt = X.startedAt + 30 * H; X.actualHours = 12; st().jobs.push(X);
  ok(X.quote.pd.rate === 75 && X.quote.pd.crew === 60 && X.quote.pd.to === 'crew', L('the crew’s own amount: the customer pays $75 a night, each mover gets $60, kept on the quote'));
  const RX = T.payrollData({ from: addDays(today, -14), to: addDays(today, -1) }), xp = RX.pd.filter((x) => x.j === X);
  ok(xp.length === 2 && xp.every((x) => x.amt === 60), L('Payroll pays the crew’s $60 a night, to each mover'));
  ok(T.pdCrewOf({ rate: 75, to: 'crew' }, S()) === 60 && T.pdCrewOf({ rate: 75, to: 'crew' }, Object.assign({}, S(), { perDiemCrew: 0 })) === 75, L('a quote made without it (the call center’s): the company’s amount now, else the customer’s'));
  T.openJob(X.id); await sleep(10);
  ok(/It goes on each mover’s paycheck, in Payroll, \$60 a night, and they book their own motel\./.test(sheet()), L('the job sheet: “It goes on each mover’s paycheck, in Payroll, $60 a night, …”'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);
  S().perDiemTo = 'company'; S().perDiemCrew = 0;
  const Y = T.newJob(Object.assign(md({ name: 'Motel Cost Move', stayOut: true, crew: '2' }), { days: [{ date: D3, time: '08:00' }] }), S(), 'booked');
  st().jobs.push(Y); T.openJob(Y.id); await sleep(10);
  ok($('#sheet [data-pdcost]') && $('#sheet [data-pdcost]').dataset.money === '1', L('the motel box asks for the motel’s cost'));
  type('#sheet [data-pdcost]', '24000'); await sleep(10);
  ok(Y.motel.cost === 240 && Y.costs.some((c) => c.id === 'motel' && c.amt === 240 && c.cat === 'Motel' && c.label === 'Motel (1 night)') && T.costTotal(Y) === 240 && /In the job’s costs: \$240 \(Motel\)\./.test(sheet()),
    L('$240: in the job’s costs, as Motel (1 night)'));
  type('#sheet [data-pdcost]', '27500'); await sleep(10);
  ok(Y.costs.filter((c) => c.id === 'motel').length === 1 && T.costTotal(Y) === 275 && Y.log.some((e) => /^Motel’s cost: \$275/.test(e.ev)), L('changed to $275: still one line, and the activity says so'));
  type('#sheet [data-pdcost]', ''); await sleep(10);
  ok(!Y.costs.some((c) => c.id === 'motel') && !(Y.motel.cost > 0) && Y.log.some((e) => /^Motel’s cost cleared/.test(e.ev)), L('cleared: out of the job’s costs'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);
  ok(!A.errors.length, L('no errors: ' + A.errors.join(' | ')));

  if (hosted) await shared();
  process.exit(summary(label) ? 1 : 0);
})();

/* ---------------- the shared store: the owner's settings, and the motel saved on the job ---------------- */
async function shared() {
  const ORG = 'org-1';
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
  const docs = [], put = (path, data) => { const [collection, doc_id] = path.split('/'); docs.push({ org_id: ORG, path, collection, doc_id, data, updated_at: new Date().toISOString() }); };
  put('meta/init', { ts: 1, mode: 'fresh' });
  put('org/settings', { company: 'Ace Moving', crew: ['Marcus', 'Dee'], leads: ['Marcus'], office: [{ name: 'Owner', kind: 'owner' }], forms: [], opt: { forms: false, perDiem: true }, perDiem: 80, perDiemTo: 'company',
    contacts: { Owner: '512-555-0100', Marcus: '512-555-0101', Dee: '512-555-0102' }, dishPack: 1 });
  const pd = { rate: 80, nights: 2, n: 2, to: 'company', amt: 320 };
  put('jobs/m1', { id: 'm1', status: 'booked', createdAt: Date.now() - 864e5,
    d: { name: 'Priya Nair', phone: '5125550199', email: '', moveDate: day(5), time: '08:00', from: '418 Oak St, Austin, TX', to: '77 Ridge Rd, Waco, TX', stayOut: true, days: [{ date: day(6), time: '08:00' }, { date: day(7), time: '08:00' }], items: [{ id: 'boxm', q: 20 }], custom: {} },
    quote: { kind: 'local', total: 785, lines: [{ label: '2 movers, 3 hr at $140/hr', amt: 420, k: 'hours' }, { label: 'Truck and fuel', amt: 45, k: 'fixed' }, { label: 'Overnight per diem: 2 movers for 2 nights at $80 each a night', amt: 320, k: 'fixed', pd: 1 }], crew: 2, hours: 3, cf: 60, fixed: 365, pd },
    items: [{ id: 'boxm', name: 'Medium box', qty: 20, cf: 3 }], assign: { truckId: '', crew: ['Marcus', 'Dee'] }, tally: {}, payments: {}, signed: {}, extras: {}, crewNotes: {}, photos: {}, materials: {}, costs: {}, log: {} });
  const db = { docs, access_requests: [], comm_lines: [], comm_log: [], members: [{ org_id: ORG, user_id: 'u-owner', email: 'o@x', staff: 'Owner', role: 'owner', ts: 1 }] };
  const A = await load(file, { db, org: ORG, me: { uid: 'u-owner', email: 'o@x' } });
  const { w, $, $$, T } = A;
  await sleep(900);
  const row = (p) => db.docs.find((r) => r.org_id === ORG && r.path === p);
  const type = (sel, v) => { const e = $(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
  T.ui.allAlerts = true; T.ui.tab = 'today'; T.render(); await sleep(20);
  const alerts = () => $$('#view .alert').map((a) => a.querySelector('b').textContent + ' · ' + (a.querySelector('small') ? a.querySelector('small').textContent : ''));
  ok(alerts().some((a) => /^Book the crew’s motel: Priya Nair · 2 movers, 2 nights from /.test(a)), L('shared: Today on the owner’s phone, for the company’s job'));
  T.openJob('m1'); await sleep(20);
  const box = $('#sheet [data-pdmotel]');
  box.checked = true; box.dispatchEvent(new w.Event('input', { bubbles: true })); box.dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(20);
  type('#sheet [data-pdnote]', 'Hampton Inn · conf 88172'); await sleep(20);
  type('#sheet [data-pdaddr]', '4259 N I-35, Waco, TX 76705'); await sleep(700);
  const m = row('jobs/m1').data.motel;
  ok(m && m.booked === true && m.by === 'Owner' && m.note === 'Hampton Inn · conf 88172' && m.addr === '4259 N I-35, Waco, TX 76705', L('Motel booked, its name and its address: saved on the job in the shared store, for the crew’s phones'));
  // the owner changes who gets it: saved in the company's settings
  T.ui.tab = 'settings'; T.ui.setSec = 'options'; T.render(); await sleep(20);
  type('select[data-s="perDiemTo"]', 'crew'); type('[data-s="perDiem"]', '90'); await sleep(700);
  const sv = row('org/settings').data;
  ok(sv.perDiemTo === 'crew' && sv.perDiem === 90, L('the owner’s change to who gets it and the amount: saved in the company’s settings'));
  ok(!A.errors.length, L('shared: no errors (' + A.errors.slice(0, 2).join(' | ') + ')'));
}
