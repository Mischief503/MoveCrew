// Setup and More organized, and the Set up MoveCrew guide (batch 18; Richie, Nov 29: "We need to organize the menu a
// little and make sure it all makes sense where everything is at . Then can you make a walk through for the app to show
// people how to set things up ."). Run against either edition: node tests/ui/guide.js <file> <label>
// The hosted edition then runs again on the shared store: the steps marked done are saved for the whole company.
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'guide';
const L = (m) => label + ': ' + m;
const hosted = /supabase/.test(file);
const STEPS = ['company', 'rates', 'fleet', 'catalog', 'employees', 'access', 'forms', 'pay', 'options', 'customers', 'comms', 'quote'];

(async () => {
  const A = await load(file, {});
  const { w, $, $$, click, T } = A;
  const st = () => T.state(), S = () => st().settings;
  const toast = () => ($('#toast') ? $('#toast').textContent.trim() : '');
  // each Setup section and the group it's under
  const groups = () => { const m = {}; let g = ''; Array.from($('#setList').children).forEach((el) => { if (el.classList.contains('glabel')) g = el.textContent; else Array.from(el.querySelectorAll('[data-act="set:open"]')).forEach((b) => { m[b.dataset.sec] = g || 'top'; }); }); return m; };
  const steps = () => $$('#view ol.guide li.gstep');

  /* ---------------- Setup, organized ---------------- */
  await A.go('settings');
  const g = groups();
  ok(g.guide === 'top' && g.options === 'top' && $$('#setList [data-act="set:open"]')[0].dataset.sec === 'guide', L('Setup: Set up MoveCrew first, then Options'));
  ok(g.company === 'Your company' && ['rates', 'catalog', 'mats', 'bid'].every((k) => g[k] === 'Prices and quotes') && g.fleet === 'Trucks and storage' && g.storage === 'Trucks and storage',
    L('Prices and quotes: the rate card, the things moved, materials, bid accuracy; trucks and storage on their own'));
  ok(['employees', 'access', 'roles', 'clock'].every((k) => g[k] === 'People') && ['sources', 'webform', 'salestexts', 'callscript', 'commission'].every((k) => g[k] === 'Sales'),
    L('People; and Sales: lead sources, the quote form, sales texts, the call script, commission'));
  ok(['forms', 'fields'].every((k) => g[k] === 'Jobs and paperwork') && ['customers', 'pay', 'vault'].every((k) => g[k] === 'Customers and payments') && g.comms === 'Texts and calls' && g.data === 'Your data',
    L('Jobs and paperwork; Customers and payments; Texts and calls; Your data'));
  ok($$('#setList [data-act="set:open"][data-sec="rates"],#setList [data-act="set:open"][data-sec="catalog"],#setList [data-act="set:open"][data-sec="mats"]').map((b) => b.dataset.sec).join() === 'rates,catalog,mats', L('the rate card, then the inventory catalog, then materials'));
  ok(['storage', 'webform', 'salestexts', 'callscript', 'commission', 'guide'].every((k) => { const b = $('#setList [data-sec="' + k + '"] .ic svg'); return b && b.innerHTML !== $('#setList [data-sec="options"] .ic svg').innerHTML; }), L('each with an icon of its own'));
  const q = $('#setQ'); q.value = 'getting started'; q.dispatchEvent(new w.Event('input', { bubbles: true })); await sleep(20);
  ok(!!$('#setList [data-sec="guide"]'), L('searching “getting started” finds Set up MoveCrew'));
  q.value = ''; q.dispatchEvent(new w.Event('input', { bubbles: true })); await sleep(20);

  /* ---------------- the guide ---------------- */
  const c0 = T.guideCount();
  ok(c0.of === 12 && T.guideSteps().map((s) => s.k).join() === STEPS.join(), L('12 steps, in order: ' + T.guideSteps().map((s) => s.t).join(' · ')));
  ok(c0.n === 0 && c0.next.k === 'company', L('a new company: none done, the first is next'));
  click('#setList [data-act="set:open"][data-sec="guide"]'); await sleep(15);
  ok(steps().length === 12 && /0 of 12 done · next: Your company and shop address/.test($('#view .gcount').textContent) && steps()[0].classList.contains('next') && steps()[0].querySelector('.btn.primary[data-sec="company"]'),
    L('“0 of 12 done · next: Your company and shop address”, its Open Company button lit'));
  // done by itself, when MoveCrew can tell
  S().shopAddress = '1200 Industrial Blvd, Austin, TX 78744'; S().rates = { r2: 145, r3: 199, r4: 255 };
  T.render(); await sleep(15);
  ok(T.guideCount().n === 2 && steps()[0].classList.contains('done') && steps()[1].classList.contains('done') && steps()[2].classList.contains('next') && !steps()[0].querySelector('[data-act="guide:done"]'),
    L('the shop address and the prices put in: those two done by themselves, the trucks next'));
  // or marked done by the owner
  click(steps()[3].querySelector('[data-act="guide:done"]')); await sleep(15);
  ok(S().guide.done.catalog > 0 && T.guideCount().n === 3 && steps()[3].classList.contains('done') && steps()[3].querySelector('[data-act="guide:done"]').textContent === 'Not done yet' && toast() === 'Done. Next: Your trucks.',
    L('Mark as done: “Done. Next: Your trucks.”, and Not done yet to undo'));
  click(steps()[3].querySelector('[data-act="guide:done"]')); await sleep(15);
  ok(!S().guide.done.catalog && T.guideCount().n === 2 && toast() === 'Marked as not done yet.', L('undone'));
  // each step opens the screen it's on
  click(steps()[2].querySelector('[data-act="set:open"]')); await sleep(15);
  ok(T.ui.setSec === 'fleet' && /Fleet/.test($('#view h2').textContent), L('Open Fleet and drivers opens it'));
  click('[data-act="set:back"]'); await sleep(10); click('#setList [data-act="set:open"][data-sec="guide"]'); await sleep(15);
  click(steps()[11].querySelector('[data-act="tab"]')); await sleep(15);
  ok(T.ui.tab === 'quote', L('Make your first quote opens New quote'));

  /* ---------------- on Today, and in More ---------------- */
  await A.go('today');
  const card = () => $('#view .guidecard');
  ok(card() && /Set up MoveCrew/.test(card().textContent) && /2 of 12 done · next: Your trucks/.test(card().textContent), L('the owner’s Today: “Set up MoveCrew · 2 of 12 done · next: Your trucks”'));
  click('#view .guidecard [data-act="more:go"]'); await sleep(15);
  ok(T.ui.tab === 'settings' && T.ui.setSec === 'guide' && steps().length === 12, L('Continue opens the guide'));
  click('[data-act="more:open"]'); await sleep(10);
  const mrow = $$('#more .navrow').find((b) => /Set up MoveCrew/.test(b.textContent));
  ok(mrow && /2 of 12 steps done/.test(mrow.textContent) && $$('#more .glabel').map((x) => x.textContent).join('|') === 'Work|Company|You', L('More › Company: “Set up MoveCrew · 2 of 12 steps done”'));
  const work = $$('#more .navlist')[0].querySelectorAll('.navrow');
  ok(work[0].dataset.tab === 'history' && work[work.length - 1].dataset.tab === 'crew' && !$('#more [data-tab="quote"]'), L('More › Work: Job history first, Field view last, and no New quote (that’s the round + button)'));
  click('[data-act="more:close"]'); await sleep(10);
  // hidden from Today: still in Setup and More
  await A.go('settings'); click('#setList [data-act="set:open"][data-sec="guide"]'); await sleep(15);
  click('#view [data-act="guide:hide"]'); await sleep(15);
  ok(S().guide.hide > 0 && /Show it on Today again/.test($('#view [data-act="guide:hide"]').textContent), L('Don’t show it on Today'));
  await A.go('today');
  ok(!card(), L('Today without it'));
  st().ui.role = 'dispatch'; S().guide.hide = 0; T.render(); await sleep(10);
  ok(!card(), L('dispatch doesn’t see it'));
  st().ui.role = 'owner';
  // all done: off Today and out of More, and Setup says so
  S().guide = { done: Object.fromEntries(STEPS.map((k) => [k, 1])) };
  T.render(); await sleep(10);
  ok(!card() && T.guideCount().n === 12, L('all 12 done: off Today'));
  click('[data-act="more:open"]'); await sleep(10);
  ok(!$$('#more .navrow').some((b) => /Set up MoveCrew/.test(b.textContent)), L('and out of More'));
  click('[data-act="more:close"]'); await sleep(10);
  await A.go('settings');
  ok(/All 12 steps done/.test($('#setList [data-sec="guide"]').textContent), L('Setup: “All 12 steps done”'));
  click('#setList [data-act="set:open"][data-sec="guide"]'); await sleep(15);
  ok(/12 of 12 done · you’re set up/.test($('#view .gcount').textContent) && !$('#view li.gstep.next'), L('the guide: “12 of 12 done · you’re set up”'));
  ok(!A.errors.length, L('no errors: ' + A.errors.join(' | ')));

  if (hosted) await shared();
  process.exit(summary(label) ? 1 : 0);
})();

/* ---------------- the shared store: marked steps are the company's ---------------- */
async function shared() {
  const ORG = 'org-1';
  const docs = [], put = (path, data) => { const [collection, doc_id] = path.split('/'); docs.push({ org_id: ORG, path, collection, doc_id, data, updated_at: new Date().toISOString() }); };
  put('meta/init', { ts: 1, mode: 'fresh' });
  put('org/settings', { company: 'Ace Moving', crew: ['Marcus'], leads: ['Marcus'], office: [{ name: 'Owner', kind: 'owner' }], contacts: { Owner: '512-555-0100' }, dishPack: 1 });
  const db = { docs, access_requests: [], comm_lines: [], comm_log: [], members: [{ org_id: ORG, user_id: 'u-owner', email: 'o@x', staff: 'Owner', role: 'owner', ts: 1 }] };
  const A = await load(file, { db, org: ORG, me: { uid: 'u-owner', email: 'o@x' } });
  const { $, $$, click, T } = A;
  await sleep(900);
  ok(T.guideSteps().find((s) => s.k === 'employees').auto, L('shared: a crew list of its own: Your crew and office done by itself'));
  await A.go('settings'); click('#setList [data-act="set:open"][data-sec="guide"]'); await sleep(15);
  const forms = $$('#view ol.guide li.gstep')[6];
  click(forms.querySelector('[data-act="guide:done"]')); await sleep(600);
  const sv = db.docs.find((r) => r.path === 'org/settings').data;
  ok(sv.guide && sv.guide.done && sv.guide.done.forms > 0, L('Forms marked done: saved in the company’s settings, for every office phone'));
  ok(/signs in with their own email/.test($$('#view ol.guide li.gstep')[5].textContent), L('Let your team sign in: with their own email (the app signs people in by email or Google, not by phone)'));
  ok(!A.errors.length, L('shared: no errors (' + A.errors.slice(0, 2).join(' | ') + ')'));
}
