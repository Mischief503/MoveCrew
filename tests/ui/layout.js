// What only a real browser can see (Chromium, like a phone): on each role's screens, nothing runs off the
// side of the screen (on a 390, 360 and 320 wide phone, a tablet, and a phone turned sideways), nothing a
// person taps sits under the bottom bar, the round New quote button or the
// preview bar, every button is big enough for a thumb (36 px or more each way), and the text is readable:
// the status colours and greys on every look reach 4.5:1, and axe-core's colour-contrast rule passes on
// the busiest screens in six looks. (Richie, Oct 15: "Is everything well organized in the ui double and
// triple check everything".)
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('playwright-core')); }
const fs = require('fs'), path = require('path');
let AXE = ''; try { AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'); } catch (e) { /* the contrast rule needs axe-core (npm install in tests/ui) */ }
const FILE = 'file://' + path.resolve(__dirname + '/../../build/tally-artifact.html');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m); };

/* ---------- getting to each screen ---------- */
const tap = async (p, sel, w) => { await p.click(sel); await sleep(w || 120); };
const pv = async (p, role, staff) => { await tap(p, '[data-act="more:open"]'); await tap(p, '[data-act="more:preview"]'); await tap(p, `#more [data-act="pv:set"][data-role="${role}"][data-staff="${staff}"]`, 250); };
const more = async (p, tab, sec) => {
  await tap(p, '[data-act="more:open"]');
  await tap(p, `#more [data-act="more:go"][data-tab="${tab}"]${tab === 'settings' ? ':not([data-sec])' : ''}`, 200);
  if (sec) await tap(p, `[data-act="set:open"][data-sec="${sec}"]`, 200);
};
const tabTo = async (p, tab) => { const b = await p.$(`#tabs [data-act="tab"][data-tab="${tab}"]`); if (b) { await b.click(); await sleep(150); } else await more(p, tab); };
const jobId = (p, name) => p.evaluate((n) => window.__tally.state().jobs.find((j) => j.d.name === n).id, name);
const openJob = async (p, name) => {
  const id = await jobId(p, name); await tabTo(p, 'jobs');
  await p.click(`[data-act="job:open"][data-id="${id}"]`); await sleep(250);
  await p.evaluate(() => document.querySelectorAll('#sheet details').forEach((d) => { d.open = true; })); await sleep(80);
};
const clockIn = (p, names) => p.evaluate((ns) => { const st = window.__tally.state(); ns.forEach((n) => { if (!st.shifts.some((x) => x.who === n && !x.outAt)) st.shifts.push({ id: 'lt' + n, who: n, inAt: Date.now() - 36e5, outAt: 0, activity: 'Job day', note: '', late: 0, breaks: [] }); }); window.__tally.render(); }, names);
const startPriya = (p) => p.evaluate(() => {
  const st = window.__tally.state(), j = st.jobs.find((x) => x.d.name === 'Priya Nair'), t = Date.now();
  ['Marcus', 'Dee', 'Luis'].forEach((n) => { if (!st.shifts.some((x) => x.who === n && !x.outAt)) st.shifts.push({ id: 'lt' + n, who: n, inAt: t - 2 * 36e5, outAt: 0, activity: 'Job day', note: '', late: 0, breaks: [] }); });
  j.status = 'active'; j.startedAt = t - 90 * 6e4; j.phases = { loadStart: t - 80 * 6e4, loadEnd: t - 30 * 6e4 };
  j.crewOn = { Marcus: [{ in: j.startedAt, out: 0 }], Dee: [{ in: j.startedAt, out: 0 }], Luis: [{ in: j.startedAt, out: 0 }] };
  window.__tally.render();
});
// Nadia Farouk's job running for 5 hours, Marcus's movers panel open with Dee picked; or (billed) two more 2 hours in, finished
const moversTo = (p, billed) => p.evaluate((b) => {
  const T = window.__tally, st = T.state(), N = st.jobs.find((j) => j.d.name === 'Nadia Farouk'), H = 36e5, now = Date.now(), t0 = now - 5 * H, d = new Date();
  N.d.moveDate = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  Object.assign(N, { status: 'active', startedAt: t0, phases: { loadStart: t0 }, crewOn: { Marcus: [{ in: t0, out: 0 }], Kim: [{ in: t0, out: 0 }] } });
  if (b) { T.mvAdd(N, 'Dee', 1, t0 + 2 * H, 'Marcus'); T.mvAdd(N, 'Luis', 1, t0 + 2 * H, 'Marcus'); Object.assign(N, { status: 'done', finishedAt: now, actualHours: 5 }); N.phases.unloadEnd = now; T.applyClock(N); }
  T.render(); return N.id;
}, !!billed).then(async (id) => { await pv(p, 'lead', 'Marcus'); if (!billed) { await tap(p, `#view [data-job="${id}"] .cc-movers [data-act="mv:open"]`, 250); await tap(p, '#mover [data-act="mv:pick"][data-n="Dee"]', 150); } });
// Marcus makes a new quote on Priya Nair's job, as far as the given step
const rqTo = async (p, step) => {
  await pv(p, 'lead', 'Marcus'); const id = await jobId(p, 'Priya Nair');
  await tap(p, `#view [data-job="${id}"] [data-act="rq:open"]`, 250);
  await tap(p, '#rq [data-act="rq:inc"][data-id="sofa3"]', 60); await tap(p, '#rq [data-act="rq:inc"][data-id="piano"]', 60);
  if (step !== 'items') await tap(p, '#rq [data-act="rq:step"][data-s="review"]', 200);
  if (step === 'sign') await tap(p, '#rq [data-act="rq:step"][data-s="sign"]', 200);
};
const fillDraft = (p, step) => p.evaluate(() => { Object.assign(window.__tally.state().draft, { name: 'Test Person', phone: '512-555-0100', from: '1 Main St, Austin', to: '9 Oak Ave, Round Rock', miles: '18', items: { boxm: 30, sofa3: 1, bedq: 1 } }); window.__tally.render(); }).then(() => tap(p, `[data-act="q:step"][data-s="${step}"]`, 200));

// storage inventory (batch 13e, Nov 26): pictures drawn in the page, a few named, a long name, one with no picture and
// one taken out: on a storage account (Lena Wu, Unit #3 and Unit #4), or on a move into storage today (the crew's card)
// the overnight per diem (batch 19): a three-day move the crew stays out on, today, the motel booked: a long name and its address
const pdSeed = (p) => p.evaluate(() => {
  const T = window.__tally, S = T.state().settings, iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'), day = (n) => iso(new Date(Date.now() + n * 864e5));
  S.opt.perDiem = true; S.perDiem = 75; S.perDiemTo = 'company';
  const m = T.newJob(Object.assign(T.blankDraft(), { name: 'Hanley Ranch, the Whitfield-Okonkwo family', phone: '5125550147', moveDate: day(0), time: '07:00', from: '418 Oak St, Austin, TX', to: '1907 Lakeshore Dr, Round Rock, TX', miles: '22', stayOut: true,
    days: [{ date: day(1), time: '07:00' }, { date: day(2), time: '07:00' }], items: { sofa3: 1, bedq: 2, dresser: 2, boxm: 30 } }), S, 'booked');
  m.assign.crew = ['Marcus', 'Dee']; m.motel = { booked: true, by: 'Owner', at: Date.now(), note: 'Hampton Inn & Suites · confirmation 4412-88172-TX', addr: '2700 S Interstate 35, Round Rock, TX 78681' };
  T.state().jobs.push(m); T.save(); T.render();
});
// Close out and the bill locked once it's signed (batch 20): Marcus Tull signed at the end (a long name), the review
// link set; Lena Wu's paid, signed move for the lock on the job sheet, then closed out
const coSeed = (p) => p.evaluate(() => {
  const T = window.__tally, S = T.state().settings, st = T.state();
  S.opt.closeOut = true; S.reviewUrl = 'https://g.page/r/ace-moving-and-storage-of-central-texas/review';
  const M = st.jobs.find((j) => j.d.name === 'Marcus Tull'); M.d.name = 'Marcus Tull-Abernathy and the Okonkwo-Whitfield family';
  M.signed.push({ id: 'sgM', formId: 'f_deliv', title: 'Delivery receipt and release', name: M.d.name, sig: '', ts: Date.now() - 36e5, by: 'Marcus', bill: T.totalOf(M) });
  T.ui.co = M.id; T.save(); T.render();
});
const invSeed = (p, crew) => p.evaluate((cr) => {
  const T = window.__tally, iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const pic = (bg, fg) => { const c = document.createElement('canvas'); c.width = c.height = 160; const g = c.getContext('2d'); g.fillStyle = bg; g.fillRect(0, 0, 160, 160); g.fillStyle = fg; g.fillRect(30, 50, 100, 70); return c.toDataURL('image/jpeg', 0.7); };
  const L = [['Sofa, 3 seat', 'Small scratch on the left arm', '#e8e2d8', '#5b7c99'], ['Dresser, 4 drawers', '', '#efe9e1', '#8b5a2b'], ['Queen bed frame in three pieces, the bolts taped to the headboard', '', '#e9eef2', '#6b4f3a'], ['', '', '#f1ede6', '#c89b5e'], ['Kitchen boxes (6)', 'Fragile: dishes', '#ece8e1', '#c39a62'], ['Bike', '', '#e4ece6', '#b23b3b']];
  const units = cr ? ['v5', 'v6'] : ['v3', 'v4'], t = Date.now() - 864e5;
  const inv = L.map((x, i) => ({ id: 'it' + i, n: i + 1, unit: units[i < 4 ? 0 : 1], name: x[0], note: x[1], ph: 'ph' + i, ts: t + i * 6e4, by: i < 4 ? 'Marcus' : 'Owner', data: pic(x[2], x[3]) }));
  inv.push({ id: 'it6', n: 7, unit: units[1], name: 'Floor lamp', note: '', ph: '', ts: t + 9e5, by: 'Owner' });
  if (cr) {
    const m = T.newJob(Object.assign(T.blankDraft(), { name: 'Rosa Diaz-Villanueva', moveDate: iso(new Date()), time: '07:00', from: '418 Oak St', to: 'Warehouse', toSto: true, items: { sofa3: 1 }, stoPlan: { units, prices: { v5: 150, v6: 150 }, hand: false } }), T.state().settings, 'booked');
    m.assign.crew = ['Marcus', 'Dee']; m.stoInv = inv; T.state().jobs.push(m); T.ui.open['si:' + m.id] = true;
  } else {
    const a = T.stoNewAcct({ name: 'Lena Wu', phone: '5035550142', email: '', vaults: units, start: iso(new Date(Date.now() - 20 * 864e5)) }, 'Owner');
    inv[5].out = iso(new Date()); inv[5].outBy = 'Owner'; a.stoInv = inv;
  }
  T.save(); T.render();
}, !!crew);

const SCREENS = {
  'owner Today': async () => {},
  'owner Jobs': async (p) => { await tabTo(p, 'jobs'); },
  'owner Board': async (p) => { await tabTo(p, 'dispatch'); },
  'owner Chat': async (p) => { await tabTo(p, 'chat'); },
  'owner Reports': async (p) => { await tabTo(p, 'reports'); },
  // Storage (batch 13, Nov 22): the vaults, free and taken, and who owes: past due, owing, paid up, and a long name
  'owner Storage': async (p) => { await p.evaluate(() => { const T = window.__tally, iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'), ago = (n) => iso(new Date(Date.now() - n * 864e5));
    T.stoNewAcct({ name: 'Lena Wu', phone: '5035550142', email: '', vaults: ['v3', 'v4'], rate: 150, start: ago(40) }, 'Owner');
    const b = T.stoNewAcct({ name: 'Christopher Montgomery-Hall', phone: '', email: '', vaults: ['v7'], rate: 150, start: ago(45) }, 'Owner'); T.addPayment(b, T.balOf(b), 'Cash');
    T.stoNewAcct({ name: 'Ana Ortiz', phone: '', email: '', vaults: ['v9', 'v10'], rate: 140, start: ago(3) }, 'Owner');
    // a move into storage (batch 13d): Unit #5 and Unit #6 held for it, and it's Coming in
    const m = T.newJob(Object.assign(T.blankDraft(), { name: 'Rosa Diaz-Villanueva', moveDate: iso(new Date(Date.now() + 9 * 864e5)), time: '08:00', from: '418 Oak St', to: 'Warehouse', toSto: true, items: { sofa3: 1 }, stoPlan: { units: ['v5', 'v6'], prices: { v5: 150, v6: 150 }, hand: false } }), T.state().settings, 'booked');
    T.state().jobs.push(m); T.render(); }); await more(p, 'storage'); },
  // storage inventory (batch 13e): a unit tapped on Storage opens the account's Inventory tab; a picture tapped opens it
  'owner storage inventory, a unit': async (p) => { await invSeed(p); await more(p, 'storage'); await tap(p, '#view [data-act="sto:unit"][data-u="v3"]', 300); },
  'owner storage inventory, an item': async (p) => { await invSeed(p); await more(p, 'storage'); await tap(p, '#view [data-act="sto:unit"][data-u="v3"]', 300); await tap(p, '#sheet .siit', 300); },
  'owner Setup': async (p) => { await more(p, 'settings'); },
  'owner Setup › Fleet': async (p) => { await more(p, 'settings', 'fleet'); },
  'owner Setup › Custom job fields': async (p) => { await more(p, 'settings', 'fields'); },
  'owner Setup › Inventory catalog': async (p) => { await more(p, 'settings', 'catalog'); await p.evaluate(() => document.querySelectorAll('#view details').forEach((d) => { d.open = true; })); },
  'owner Setup › Rate card': async (p) => { await more(p, 'settings', 'rates'); },
  'owner Setup › Materials': async (p) => { await more(p, 'settings', 'mats'); },
  'owner Setup › Options': async (p) => { await more(p, 'settings', 'options'); },
  // the Set up MoveCrew guide (batch 18): a company part way through, the next step lit
  'owner Setup › Set up MoveCrew': async (p) => { await p.evaluate(() => { const S = window.__tally.state().settings; S.shopAddress = '1200 Industrial Blvd, Austin, TX 78744'; S.guide = { done: { catalog: 1 } }; window.__tally.save(); }); await more(p, 'settings', 'guide'); },
  // the overnight per diem (batch 19): Options with it on (the amount and who gets it), the job sheet with the motel
  // booked, and the crew lead's card
  'owner Setup › Options, the per diem on': async (p) => { await p.evaluate(() => { const S = window.__tally.state().settings; S.opt.perDiem = true; S.perDiem = 75; window.__tally.save(); }); await more(p, 'settings', 'options'); },
  'owner job sheet, the overnight per diem': async (p) => { await pdSeed(p); await openJob(p, 'Hanley Ranch, the Whitfield-Okonkwo family'); },
  'crew lead Jobs, the overnight per diem': async (p) => { await pdSeed(p); await pv(p, 'lead', 'Marcus'); },
  // Close out and the locked bill (batch 20)
  'owner Close out': async (p) => { await coSeed(p); await more(p, 'closeout'); },
  'owner job sheet, the bill locked': async (p) => { await coSeed(p); await p.evaluate(() => { const T = window.__tally; T.openJob(T.state().jobs.find((x) => x.d.name === 'Lena Wu').id); }); await sleep(250); await p.evaluate(() => document.querySelectorAll('#sheet details').forEach((d) => { d.open = true; })); await sleep(80); },
  'owner job sheet, closed out': async (p) => { await coSeed(p); await p.evaluate(() => { const T = window.__tally, j = T.state().jobs.find((x) => x.d.name === 'Lena Wu'); T.coDo(j, 'Owner'); T.save(); T.openJob(j.id); }); await sleep(250); await p.evaluate(() => document.querySelectorAll('#sheet details').forEach((d) => { d.open = true; })); await sleep(80); },
  'crew lead Finish, the bill to sign': async (p) => { await p.evaluate(() => { window.__tally.state().jobs.find((x) => x.d.name === 'Marcus Tull').d.name = 'Marcus Tull-Abernathy and the Okonkwo-Whitfield family'; window.__tally.save(); }); await pv(p, 'lead', 'Marcus'); const id = await jobId(p, 'Marcus Tull-Abernathy and the Okonkwo-Whitfield family'); await p.evaluate((i) => document.querySelector(`#view [data-act="flow:open"][data-id="${i}"]`).click(), id); await sleep(300); },
  // valuation coverage (batch 20): the Price step with Full value picked, its deductible and what everything is worth
  // Hours (batch 22): who's on the clock, with Clock out; the week; an employee's week with Add or take off time
  'owner Hours': async (p) => { await p.evaluate(() => { const T = window.__tally, st = T.state(), now = Date.now(); st.shifts = [{ id: 'sK', who: 'Kim', inAt: now - 36e5, outAt: 0, activity: 'Job day', breaks: [], late: 0, note: '' }, { id: 'sD', who: 'Dee', inAt: now - 30 * 36e5, outAt: 0, activity: 'Warehouse', breaks: [], late: 0, note: '' }, { id: 'sL', who: 'Luis', inAt: now - 50 * 36e5, outAt: now - 40 * 36e5, activity: 'Job day', breaks: [], late: 0, note: '', fixes: [{ by: 'Ana', at: now - 39 * 36e5, inAt: now - 50 * 36e5, outAt: now - 39 * 36e5, why: 'Took off 1h 0m: Forgot to clock out after the job' }] }]; const pd = new Date(now - 50 * 36e5), ds = pd.getFullYear() + '-' + String(pd.getMonth() + 1).padStart(2, '0') + '-' + String(pd.getDate()).padStart(2, '0'); T.hrsUi().wk = T.wkStartOf(ds, T.payCfg()); T.save(); }); await more(p, 'hours'); await tap(p, '[data-act="hr:out"][data-id="sD"]', 200); },
  'owner Hours, an employee’s week': async (p) => { await p.evaluate(() => { const T = window.__tally, st = T.state(), now = Date.now(); st.shifts = [{ id: 'sK', who: 'Kim', inAt: now - 36e5, outAt: 0, activity: 'Job day', breaks: [], late: 0, note: '' }, { id: 'sD', who: 'Dee', inAt: now - 30 * 36e5, outAt: 0, activity: 'Warehouse', breaks: [], late: 0, note: '' }, { id: 'sL', who: 'Luis', inAt: now - 50 * 36e5, outAt: now - 40 * 36e5, activity: 'Job day', breaks: [], late: 0, note: '', fixes: [{ by: 'Ana', at: now - 39 * 36e5, inAt: now - 50 * 36e5, outAt: now - 39 * 36e5, why: 'Took off 1h 0m: Forgot to clock out after the job' }] }]; const pd = new Date(now - 50 * 36e5), ds = pd.getFullYear() + '-' + String(pd.getMonth() + 1).padStart(2, '0') + '-' + String(pd.getDate()).padStart(2, '0'); T.hrsUi().wk = T.wkStartOf(ds, T.payCfg()); T.save(); }); await more(p, 'hours'); await tap(p, '[data-act="hr:who"][data-who="Luis"]', 200); const b = await p.$('[data-act="hr:adj"]'); if (b) { await b.click(); await sleep(150); } },
  // the cash discount (batch 20c): Collect payment's Cash or check, at the cash price
  'owner Collect payment, cash discount': async (p) => { await p.evaluate(() => { const S = window.__tally.state().settings; S.opt.cashDisc = true; S.opt.forms = false; window.__tally.save(); }); await openJob(p, 'Marcus Tull'); await tap(p, '#sheet [data-act="flow:open"]', 300); const o = await p.$('#flow [data-act="flow:method"][data-m="other"]'); if (o) { await o.click(); await sleep(200); } },
  'owner new quote, price, valuation': async (p) => { await p.evaluate(() => { const S = window.__tally.state().settings; S.opt.valuation = true; S.valDed = 250; window.__tally.save(); }); await tap(p, '#fab', 200); await p.evaluate(() => { Object.assign(window.__tally.state().draft, { val: 'full', valAmt: '125000' }); }); await fillDraft(p, 3); },
  'owner new quote, step 1': async (p) => { await tap(p, '#fab', 200); },
  'owner new quote, price': async (p) => { await tap(p, '#fab', 200); await fillDraft(p, 3); },
  // a move into storage (batch 13d): the units for its cubic feet under the price
  'owner new quote, into storage': async (p) => { await tap(p, '#fab', 200); await tap(p, '[data-act="q:jt"][data-v="stoin"]', 100); await fillDraft(p, 3); },
  'owner job sheet, booked': async (p) => { await openJob(p, 'Priya Nair'); },
  'owner job sheet, finished': async (p) => { await openJob(p, 'Marcus Tull'); },
  'owner job sheet, lead': async (p) => { await openJob(p, 'Sam Kowalski'); },
  'dispatch Today': async (p) => { await pv(p, 'dispatch', 'Dispatch'); },
  'dispatch Jobs': async (p) => { await pv(p, 'dispatch', 'Dispatch'); await tabTo(p, 'jobs'); },
  // the crew's app (Richie's drawing, Oct 21): Jobs (Today | History), Chat and More
  'crew lead Jobs': async (p) => { await pv(p, 'lead', 'Marcus'); },
  'crew lead Jobs, all clocked in': async (p) => { await pv(p, 'lead', 'Marcus'); await clockIn(p, ['Marcus', 'Dee', 'Luis']); await tabTo(p, 'crew'); },
  'crew lead Jobs, job running': async (p) => { await startPriya(p); await pv(p, 'lead', 'Marcus'); await tabTo(p, 'crew'); },
  'crew lead History, a job opened': async (p) => { await pv(p, 'lead', 'Marcus'); await tap(p, '[data-act="cr:view"][data-v="history"]', 200); await tap(p, '#view details.hcard summary', 200); },
  // a new quote on site (Richie, Oct 21): room by room, check it, the customer signs; the office approves
  'crew lead new quote, rooms': async (p) => { await rqTo(p, 'items'); },
  'crew lead new quote, check it': async (p) => { await rqTo(p, 'review'); },
  'crew lead new quote, signature': async (p) => { await rqTo(p, 'sign'); },
  'owner job sheet, new quote to approve': async (p) => { await p.evaluate(() => { window.__tally.state().settings.opt.rqOffice = true; }); await rqTo(p, 'review'); await tap(p, '#rq [data-act="rq:send"]', 200); await tap(p, '#rq [data-act="rq:exit"]', 200); await tap(p, '[data-act="pv:end"]', 250); await openJob(p, 'Priya Nair'); },
  // a mover joining on site (Richie, Oct 21): the panel, and the job sheet with the bill line
  'crew lead movers panel': async (p) => { await moversTo(p); },
  'owner job sheet, crew changes': async (p) => { await moversTo(p, true); await tap(p, '[data-act="pv:end"]', 250); await openJob(p, 'Nadia Farouk'); await p.evaluate(() => { const d = document.querySelector('#sheet details.acc[data-k="sh:Quote"]'); if (d) d.open = true; }); },
  // the lead's bill of that job: the quote, then the hours by the movers on the bill (Oct 21)
  'crew lead bill, crew changes': async (p) => { await moversTo(p, true); await p.evaluate(() => { document.querySelectorAll('#view details.hcard').forEach((d) => { d.open = true; }); }); },
  // the call center (Oct 22): the Companies map (a pickup and a date, one rate card opened), the schedule (a month,
  // and the day's jobs, one opened), the open quotes, a new quote's date
  'call center Companies': async (p) => { await pv(p, 'callcenter', ''); await p.fill('#dkAddr', '77 Ridge Rd, Round Rock'); await p.dispatchEvent('#dkAddr', 'change'); await sleep(120);
    await p.fill('#dkDate', await p.evaluate(() => { const d = new Date(Date.now() + 2 * 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })); await p.dispatchEvent('#dkDate', 'change'); await sleep(120);
    await p.evaluate(() => { const d = document.querySelector('#view details.deskcard'); if (d) d.open = true; }); },
  'call center Schedule': async (p) => { await pv(p, 'callcenter', ''); await tabTo(p, 'sched'); await p.evaluate(() => { const d = document.querySelector('#view details.schedcard'); if (d) d.open = true; }); },
  'call center Quotes': async (p) => { await pv(p, 'callcenter', ''); await tabTo(p, 'quotes'); },
  'call center new quote, the move date': async (p) => { await pv(p, 'callcenter', ''); await tap(p, '#fab', 250); await p.fill('[data-d="moveDate"]', await p.evaluate(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })); await sleep(150); },
  'crew Jobs': async (p) => { await pv(p, 'crew', 'Dee'); },
  // a move into storage today: the crew lead's card with its Storage inventory open (batch 13e)
  'crew lead Jobs, storage inventory': async (p) => { await invSeed(p, true); await pv(p, 'lead', 'Marcus'); },
  // Finish job on a move into storage: the crew lead checks the units it went into first (batch 13f), one tapped off
  'crew lead Finish, storage units': async (p) => {
    const id = await p.evaluate(() => {
      const T = window.__tally, S = T.state().settings, d = new Date(), H = 36e5, t0 = Date.now() - 4 * H;
      const m = T.newJob(Object.assign(T.blankDraft(), { name: 'Rosa Diaz-Villanueva', moveDate: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'), time: '06:00', from: '418 Oak St', to: 'Warehouse', toSto: true, items: { sofa3: 1 }, stoPlan: { units: ['v6', 'v7'], prices: { v6: 150, v7: 150 }, hand: true } }), S, 'booked');
      Object.assign(m, { status: 'active', startedAt: t0, phases: { loadStart: t0 + 0.3 * H, loadEnd: t0 + 1.5 * H, unloadStart: t0 + 2.2 * H, unloadEnd: t0 + 3.6 * H } });
      m.assign = { truckId: 't20', crew: ['Marcus', 'Dee'] }; T.state().jobs.push(m); T.save(); T.render(); return m.id;
    });
    await pv(p, 'lead', 'Marcus');
    await tap(p, '[data-act="cr:finish"][data-id="' + id + '"]', 300);
    await tap(p, '#flow [data-act="flow:stou"][data-u="v7"]', 200);
  },
  'crew History': async (p) => { await pv(p, 'crew', 'Dee'); await tap(p, '[data-act="cr:view"][data-v="history"]', 200); },
  'crew More': async (p) => { await pv(p, 'crew', 'Dee'); await tap(p, '[data-act="more:open"]', 250); },
  'crew Chat': async (p) => { await pv(p, 'crew', 'Dee'); await tabTo(p, 'chat'); },
};
// the smallest phones (320 wide), a tablet held upright, and a phone turned sideways
const SMALL = ['owner Hours', 'owner Hours, an employee’s week', 'owner Collect payment, cash discount', 'owner new quote, price, valuation', 'owner Close out', 'owner job sheet, the bill locked', 'owner job sheet, closed out', 'crew lead Finish, the bill to sign', 'owner Setup › Options, the per diem on', 'owner job sheet, the overnight per diem', 'crew lead Jobs, the overnight per diem', 'owner Storage', 'owner Setup › Set up MoveCrew', 'crew lead Finish, storage units', 'owner storage inventory, a unit', 'owner storage inventory, an item', 'crew lead Jobs, storage inventory', 'owner new quote, into storage', 'call center Companies', 'call center Schedule', 'call center Quotes', 'crew lead bill, crew changes', 'owner Today', 'owner Jobs', 'owner Reports', 'owner Setup › Inventory catalog', 'owner new quote, price', 'owner job sheet, booked', 'owner job sheet, finished', 'crew lead Jobs, all clocked in', 'crew lead Jobs, job running', 'crew Jobs', 'crew lead new quote, rooms', 'crew lead new quote, check it', 'crew lead new quote, signature', 'owner job sheet, new quote to approve', 'crew lead movers panel', 'owner job sheet, crew changes'];
const TABLET = ['owner Today', 'owner Reports', 'owner job sheet, booked', 'crew lead Jobs, job running'];
const SIDEWAYS = ['call center Companies', 'call center Schedule', 'owner Today', 'owner job sheet, booked', 'owner new quote, price', 'crew lead Jobs, all clocked in', 'crew Jobs', 'crew lead new quote, rooms'];
const NARROW = ['owner Hours', 'owner Hours, an employee’s week', 'owner Collect payment, cash discount', 'owner new quote, price, valuation', 'owner Close out', 'owner job sheet, the bill locked', 'owner job sheet, closed out', 'crew lead Finish, the bill to sign', 'owner Setup › Options, the per diem on', 'owner job sheet, the overnight per diem', 'crew lead Jobs, the overnight per diem', 'owner Storage', 'owner Setup › Set up MoveCrew', 'crew lead Finish, storage units', 'owner storage inventory, a unit', 'owner storage inventory, an item', 'crew lead Jobs, storage inventory', 'owner new quote, into storage', 'owner Today', 'owner Jobs', 'owner Setup › Fleet', 'owner Setup › Custom job fields', 'owner Setup › Inventory catalog', 'owner Setup › Rate card', 'owner new quote, price', 'owner job sheet, booked', 'crew lead Jobs, all clocked in', 'crew Jobs'];

/* ---------- the checks, in the page (shared with layout-hosted.js) ---------- */
const { CHECK } = require('./layoutcheck');

(async () => {
  const b = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const page = async (w, h, scheme) => {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, colorScheme: scheme || 'light' });
    const p = await ctx.newPage(); p.errs = [];
    p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addInitScript(() => { window.__TALLY_TEST = true; document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '*{scroll-behavior:auto!important}'; document.head.appendChild(s); }); });
    await p.goto(FILE); await sleep(350);
    return p;
  };
  const errors = [];
  for (const [w, h, list] of [[390, 844, Object.keys(SCREENS)], [360, 740, NARROW], [320, 568, SMALL], [768, 1024, TABLET], [844, 390, SIDEWAYS]]) {
    for (const n of list) {
      const p = await page(w, h);
      try {
        await SCREENS[n](p); await sleep(150);
        const r = await p.evaluate(CHECK);
        ok(r.overflow <= 0 && !r.wide.length, `${w}×${h}, ${n}: nothing runs off the side` + (r.overflow > 0 || r.wide.length ? ` (page ${r.overflow}px wider; ${r.wide.slice(0, 3).join(', ')})` : ''));
        ok(!r.covered.length, `${w}×${h}, ${n}: nothing to tap is hidden under the bars` + (r.covered.length ? ` (${r.covered.slice(0, 3).join('; ')})` : ''));
        if (w === 390) ok(!r.small.length, `${n}: buttons are at least 36 px` + (r.small.length ? ` (${r.small.slice(0, 4).join('; ')})` : ''));
      } catch (e) { ok(false, `${w}×${h}, ${n}: ${String(e).slice(0, 200)}`); }
      errors.push(...p.errs); await p.context().close();
    }
  }

  // every look, light and dark: the status colours and the grey text reach 4.5:1 on the page and the cards
  {
    const p = await page(390, 844);
    const bad = await p.evaluate(() => {
      const T = window.__tally, out = [];
      T.themes.forEach((t) => ['light', 'dark'].forEach((m) => {
        if (m === 'light' && !t.light) return;
        const v = T.varsFor(t, m);
        ['ok', 'bad', 'info', 'warn', 'muted', 'text'].forEach((k) => [['card', v.card], ['page', v.bg]].forEach(([bn, bg]) => { const c = T.contrastOf(v[k], bg); if (c < 4.5) out.push(t.name + ' ' + m + ': ' + k + ' on ' + bn + ' ' + c.toFixed(2)); }));
        const pb = T.contrastOf(v.accInk, v.acc); if (pb < 4.5) out.push(t.name + ' ' + m + ': button text ' + pb.toFixed(2));
        const hd = T.contrastOf(v.ht, v.header); if (hd < 4.5) out.push(t.name + ' ' + m + ': header text ' + hd.toFixed(2));
      }));
      return out;
    });
    ok(!bad.length, 'every look, light and dark: status colours, grey text, button text and header text reach 4.5:1' + (bad.length ? ' (' + bad.slice(0, 6).join('; ') + ')' : ''));
    errors.push(...p.errs); await p.context().close();
  }

  // the rendered text, by axe-core's colour-contrast rule, on the busiest screens in six looks
  if (!AXE) ok(false, 'axe-core is installed for the contrast check (npm install in tests/ui)');
  else {
    const looks = [['movingday', 'light'], ['movingday', 'dark'], ['contrast', 'light'], ['hivis', 'dark'], ['cardboard', 'light'], ['terminal', 'dark']];
    const shots = ['owner new quote, price, valuation', 'owner Close out', 'owner job sheet, the bill locked', 'crew lead Finish, the bill to sign', 'owner Setup › Options, the per diem on', 'owner job sheet, the overnight per diem', 'owner Storage', 'owner Setup › Set up MoveCrew', 'crew lead Finish, storage units', 'owner storage inventory, a unit', 'owner storage inventory, an item', 'crew lead Jobs, storage inventory', 'owner new quote, into storage', 'owner Today', 'owner job sheet, finished', 'owner new quote, price', 'owner Setup › Options', 'crew lead Jobs, job running', 'crew Jobs', 'crew lead History, a job opened', 'crew lead new quote, rooms', 'crew lead new quote, check it', 'owner job sheet, new quote to approve', 'crew lead movers panel', 'owner job sheet, crew changes'];
    for (const [t, m] of looks) {
      const found = [];
      for (const n of shots) {
        const p = await page(390, 844, m);
        try {
          await tap(p, '[data-act="theme:open"]'); await tap(p, `[data-act="theme:set"][data-t="${t}"]`); await tap(p, `[data-act="theme:mode"][data-m="${m}"]`); await tap(p, '#pick .panel [data-act="theme:close"]');
          await SCREENS[n](p); await sleep(150);
          await p.addScriptTag({ content: AXE });
          const v = await p.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'rule', values: ['color-contrast'] }, resultTypes: ['violations'] })).violations.flatMap((x) => x.nodes.map((nd) => nd.target.join(' ') + (nd.any[0] && nd.any[0].data ? ' ' + nd.any[0].data.contrastRatio + ':1' : ''))));
          v.forEach((x) => found.push(n + ': ' + x));
        } catch (e) { found.push(n + ': ' + String(e).slice(0, 120)); }
        errors.push(...p.errs); await p.context().close();
      }
      ok(!found.length, `${t} ${m}: the text on Today, a finished job's sheet, a quote's price, Options, a running job, the crew's Jobs and an opened History job passes axe's colour-contrast rule` + (found.length ? ' (' + found.slice(0, 4).join('; ') + ')' : ''));
    }
  }
  // the hosted app's sign-in screen, on a phone set to light and to dark (it was a white box with white
  // writing in dark), with no chat bubble under the button
  {
    const hosted = fs.readFileSync(__dirname + '/../../build/tally-supabase.html', 'utf8').replace('PASTE_YOUR_PROJECT_URL', 'https://proj.supabase.co').replace('PASTE_YOUR_ANON_PUBLIC_KEY', 'anon');
    const hf = require('os').tmpdir() + '/tally-layout-hosted.html'; fs.writeFileSync(hf, hosted);
    for (const scheme of ['light', 'dark']) {
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
      const p = await ctx.newPage();
      await p.route(/^https?:/, (r) => r.abort());
      await p.addInitScript(() => {
        const q = () => { const api = { select: () => api, eq: () => api, filter: () => api, order: () => api, limit: () => api, maybeSingle: () => api, upsert: () => api, insert: () => api, update: () => api, delete: () => api, then: (res) => Promise.resolve({ data: [], error: null }).then(res) }; return api; };
        const client = { auth: { getSession: () => Promise.resolve({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }, from: q, rpc: () => Promise.resolve({ data: [], error: null }), channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel() {} };
        Object.defineProperty(window, 'supabase', { configurable: true, get: () => ({ createClient: () => client }), set() {} });
      });
      await p.goto('file://' + hf); await sleep(500);
      const r = await p.evaluate(() => {
        const lum = (c) => { const a = c.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]; };
        const rgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number), cr = (a, b) => { const x = lum(rgb(a)), y = lum(rgb(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
        const box = document.querySelector('#login .box'); if (!box) return null;
        const bg = getComputedStyle(box).backgroundColor, m = document.querySelector('#login .msg');
        return { title: cr(getComputedStyle(box.querySelector('h1')).color, bg), label: cr(getComputedStyle(box.querySelector('label')).color, bg), bubble: m ? getComputedStyle(m).borderTopWidth : '0px' };
      });
      ok(r && r.title >= 4.5 && r.label >= 4.5 && r.bubble === '0px', `the sign-in screen reads on a phone set to ${scheme}` + (r ? ` (title ${r.title.toFixed(1)}:1, label ${r.label.toFixed(1)}:1)` : ' (it did not show)'));
      await ctx.close();
    }
  }
  ok(!errors.length, 'no page errors' + (errors.length ? ' (' + errors.slice(0, 3).join(' | ') + ')' : ''));
  await b.close();
  console.log(`\nlayout: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
