// Hours (batch 22; Richie, Dec 1: "a place for the boss or hr to keep a clean track of hours for each employee. And they
// should have a list of clocked on employees so they can clock them off if they forget . And they should also be able to
// add or take time off of somebodys day"). Run against either edition: node tests/ui/hours.js <file> <label>
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'hours';
const L = (m) => label + ': ' + m;
const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ') : '');

(async () => {
  const A = await load(file, {});
  const { w, $, $$, click, T, go } = A;
  const st = () => T.state();
  const at = (day, hm) => { const [y, mo, d] = day.split('-').map(Number), [h, mi] = hm.split(':').map(Number); return new w.Date(y, mo - 1, d, h, mi).getTime(); };
  const iso = (t) => { const d = new w.Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const now = Date.now(), today = iso(now), day = (n) => iso(at(today, '12:00') + n * 864e5);
  const type = (sel, v) => { const e = $(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
  const hrs = (who, d) => Math.round(T.hrsDayMs(who, d) / 6e4);   // minutes
  // the time clock: Kim clocked in an hour ago (or at midnight); Dee left on since yesterday 8:00; Luis two days ago 8:00–17:30
  const kimIn = Math.max(at(today, '00:01'), now - 36e5);
  st().shifts = [
    { id: 'sK', who: 'Kim', inAt: kimIn, outAt: 0, activity: 'Job day', breaks: [], late: 0, note: '' },
    { id: 'sD', who: 'Dee', inAt: at(day(-1), '08:00'), outAt: 0, activity: 'Warehouse', breaks: [], late: 0, note: '' },
    { id: 'sL', who: 'Luis', inAt: at(day(-2), '08:00'), outAt: at(day(-2), '17:30'), activity: 'Job day', breaks: [], late: 0, note: '' },
  ];
  T.save(); T.render(); await sleep(10);

  /* ---------------- where it is, and who sees it ---------------- */
  await go('today'); await sleep(10);
  ok(/Still clocked in from an earlier day/.test(txt($('#view'))) && /Dee \(since /.test(txt($('#view'))), L('Today: Dee is still clocked in from yesterday, and her hours don’t count until it’s fixed'));
  click('[data-act="more:open"]'); await sleep(10);
  const row = $$('#more [data-act="more:go"][data-tab="hours"]')[0];
  ok(row && /Hours/.test(txt(row)) && /1 still clocked in from an earlier day/.test(txt(row)), L('More › Hours, saying one is still clocked in from an earlier day'));
  click(row); await sleep(15);
  ok(T.ui.tab === 'hours' && /On the clock now/.test(txt($('#view'))), L('it opens Hours'));

  /* ---------------- on the clock now: clock out someone who forgot ---------------- */
  const now1 = txt($('#hrsNow'));
  ok(/Kim · Job day/.test(now1) && /Since /.test(now1) && /Dee · Warehouse/.test(now1) && /Still on from .*: not counted until they’re clocked out/.test(now1), L('On the clock now: Kim since this morning; Dee still on from yesterday, not counted'));
  ok(T.hrsStale().length === 1 && hrs('Dee', day(-1)) === 0, L('Dee’s day counts nothing yet'));
  click('[data-act="hr:out"][data-id="sD"]'); await sleep(10);
  ok($('[data-hrf="outV"]') && $('[data-hrf="outV"]').value === '' && /Clock Dee out/.test(txt($('#hrsNow'))), L('Clock out asks when: no job ended that day, so it waits for a time'));
  click('[data-act="hr:outgo"][data-id="sD"]'); await sleep(10);
  ok(/Put in when they clocked out\./.test(txt($('#hrErr'))), L('no time: it says so'));
  type('[data-hrf="outV"]', day(-1) + 'T07:00'); await sleep(5);
  click('[data-act="hr:outgo"][data-id="sD"]'); await sleep(10);
  ok(/Clock out has to be after clock in/.test(txt($('#hrErr'))), L('before she clocked in: it says so'));
  type('[data-hrf="outV"]', day(-1) + 'T17:00'); type('[data-hrf="outWhy"]', 'Forgot to clock out'); await sleep(5);
  click('[data-act="hr:outgo"][data-id="sD"]'); await sleep(10);
  const D = st().shifts.find((x) => x.id === 'sD');
  ok(D.outAt === at(day(-1), '17:00') && hrs('Dee', day(-1)) === 540 && D.fixes.length === 1 && D.fixes[0].why === 'Clocked out: Forgot to clock out' && D.fixes[0].by === 'Owner' && D.fixes[0].outAt === 0,
    L('clocked out at 5 PM yesterday: 9 hours count, and the punch keeps who, when and why'));
  ok(/Dee clocked out at 5:00 PM, /.test(txt($('#toast'))) && !T.hrsStale().length && !/Dee/.test(txt($('#hrsNow'))), L('it says so, and Dee is off the list'));
  click('[data-act="hr:out"][data-id="sK"]'); await sleep(10);
  ok($('[data-act="hr:outv"]') && /Now/.test(txt($('[data-act="hr:outv"]'))) && $('[data-hrf="outV"]').value !== '', L('Kim’s, today: it starts at now'));
  click('[data-act="hr:outno"]'); await sleep(5);

  /* ---------------- the week ---------------- */
  const H = T.hrsUi();
  H.wk = T.wkStartOf(day(-2), T.payCfg()); T.render(); await sleep(10);
  const wk = txt($('#hrsWeek'));
  ok($('#hrsWeek .hrs-tbl') && /Employee/.test(wk) && /Luis/.test(wk) && /9\.50/.test(wk) && /overtime over 40 h a week/.test(wk), L('the week: each employee’s hours each day (Luis 9.50) and payroll’s overtime rule'));

  /* ---------------- an employee’s week: add or take off time, add a shift, fix ---------------- */
  click('[data-act="hr:who"][data-who="Luis"]'); await sleep(10);
  const pv = () => txt($('#view'));
  ok(/^ ?Luis/.test(pv()) && /Hours this week/.test(pv()) && /8:00 AM – 5:30 PM · 9h 30m/.test(pv()), L('Luis’s week: his punch 8:00 AM – 5:30 PM, 9h 30m'));
  click('[data-act="hr:adj"][data-who="Luis"][data-day="' + day(-2) + '"]'); await sleep(10);
  type('[data-hra="m"]', '45'); await sleep(5);
  click('[data-act="hr:adjgo"]'); await sleep(10);
  ok(/Say why, so it’s clear later\./.test(txt($('#hrErr'))) && hrs('Luis', day(-2)) === 570, L('taking time off needs a why'));
  type('[data-hra="why"]', 'Forgot to clock out after the job'); await sleep(5);
  click('[data-act="hr:adjgo"]'); await sleep(10);
  const Lu = st().shifts.find((x) => x.id === 'sL');
  ok(hrs('Luis', day(-2)) === 525 && Lu.outAt === at(day(-2), '16:45') && /Took off 45m: Forgot to clock out after the job/.test(Lu.fixes[0].why) && /Took off 45m: Forgot to clock out after the job, by Owner/.test(pv()),
    L('45 minutes off: his clock out moves to 4:45 PM, 8h 45m, and the punch says who took it off and why'));
  click('[data-act="hr:adj"][data-who="Luis"][data-day="' + day(-2) + '"]'); await sleep(10);
  click('[data-act="hr:sign"][data-v="+"]'); await sleep(5);
  type('[data-hra="h"]', '1'); type('[data-hra="m"]', '0'); type('[data-hra="why"]', 'Loaded the truck after'); await sleep(5);
  click('[data-act="hr:adjgo"]'); await sleep(10);
  ok(hrs('Luis', day(-2)) === 585 && /Added 1h 0m to Luis’s /.test(txt($('#toast'))), L('an hour added: 9h 45m'));
  click('[data-act="hr:adj"][data-who="Luis"][data-day="' + day(-2) + '"]'); await sleep(10);
  type('[data-hra="h"]', '11'); type('[data-hra="why"]', 'Typo'); await sleep(5);
  click('[data-act="hr:adjgo"]'); await sleep(10);
  ok(/That’s more than their last punch that day/.test(txt($('#hrErr'))) && hrs('Luis', day(-2)) === 585, L('taking off more than the punch: it says so, and nothing changes'));
  click('[data-act="hr:adjno"]'); await sleep(5);
  // a day with no punches: add a shift
  const d3 = day(-3) >= T.hrsWeek()[0] ? day(-3) : day(-1);
  click('[data-act="hr:add"][data-who="Luis"][data-day="' + d3 + '"]'); await sleep(10);
  type('[data-hrd="tin"]', '08:00'); type('[data-hrd="tout"]', '12:00'); type('[data-hrd="why"]', 'Forgot to clock in'); await sleep(5);
  click('[data-act="hr:addgo"]'); await sleep(10);
  const added = st().shifts.find((x) => x.who === 'Luis' && x.added);
  ok(added && hrs('Luis', d3) === 240 && added.added.why === 'Forgot to clock in' && /Shift added for Luis/.test(txt($('#toast'))), L('Add a shift on a day with none: 8:00 to 12:00, with why'));
  // Fix the times, then take a punch out
  click('[data-act="hr:fix"][data-id="' + added.id + '"]'); await sleep(10);
  type('[data-hrf="fixIn"]', d3 + 'T07:30'); await sleep(5);
  click('[data-act="hr:fixgo"][data-id="' + added.id + '"]'); await sleep(10);
  ok(hrs('Luis', d3) === 270 && added.fixes.length === 1 && /Punch fixed\./.test(txt($('#toast'))), L('Fix: clocked in at 7:30 instead, 4h 30m'));
  click('[data-act="hr:fix"][data-id="' + added.id + '"]'); await sleep(10);
  click('[data-act="hr:void"][data-id="' + added.id + '"]'); await sleep(10);
  ok(!added.void && /Tap again to take it out/.test(txt($('[data-act="hr:void"]'))), L('taking a punch out asks twice'));
  click('[data-act="hr:void"][data-id="' + added.id + '"]'); await sleep(10);
  ok(added.void && added.void.by === 'Owner' && hrs('Luis', d3) === 0, L('taken out: it counts nothing'));
  click('[data-act="hr:back"]'); await sleep(10);
  ok(/On the clock now/.test(txt($('#view'))), L('‹ Everyone goes back'));

  /* ---------------- not for the crew ---------------- */
  ok(T.canHR(), L('the owner has Hours'));
  st().ui.role = 'lead'; st().ui.me = 'Marcus'; T.render(); await sleep(10);
  ok(!T.canHR() && !/Still clocked in from an earlier day/.test(txt($('#view'))), L('a crew lead without HR doesn’t'));
  ok(!A.errors.length, L('no errors: ' + A.errors.join(' | ')));
  process.exit(summary(label) ? 1 : 0);
})();
