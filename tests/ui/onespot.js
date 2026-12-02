// One place for each thing (batch 23; Richie, Dec 1: "Make sure everything is in the right spot and nothing is doubled
// up"). On a computer More leaves out the screens the side list has; New quote is the round + button (phone) or the
// side list's (computer), not again in More; a finished job's Collect payment is once on the job and once on its Field
// view card; clock punches are fixed in Hours only (Payroll counts them and its checks open the punch there; Reports and
// Today send the owner and HR to Hours for who's on the clock); Hours reaches someone with no punches that week; the
// call center's company list isn't headed "Companies" under the Companies screen's own name. Reports' own clock-out
// list (the owner's) is gone: Hours has it.
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'onespot';
const L = (m) => label + ': ' + m;
const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

(async () => {
  /* ---------- More: nothing the bar or the side list already has ---------- */
  for (const width of [390, 1280]) {
    const W = await load(file, { width });
    const side = W.$$('#tabs [data-act="tab"]').map((b) => b.dataset.tab);
    W.click('[data-act="more:open"]'); await sleep(5);
    const rows = W.$$('#more .navrow[data-act="more:go"]').map((b) => b.dataset.tab + (b.dataset.sec ? '/' + b.dataset.sec : ''));
    const both = rows.filter((r) => r.indexOf('/') < 0 && side.indexOf(r) >= 0);
    ok(!both.length && rows.indexOf('quote') < 0, L(width + 'px: More has nothing the ' + (width < 900 ? 'bar' : 'side list') + ' has, and no New quote: ' + rows.join(', ')));
    if (width < 900) ok(!W.$('#fab').hidden && ['history', 'reports', 'hours', 'payroll', 'crew', 'settings'].every((t) => rows.indexOf(t) >= 0), L('a phone: the + button for a new quote; Job history, Reports, Hours, Payroll, Field view and Setup in More'));
    else ok(rows.join() === 'settings/guide,settings/options' && ['quote', 'history', 'reports', 'hours', 'payroll', 'crew', 'settings'].every((t) => side.indexOf(t) >= 0), L('a computer: every screen in the side list; More keeps Set up MoveCrew and Options (the You rows and Truck down too)'));
    // reaching a Setup section on a computer: the side list's Setup, then the section
    if (width >= 900) { await W.go('settings', 'options'); ok(W.T.ui.tab === 'settings' && W.T.ui.setSec === 'options', L('a computer: Setup › Options from the side list')); }
    W.w.close();
  }

  const A = await load(file, { width: 390 });
  const { $, $$, click, T } = A;
  const st = () => T.state(), S = () => st().settings;
  const fire = (el, v) => { if (typeof el === 'string') el = $(el); if (v !== undefined) el.value = v; el.dispatchEvent(new A.w.Event('input', { bubbles: true })); el.dispatchEvent(new A.w.Event('change', { bubbles: true })); };
  const J = (n) => st().jobs.find((j) => j.d.name === n);

  /* ---------- a finished job: Collect payment once ---------- */
  const MT = J('Marcus Tull');
  T.ui.jobId = MT.id; T.render(); await sleep(15);
  const pays = $$('#sheet [data-act="flow:open"]');
  ok(MT.status === 'done' && pays.length === 1 && pays[0].classList.contains('primary') && !!pays[0].closest('.sec.row'), L('the job: one Sign forms and collect payment, at the top, not again under Payments'));
  ok(/Payments/.test(txt($('#sheet'))), L('and Payments is still there, with what’s been paid'));
  T.ui.jobId = null; T.render(); await sleep(5);
  T.ui.tab = 'crew'; T.render(); await sleep(15);
  const card = $$('#view [data-job="' + MT.id + '"], #view .crewcard').find((c) => c.querySelector('[data-act="flow:open"][data-id="' + MT.id + '"]'));
  ok(!!card && card.querySelectorAll('[data-act="flow:open"]').length === 1 && !/The office collects the payment\..*The office collects the payment\./.test(txt(card)), L('Field view: its card has one payment button too (not again under Bill)'));

  /* ---------- who's on the clock: Hours, for the owner and HR ---------- */
  const clockOf = (n) => { const r = $$('#hoursCard table.tbl tr').find((tr) => tr.cells[0] && tr.cells[0].firstChild && tr.cells[0].firstChild.textContent.trim() === n); return r ? +txt(r.cells[1]) : NaN; };
  T.ui.tab = 'reports'; T.render(); await sleep(15);
  const kim0 = clockOf('Kim'), dee0 = clockOf('Dee');
  const now = Date.now(), y = new Date(now - 864e5); y.setHours(8, 0, 0, 0);
  st().shifts.push({ id: 'os1', who: 'Dee', inAt: now - 2 * 36e5, outAt: 0, activity: 'Job day', breaks: [], late: 0, note: '' });
  st().shifts.push({ id: 'os2', who: 'Kim', inAt: y.getTime(), outAt: 0, activity: 'Warehouse', breaks: [], late: 0, note: '' });
  T.save(); T.ui.tab = 'reports'; T.render(); await sleep(15);
  ok(clockOf('Kim') === kim0 && Math.abs(clockOf('Dee') - dee0 - 2) < 0.11, L('Reports counts the clock as Payroll and Hours do: Kim’s punch left on since yesterday adds nothing until it’s fixed (' + kim0 + ' → ' + clockOf('Kim') + '), Dee’s 2 hours today count (' + dee0 + ' → ' + clockOf('Dee') + ')'));
  T.ui.tab = 'today'; T.render(); await sleep(10);
  const tile = $$('#view .pulse button').find((b) => /on the clock/.test(b.textContent));
  ok(tile && tile.dataset.tab === 'hours', L('Today’s on-the-clock tile opens Hours'));
  T.ui.tab = 'reports'; T.render(); await sleep(15);
  const hc = () => txt($('#hoursCard'));
  ok(!!$('#hoursCard [data-act="tab"][data-tab="hours"]') && !$('[data-act="clk:mgr"]') && !/On the clock now/.test(hc()) && /2 people are on the clock now \(1 from an earlier day\)\. To clock someone out or fix a day:/.test(hc()), L('Reports › Employee hours: how many, and Hours › (the list and Clock out are in Hours, not here too)'));
  ok(!!$('#hoursCard table.tbl') && !!$('#hoursCard [data-act="tab"][data-tab="payroll"]'), L('and its hours table and Payroll › stay'));
  // dispatch with Revenue (without HR): Revenue, without Employee hours, as before; their tile still opens the Board
  S().opt.dispatchMoney = true;
  click('[data-act="more:open"]'); await sleep(5); click('[data-act="more:preview"]'); await sleep(5);
  click('#more [data-act="pv:set"][data-role="dispatch"]'); await sleep(20);
  T.ui.tab = 'reports'; T.render(); await sleep(15);
  ok(!T.canHR() && /Collected/.test(txt($('#view'))) && !$('#hoursCard') && !$('[data-act="clk:mgr"]'), L('dispatch’s Revenue: no Employee hours (as before), so no second clock-out list anywhere'));
  T.ui.tab = 'today'; T.render(); await sleep(10);
  const tile2 = $$('#view .pulse button').find((b) => /on the clock/.test(b.textContent));
  ok(tile2 && tile2.dataset.tab === 'dispatch', L('their on-the-clock tile still opens the Board'));
  click('[data-act="pv:end"]'); await sleep(20);

  /* ---------- Payroll: counts the punches; fixing them is in Hours ---------- */
  T.ui.tab = 'payroll'; T.render(); await sleep(20);
  ok(!!$('#prPunch [data-act="pr:hours"]') && !$('#prPunch input, #prPunch select, #prPunch [data-act="pr:fix"]') && /To fix a punch, take one out or add a missed shift, go to Hours\./.test(txt($('#prPunch'))), L('Payroll’s Clock punches: a count and Hours ›, no forms of its own'));
  click('#prPunch [data-act="pr:hours"]'); await sleep(15);
  ok(T.ui.tab === 'hours' && T.hrsUi().wk === T.wkStartOf(T.payUi().per.from, T.payCfg()) && !!$('#hrsWeek'), L('Hours › opens Hours at the pay period’s first week'));
  // someone with no punches that week: Someone not listed
  click('[data-act="hr:wk"][data-d="0"]'); await sleep(10);
  const opts = $$('#hrsOther option').map((o) => o.value).filter(Boolean);
  ok(opts.length > 0 && opts.indexOf('Dee') < 0 && opts.indexOf('Kim') < 0 && opts.every((n) => T.payNames().indexOf(n) >= 0), L('this week, Someone not listed: everyone without punches (' + opts.join(', ') + '), not Dee or Kim'));
  const who = opts[0];
  fire('#hrsOther', who); await sleep(10);
  ok(T.hrsUi().who === who && /No punches/.test(txt($('#view'))) && !!$('[data-act="hr:add"][data-who="' + who + '"]'), L('picking ' + who + ' opens their week, to add a shift'));
  click('[data-act="hr:back"]'); await sleep(5);

  /* ---------- the call center's Companies ---------- */
  click('[data-act="more:open"]'); await sleep(5); click('[data-act="more:preview"]'); await sleep(5);
  const cc = $('#more [data-act="pv:set"][data-role="callcenter"]');
  if (cc) {
    click(cc); await sleep(30);
    T.ui.tab = 'desk'; T.render(); await sleep(30);
    const heads = $$('#view h1, #view h2').map(txt);
    ok(heads.filter((h) => h === 'Companies').length <= 1 && (heads.indexOf('By name') >= 0 || heads.indexOf('Nearest first') >= 0), L('Companies: the list is headed By name (or Nearest first), not Companies again: ' + heads.join(' | ')));
    click('[data-act="pv:end"]'); await sleep(20);
  } else ok(true, L('(no call center to preview here)'));

  ok(!A.errors.length, L('no errors (' + A.errors.join(' / ') + ')'));
  process.exit(summary(label) ? 1 : 0);
})();
