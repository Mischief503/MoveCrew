// Batch 20: the bill locks once the customer signs it, and Close out (from Richie's boss's MoveitPro closeout:
// "charges locked once the customer signs (an office edit with a reason)", "Close Out Job (a review queue, "1 of 17
// jobs")", "Send Review Request"). Run against either edition: node tests/ui/closeout.js <file> <label>
// The hosted edition then runs again on the shared store: the lock, Close out and Reopen are saved on the job, and the
// owner's own name comes with the company's settings on a new device.
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'closeout';
const L = (m) => label + ': ' + m;
const hosted = /supabase/.test(file);

(async () => {
  const A = await load(file, {});
  const { w, $, $$, click, T, go } = A;
  const st = () => T.state(), S = () => st().settings;
  const view = () => $('#view').textContent.replace(/\s+/g, ' ');
  const sheet = () => ($('#sheet') && !$('#sheet').hidden ? $('#sheet').textContent.replace(/\s+/g, ' ') : '');
  const flow = () => ($('#flow') && !$('#flow').hidden ? $('#flow').textContent.replace(/\s+/g, ' ') : '');
  const toast = () => ($('#toast') ? $('#toast').textContent : '');
  const byName = (n) => st().jobs.find((j) => j.d.name === n);
  const logHas = (j, re) => j.log.some((l) => re.test(l.ev));
  const preview = async (role, staff) => { click('[data-act="more:open"]'); await sleep(5); click('[data-act="more:preview"]'); await sleep(5); click($$('#more [data-act="pv:set"]').find((b) => b.dataset.role === role && b.dataset.staff === staff)); await sleep(15); };
  const endPreview = async () => { click('[data-act="pv:end"]'); await sleep(15); };
  const flip = (k, on) => { const i = $('input[role="switch"][data-s="opt.' + k + '"]'); i.checked = on; i.dispatchEvent(new w.Event('input', { bubbles: true })); return i; };
  const card = (j) => $('#view .crewcard[data-job="' + j.id + '"]') || $('#view details.hcard[data-job="' + j.id + '"]');
  const cardTxt = (j) => (card(j) ? card(j).textContent.replace(/\s+/g, ' ') : '');
  const money = (v) => '$' + (Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const rx = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /* ---------------- Options ---------------- */
  await go('settings', 'options'); await sleep(10);
  const lk = $('input[role="switch"][data-s="opt.billLock"]'), co = $('input[role="switch"][data-s="opt.closeOut"]');
  ok(lk && lk.checked && lk.closest('.optgrp').dataset.g === 'bill' && /Lock the bill once it’s signed/.test(lk.closest('.opt').textContent),
    L('Options › Billing out › Lock the bill once it’s signed: on to start'));
  ok(co && !co.checked && co.closest('.optgrp').dataset.g === 'office' && /Close out jobs/.test(co.closest('.opt').textContent) && /56 of 63 on/.test($('#optCount').textContent),
    L('Options › Office › Close out jobs: off to start (56 of 63 on)'));

  /* ---------------- the lead bills out: the form shows the bill, and the signature keeps it ---------------- */
  const MT = byName('Marcus Tull');
  ok(MT.status === 'done' && !T.billLock(MT) && T.billOpen(MT), L('finished, not signed yet: nothing locked'));
  await preview('lead', 'Marcus');
  await go('crew'); await sleep(10);
  ok(!!$('[id="ce_l_' + MT.id + '"]'), L('the lead can still add a charge before the customer signs'));
  click($('[data-act="flow:open"][data-id="' + MT.id + '"]')); await sleep(15);
  const bill0 = T.totalOf(MT);
  ok(/Delivery receipt/.test(flow()) && $('#flow .sigbill') && new RegExp('The bill.*Bill' + rx(money(bill0))).test(flow()) && /By signing, you agree to this bill\. Once it’s signed, only the office can change it\./.test(flow()),
    L('the form at the end shows the bill (' + bill0 + '): “By signing, you agree to this bill. Once it’s signed, only the office can change it.”'));
  $('#sigName').value = 'Marcus Tull'; $('#sigAgree').checked = true; $('#sigPad').dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true }));
  click('#flow [data-act="flow:sign"]'); await sleep(20);
  const sg = T.billSig(MT);
  ok(sg && sg.bill === bill0 && sg.name === 'Marcus Tull' && T.billLock(MT).why === 'signed' && T.billLock(MT).total === bill0, L('the signature keeps the bill it was signed at: locked'));
  click('#flow [data-act="flow:close"]'); await sleep(10);
  await go('crew'); await sleep(10);
  if (!card(MT)) { click('[data-act="cr:view"][data-v="history"]'); await sleep(10); }
  ok(!$('[id="ce_l_' + MT.id + '"]') && new RegExp('Marcus Tull signed the bill at ' + rx(money(bill0)) + ', ').test(cardTxt(MT)) && /Charges, credits and materials are locked\. The office can change the bill\./.test(cardTxt(MT)),
    L('the lead’s card: no charge or credit box, “Marcus Tull signed the bill at …”, and the office can change it'));
  ok(!(card(MT) && card(MT).querySelector('[data-act="mp:open"]')) && !(card(MT) && card(MT).querySelector('[data-act="back:open"]')), L('no Add materials, no change to the drive back'));
  T.ui.mp = null; click($('[data-act="flow:open"][data-id="' + MT.id + '"]') || $('#view')); await sleep(5);
  // the taps are refused too (a stale screen, another phone)
  const n0 = (MT.extras || []).length;
  const fake = w.document.createElement('button'); fake.dataset.act = 'cr:charge'; fake.dataset.id = MT.id; w.document.body.appendChild(fake);
  const li = w.document.createElement('input'); li.id = 'ce_l_' + MT.id; li.value = 'Stairs'; w.document.body.appendChild(li);
  const la = w.document.createElement('input'); la.id = 'ce_a_' + MT.id; la.value = '50.00'; w.document.body.appendChild(la);
  click(fake); await sleep(5);
  ok((MT.extras || []).length === n0 && /The customer signed the bill, so it’s locked\. The office can change it\./.test(toast()), L('a charge tapped anyway is refused: “The customer signed the bill, so it’s locked. The office can change it.”'));
  fake.remove(); li.remove(); la.remove();
  await endPreview();

  /* ---------------- the office: Change the bill, with why; Done: lock it again ---------------- */
  T.openJob(MT.id); await sleep(15);
  ok(new RegExp('Marcus Tull signed the bill at ' + rx(money(bill0)) + ', .* The bill is locked\\.').test(sheet()) && $('#sheet [data-act="bl:ask"]') && !$('#sheet [data-act="sh:requote"]'),
    L('the job sheet: who signed it and at what, the bill is locked, Change the bill; no Edit quote'));
  click('#sheet [data-act="bl:ask"]'); await sleep(10);
  ok($('#blWhy_' + MT.id) && /Why change the bill\?/.test(sheet()), L('Change the bill asks why'));
  click('#sheet [data-act="bl:open"]'); await sleep(5);
  ok(!MT.billOpen && /Say why the bill is changing/.test(toast()), L('no reason: it stays locked'));
  $('#blWhy_' + MT.id).value = 'Forgot the stair carry at the delivery';
  click('#sheet [data-act="bl:open"]'); await sleep(10);
  ok(MT.billOpen && MT.billOpen.by === 'Owner' && MT.billOpen.why === 'Forgot the stair carry at the delivery' && T.billOpen(MT) && logHas(MT, /^Bill unlocked to change it, by Owner: “Forgot the stair carry at the delivery”$/),
    L('with a reason: unlocked, and the activity says who and why'));
  ok(/Unlocked by Owner to change it: “Forgot the stair carry at the delivery”\./.test(sheet()) && $('#sheet [data-act="bl:lock"]') && $('#sheet [data-act="sh:requote"]'), L('the sheet says so, with Done: lock it again; Edit quote is back'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);
  await go('crew'); await sleep(10);
  if (!card(MT)) { click('[data-act="cr:view"][data-v="history"]'); await sleep(10); }
  ok(!!$('[id="ce_l_' + MT.id + '"]'), L('the office’s field view: the charge box is back while it’s unlocked'));
  $('#ce_l_' + MT.id).value = 'Stair carry'; $('#ce_a_' + MT.id).value = '75.00';
  click($('[data-act="cr:charge"][data-id="' + MT.id + '"]')); await sleep(10);
  ok(T.totalOf(MT) === Math.round((bill0 + 75) * 100) / 100, L('the charge goes on: ' + T.totalOf(MT)));
  T.openJob(MT.id); await sleep(15);
  ok(new RegExp('It’s ' + rx(money(bill0 + 75)) + ' now\\.').test(sheet()), L('the note says what the bill is now'));
  click('#sheet [data-act="bl:lock"]'); await sleep(10);
  ok(!MT.billOpen && !T.billOpen(MT) && logHas(MT, new RegExp('^Bill locked again: ' + rx(money(bill0)) + ' → ' + rx(money(bill0 + 75)) + ' \\(Owner\\)$')) && /The bill is locked\./.test(sheet()), L('Done: lock it again: locked, and the activity has the bill before and after'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);

  /* ---------------- the switch off: a signed bill isn't locked; a paid one is still the office's ---------------- */
  S().opt.billLock = false; T.render(); await sleep(5);
  ok(!T.billLock(MT) && T.billOpen(MT), L('Lock the bill once it’s signed off: the signed bill is open again'));
  const LW = byName('Lena Wu');
  ok(T.billLock(LW).why === 'paid' && T.billOpen(LW), L('a paid bill: the office changes it as before'));
  S().opt.billLock = true; T.render(); await sleep(5);
  ok(T.billLock(LW).why === 'signed' && !T.billOpen(LW), L('switched back on: Lena Wu’s paid bill, signed at the end, is locked'));
  const lw0 = T.totalOf(LW), lwx = LW.extras.length; T.applyClock(LW);
  ok(T.totalOf(LW) === lw0 && LW.extras.length === lwx, L('locked: nothing works the bill out again (a status change, a mover added after, the miles), until the office unlocks it'));

  /* ---------------- Close out ---------------- */
  await go('settings', 'options'); await sleep(10);
  flip('closeOut', true); await sleep(10);
  S().reviewUrl = 'https://g.page/r/ace-moving/review';
  const Q = T.coQueue();
  ok(S().opt.closeOut === true && Q.length === 5 && Q.map((j) => j.d.name).join() === 'Chloe Martin,Ibrahim Sayed,Devon Reyes,Lena Wu,Marcus Tull',
    L('Close out on: the finished jobs from the last 60 days, oldest first (' + Q.map((j) => j.d.name).join(', ') + '); not Owen Patel, 64 days ago'));
  await go('today'); await sleep(10);
  T.ui.allAlerts = true; T.render(); await sleep(10);
  const coA = $('#view .alert[data-tab="closeout"]');
  ok(coA && /Close out 5 finished jobs/.test(coA.textContent) && /Chloe Martin, Ibrahim Sayed, Devon Reyes and 2 more/.test(coA.textContent),
    L('Today: “Close out 5 finished jobs”'));
  click('[data-act="more:open"]'); await sleep(5);
  const moreRow = $('#more [data-tab="closeout"]');
  ok(moreRow && /Close out/.test(moreRow.textContent) && /5 finished jobs to check/.test(moreRow.textContent), L('More › Close out: 5 finished jobs to check'));
  click('[data-act="more:close"]'); await sleep(5);
  click(coA); await sleep(15);
  ok(T.ui.tab === 'closeout' && /Close out\s*1 of 5/.test(view()) && /Chloe Martin/.test($('#view .co-head').textContent), L('the alert opens Close out on the oldest: 1 of 5, Chloe Martin'));
  const rows = () => $$('#view .co-row').map((r) => r.querySelector('.ic').className.replace('ic ', '') + ' ' + r.querySelector('b').textContent);
  ok(rows()[0] === 'info Bill $465' && rows().some((r) => r === 'ok Signed by Chloe Martin') && rows().some((r) => r === 'ok Paid in full') && rows().some((r) => /^info Crew: Tanya \(lead\), Luis$/.test(r)) && rows().some((r) => /^info Margin \$/.test(r)) && rows().some((r) => r === 'info Ask for a review'),
    L('the card: the bill, who signed it, paid in full, the crew, the margin, Ask for a review (' + rows().join(' · ') + ')'));
  const rev = $('#view [data-act="co:rev"]');
  ok(!rev, L('no phone on Chloe Martin’s job: no review text to send'));
  click('#view [data-act="co:next"]'); await sleep(10);
  ok(/2 of 5/.test(view()) && /Ibrahim Sayed/.test($('#view .co-head').textContent), L('Next: 2 of 5'));
  click('#view [data-act="co:prev"]'); await sleep(10);
  ok(/1 of 5/.test(view()) && $('#view [data-act="co:prev"]').disabled, L('Back: 1 of 5, Back greyed out'));
  const CM = byName('Chloe Martin');
  click('#view [data-act="co:do"]'); await sleep(15);
  ok(CM.closed && CM.closed.by === 'Owner' && logHas(CM, /^Closed out by Owner$/) && /1 of 4/.test(view()) && /Ibrahim Sayed/.test($('#view .co-head').textContent) && /Closed out: Chloe Martin\. Next: Ibrahim Sayed\./.test(toast()),
    L('Close out job: closed out, in the activity, and on to the next (1 of 4)'));
  // Marcus Tull: the balance, the bill changed after it was signed
  while (!/Marcus Tull/.test($('#view .co-head').textContent)) { click('#view [data-act="co:next"]'); await sleep(5); }
  ok(rows().some((r) => /^bad \$[\d,]+(\.\d\d)? still to collect$/.test(r)) && rows().some((r) => r === 'warn Signed by Marcus Tull') && new RegExp('At ' + rx(money(bill0)) + ', .* · the bill changed after: it’s ' + rx(money(bill0 + 75)) + ' now').test(view()),
    L('Marcus Tull: still to collect, and the bill changed after it was signed'));
  const mrev = $('#view [data-act="co:rev"]');
  ok(mrev && /^sms:5125550163\?&body=Ace%20Moving|^sms:5125550163\?&body=/.test(mrev.getAttribute('href')) && /thank you for moving with us! If you have a minute, would you tell others how it went\? https:\/\/g\.page\/r\/ace-moving\/review/.test(view()),
    L('Ask for a review: the text with the review link, from the office’s own phone'));
  mrev.addEventListener('click', (e) => e.preventDefault());
  click(mrev); await sleep(450);
  ok(MT.review && MT.review.by === 'Owner' && MT.review.how === 'phone' && logHas(MT, /^Asked for a review by text, from Owner’s phone$/) && rows().some((r) => r === 'ok Asked for a review'), L('texted: “Asked for a review”, in the activity'));

  /* ---------------- a closed-out job is locked; Reopen, with why ---------------- */
  T.openJob(CM.id); await sleep(15);
  const fs = $('#sheet fieldset.lockfs');
  ok(/Closed out/.test($('#sheet .sheet-head').textContent) && /Closed out by Owner, .* The bill, the crew and the schedule are locked\./.test(sheet()) && fs && fs.disabled && fs.querySelector('select[data-jstatus]') && fs.querySelector('[data-act="sh:crew"]'),
    L('its job sheet: Closed out, and the schedule, status and crew are locked'));
  ok(!$('#sheet [data-act="sh:requote"]') && !$('#sheet [data-act="mp:open"]') && !$('#sheet [data-act="sh:waive"]'), L('no Edit quote, no materials, no waiving a form'));
  click('#sheet [data-act="bl:ask"]'); await sleep(10);
  ok(/Why reopen it\?/.test(sheet()) && $('#sheet [data-act="co:reopen"]'), L('Reopen asks why'));
  $('#blWhy_' + CM.id).value = 'The customer called about a scratched table';
  click('#sheet [data-act="co:reopen"]'); await sleep(10);
  ok(!CM.closed && logHas(CM, /^Reopened by Owner: “The customer called about a scratched table”$/) && !$('#sheet fieldset.lockfs') && T.coQueue().some((j) => j.id === CM.id), L('reopened: unlocked, in the activity, and back in the queue'));
  // the sheet's own next step for a job that's ready
  ok(/Close out job/.test(($('#sheet .btn.primary') || {}).textContent || ''), L('the job sheet’s next step: Close out job'));
  click('#sheet [data-act="co:job"]'); await sleep(20);
  ok(T.ui.tab === 'closeout' && !T.ui.jobId && /Chloe Martin/.test($('#view .co-head').textContent), L('it opens Close out on that job'));

  /* ---------------- dispatch: no margin unless it sees revenue; the crew can't close out ---------------- */
  await preview('dispatch', 'Dispatch');
  S().opt.dispatchMoney = false; T.ui.tab = 'closeout'; T.render(); await sleep(10);
  ok(T.ui.tab === 'closeout' && !rows().some((r) => /Margin/.test(r)), L('dispatch closes out too, without the margin when it doesn’t see revenue'));
  S().opt.dispatchMoney = true; T.render(); await sleep(5);
  ok(rows().some((r) => /Margin/.test(r)), L('with Dispatch sees revenue: the margin'));
  await endPreview();
  await preview('lead', 'Marcus');
  ok(T.ui.tab !== 'closeout' && !$('#more [data-tab="closeout"]'), L('a crew lead has no Close out'));
  await endPreview();

  /* ---------------- all caught up ---------------- */
  T.coQueue().forEach((j) => T.coDo(j, 'Owner')); T.ui.tab = 'closeout'; T.render(); await sleep(10);
  ok(/All caught up/.test(view()) && /Closed out lately/.test(view()) && $$('#view .job').length === 5, L('all closed out: “All caught up”, and the last five closed out'));
  await go('today'); await sleep(10);
  ok(!$('#view .alert[data-tab="closeout"]'), L('Today: nothing to close out'));
  await go('settings', 'options'); await sleep(10);
  flip('closeOut', false); await sleep(10);
  ok(!T.allowedTabs('owner').some((t) => t.id === 'closeout') && T.coQueue().length === 0, L('Close out off: no tab, no queue'));
  ok(!A.errors.length, L('no errors: ' + A.errors.join(' | ')));

  if (hosted) await shared();
  process.exit(summary(label) ? 1 : 0);
})();

/* ---------------- the shared store ---------------- */
async function shared() {
  const ORG = 'org-1';
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
  const docs = [], put = (path, data) => { const [collection, doc_id] = path.split('/'); docs.push({ org_id: ORG, path, collection, doc_id, data, updated_at: new Date().toISOString() }); };
  put('meta/init', { ts: 1, mode: 'fresh' });
  // the owner renamed themselves in Employees: their name is in the company's settings, which arrive after the company opens
  put('org/settings', { company: 'Ace Moving', crew: ['Marcus', 'Dee'], leads: ['Marcus'], office: [{ name: 'Renee Alvarez', kind: 'owner' }], forms: [{ id: 'f_deliv', title: 'Delivery receipt and release', kind: 'text', required: true, pages: [], text: 'I accept delivery.' }],
    opt: { closeOut: true }, contacts: { 'Renee Alvarez': '512-555-0100', Marcus: '512-555-0101', Dee: '512-555-0102' }, dishPack: 1 });
  const fin = Date.now() - 2 * 864e5;
  put('jobs/m1', { id: 'm1', status: 'paid', createdAt: Date.now() - 9 * 864e5, startedAt: fin - 4 * 36e5, finishedAt: fin, actualHours: 4,
    d: { name: 'Priya Nair', phone: '5125550199', email: '', moveDate: day(-2), time: '08:00', from: '418 Oak St, Austin, TX', to: '77 Ridge Rd, Austin, TX', items: [{ id: 'boxm', q: 20 }], custom: {} },
    quote: { kind: 'local', total: 605, lines: [{ label: '2 movers, 4 hr at $140/hr', amt: 560, k: 'hours' }, { label: 'Truck and fuel', amt: 45, k: 'fixed' }], crew: 2, hours: 4, cf: 60, fixed: 45 },
    items: [{ id: 'boxm', name: 'Medium box', qty: 20, cf: 3 }], assign: { truckId: '', crew: ['Marcus', 'Dee'] }, tally: {},
    payments: { p1: { id: 'p1', amt: 605, method: 'Cash', date: day(-2), ts: fin + 6e4 } },
    signed: { s1: { id: 's1', formId: 'f_deliv', title: 'Delivery receipt and release', name: 'Priya Nair', sig: '', ts: fin, by: 'Marcus', bill: 605 } },
    extras: {}, crewNotes: {}, photos: {}, materials: {}, costs: {}, log: {} });
  const db = { docs, access_requests: [], comm_lines: [], comm_log: [], members: [{ org_id: ORG, user_id: 'u-owner', email: 'o@x', staff: 'Renee Alvarez', role: 'owner', ts: 1 }] };
  const A = await load(file, { db, org: ORG, me: { uid: 'u-owner', email: 'o@x' } });
  const { $, T } = A;
  await sleep(900);
  const row = (p) => db.docs.find((r) => r.org_id === ORG && r.path === p);
  ok(T.sync.identity.staff === 'Renee Alvarez' && T.state().ui.who === 'Renee Alvarez' && /^Renee Alvarez · Owner$/.test(($('#whoami') || {}).textContent || ''),
    L('shared: a new device, the settings after the company opens: the owner is “Renee Alvarez · Owner”, not “Owner · Owner”'));
  const J = () => T.state().jobs.find((j) => j.id === 'm1');
  ok(T.billLock(J()).why === 'signed' && T.coQueue().length === 1, L('shared: the signed, paid move is locked, and waiting to be closed out'));
  T.openJob('m1'); await sleep(20);
  A.click('#sheet [data-act="bl:ask"]'); await sleep(10);
  $('#blWhy_m1').value = 'Parking ticket the customer agreed to pay';
  A.click('#sheet [data-act="bl:open"]'); await sleep(700);
  ok(row('jobs/m1').data.billOpen && row('jobs/m1').data.billOpen.by === 'Renee Alvarez' && row('jobs/m1').data.billOpen.why === 'Parking ticket the customer agreed to pay', L('shared: unlocked, with who and why, saved on the job'));
  A.click('#sheet [data-act="sheet:close"]'); await sleep(10);
  T.ui.tab = 'closeout'; T.render(); await sleep(20);
  A.click('#view [data-act="co:do"]'); await sleep(700);
  const d = row('jobs/m1').data;
  ok(d.closed && d.closed.by === 'Renee Alvarez' && !d.billOpen, L('shared: closed out by Renee Alvarez, saved on the job; the unlock gone with it'));
  ok(!A.errors.length, L('shared: no errors (' + A.errors.slice(0, 2).join(' | ') + ')'));
}
