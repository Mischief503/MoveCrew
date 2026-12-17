// Find another mover, in the customer's Book another move (batch 26; Richie, Dec 16: "During the box a new move process
// should have a option to search new companies"). Your mover at the top (the company from before), Find another mover:
// MoveCrew movers near the pickup, nearest first, or a search by name or town; choosing one sends the request there,
// and what they picked to move carries over by name. Off with Options › Show customers other MoveCrew movers. In the
// hosted app (the supabase build) the list comes from the server (cust_movers), with where the pickup is.
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'findmover';
const L = (m) => label + ': ' + m;
const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const isoIn = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

(async () => {
  const A = await load(file, { width: 390 });
  const { $, $$, click, T, w } = A;
  const st = () => T.state(), S = () => st().settings;
  const fill = (id, v) => { const e = $('#' + id); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const sheet = () => ($('#cust') && !$('#cust').hidden ? txt($('#cust')) : '');
  const rows = () => $$('#csaFindList .nearco').map((r) => [...r.querySelector('.grow').children].map(txt).join(' '));
  const preview = async (name) => {
    click('[data-act="more:open"]'); await sleep(5); click('[data-act="more:preview"]'); await sleep(5);
    const chip = $$('#more [data-act="pv:set"][data-role="customer"]').find((b) => b.textContent.trim().indexOf(name) === 0);
    if (!chip) throw new Error('no customer ' + name);
    click(chip); await sleep(30);
  };
  const end = async () => { click('[data-act="pv:end"]'); await sleep(15); };
  st().ui.role = 'owner'; st().ui.who = 'Owner'; T.render();

  /* ---------- the switch says so ---------- */
  T.ui.setSec = 'options'; T.ui.tab = 'settings'; T.render(); await sleep(15);
  const so = $('#view input[data-s="opt.suggestOthers"]');
  ok(so && so.checked && /Show customers other MoveCrew movers/.test(txt(so.closest('.opt'))) && /Find another mover/.test(txt(so.closest('.opt'))) && /search MoveCrew movers by name or town/.test(txt(so.closest('.opt'))),
    L('Options › Customer app › Show customers other MoveCrew movers (on): movers near a new home, and Find another mover'));
  ok(/in Find another mover when they book a move/.test(txt($('#view input[data-s="opt.suggestMe"]').closest('.opt'))), L('Suggest us to customers moving near us: listed in Find another mover too'));

  /* ---------- Book another move: Your mover, and Find another mover ---------- */
  const co = S().company || 'Your Moving Co.';
  await preview('Marcus Tull');   // moved to Dripping Springs
  click('#view .cm-by [data-act="cs:again"]'); await sleep(20);
  const mv = $('#cust .csmover');
  ok(mv && /Your mover/.test(sheet()) && /Your mover from before/.test(txt(mv)) && txt(mv.querySelector('[data-act="cs:find"]')) === 'Find another mover',
    L('Book another move starts with Your mover: ' + txt(mv && mv.querySelector('.grow')) + ', and Find another mover'));
  click('#cust [data-act="cs:invfresh"]'); await sleep(10);   // not last move's inventory (tests/ui/lastinv.js has that)
  const firstId = $('#cust [data-act="cs:itinc"]').dataset.id, firstName = st().settings.catalog.find((i) => i.id === firstId).name;
  click('#cust [data-act="cs:itinc"][data-id="' + firstId + '"]'); click('#cust [data-act="cs:itinc"][data-id="' + firstId + '"]');
  fill('csaTo', '8 Elm St, Kyle, TX'); fill('csaD1', isoIn(12));
  click('#cust [data-act="cs:find"]'); await sleep(20);
  ok(/Find another mover/.test(sheet()) && /MoveCrew movers near your pickup in Dripping Springs, nearest first/.test(sheet()) && !!$('#csaFindQ') && !$('#csaTo'),
    L('Find another mover: the movers near her pickup (Dripping Springs), with a search box'));
  ok(rows().join(' | ') === 'Hill Country Movers About 23 mi away · San Marcos | Lone Star Haulers About 33 mi away · Round Rock | Bluebonnet Moving About 39 mi away · Georgetown',
    L('nearest first, with the miles and the town: ' + rows().join(' | ')));
  fill('csaFindQ', 'BLUE'); await sleep(10);
  ok(rows().join() === 'Bluebonnet Moving About 39 mi away · Georgetown', L('a name finds it (any case): ' + rows().join()));
  fill('csaFindQ', 'round rock'); await sleep(10);
  ok(rows().join() === 'Lone Star Haulers About 33 mi away · Round Rock', L('a town finds the movers there: ' + rows().join()));
  fill('csaFindQ', 'zzz'); await sleep(10);
  ok(!rows().length && /No MoveCrew movers match “zzz”. Try a mover’s name or a town./.test(txt($('#csaFindList'))), L('nothing found says so'));
  click('#cust [data-act="cs:findx"]'); await sleep(10);
  ok($('#csaTo') && $('#csaTo').value === '8 Elm St, Kyle, TX' && $('#csaD1').value === isoIn(12) && $('#csi_' + firstId).textContent === '2' && /Your mover from before/.test(txt($('#cust .csmover'))),
    L('Back: her move as she left it, the mover unchanged'));

  // a pickup in Georgetown: the movers near it, and she picks one
  fill('csaFrom', '300 Main St, Georgetown, TX');
  click('#cust [data-act="cs:find"]'); await sleep(20);
  ok(/near your pickup in Georgetown/.test(sheet()) && $('#csaFindQ').value === '' && rows()[0] === 'Bluebonnet Moving About 1 mi away · Georgetown' && rows().length === 3,
    L('from a Georgetown pickup the nearest is Bluebonnet Moving: ' + rows().join(' | ')));
  click($$('#csaFindList [data-act="cs:pick"]').find((b) => b.dataset.org === 'smp-bluebonnet')); await sleep(15);
  ok(txt($('#cust .sheet-head small')) === 'Bluebonnet Moving' && /Tell Bluebonnet Moving about your next move/.test(sheet()) &&
    /Bluebonnet Moving ?About 1 mi away · Georgetown/.test(txt($('#cust .csmover'))) && txt($('#cust .csmover [data-act="cs:find"]')) === 'Change',
    L('she chose Bluebonnet Moving: the sheet says so, with Change'));
  ok($('#csi_' + firstId).textContent === '2' && !$('#cust .note') && $('#csaFrom').value === '300 Main St, Georgetown, TX', L('what she picked carries over (2 × ' + firstName + '), and her addresses'));
  fill('csaPhone', '512-555-0142');
  const n0 = st().jobs.length;
  click('#cust [data-act="cs:againgo"]'); await sleep(20);
  ok(/Sent!/.test(sheet()) && /Bluebonnet Moving has your move request/.test(sheet()) && st().jobs.length === n0, L('sent to Bluebonnet Moving (a sample company here, so nothing lands in this copy)'));
  click('#cust [data-act="cs:close"]'); await sleep(10);

  // back to the mover from before: the request lands with her own company
  click('#view .cm-by [data-act="cs:again"]'); await sleep(20);
  click('#cust [data-act="cs:find"]'); await sleep(10);
  click($$('#csaFindList [data-act="cs:pick"]').find((b) => b.dataset.org === 'smp-hillcountry')); await sleep(10);
  click('#cust [data-act="cs:find"]'); await sleep(10);
  const first = $('#csaFindList .nearco');
  ok(/Your mover from before/.test(txt(first)) && txt($$('#csaFindList .nearco').find((r) => /Hill Country/.test(txt(r))).querySelector('.pill')) === 'Chosen',
    L('Change: the mover from before is first, and the one she chose says Chosen'));
  click(first.querySelector('[data-act="cs:pick"]')); await sleep(10);
  ok(/Your mover from before/.test(txt($('#cust .csmover'))) && txt($('#cust .sheet-head small')) === co, L('she goes back to ' + co));
  click('#cust [data-act="cs:invfresh"]'); await sleep(10);
  click('#cust [data-act="cs:itinc"][data-id="' + firstId + '"]');
  fill('csaTo', '8 Elm St, Kyle, TX'); fill('csaD1', isoIn(12)); fill('csaPhone', '512-555-0142');
  click('#cust [data-act="cs:againgo"]'); await sleep(20);
  const nj = st().jobs[st().jobs.length - 1];
  ok(/Sent!/.test(sheet()) && st().jobs.length === n0 + 1 && nj.status === 'lead' && nj.d.source === 'Customer app', L('sent to ' + co + ': a lead here, as before'));
  click('#cust [data-act="cs:close"]'); await sleep(10);
  await end();
  st().jobs = st().jobs.filter((j) => j !== nj);

  // from Movers near your new home: Ask for a quote starts with that mover
  await preview('Marcus Tull');
  click($('#view .cm-near [data-act="cs:nearq"]')); await sleep(20);
  ok(/Hill Country Movers ?About 23 mi away · San Marcos/.test(txt($('#cust .csmover'))) && txt($('#cust .csmover [data-act="cs:find"]')) === 'Change', L('Ask for a quote from the movers near the new home: Your mover is that one, with Change'));
  click('#cust [data-act="cs:close"]'); await sleep(10);
  await end();

  // off: no Your mover, no search
  S().opt = Object.assign({}, S().opt, { suggestOthers: false });
  await preview('Marcus Tull');
  click('#view .cm-by [data-act="cs:again"]'); await sleep(20);
  ok(/Book another move/.test(sheet()) && !$('#cust .csmover') && !$('#cust [data-act="cs:find"]'), L('Options › Show customers other MoveCrew movers off: Book another move has no Find another mover'));
  click('#cust [data-act="cs:close"]'); await sleep(10);
  await end();
  S().opt.suggestOthers = true;

  // the privacy page says so
  const pv = w.webDocHtml('privacy', 'Ace Moving', '');
  ok(/Other MoveCrew movers/.test(pv) && /when you book another move you can search for another mover/.test(pv) && /they get your request, with your name, phone, email and the details of the move/.test(pv),
    L('the privacy page: the search, and what a mover gets when they ask one for a quote'));
  ok(!A.errors.length, L('no script errors: ' + A.errors.slice(0, 2).join(' | ')));

  /* ---------- the hosted app: the list from the server ---------- */
  if (/supabase/.test(file)) {
    const ORG = '11111111-1111-1111-1111-111111111111', ORG3 = '33333333-3333-3333-3333-333333333333', ORG5 = '55555555-5555-5555-5555-555555555555';
    const past = isoIn(-3);
    const move = { id: 'd1', org: ORG, company: 'Ace Moving', phone: '+15125550000', status: 'paid', test: false,
      d: { name: 'Priya Nair', phone: '512-555-0142', email: 'priya.nair@gmail.com', moveDate: past, time: '09:00', from: '418 Oak St', to: '120 Bunton Rd, Kyle, TX' },
      quote: { lines: [{ label: 'Movers', amt: 900 }], total: 900, nte: 1000, deposit: 0, crew: 2, hours: 4, trucks: 1, flat: false },
      items: [], bill: { total: 900, paid: 900, due: 0, deposit: 0 }, pays: [{ amt: 900, tip: 0, method: 'Cash', date: past, ts: 1 }], forms: [],
      day: { startedAt: 0, eta: 0, phases: {}, finishedAt: 0 }, crew: { lead: 'Marcus', n: 2 }, tips: false, book: true, review: '', reviewed: true, bookedBy: '' };
    const calls = [];
    const hc = { org: ORG3, name: 'Hill Country Movers', phone: '+15125557700', miles: 8, town: 'San Marcos', catalog: [{ id: 'hc-bed', name: 'Queen bed', cat: 'Bedroom' }, { id: 'hc-tv', name: 'TV', cat: 'Living room' }] };
    const far = { org: ORG5, name: 'Far Away Movers', phone: '', miles: 203, town: 'Dallas', catalog: [{ id: 'fa-bed', name: 'Queen bed', cat: 'Bedroom' }] };
    const reply = (b) => {
      calls.push(b);
      if (b.action === 'cust_list') return { ok: true, email: 'priya.nair@gmail.com', name: 'Priya Nair', phone: '', moves: [JSON.parse(JSON.stringify(move))],
        companies: [{ org: ORG, name: 'Ace Moving', phone: '+15125550000', others: true, catalog: [{ id: 'sofa3', name: 'Sofa (3-seat)', cat: 'Living room' }, { id: 'bedq', name: 'Queen bed', cat: 'Bedroom' }] }] };
      if (b.action === 'cust_movers') return { ok: true, movers: b.q ? (/far/.test(b.q) ? [far] : []) : [hc] };
      if (b.action === 'cust_request') return { ok: true, jobId: 'r9' };
      return { ok: true };
    };
    const geo = [];
    const H = await load(file, { db: { docs: [], access_requests: [], comm_log: [], comm_lines: [], members: [] }, me: { uid: 'u-priya', email: 'priya.nair@gmail.com' }, fnReply: reply,
      net: async (url) => { geo.push(url); return { ok: true, json: async () => (/nominatim/.test(url) ? [{ lat: '29.9891', lon: '-97.8772' }] : {}) }; } });
    await sleep(300);
    const h$ = H.$, h$$ = H.$$, hw = H.w;
    const hfill = (id, v) => { const e = h$('#' + id); e.value = v; e.dispatchEvent(new hw.Event('input', { bubbles: true })); };
    const hrows = () => h$$('#csaFindList .nearco').map((r) => [...r.querySelector('.grow').children].map(txt).join(' '));
    H.click('#view .cm-by [data-act="cs:again"]'); await sleep(20);
    ok(/Ace Moving ?Your mover from before/.test(txt(h$('#cust .csmover'))), L('hosted: her company shows other movers (cust_list says so): Your mover, Ace Moving'));
    H.click('#cust [data-act="cs:itinc"][data-id="bedq"]'); H.click('#cust [data-act="cs:itinc"][data-id="bedq"]'); H.click('#cust [data-act="cs:itinc"][data-id="sofa3"]');
    H.click('#cust [data-act="cs:find"]');
    ok(/Looking for movers…/.test(txt(h$('#csaFindList'))), L('hosted: Looking for movers… while the server answers'));
    await sleep(400);
    const mc = calls.filter((c) => c.action === 'cust_movers');
    ok(mc.length === 1 && mc[0].org === ORG && mc[0].jobId === 'd1' && mc[0].q === '' && Math.abs(mc[0].lat - 29.9891) < 1e-6 && Math.abs(mc[0].lon + 97.8772) < 1e-6 && geo.some((u) => /nominatim.*Kyle/.test(decodeURIComponent(u))),
      L('hosted: the server is asked for the movers near her pickup (where it is, from the map lookup)'));
    ok(hrows().join() === 'Hill Country Movers About 8 mi away · San Marcos', L('hosted: the server’s movers: ' + hrows().join()));
    hfill('csaFindQ', 'far'); await sleep(150);
    ok(calls.filter((c) => c.action === 'cust_movers').length === 1, L('hosted: nothing asked while she’s still typing'));
    await sleep(600);
    const mc2 = calls.filter((c) => c.action === 'cust_movers');
    ok(mc2.length === 2 && mc2[1].q === 'far' && hrows().join() === 'Far Away Movers About 203 mi away · Dallas', L('hosted: then her words go to the server: ' + hrows().join()));
    hfill('csaFindQ', ''); await sleep(800);
    H.click(h$$('#csaFindList [data-act="cs:pick"]').find((b) => b.dataset.org === ORG3)); await sleep(15);
    ok(/Hill Country Movers ?About 8 mi away · San Marcos/.test(txt(h$('#cust .csmover'))) && h$('#csi_hc-bed_b0') && h$('#csi_hc-bed_b0').textContent === '2' && !h$('#csi_sofa3') &&
      /Hill Country Movers doesn’t list one of the things you picked\. Find it again below, or pick what’s closest\./.test(txt(h$('#cust .note'))),
      L('hosted: she chose Hill Country Movers: their own list, her 2 queen beds carried over, and the sofa they don’t list is called out'));
    hfill('csaTo', '8 Elm St, Buda, TX'); hfill('csaD1', isoIn(10)); hfill('csaPhone', '512-555-0142');
    H.click('#cust [data-act="cs:againgo"]'); await sleep(200);
    const rq = calls.find((c) => c.action === 'cust_request');
    ok(rq && rq.to_org === ORG3 && rq.via === 'search' && rq.jobId === 'd1' && JSON.stringify(rq.items) === '{"hc-bed":2}' && JSON.stringify(rq.beds) === '[{"hc-bed":2}]' && /Sent!/.test(txt(h$('#cust'))),
      L('hosted: the request goes to Hill Country Movers, saying she found them in a search, with their items'));
    ok(!H.errors.length, L('hosted: no script errors: ' + H.errors.slice(0, 2).join(' | ')));
  }
  process.exit(summary(label) ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
