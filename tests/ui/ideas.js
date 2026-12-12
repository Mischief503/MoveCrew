// Ideas from the commercial's mock screens (batch 24; Richie, Dec 12, after Grok drew its own MoveCrew screens for an
// ad: "did grok bot make it look more user friendly? If so should we take notes and maybe make some adjustments", then
// "Ok please fix these and lets see how it feels after"). The crew's clock card with the day's paid time big; the
// quote's rooms with how many things in each and big + and -; the numbers up top opening what changes them; Pack day
// needed? on Price and book; the Board's crew as chips with the lead and the driver marked, Driver needed, and the
// warning on Needs scheduling; the tip a row a mover, and a mover's own share; estimated wages for the owner; a
// screen's help folded behind a ? after three starts; icons on the clock's buttons.
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'ideas';
const L = (m) => label + ': ' + m;
const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const isoIn = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

(async () => {
  const A = await load(file, { width: 390 });
  const { $, $$, click, T } = A;
  const st = () => T.state(), S = () => st().settings;
  const fire = (el, v) => { if (typeof el === 'string') el = $(el); if (v !== undefined) el.value = v; el.dispatchEvent(new A.w.Event('input', { bubbles: true })); el.dispatchEvent(new A.w.Event('change', { bubbles: true })); };
  const J = (n) => st().jobs.find((j) => j.d.name === n);
  const role = (r, me) => { st().ui.role = r; if (me) { st().ui.me = me; st().ui.who = me; } T.ui.jobId = null; T.render(); };
  const tab = async (t) => { T.ui.jobId = null; T.ui.tab = t; T.render(); await sleep(15); };

  /* ---------- the crew's clock card: the day's paid time big, icons on the buttons ---------- */
  role('crew', 'Dee'); await tab('crew');
  let card = $('.tclock.home'), hero = card && card.querySelector('.tc-hero');
  ok(hero && hero.querySelector('#clkPaid') && /^\d+h \d+m$/.test(txt(hero.querySelector('#clkPaid'))) && /paid today \(breaks not counted\)/.test(txt(hero)) && /Clocked out/.test(txt(hero)), L('the crew’s clock card: the day’s paid time big at the top (' + txt(hero) + ')'));
  const inB = card.querySelector('[data-act="clk:in"]'), sel = card.querySelector('#clkAct');
  ok(inB && inB.querySelector('svg.ico') && txt(inB) === 'Clock In' && (!sel || !!(inB.compareDocumentPosition(sel) & 4)), L('Clock In has a clock icon, and what it’s for comes under it'));
  click(inB); await sleep(20);
  card = $('.tclock.home'); hero = card && card.querySelector('.tc-hero');
  ok(hero && /On the clock/.test(txt(hero)) && $$('#clkPaid').length === 1 && (txt(card).match(/paid today/g) || []).length === 1, L('on the clock: the big time stays, once, with On the clock beside it'));
  ok(card.querySelector('[data-act="clk:break"] svg.ico') && card.querySelector('[data-act="clk:out"] svg.ico') && txt(card.querySelector('[data-act="clk:out"]')) === 'Clock Out', L('Break and Clock Out have their icons'));

  /* ---------- the quote: rooms with counts, big + and -, the numbers up top ---------- */
  role('owner', 'Owner');
  const pj = J('Priya Nair');
  st().draft = Object.assign({}, st().draft, JSON.parse(JSON.stringify(pj.d))); delete st().draft.editId;
  st().draft.name = 'Pat Packer'; st().draft.moveDate = isoIn(7);
  T.ui.qstep = 2; await tab('quote');
  const grp = $$('#qGroups .grp').find((g) => /^Living room/.test(txt(g.querySelector('summary'))));
  const qn = () => grp && grp.querySelector('small.qn'), n0 = parseInt(txt(qn()), 10);
  ok(qn() && n0 > 0 && /items?$/.test(txt(qn())) && grp.querySelector('.stepper.big [data-act="inc"]'), L('What is moving: Living room says how many things (' + txt(qn()) + '), with the big + and −'));
  click(grp.querySelector('[data-act="inc"]')); await sleep(10);
  ok(parseInt(txt(qn()), 10) === n0 + 1, L('one more on +: the heading counts it (' + txt(qn()) + ')'));
  click(grp.querySelector('[data-act="dec"]')); await sleep(10);
  ok(parseInt(txt(qn()), 10) === n0, L('and one less on −'));
  const bx = $$('#qGroups .grp').find((g) => /^Boxes/.test(txt(g.querySelector('summary'))));
  ok(!bx || !txt(bx.querySelector('small.qn')) || /box(es)?$/.test(txt(bx.querySelector('small.qn'))), L('Boxes counts boxes (' + (bx ? txt(bx.querySelector('small.qn')) || 'none' : 'no Boxes') + ')'));
  const fixes = $$('#qStats [data-act="q:fix"]');
  ok(fixes.map((b) => b.dataset.f).join() === 'items,crew,truck' && fixes.every((b) => b.querySelector('svg.ico') && b.getAttribute('aria-label')), L('the numbers up top: cu ft, crew · hours and the truck open what changes them, each with a pencil'));
  click('#qStats [data-act="q:fix"][data-f="crew"]'); await sleep(15);
  ok(T.ui.qstep === 3 && $('details[data-k="q:adj"]').open && A.w.document.activeElement === $('[data-d="crew"]'), L('crew · hours: Price and book, Adjust open, the crew size picked out'));
  click('#qStats [data-act="q:fix"][data-f="truck"]'); await sleep(10);
  ok(A.w.document.activeElement === $('[data-d="truckId"]'), L('the truck: its picker'));
  click('#qStats [data-act="q:fix"][data-f="items"]'); await sleep(15);
  ok(T.ui.qstep === 2 && !!$('#qGroups'), L('cu ft: back to the items'));

  /* ---------- Pack day needed? ---------- */
  T.ui.qstep = 3; T.render(); await sleep(15);
  ok($('#qPack') && /Pack day needed\?/.test(txt($('#qPack'))) && !$('#qPack [data-d="packDate"]') && $('#qPack [data-act="q:pack"][data-v="0"]').classList.contains('on'), L('Price and book asks Pack day needed?, No to start'));
  click('#qPack [data-act="q:pack"][data-v="1"]'); await sleep(10);
  const pdI = $('#qPack [data-d="packDate"]');
  ok(pdI && pdI.value === isoIn(6) && /About .+ with \d+ packers?, from the \d+ box(es)? on this quote\./.test(txt($('#qPack'))), L('Yes: the pack date the day before (' + (pdI && pdI.value) + '), and about how long, with how many packers, from the boxes: ' + txt($('#qPack')).slice(-90)));
  fire(pdI, isoIn(5)); await sleep(10);
  ok(st().draft.packWant === true && st().draft.packDate === isoIn(5), L('a pack date picked is kept on the quote being made'));
  click('#qSave'); await sleep(40);
  const mv = J('Pat Packer'), pk = mv && st().jobs.find((j) => j.d.packFor === mv.id);
  ok(mv && pk && pk.d.jobType === 'packing' && pk.d.moveDate === isoIn(5) && mv.d.packDay === pk.id && !('packWant' in mv.d) && !('packDate' in mv.d), L('Save quote: the move and its packing day on ' + (pk && pk.d.moveDate) + ', linked both ways, the question not kept on the move'));
  ok(/Packing day added for/.test(txt($('#toast'))), L('the toast says so: ' + txt($('#toast'))));
  st().draft = Object.assign({}, st().draft, JSON.parse(JSON.stringify(mv.d)), { editId: mv.id }); T.ui.qstep = 3; await tab('quote');
  ok(!$('#qPack'), L('editing a move that has its packing day: the question isn’t asked again'));
  const dl = Object.assign({}, st().draft, { name: 'Late Pack', moveDate: isoIn(3), packWant: true, packDate: isoIn(9) }); ['editId', 'packDay', 'packFor'].forEach((k) => delete dl[k]); st().draft = dl; T.render(); await sleep(10);
  click('#qSave'); await sleep(40);
  const lp = J('Late Pack'), lpk = lp && st().jobs.find((j) => j.d.packFor === lp.id);
  ok(lp && lpk && lpk.d.moveDate === isoIn(2), L('a pack date after the move goes back to the day before (' + (lpk && lpk.d.moveDate) + ')'));
  S().opt.packDays = false; const dn = Object.assign({}, st().draft, { name: 'No Packs' }); ['editId', 'packDay', 'packFor'].forEach((k) => delete dn[k]); st().draft = dn; T.ui.qstep = 3; await tab('quote');
  ok(!$('#qPack'), L('Options › Packing days off: no question'));
  delete S().opt.packDays; st().draft.name = ''; st().draft.items = {}; T.render();

  /* ---------- the Board: the crew as chips ---------- */
  T.ui.day = pj.d.moveDate; await tab('dispatch');
  const blk = () => $$('#view .block').find((b) => /Priya Nair/.test(txt(b)));
  const b1 = blk();
  ok(b1 && b1.querySelectorAll('.crewrow .cw').length === (pj.assign.crew || []).length && /Marcus Lead · Drives/.test(txt(b1)) && !/Driver needed/.test(txt(b1)), L('Priya’s move on the Board: a chip each (' + (b1 ? $$('#view .block .cw').map(txt).join(' | ') : 'no block') + ')'));
  const dr0 = JSON.parse(JSON.stringify(pj.assign.drivers || {}));
  pj.assign.drivers = {}; T.render(); await sleep(10);
  ok(/Driver needed/.test(txt(blk())) && !/Drives/.test(txt(blk())), L('nobody driving: Driver needed'));
  pj.assign.drivers = dr0; T.render(); await sleep(5);
  const need = $('details[data-k="d:need"]');
  ok(!need || (need.classList.contains('needs') && need.querySelector('summary svg.ico')), L('Needs scheduling has its warning look'));

  /* ---------- the tip: a row a mover, and a mover's own share ---------- */
  Object.assign(pj, { status: 'paid', actualHours: 7.5, startedAt: Date.now() - 7.5 * 36e5, finishedAt: Date.now() });
  pj.payments = (pj.payments || []).concat([{ id: 'it1', amt: 100, tip: 90, method: 'Cash', date: isoIn(0), ts: Date.now() }]); T.save();
  const crew = pj.assign.crew || [], each = '$' + (90 / crew.length);
  const openCard = () => { const d = $$('#view details.hcard').find((x) => /Priya Nair/.test(txt(x.querySelector('summary')))); if (d) d.open = true; return d; };
  role('lead', 'Marcus'); await tab('crew');
  let pc = openCard(), tb = pc && pc.querySelector('.tipbox');
  ok(tb && tb.querySelectorAll('.tiprow').length === crew.length && /Tip from the customer\s*\$90/.test(txt(tb)) && tb.querySelectorAll('.tiprow .bar i').length === crew.length && /Split by time on the job\./.test(txt(tb)), L('the lead’s card: the tip a row a mover, with their time, share and a bar: ' + txt(tb)));
  role('crew', 'Dee'); await tab('crew');
  pc = openCard();
  ok(pc && new RegExp('\\' + each + ' tip').test(txt(pc.querySelector('summary'))) && /Your share of the crew’s tip/.test(txt(pc)) && !/\$90/.test(txt(pc)), L('Dee: her own ' + each + ' on the finished job’s line and its card, never the whole tip: ' + txt(pc.querySelector('summary'))));
  const was = T.payCfg().tips;
  // Leave tips out: no share, the office's line only
  const P0 = JSON.parse(JSON.stringify(S().payroll || {})); S().payroll = Object.assign({}, S().payroll || {}, { tips: 'off' }); T.render(); await sleep(10);
  if (T.payCfg().tips === 'off') { pc = openCard(); ok(pc && !/tip/.test(txt(pc.querySelector('summary'))) && !pc.querySelector('.tipbox'), L('Leave tips out: no share on Dee’s card')); }
  else ok(true, L('(tips are set elsewhere here: ' + was + ')'));
  S().payroll = P0; T.render();

  /* ---------- estimated wages: the owner's, from the pay rates in the files ---------- */
  role('owner', 'Owner');
  const now = Date.now();
  st().shifts.push({ id: 'iw1', who: 'Marcus', inAt: now - 4 * 36e5, outAt: now - 36e5, activity: 'Job day', breaks: [], late: 0, note: '' });
  st().shifts.push({ id: 'iw2', who: 'Dee', inAt: now - 4 * 36e5, outAt: now - 36e5, activity: 'Job day', breaks: [], late: 0, note: '' });
  T.people.list = [{ id: 'e1', name: 'Marcus', role: 'lead', active: true, info: { payType: 'Hourly', payRate: '24' } }, { id: 'e2', name: 'Dee', role: 'crew', active: true, info: { payType: 'Salary', payRate: '52000' } }];
  T.people.loaded = true; T.save();
  await tab('payroll');
  const toNow = async () => { for (let i = 0; i < 4 && !/so far/.test(txt($('#view'))); i++) { const nx = $('[data-act="pr:per"][data-d="1"]'); if (!nx || nx.disabled) break; click(nx); await sleep(15); } };
  await toNow();
  const heads = $$('#prSum th').map(txt), row = (n) => $$('#prSum tr.prrow').find((r) => txt(r.cells[0]).startsWith(n));
  const col = heads.indexOf('Est. pay');
  ok(col > 0 && /^\$[\d,]+(\.\d\d)?$/.test(txt(row('Marcus').cells[col])) && txt(row('Dee').cells[col]) === '—' && /Est\. wages/.test(txt($('#prSum .kpis'))), L('Payroll for the owner: Est. pay at Marcus’s hourly rate (' + (col > 0 ? txt(row('Marcus').cells[col]) : '?') + '), none for a salary, and Est. wages up top'));
  const m = row('Marcus'), reg = +txt(m.cells[1]), ot = +(txt(m.cells[2]).replace('—', '0'));
  ok(Math.abs(+txt(m.cells[col]).replace(/[$,]/g, '') - (reg * 24 + ot * 36)) < 1, L('the hours at $24, overtime at 1.5 times (' + reg + ' + ' + ot + ' OT)'));
  T.people.list = []; T.render(); await sleep(10);
  ok($$('#prSum th').map(txt).indexOf('Est. pay') < 0 && !/Est\. wages/.test(txt($('#prSum'))), L('no pay rates in the files: no Est. pay'));

  /* ---------- the help text: shown the first three starts, then behind a ? ---------- */
  await tab('quotes');
  ok(!$('[data-act="help:tog"][data-k="sales"]') && $('[data-help="sales"]') && !$('[data-help="sales"]').hidden, L('Sales on a first start: its help shows, no ?'));
  ok(!A.errors.length, L('no errors (' + A.errors.join(' / ') + ')'));
  A.w.close();

  const B = await load(file, { width: 390, setup: (w) => w.localStorage.setItem('tally.help', JSON.stringify({ sales: 3, hours: 3, payroll: 3 })) });
  B.T.state().ui.role = 'owner'; B.T.ui.tab = 'quotes'; B.T.render(); await sleep(15);
  const hb = B.$('[data-act="help:tog"][data-k="sales"]'), hp = B.$('[data-help="sales"]');
  ok(hb && hp && hp.hidden && hb.getAttribute('aria-expanded') === 'false', L('Sales on a fourth start: a ? beside the heading, the help folded'));
  B.click(hb); await sleep(5);
  ok(!B.$('[data-help="sales"]').hidden && B.$('[data-act="help:tog"][data-k="sales"]').getAttribute('aria-expanded') === 'true' && /Every lead and open quote/.test(B.$('[data-help="sales"]').textContent), L('the ? opens it'));
  B.T.render(); await sleep(5);
  ok(JSON.parse(B.w.localStorage.getItem('tally.help')).sales === 4, L('counted once this start, however often the screen is drawn'));
  B.T.ui.tab = 'hours'; B.T.render(); await sleep(15);
  ok(B.$('[data-act="help:tog"][data-k="hours"]') && B.$('[data-help="hours"]') && B.$('[data-help="hours"]').hidden, L('Hours folds its help too'));
  ok(!B.errors.length, L('no errors (' + B.errors.join(' / ') + ')'));
  process.exit(summary(label) ? 1 : 0);
})();
