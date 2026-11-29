// Dish packs on the box list (batch 17; Richie, Nov 29: "Why are dish packs not on the box list . They should be , and
// they should have a special pack time cause they usually take alit longer . This time should be set by company so
// that when adding a dish pack it accurately added time and another person"). Run against either edition:
// node tests/ui/dishpack.js <file> <label>
// The hosted edition then runs again on the shared store: a company's list from before gets the dish pack, saved by
// the owner's phone (a crew phone only shows it). A new quote on site prices dish packs as the server does: the
// written-down cases in tests/function/rq-fixtures.json (tests/ui/requote.js, tests/function/requote.ts).
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'dishpack';
const L = (m) => label + ': ' + m;
const hosted = /supabase/.test(file);

(async () => {
  const A = await load(file, {});
  const { w, $, $$, click, T } = A;
  const st = () => T.state(), S = () => st().settings;
  const view = () => $('#view').textContent.replace(/\s+/g, ' ');
  const dish = () => S().catalog.find((i) => i.id === 'dishpack');
  const draft = (o) => Object.assign(T.blankDraft(), { from: '418 Oak St, Austin', to: '77 Ridge Rd, Austin', miles: '10', items: { sofa3: 1, bedq: 1, dresser: 1, boxm: 20 } }, o);
  const withDish = (n, o) => draft(Object.assign({ items: { sofa3: 1, bedq: 1, dresser: 1, boxm: 20, dishpack: n } }, o));

  /* ---------------- on the box list, with 30 minutes to pack one ---------------- */
  const boxes = S().catalog.filter((i) => i.cat === 'Boxes').map((i) => i.id).join();
  ok(dish() && dish().name === 'Dish pack' && dish().cf === 5.2 && boxes === 'boxs,boxm,boxl,boxw,dishpack' && T.isDish(dish()), L('the box list: Small, Medium, Large, Wardrobe, and Dish pack (5.2 cu ft)'));
  ok(T.dishMinOf(S()) === 30 && S().dishMin === 30, L('30 minutes to pack a dish pack, to start'));

  /* ---------------- a move: the customer packs, or the crew does (Packing service) ---------------- */
  const q0 = T.calc(draft({}), S()), qc = T.calc(withDish(8, {}), S()), qp = T.calc(withDish(8, { pack: true }), S());
  ok(q0.crew === 2 && q0.hours === 3 && !q0.dishes, L('a small move: 2 movers, 3 hours'));
  ok(Math.abs(qc.cf - (q0.cf + 8 * 5.2)) < 1e-9 && qc.crew === 2 && !qc.dishes && !qc.lines.some((l) => /^Packing/.test(l.label)), L('8 dish packs the customer packed: just their room in the truck (' + qc.cf + ' cu ft), no packing time'));
  // the crew packs them: 8 × 30 min = 4 packer-hours, counted toward the movers (at 45 cu ft an hour for each) and the hours
  const eq = qp.cf + 4 * S().prod, crew = eq < 350 ? 2 : eq < 1000 ? 3 : 4, raw = qp.cf / (crew * S().prod) + 4 / crew + 10 / S().mph;
  ok(qp.dishes === 8 && qp.dishMin === 30 && qp.crew === 3 && crew === 3 && qp.hours === Math.max(S().minHours, Math.ceil(raw * 2) / 2),
    L('8 dish packs the crew packs: 4 hours of packing, so another mover (3) and ' + qp.hours + ' hours'));
  ok(qp.lines.some((l) => /^Packing and materials: 28 boxes$/.test(l.label)), L('and the packing price counts them as boxes'));
  // the company sets the minutes
  S().dishMin = 45;
  const q45 = T.calc(withDish(8, { pack: true }), S());
  ok(q45.dishMin === 45 && q45.hours > qp.hours, L('45 minutes a dish pack: more hours (' + q45.hours + ')'));
  S().dishMin = 30;
  ok(T.calc(withDish(8, { pack: true, crew: '2' }), S()).crew === 2 && T.calc(withDish(8, { pack: true, crew: '2' }), S()).hours > qp.hours, L('2 movers set by hand: kept, and the packing takes them longer'));
  S().opt.packing = false;
  ok(!T.calc(withDish(8, { pack: true }), S()).dishes, L('Options › Packing off: no packing time'));
  S().opt.packing = true;
  // a mileage move: in its loading and unloading hours too
  const qm = T.calc(withDish(8, { pack: true, moveKind: 'mileage', miles: '60' }), S());
  ok(qm.kind === 'mileage' && qm.dishes === 8 && qm.crew === 3, L('a mileage move: the same'));
  const la = T.calc(withDish(8, { moveKind: 'long', miles: '920', to: 'Denver, CO' }), S()), lb = T.calc(withDish(8, { moveKind: 'long', miles: '920', to: 'Denver, CO', pack: true }), S());
  ok(la.kind === 'long' && lb.kind === 'long' && la.crew === 2 && lb.crew === 3 && lb.hours > la.hours, L('a long-distance move: the packing in its hours and crew too (' + la.crew + ' → ' + lb.crew + ' movers)'));

  /* ---------------- a packing day: each dish pack in its own minutes, and a third packer when it's long ---------------- */
  const pk = (items) => T.calc(Object.assign(draft({ items }), { jobType: 'packing' }), S());
  const p60 = pk({ boxm: 60 }), p12 = pk({ boxm: 60, dishpack: 12 }), p20 = pk({ boxm: 60, dishpack: 20 });
  ok(p60.crew === 2 && p60.hours === 4 && !p60.dishes, L('a packing day, 60 boxes: 2 packers, 4 hours (8 boxes an hour each)'));
  ok(p12.crew === 2 && p12.dishes === 12 && p12.hours === Math.ceil((60 / 8 + 12 * 0.5) / 2 * 2) / 2, L('and 12 dish packs: 13.5 packer-hours, so ' + p12.hours + ' hours for 2'));
  ok(p20.crew === 3 && p20.hours === Math.ceil((60 / 8 + 20 * 0.5) / 3 * 2) / 2, L('20 dish packs: more than two could pack in a day, so a third packer (' + p20.hours + ' hours)'));
  ok(T.packersFor(16) === 2 && T.packersFor(16.5) === 3 && T.packersFor(24.5) === 4 && T.crewFor(349) === 2 && T.crewFor(350) === 3 && T.crewFor(1000) === 4, L('two packers up to 16 packer-hours, three to 24, then four; movers by size as before'));

  /* ---------------- the quote screen ---------------- */
  st().draft = withDish(8, { name: 'Ana Ruiz', pack: true });
  T.ui.tab = 'quote'; T.ui.qstep = 2; T.render(); await sleep(20);
  const row = $$('#view .item').find((e) => /Dish pack/.test(e.textContent));
  ok(row && /5\.2 cu ft · 30 min to pack/.test(row.textContent), L('the quote’s Boxes: “Dish pack 5.2 cu ft · 30 min to pack”'));
  T.ui.qstep = 3; T.render(); await sleep(20);
  ok(/Packing 8 dish packs takes about 4 h \(30 min each\), counted in the hours\./.test($('#qLines').textContent), L('under the price: “Packing 8 dish packs takes about 4 h (30 min each), counted in the hours.”'));
  st().draft = withDish(8, { name: 'Ana Ruiz' });
  T.render(); await sleep(20);
  const noLine = !/dish packs takes/.test($('#qLines').textContent);
  T.ui.qstep = 2; T.render(); await sleep(20);
  ok(noLine && !/min to pack/.test($$('#view .item').find((e) => /Dish pack/.test(e.textContent)).textContent), L('no Packing service: no packing time shown'));
  st().draft = Object.assign(draft({ items: { boxm: 60, dishpack: 12 } }), { jobType: 'packing', name: 'Ana Ruiz' });
  T.render(); await sleep(20);
  ok(/about 8 an hour for each packer, and 30 minutes for each dish pack/.test(view()), L('a packing day’s boxes: “about 8 an hour for each packer, and 30 minutes for each dish pack”'));
  st().draft = T.blankDraft();

  /* ---------------- Options: the minutes, by Packing and Packing days ---------------- */
  T.ui.tab = 'settings'; T.render(); await sleep(10); click('[data-act="set:open"][data-sec="options"]'); await sleep(20);
  const mins = $$('#view input[data-s="dishMin"]');
  ok(mins.length === 2 && mins.every((e) => e.value === '30') && mins.every((e) => /Minutes to pack a dish pack/.test(e.closest('label') ? e.closest('label').textContent : e.parentNode.textContent)), L('Options › Packing and Packing days: “Minutes to pack a dish pack” 30'));
  mins[0].value = '40'; mins[0].dispatchEvent(new w.Event('input', { bubbles: true })); mins[0].dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(20);
  ok(S().dishMin === 40 && T.calc(withDish(8, { pack: true }), S()).dishMin === 40, L('set to 40: quotes use 40'));
  S().dishMin = 30;

  /* ---------------- a company's list from before ---------------- */
  const old = { catalog: S().catalog.filter((i) => i.id !== 'dishpack').map((i) => Object.assign({}, i)) };
  ok(T.catalogUp(old) && old.dishPack === 1 && old.catalog.map((i) => i.id).indexOf('dishpack') === old.catalog.map((i) => i.id).indexOf('boxw') + 1, L('a list from before gets the dish pack once, after the wardrobe box'));
  old.catalog = old.catalog.filter((i) => i.id !== 'dishpack');
  ok(!T.catalogUp(old) && !old.catalog.some((i) => i.id === 'dishpack'), L('taken off by the company: it stays off'));
  const own = { catalog: [{ id: 'x1', name: 'Dish barrel', cf: 6, cat: 'Boxes' }, { id: 'boxm', name: 'Medium box', cf: 3, cat: 'Boxes' }] };
  T.catalogUp(own);
  ok(own.catalog.length === 2 && T.isDish(own.catalog[0]) && !T.isDish(own.catalog[1]), L('a company with its own “Dish barrel”: no second one, and theirs is packed as a dish pack'));
  ok(!A.errors.length, L('no errors: ' + A.errors.join(' | ')));

  if (hosted) await shared();
  process.exit(summary(label) ? 1 : 0);
})();

/* ---------------- the shared store: a company's list from before ---------------- */
async function shared() {
  const ORG = 'org-1';
  const D = await load(file, {}); const oldCat = D.T.defaultSettings().catalog.filter((i) => i.id !== 'dishpack');
  const mk = () => {
    const docs = [], put = (path, data) => { const [collection, doc_id] = path.split('/'); docs.push({ org_id: ORG, path, collection, doc_id, data, updated_at: new Date().toISOString() }); };
    put('meta/init', { ts: 1, mode: 'fresh' });
    put('org/settings', { company: 'Ace Moving', crew: ['Marcus', 'Dee'], leads: ['Marcus'], office: [{ name: 'Owner', kind: 'owner' }], contacts: { Owner: '512-555-0100', Marcus: '512-555-0101' }, catalog: oldCat });
    return { docs, access_requests: [], comm_lines: [], comm_log: [],
      members: [{ org_id: ORG, user_id: 'u-owner', email: 'o@x', staff: 'Owner', role: 'owner', ts: 1 }, { org_id: ORG, user_id: 'u-marcus', email: 'm@x', staff: 'Marcus', role: 'lead', ts: 1 }] };
  };
  // the owner's phone: it shows the dish pack and saves it, once
  let db = mk();
  const O = await load(file, { db, org: ORG, me: { uid: 'u-owner', email: 'o@x' } });
  await sleep(1200);
  const sv = () => db.docs.find((r) => r.path === 'org/settings').data;
  ok(O.T.state().settings.catalog.some((i) => i.id === 'dishpack') && sv().dishPack === 1 && sv().catalog.some((i) => i.id === 'dishpack'), L('shared: the owner’s phone adds the dish pack to the company’s list and saves it'));
  ok(!O.errors.length, L('shared, the owner: no errors (' + O.errors.slice(0, 2).join(' | ') + ')'));
  // a crew lead's phone: shows it, saves nothing (it can't)
  db = mk();
  const M = await load(file, { db, org: ORG, me: { uid: 'u-marcus', email: 'm@x' } });
  await sleep(1200);
  ok(M.T.state().settings.catalog.some((i) => i.id === 'dishpack') && !sv().dishPack && !M.calls.writes.some((x) => x.row && x.row.path === 'org/settings'), L('a crew lead’s phone shows it, and leaves the company’s settings to the owner'));
  ok(!M.errors.length, L('shared, the lead: no errors (' + M.errors.slice(0, 2).join(' | ') + ')'));
}
