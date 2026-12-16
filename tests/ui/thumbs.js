// A thumbs up for a good customer, and movers near the new home (batch 25; Richie, Dec 16, planning the customer ad:
// "That app suggest a new company in the area of the new house . A cool feature is the crew lead can leave reviews for
// the customer so the next company can see if they are a good customer"; then: only companies that opt in are
// suggested, a thumbs up only (no thumbs down), and customers don't see it). The three switches; the crew lead's and the
// office's Thumbs up on a finished job; Good customer on the same customer's next lead (Sales and the job sheet); the
// customer app's Movers near your new home, and Ask for a quote to one of them; the privacy page saying so.
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'thumbs';
const L = (m) => label + ': ' + m;
const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const isoIn = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

(async () => {
  const A = await load(file, { width: 390 });
  const { $, $$, click, T, w } = A;
  const st = () => T.state(), S = () => st().settings;
  const J = (n) => st().jobs.find((j) => j.d.name === n);
  const role = (r, me) => { st().ui.role = r; if (me) { st().ui.me = me; st().ui.who = me; } T.ui.jobId = null; T.render(); };
  const tab = async (t) => { T.ui.jobId = null; T.ui.tab = t; T.render(); await sleep(15); };
  const logs = (j) => (j.log || []).map((l) => l.ev);

  /* ---------- the switches ---------- */
  role('owner', 'Owner');
  T.ui.setSec = 'options'; await tab('settings');
  const sw = (k) => $('#view input[data-s="opt.' + k + '"]');
  ok(sw('thumbs') && sw('thumbs').checked && sw('thumbs').closest('.optgrp').dataset.g === 'field' && /Thumbs up for good customers/.test(txt(sw('thumbs').closest('.opt'))),
    L('Options › Crew and field › Thumbs up for good customers: on to start'));
  ok(sw('suggestOthers') && sw('suggestOthers').checked && sw('suggestMe') && !sw('suggestMe').checked && sw('suggestMe').closest('.optgrp').dataset.g === 'cust' &&
    /Suggest us to customers moving near us/.test(txt(sw('suggestMe').closest('.opt'))) && /Show customers other MoveCrew movers/.test(txt(sw('suggestOthers').closest('.opt'))),
    L('Options › Customer app: Show customers other MoveCrew movers on, Suggest us to customers moving near us off (only companies that opt in are suggested)'));
  const mi = $('#view input[data-s="suggestMi"]');
  ok(mi && Number(mi.value) === 25 && /58 of 69 on/.test(txt($('#optCount'))), L('the distance under it: 25 miles from the shop to start; 58 of 69 switches on'));
  T.ui.setSec = ''; T.render();

  /* ---------- the crew lead's Thumbs up on a finished job ---------- */
  const mt = J('Marcus Tull');
  role('lead', 'Marcus'); await tab('crew');
  T.ui.crewView = 'today'; T.render(); await sleep(10);
  // open Marcus Tull's finished card wherever it is (Today's finished, needs billing, folded)
  $$('details.hcard').forEach((d) => { if (/Marcus Tull/.test(txt(d.querySelector('summary')))) d.open = true; });
  let box = $$('.thumbbox').find((b) => b.closest('.crewcard, .hcard') && /Marcus Tull/.test(txt(b.closest('.crewcard, .hcard'))));
  if (!box) { T.ui.crewView = 'history'; T.render(); await sleep(15); $$('details.hcard').forEach((d) => { d.open = true; }); box = $$('.thumbbox').find((b) => /Marcus|Give Marcus/.test(txt(b))); }
  ok(box && /Good customer\?/.test(txt(box)) && box.querySelector('[data-act="thumb:tog"] svg.ico') && /Thumbs up/.test(txt(box.querySelector('button'))) && /There’s no thumbs down, and the customer never sees it/.test(txt(box)),
    L('the lead’s card on a finished move: Good customer? with a Thumbs up button, and what it means (no thumbs down; the customer never sees it)'));
  click(box.querySelector('[data-act="thumb:tog"]')); await sleep(15);
  const thumb = mt.thumb;
  ok(thumb && thumb.by === 'Marcus' && thumb.at > 0 && thumb.pk === '5125550163' && thumb.ek === 'marcus.tull@example.com',
    L('tapped: kept on the job with who gave it, and the customer’s phone and email to match them by'));
  ok(logs(mt).some((x) => x === 'Thumbs up for the customer, from Marcus'), L('the job’s activity says so'));
  box = $$('.thumbbox').find((b) => b.querySelector('.thumbbtn.on'));
  ok(box && box.querySelector('[aria-pressed="true"]') && /Thumbs up given/.test(txt(box)) && /Marcus gave Marcus a thumbs up\. Tap again to take it back\./.test(txt(box)), L('the button shows it was given, and how to take it back'));
  click(box.querySelector('[data-act="thumb:tog"]')); await sleep(15);
  ok(!mt.thumb && logs(mt).some((x) => x === 'Thumbs up for the customer taken back by Marcus'), L('tapped again: taken back, and the activity says so'));
  click($$('.thumbbox [data-act="thumb:tog"]')[0]); await sleep(15);
  ok(mt.thumb && mt.thumb.by === 'Marcus', L('given again, for the rest of the checks'));
  // a crew member (not the lead) gets no button
  role('crew', 'Luis'); await tab('crew');
  $$('details.hcard').forEach((d) => { d.open = true; });
  ok(!$$('.thumbbox').length, L('a crew member’s card has no Thumbs up: it’s the lead’s (or the office’s)'));

  /* ---------- the office: the button on a finished job's sheet ---------- */
  role('owner', 'Owner'); await tab('jobs');
  const lw = J('Lena Wu');
  T.openJob(lw.id); await sleep(20);
  box = $('#sheet .thumbbox');
  ok(box && /Give Lena a thumbs up/.test(txt(box)), L('a paid job’s sheet has the same Thumbs up for the office'));
  click(box.querySelector('[data-act="thumb:tog"]')); await sleep(15);
  ok(lw.thumb && lw.thumb.by && lw.thumb.ek === 'lena.wu@example.com', L('the office gives it: ' + (lw.thumb && lw.thumb.by)));
  T.closeSheet ? T.closeSheet() : click('#sheetClose'); await sleep(10);

  /* ---------- the same customer's next lead: Good customer ---------- */
  const nl = JSON.parse(JSON.stringify(lw));
  nl.id = 'thumbs-next'; nl.status = 'quoted'; nl.d.moveDate = isoIn(20); nl.d.email = 'LENA.WU@example.com'; nl.d.phone = '';
  delete nl.thumb; nl.log = []; nl.payments = []; nl.createdAt = Date.now(); nl.sales = { n: 0 };
  st().jobs.push(nl); T.save && T.save();
  const tc = T.thumbCount(nl);
  ok(tc.n === 1 && tc.last === lw.thumb.at, L('Lena asks for another move (her email, any case): 1 thumbs up on her other moves'));
  await tab('quotes'); await sleep(10);
  const card = $$('#view .scard').find((c) => /Lena Wu/.test(txt(c)) && c.querySelector('.sthumb'));
  ok(card && /Good customer · a thumbs up from one of your crews/.test(txt(card.querySelector('.sthumb'))), L('her card in Sales: Good customer · a thumbs up from one of your crews'));
  T.openJob(nl.id); await sleep(20);
  const note = $('#sheet .thumbnote');
  const month = new Date(lw.thumb.at).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  ok(note && txt(note) === 'Good customer · a thumbs up from one of your crews, in ' + month + '.', L('and at the top of her new job: ' + txt(note)));
  ok(!$('#sheet .thumbbox'), L('a job still to do has the count, not the button'));
  T.closeSheet ? T.closeSheet() : click('#sheetClose'); await sleep(10);
  // a test job's thumbs up doesn't count, nor does the job's own
  const tj = JSON.parse(JSON.stringify(lw)); tj.id = 'thumbs-test'; tj.test = true; st().jobs.push(tj);
  ok(T.thumbCount(nl).n === 1 && T.thumbCount(lw).n === 0, L('a test job’s thumbs up doesn’t count, and a job doesn’t count its own'));
  // an older move of hers with a thumbs up too: two, the last one's month
  const old = JSON.parse(JSON.stringify(lw)); old.id = 'thumbs-old'; old.thumb = Object.assign({}, lw.thumb, { at: lw.thumb.at - 400 * 864e5, by: 'Marcus' }); st().jobs.push(old);
  const two = T.thumbCount(nl);
  ok(two.n === 2 && two.last === lw.thumb.at && /Good customer<\/b> · 2 thumbs up from your crews/.test(T.thumbLine(nl)), L('two moves with a thumbs up: Good customer · 2 thumbs up from your crews, the newest one dates it'));
  // the crew never sees the count (the server answers only the office and the call center)
  role('lead', 'Marcus');
  ok(T.thumbCount(nl).n === 0 && T.thumbLine(nl) === '', L('the crew lead doesn’t see how many thumbs up a customer has'));
  role('owner', 'Owner');
  // no phone or email: nothing to match, so no button
  const anon = JSON.parse(JSON.stringify(lw)); anon.id = 'thumbs-anon'; anon.d.phone = ''; anon.d.email = ''; delete anon.thumb;
  ok(T.thumbBoxHtml(anon, 'Owner') === '', L('a customer with no phone or email: no Thumbs up (nothing to match them by)'));
  // switched off: nothing anywhere
  S().opt = Object.assign({}, S().opt, { thumbs: false });
  ok(T.thumbCount(nl).n === 0 && T.thumbBoxHtml(lw, 'Owner') === '' && T.thumbLine(nl) === '', L('Options › Thumbs up for good customers off: no button, no count'));
  S().opt.thumbs = true;
  st().jobs = st().jobs.filter((j) => j.id !== 'thumbs-test' && j.id !== 'thumbs-next' && j.id !== 'thumbs-old');

  /* ---------- the customer app: movers near the new home ---------- */
  const md = mt.d.milesBack;
  mt.d.milesBack = 40;   // their new home is 40 mi from the shop: past the 25
  const preview = async (name) => {
    click('[data-act="more:open"]'); await sleep(5); click('[data-act="more:preview"]'); await sleep(5);
    const chip = $$('#more [data-act="pv:set"][data-role="customer"]').find((b) => b.textContent.trim().indexOf(name) === 0);
    if (!chip) throw new Error('no customer ' + name);
    click(chip); await sleep(30);
  };
  const end = async () => { click('[data-act="pv:end"]'); await sleep(15); };
  await preview('Marcus Tull');
  let near = $('#view .cm-near');
  const rows = near ? $$('#view .cm-near .nearco').map((r) => txt(r.querySelector('.grow'))) : [];
  ok(near && /Movers near your new home/.test(txt(near)) && /Moving again from Dripping Springs\?/.test(txt(near)) && rows.length === 3 &&
    /^Hill Country Movers ?About 23 mi away$/.test(rows[0]) && /^Lone Star Haulers ?About 33 mi away$/.test(rows[1]) && /^Bluebonnet Moving ?About 39 mi away$/.test(rows[2]),
    L('Marcus Tull moved 40 mi from the shop: under Your move was done by, three movers near Dripping Springs, nearest first: ' + rows.join(' | ')));
  ok(!/thumbs up/i.test(txt($('#view'))), L('the customer never sees the thumbs up they were given'));
  const jobsBefore = st().jobs.length;
  click($('#view .cm-near [data-act="cs:nearq"]')); await sleep(15);
  const sheet = () => ($('#cust') && !$('#cust').hidden ? txt($('#cust')) : '');
  ok(/Tell Hill Country Movers about your next move/.test(sheet()) && $('#csaFrom').value === mt.d.to && /Send to Hill Country Movers/.test(sheet()), L('Ask for a quote: Book another move, to Hill Country Movers, from the new home'));
  $('#csaTo').value = '8 Elm St, Kyle, TX'; $('#csaTo').dispatchEvent(new w.Event('input', { bubbles: true }));
  $('#csaD1').value = isoIn(10); $('#csaD1').dispatchEvent(new w.Event('input', { bubbles: true })); $('#csaD1').dispatchEvent(new w.Event('change', { bubbles: true }));
  click($('#cust [data-act="cs:invcopy"]')); await sleep(5);   // what Marcus moved last time (batch 26)
  click($('#cust [data-act="cs:againgo"]')); await sleep(20);
  ok(/Sent!/.test(sheet()) && /Hill Country Movers has your move request/.test(sheet()) && st().jobs.length === jobsBefore, L('sent: Hill Country Movers has it (here a sample company, so nothing lands in this copy)'));
  click('#cust [data-act="cs:close"]'); await sleep(10);
  await end();
  mt.d.milesBack = 10;
  await preview('Marcus Tull');
  ok(!$('#view .cm-near') && $('#view .cm-by'), L('a new home 10 mi from the shop: the company still moves them, so no other movers are shown'));
  await end();
  mt.d.milesBack = 40; S().opt = Object.assign({}, S().opt, { suggestOthers: false });
  await preview('Marcus Tull');
  ok(!$('#view .cm-near'), L('Options › Show customers other MoveCrew movers off: none'));
  await end();
  S().opt.suggestOthers = true; S().suggestMi = 50;
  await preview('Marcus Tull');
  ok(!$('#view .cm-near'), L('the company’s own distance (50 mi): 40 isn’t past it, so none'));
  await end();
  S().suggestMi = 25; mt.d.milesBack = md;

  /* ---------- the privacy page says so ---------- */
  const pv = w.webDocHtml('privacy', 'Ace Moving', '');
  ok(/A thumbs up from our crew/.test(pv) && /how many thumbs up a customer has had, but not who gave them/.test(pv) && /There’s no thumbs down/.test(pv) &&
    /Other MoveCrew movers/.test(pv) && /search for another mover/.test(pv) && /asked to be listed/.test(pv) && /Updated December 16, 2026/.test(pv) && /Updated November 30, 2026/.test(w.webDocHtml('terms', 'Ace Moving', '')),
    L('the privacy page: a thumbs up can be seen by other MoveCrew movers (how many, never who), and other MoveCrew movers (near a new home, or found in a search); updated Dec 16 (the texting terms keep Nov 30)'));

  ok(!A.errors.length, L('no script errors: ' + A.errors.slice(0, 2).join(' | ')));
  process.exit(summary(label) ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
