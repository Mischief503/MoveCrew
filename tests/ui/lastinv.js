// Copy the last move's inventory, in the customer's Book another move (batch 26; Richie, Dec 16: "During the book a new
// move process it should ask them if they want to copy their last inventory and then right after that should ask if
// they need to edit the inventory . This makes it easier on customer to do inventory"). What's moving asks Copy your
// last move's inventory?; copied, Need to change anything? (No, it's right keeps it with Edit; Yes, edit it opens the
// rooms with the counts in); No, start fresh opens the rooms empty. What isn't on the mover's list is named for the note.
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'lastinv';
const L = (m) => label + ': ' + m;
const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const isoIn = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

(async () => {
  const A = await load(file, { width: 390 });
  const { $, $$, click, T, w } = A;
  const st = () => T.state(), S = () => st().settings;
  const fill = (id, v) => { const e = $('#' + id); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const sheet = () => ($('#cust') && !$('#cust').hidden ? txt($('#cust')) : '');
  const err = () => txt($('#csErr'));
  const preview = async (name) => {
    click('[data-act="more:open"]'); await sleep(5); click('[data-act="more:preview"]'); await sleep(5);
    const chip = $$('#more [data-act="pv:set"][data-role="customer"]').find((b) => b.textContent.trim().indexOf(name) === 0);
    if (!chip) throw new Error('no customer ' + name);
    click(chip); await sleep(30);
  };
  const end = async () => { click('[data-act="pv:end"]'); await sleep(15); };
  const again = async () => { click('#view .cm-by [data-act="cs:again"]'); await sleep(20); };
  const close = async () => { click('#cust .sheet-head [data-act="cs:close"]'); await sleep(10); };
  const idOf = (name) => S().catalog.find((i) => i.name === name).id;
  const bedCountOf = (b) => Object.keys(b || {}).reduce((a, k) => a + b[k], 0);
  st().ui.role = 'owner'; st().ui.who = 'Owner'; T.render();
  const mt = st().jobs.find((j) => j.d.name === 'Marcus Tull');
  const lines = (mt.items || []).map((i) => i.qty + ' × ' + i.name);
  const total = (mt.items || []).reduce((a, i) => a + i.qty, 0);
  // copied, the Bedroom things go in the Master bedroom (batch 27: each bedroom its own room)
  const bedNames = S().catalog.filter((i) => /^bedroom$/i.test(i.cat)).map((i) => i.name);
  const inBed = (mt.items || []).filter((i) => bedNames.indexOf(i.name) >= 0);
  const copied = (mt.items || []).filter((i) => bedNames.indexOf(i.name) < 0).map((i) => i.qty + ' × ' + i.name).concat(inBed.length ? ['Master bedroom: ' + inBed.map((i) => i.qty + ' × ' + i.name).join(', ')] : []);

  /* ---------- the first question: copy it? ---------- */
  await preview('Marcus Tull');
  await again();
  const q = $('#cust .csinv');
  ok(q && /^Copy your last move’s inventory\?/.test(txt(q)) && !$('#cust .rqrooms') && !!$('#cust [data-act="cs:invcopy"]') && !!$('#cust [data-act="cs:invfresh"]'),
    L('What’s moving asks first: Copy your last move’s inventory? (Yes, copy it · No, start fresh), before any rooms'));
  ok(txt(q.querySelector('.hint')) === 'Last time: ' + lines.join(', ') + '. ' + total + ' items in all.', L('with what they moved last time: ' + txt(q.querySelector('.hint'))));
  fill('csaTo', '8 Elm St, Kyle, TX'); fill('csaD1', isoIn(12)); fill('csaPhone', '512-555-0142');
  click('#cust [data-act="cs:againgo"]'); await sleep(5);
  ok(err() === 'Copy your last move’s inventory, or start fresh.', L('Send before answering: ' + err()));

  /* ---------- copied: the second question, right after ---------- */
  click('#cust [data-act="cs:invcopy"]'); await sleep(10);
  const q2 = $('#cust .csinv');
  ok(q2 && /^Need to change anything\?/.test(txt(q2)) && /Copied from your last move: /.test(txt(q2)) && $$('#cust .csinvlist li').map(txt).join(' | ') === copied.join(' | ') &&
    !!$('#cust [data-act="cs:invok"]') && !!$('#cust [data-act="cs:invedit"]') && txt($('#csaN')) === total + ' items',
    L('Yes, copy it: right after, Need to change anything? (No, it’s right · Yes, edit it), with the list, its Bedroom things in the Master bedroom: ' + copied.join(' | ')));
  ok($('#csaTo').value === '8 Elm St, Kyle, TX' && $('#csaD1').value === isoIn(12), L('what they typed is still there'));
  click('#cust [data-act="cs:invok"]'); await sleep(10);
  ok(/^From your last move/.test(txt($('#cust .csinv'))) && txt($('#cust .csinv [data-act="cs:invedit"]')) === 'Edit' && $$('#cust .csinvlist li').length === copied.length && !$('#cust .rqrooms'),
    L('No, it’s right: the list stays, with Edit'));
  click('#cust [data-act="cs:invedit"]'); await sleep(10);
  const box = idOf('Medium box'), sofa = idOf('Sofa (3-seat)');
  ok($$('#cust .rqrooms .grp').length >= 5 && $('#csi_' + box).textContent === String(mt.items.find((i) => i.name === 'Medium box').qty) && $('#csi_' + sofa).textContent === '1',
    L('Edit: the rooms, with last time’s counts in'));
  click('#cust [data-act="cs:itinc"][data-id="' + box + '"]'); click('#cust [data-act="cs:itdec"][data-id="' + sofa + '"]'); await sleep(5);
  ok(txt($('#csaN')) === total + ' items' && $('#csi_' + sofa).textContent === '0', L('one more box, no sofa this time: ' + txt($('#csaN'))));
  const n0 = st().jobs.length;
  click('#cust [data-act="cs:againgo"]'); await sleep(20);
  const rq = st().jobs[st().jobs.length - 1];
  ok(/Sent!/.test(sheet()) && st().jobs.length === n0 + 1 && rq.status === 'lead' && rq.d.items[box] === mt.items.find((i) => i.name === 'Medium box').qty + 1 && !rq.d.items[sofa] &&
    Object.keys(rq.d.items).length === lines.length - 1 && Array.isArray(rq.d.beds) && rq.d.beds.length === 1 && bedCountOf(rq.d.beds[0]) === inBed.reduce((a, i) => a + i.qty, 0), L('sent: last move’s inventory, as they changed it, the Bedroom things in the Master bedroom'));
  await close();
  await end();
  st().jobs = st().jobs.filter((j) => j !== rq);

  /* ---------- copied, then Yes, edit it ---------- */
  await preview('Marcus Tull');
  await again();
  click('#cust [data-act="cs:invcopy"]'); await sleep(5); click('#cust [data-act="cs:invedit"]'); await sleep(10);
  ok($$('#cust .rqrooms .grp').length >= 5 && $('#csi_' + sofa).textContent === '1' && !$('#cust .csinv'), L('Yes, edit it: straight to the rooms, counts in'));
  await close();

  /* ---------- No, start fresh ---------- */
  await again();
  click('#cust [data-act="cs:invfresh"]'); await sleep(10);
  ok($$('#cust .rqrooms .grp').length >= 5 && !txt($('#csaN')) && !$('#cust .csinv') && $$('#cust .rqrooms output').every((o) => o.textContent === '0'), L('No, start fresh: the rooms, empty'));
  fill('csaTo', '8 Elm St, Kyle, TX'); fill('csaD1', isoIn(12)); fill('csaPhone', '512-555-0142');
  click('#cust [data-act="cs:againgo"]'); await sleep(5);
  ok(err() === 'Tap + on at least one thing that’s moving.', L('and then they pick what’s moving: ' + err()));
  await close();
  await end();

  /* ---------- what isn't on the list is named, for the note ---------- */
  const was = mt.items;
  mt.items = was.concat([{ id: 'x-hottub', name: 'Hot tub', qty: 1, cf: 90 }]);
  await preview('Marcus Tull');
  await again();
  ok(txt($('#cust .csinv .hint')) === 'Last time: ' + lines.join(', ') + '. ' + total + ' items in all.', L('the question counts only what’s on the list: ' + txt($('#cust .csinv .hint'))));
  click('#cust [data-act="cs:invcopy"]'); await sleep(10);
  ok(/Not on .*’s list, so not copied: Hot tub\. Put it in the note below\./.test(txt($('#cust .csinv'))), L('Hot tub isn’t on the list: ' + txt($('#cust .csinv .hint:last-of-type'))));
  await close();
  await end();

  /* ---------- no inventory last time: no question ---------- */
  mt.items = [];
  await preview('Marcus Tull');
  await again();
  ok(!$('#cust .csinv') && $$('#cust .rqrooms .grp').length >= 5, L('a last move with no inventory: no question, just the rooms'));
  await close();
  await end();
  mt.items = was;

  ok(!A.errors.length, L('no script errors: ' + A.errors.slice(0, 2).join(' | ')));
  process.exit(summary(label) ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
