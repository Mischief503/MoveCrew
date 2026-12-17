// Each bedroom its own room in the inventory (batch 27; Richie, Dec 16: "I would like the bedrooms to be separate on the
// inventory . Like master bedroom , bedroom 2 , bedroom 3"). The office's quote, the crew's new quote on site and the
// customer's Book another move list Master bedroom, Bedroom 2 and Bedroom 3 where Bedroom was, with Add a bedroom; the
// counts that price the move stay each item's total (d.items), and d.beds splits the Bedroom items by bedroom. The job
// sheet, the crew's card and the customer app read a split job room by room; an older job stays one list.
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'bedrooms';
const L = (m) => label + ': ' + m;
const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

(async () => {
  const A = await load(file, { width: 390 });
  const { $, $$, click, T, w } = A;
  const st = () => T.state(), S = () => st().settings;
  const cat = () => S().catalog;
  const nm = (id) => cat().find((i) => i.id === id).name;
  st().ui.role = 'owner'; st().ui.who = 'Owner'; T.render();

  /* ---------- the office's quote ---------- */
  T.ui.tab = 'quote'; T.ui.qstep = 2; T.render(); await sleep(15);
  const names = () => $$('#qGroups details.grp').map((g) => txt(g.querySelector('summary span')).replace(/\d+ (items?|box(es)?)$/, '').trim());
  ok(names().join('|') === 'Living room|Master bedroom|Bedroom 2|Bedroom 3|Dining|Kitchen & laundry|Office|Boxes|Specialty', L('What is moving: the rooms, each bedroom its own: ' + names().join(', ')));
  const g = (n) => $$('#qGroups details.grp').find((x) => txt(x.querySelector('summary span')).indexOf(n) === 0);
  ok(g('Master bedroom').open && !g('Bedroom 2').open && g('Bedroom 3').nextElementSibling && g('Bedroom 3').nextElementSibling.dataset.act === 'bed:add' && /Add a bedroom/.test(txt(g('Bedroom 3').nextElementSibling)),
    L('the Master bedroom starts open; + Add a bedroom after Bedroom 3'));
  ok([...g('Bedroom 2').querySelectorAll('[data-act="inc"]')].map((b) => b.dataset.id).join() === cat().filter((i) => i.cat === 'Bedroom').map((i) => i.id).join() &&
    /in the bedroom 2$/.test(g('Bedroom 2').querySelector('[data-act="inc"]').getAttribute('aria-label')), L('each bedroom has the Bedroom things, and its buttons say which bedroom'));
  const tap = async (act, id, k) => { click($('#qGroups [data-act="' + act + '"][data-id="' + id + '"][data-bed="' + k + '"]')); await sleep(3); };
  await tap('inc', 'bedk', 0); await tap('inc', 'nightstand', 0); await tap('inc', 'nightstand', 0); await tap('inc', 'bedq', 1);
  const d = st().draft;
  ok($('#q_bedk_b0').textContent === '1' && $('#q_nightstand_b0').textContent === '2' && $('#q_bedq_b1').textContent === '1' && $('#q_bedq_b0').textContent === '0',
    L('+ counts in that bedroom: King bed and 2 nightstands in the Master bedroom, a Queen bed in Bedroom 2'));
  ok(d.items.bedk === 1 && d.items.nightstand === 2 && d.items.bedq === 1 && JSON.stringify(T.bedsOf(d, cat()).slice(0, 2)) === '[{"bedk":1,"nightstand":2},{"bedq":1}]',
    L('the totals price the move; the bedrooms split them: ' + JSON.stringify(d.beds)));
  ok(txt(g('Master bedroom').querySelector('.qn')) === '3 items' && txt(g('Bedroom 2').querySelector('.qn')) === '1 item' && txt(g('Bedroom 3').querySelector('.qn')) === '', L('each bedroom counts its own'));
  const cf = T.calc(d, S()).cf;
  ok(Math.abs(cf - (nm && cat().filter((i) => d.items[i.id]).reduce((a, i) => a + i.cf * d.items[i.id], 0))) < 0.01, L('the quote counts them all: ' + cf + ' cu ft'));
  await tap('dec', 'nightstand', 0);
  ok($('#q_nightstand_b0').textContent === '1' && d.items.nightstand === 1, L('− takes one off that bedroom and the total'));
  click('#qGroups [data-act="bed:add"]'); await sleep(10);
  ok(names().indexOf('Bedroom 4') === 4 && g('Bedroom 4').open && g('Bedroom 4').nextElementSibling.dataset.act === 'bed:add' && $('#q_bedk_b0').textContent === '1', L('Add a bedroom: Bedroom 4, open, and the counts stay'));
  await tap('inc', 'bedt', 3);
  ok(d.items.bedt === 1 && T.bedsOf(d, cat())[3].bedt === 1, L('a twin bed in Bedroom 4'));
  // a job from it keeps the bedrooms (the empty ones at the end dropped)
  const J = T.newJob(Object.assign({}, d, { name: 'Bea Rooms', phone: '512-555-0177', moveDate: '', from: '1 Elm St, Austin, TX', to: '2 Oak St, Austin, TX' }), S(), 'quoted');
  st().jobs.push(J);
  ok(JSON.stringify(J.d.beds) === '[{"bedk":1,"nightstand":1},{"bedq":1},{},{"bedt":1}]' && J.items.find((i) => i.id === 'bedq').qty === 1, L('the job keeps them: ' + JSON.stringify(J.d.beds)));
  st().draft = Object.assign({}, st().draft, { items: {}, beds: undefined }); T.render();

  /* ---------- the job sheet reads it room by room ---------- */
  const words = nm('sofa3') + ' × 0';   // not on it
  const want = 'Master bedroom: ' + nm('bedk') + ' × 1, ' + nm('nightstand') + ' × 1. Bedroom 2: ' + nm('bedq') + ' × 1. Bedroom 4: ' + nm('bedt') + ' × 1';
  ok(T.jobInvWords(J) === want, L('in words: ' + T.jobInvWords(J)));
  T.openJob(J.id); await sleep(20);
  ok(txt($('#sheet')).indexOf(want) >= 0 && txt($('#sheet')).indexOf(words) < 0, L('the job sheet shows it room by room'));
  click('[data-act="sheet:close"]'); await sleep(5);
  // an older job, never split: one list, as before
  const P = st().jobs.find((j) => j.d.name === 'Priya Nair');
  ok(!P.d.beds && T.jobInvWords(P) === P.items.map((i) => i.name + ' × ' + i.qty).join(', ') && !/Master bedroom/.test(T.jobInvWords(P)), L('a job that was never split stays one list'));
  // editing it: the Bedroom things start in the Master bedroom; saved untouched, it stays unsplit
  T.openJob(P.id); await sleep(15);
  click('[data-act="sh:requote"]'); await sleep(15);
  click('[data-act="q:step"][data-s="2"]'); await sleep(15);
  const pb = P.items.filter((i) => cat().find((c) => c.id === i.id && c.cat === 'Bedroom'));
  ok(pb.length && pb.every((i) => $('#q_' + i.id + '_b0').textContent === String(i.qty)) && txt(g('Bedroom 2').querySelector('.qn')) === '', L('Edit quote: its Bedroom things are in the Master bedroom'));
  await tap('inc', 'dresser', 1);
  click('[data-act="q:step"][data-s="3"]'); await sleep(10);
  click('[data-act="q:save"]'); await sleep(30);
  ok(Array.isArray(P.d.beds) && P.d.beds[1] && P.d.beds[1].dresser === 1 && P.d.items.dresser === (pb.find((i) => i.id === 'dresser') || { qty: 0 }).qty + 1 && /Bedroom 2: /.test(T.jobInvWords(P)),
    L('a dresser for Bedroom 2 and Save: now it’s split: ' + T.jobInvWords(P)));
  click('[data-act="sheet:close"]'); await sleep(5);

  /* ---------- the crew ---------- */
  J.status = 'booked'; J.d.moveDate = P.d.moveDate; J.d.time = '15:00';
  J.assign = { truckId: '', crew: ['Marcus', 'Dee'] }; J.quote = T.calc(J.d, S());
  click('[data-act="more:open"]'); await sleep(5); click('[data-act="more:preview"]'); await sleep(5);
  click($$('#more [data-act="pv:set"]').find((b) => b.dataset.role === 'lead' && b.dataset.staff === 'Marcus')); await sleep(30);
  const card = () => $('#view [data-job="' + J.id + '"]');
  if (card() && card().tagName === 'DETAILS' && !card().open) { click(card().querySelector('summary b')); await sleep(10); }
  const crewTxt = txt(card());
  const row = (n) => card() && [...card().querySelectorAll('.tally-row')].find((r) => txt(r).indexOf(n) === 0);
  ok(row(nm('bedk')) && txt(row(nm('bedk')).querySelector('.bedwhere')) === 'Master bedroom' && txt(row(nm('bedq')).querySelector('.bedwhere')) === 'Bedroom 2' && txt(row(nm('bedt')).querySelector('.bedwhere')) === 'Bedroom 4',
    L('the crew’s list says which bedroom each bed goes in'));
  ok(crewTxt.indexOf('Items: ' + want) >= 0, L('and the quote part reads room by room'));
  // the crew lead's new quote on site: the same rooms
  const rqb = card() && card().querySelector('[data-act="rq:open"]:not([data-step])');
  if (rqb) {
    click(rqb); await sleep(20);
    const rn = $$('#rq .rqrooms details.grp').map((x) => x.querySelector('summary span').firstChild.textContent.trim());
    ok(rn.join('|') === 'Living room|Master bedroom|Bedroom 2|Bedroom 3|Bedroom 4|Dining|Kitchen & laundry|Office|Boxes|Specialty' && txt($('#rqn_b0')) === '2 items' && txt($('#rqn_b3')) === '1 item',
      L('new quote on site: the same bedrooms, with their counts: ' + rn.join(', ')));
    click($('#rq [data-act="rq:inc"][data-id="bedq"][data-bed="2"]')); await sleep(5);
    ok($('#rq_bedq_b2').textContent === '1' && $('#rqw_bedq_b2').textContent === ' · was 0' && txt($('#rqn_b2')) === '1 item' && T.ui.rqo.dr.items.bedq === 2,
      L('+ a queen bed in Bedroom 3: its count, its “was”, and the total it prices'));
    const mk = T.rqMake(J, T.ui.rqo);
    ok(JSON.stringify(mk.d.beds) === '[{"bedk":1,"nightstand":1},{"bedq":1},{"bedq":1},{"bedt":1}]' && mk.d.items.find((x) => x.id === 'bedq').q === 2, L('the new quote carries the bedrooms: ' + JSON.stringify(mk.d.beds)));
    mk.sig = { name: 'Bea Rooms', ts: Date.now(), img: '' }; T.rqApply(J, mk);
    ok(JSON.stringify(J.d.beds) === JSON.stringify(mk.d.beds) && J.d.items.bedq === 2, L('signed and put on the job, the job has them'));
    click('#rq [data-act="rq:exit"]'); await sleep(5); if ($('#rq [data-act="rq:leave"]')) { click('#rq [data-act="rq:leave"]'); await sleep(5); }
  } else ok(false, L('no New quote button on the crew lead’s card'));
  click('[data-act="pv:end"]'); await sleep(15);

  /* ---------- the customer ---------- */
  const mJ = T.custMoveOf(J, S());
  ok(JSON.stringify(mJ.beds) === JSON.stringify([[{ name: nm('bedk'), qty: 1 }, { name: nm('nightstand'), qty: 1 }], [{ name: nm('bedq'), qty: 1 }], [{ name: nm('bedq'), qty: 1 }], [{ name: nm('bedt'), qty: 1 }]]),
    L('the customer’s copy has each bedroom'));
  ok(T.custInvWords(mJ) === 'Master bedroom: ' + nm('bedk') + ', ' + nm('nightstand') + '. Bedroom 2: ' + nm('bedq') + '. Bedroom 3: ' + nm('bedq') + '. Bedroom 4: ' + nm('bedt'), L('the customer app reads it room by room: ' + T.custInvWords(mJ)));
  // Book another move: the bedrooms, and the copy brings them
  const mt = st().jobs.find((j) => j.d.name === 'Marcus Tull');
  mt.d.beds = [{ bedq: 1 }, { dresser: 1 }];
  click('[data-act="more:open"]'); await sleep(5); click('[data-act="more:preview"]'); await sleep(5);
  click($$('#more [data-act="pv:set"][data-role="customer"]').find((b) => b.textContent.trim().indexOf('Marcus Tull') === 0)); await sleep(30);
  click('#view .cm-by [data-act="cs:again"]'); await sleep(20);
  ok(/Master bedroom: 1 × Queen bed \(frame \+ mattress\)\. Bedroom 2: 1 × Dresser \(6-drawer\)\./.test(txt($('#cust .csinv .hint'))), L('Copy your last move’s inventory? says each bedroom: ' + txt($('#cust .csinv .hint'))));
  click('#cust [data-act="cs:invcopy"]'); await sleep(5); click('#cust [data-act="cs:invedit"]'); await sleep(10);
  const cg = $$('#cust .rqrooms details.grp').map((x) => x.querySelector('summary span').firstChild.textContent.trim());
  ok(cg.slice(0, 4).join('|') === 'Living room|Master bedroom|Bedroom 2|Bedroom 3' && $('#csi_bedq_b0').textContent === '1' && $('#csi_dresser_b1').textContent === '1' && $('#csi_dresser_b0').textContent === '0',
    L('the rooms, each bedroom its own, with last time’s bedrooms'));
  click('#cust [data-act="cs:itinc"][data-id="bedt"][data-bed="2"]'); await sleep(5);
  ok($('#csi_bedt_b2').textContent === '1' && txt($('#csrn_b2')) === '1 item', L('a twin bed in Bedroom 3'));
  click('#cust [data-act="bed:add"]'); await sleep(10);
  ok($$('#cust .rqrooms details.grp').some((x) => /^Bedroom 4/.test(txt(x.querySelector('summary')))) && $('#csi_bedt_b2').textContent === '1', L('Add a bedroom: Bedroom 4, what was picked still there'));
  const fill = (id, v) => { const e = $('#' + id); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const iso = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  fill('csaTo', '8 Elm St, Kyle, TX'); fill('csaD1', iso(12)); fill('csaPhone', '512-555-0142');
  const n0 = st().jobs.length;
  click('#cust [data-act="cs:againgo"]'); await sleep(20);
  const lead = st().jobs[st().jobs.length - 1];
  ok(st().jobs.length === n0 + 1 && JSON.stringify(lead.d.beds) === '[{"bedq":1},{"dresser":1},{"bedt":1}]' && lead.d.items.bedt === 1, L('sent: the lead keeps the bedrooms: ' + JSON.stringify(lead.d.beds)));
  click('#cust [data-act="cs:close"]'); await sleep(5);
  click('[data-act="pv:end"]'); await sleep(10);

  ok(!A.errors.length, L('no script errors: ' + A.errors.slice(0, 2).join(' | ')));
  process.exit(summary(label) ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
