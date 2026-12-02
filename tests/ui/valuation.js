// Valuation coverage (batch 20, second part; Richie's boss's MoveitPro closeout: "valuation coverage (Basic
// $0.60/lb/item)"). Run against either edition: node tests/ui/valuation.js <file> <label>
const { load, ok, sleep, summary, clone } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'valuation';
const L = (m) => label + ': ' + m;

(async () => {
  const A = await load(file, {});
  const { w, $, $$, click, T, go } = A;
  const st = () => T.state(), S = () => st().settings;
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const addDays = (day, n) => { const d = new w.Date(day + 'T12:00'); d.setDate(d.getDate() + n); return iso(d); };
  const today = iso(new w.Date());
  const view = () => $('#view').textContent.replace(/\s+/g, ' ');
  const sheet = () => ($('#sheet') && !$('#sheet').hidden ? $('#sheet').textContent.replace(/\s+/g, ' ') : '');
  const type = (sel, v) => { const e = typeof sel === 'string' ? $(sel) : sel; e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
  const vline = (q) => q.lines.find((l) => /^Full value protection/.test(l.label));
  const D = addDays(today, 6);
  const draft = (o) => Object.assign(T.blankDraft(), { name: 'Hanley Ranch', phone: '5125550147', from: '418 Oak St, Austin, TX 78701', to: '77 Ridge Rd, Round Rock, TX 78664', miles: '12', moveDate: D, time: '08:00', items: { sofa3: 1, bedq: 2, dresser: 2, boxm: 30 } }, o || {});

  /* ---------------- Options ---------------- */
  await go('settings', 'options'); await sleep(10);
  const sw = $('input[role="switch"][data-s="opt.valuation"]'), row = () => sw.closest('.opt');
  ok(sw && !sw.checked && row().closest('.optgrp').dataset.g === 'price' && /56 of 66 on/.test($('#optCount').textContent) && row().querySelector('.optn').hidden,
    L('Options › Quotes and pricing › Valuation coverage: off to start (56 of 66 on)'));
  ok(!T.calc(draft({ val: 'full', valAmt: '40000' }), S()).val, L('off: no coverage on any quote'));
  sw.checked = true; sw.dispatchEvent(new w.Event('input', { bubbles: true })); await sleep(10);
  ok(S().opt.valuation === true && !row().querySelector('.optn').hidden && $('[data-s="valRate"]').value === '10' && $('[data-s="valMinLb"]').value === '6' && $('[data-s="valDed"]').value === '0',
    L('switched on: $10 for each $1,000, at least $6 a pound, no deductible, to start'));

  /* ---------------- the price ---------------- */
  const q0 = T.calc(draft(), S());
  let q = T.calc(draft({ val: 'basic' }), S());
  ok(q.val && q.val.kind === 'basic' && !vline(q) && q.total === q0.total, L('Basic: no charge, no line, the same total'));
  ok(T.valShort(q.val) === 'Valuation: Basic, 60¢ a pound for each item, no charge.', L('“Valuation: Basic, 60¢ a pound for each item, no charge.”'));
  const lbs = q0.lbs, least = Math.ceil(lbs * 6);
  q = T.calc(draft({ val: 'full', valAmt: '1000' }), S());
  ok(q.val.kind === 'full' && q.val.declared === least && vline(q) && vline(q).amt === Math.round(least / 1000 * 10) && vline(q).label === 'Full value protection: $' + least.toLocaleString('en-US') + ' declared' && q.total === q0.total + vline(q).amt,
    L('Full value under the least: the least, $6 a pound of ' + lbs + ' lb ($' + least + '), at $10 for each $1,000: $' + vline(q).amt));
  q = T.calc(draft({ val: 'full', valAmt: '40000' }), S());
  ok(q.val.declared === 40000 && vline(q).amt === 400, L('Full value, $40,000 declared: $400'));
  S().valDed = 250; S().valRate = 7.5;
  q = T.calc(draft({ val: 'full', valAmt: '40000' }), S());
  ok(vline(q).amt === 300 && vline(q).label === 'Full value protection: $40,000 declared, $250 deductible' && q.val.ded === 250 && q.val.rate === 7.5,
    L('$7.50 for each $1,000 with a $250 deductible: “Full value protection: $40,000 declared, $250 deductible” $300'));
  ok(!T.calc(draft({ val: 'full', valAmt: '40000', jobType: 'labor' }), S()).val, L('a labor-only job: no coverage'));
  // a long-distance move: its weight
  const ld = draft({ moveKind: 'long', from: 'Austin, TX 78701', to: 'Denver, CO 80202', miles: '920', val: 'full', valAmt: '' }); T.ldSync(ld, S());
  q = T.calc(ld, S());
  ok(q.kind === 'long' && q.val.declared === Math.ceil(q.lbs * 6) && vline(q) && vline(q).amt === Math.round(Math.ceil(q.lbs * 6) / 1000 * 7.5), L('a long-distance move: at least $6 a pound of its weight (' + q.lbs + ' lb)'));
  S().valDed = 0; S().valRate = 10;

  /* ---------------- the quote's Price step ---------------- */
  st().draft = draft(); T.ui.tab = 'quote'; T.ui.qstep = 3; T.render(); await sleep(20);
  ok($('.valbox') && /Valuation coverage/.test($('.valbox').textContent) && $('.valbox input[value="basic"]').checked && !$('[data-d="valAmt"]'), L('the Price step: Valuation coverage, Basic picked to start'));
  const tot0 = $('#qTot').textContent;
  click('.valbox input[value="full"]'); $('.valbox input[value="full"]').checked = true; $('.valbox input[value="full"]').dispatchEvent(new w.Event('input', { bubbles: true })); await sleep(20);
  ok(st().draft.val === 'full' && $('[data-d="valAmt"]') && new RegExp('At least \\$' + least.toLocaleString('en-US')).test($('[data-d="valAmt"]').placeholder), L('Full value: what everything is worth, at least $' + least));
  type('[data-d="valAmt"]', '30000'); await sleep(20);
  ok(/Full value protection: \$30,000 declared/.test($('#qLines').textContent) && $('#qTot').textContent !== tot0, L('the line and the total follow what’s typed: ' + $('#qTot').textContent));
  click('[data-act="q:book"]'); await sleep(30);
  const J = st().jobs.find((j) => j.d.name === 'Hanley Ranch');
  ok(J && J.d.val === 'full' && J.quote.val && J.quote.val.declared === 30000 && J.quote.val.amt === 300, L('booked: the job keeps it'));

  /* ---------------- where it shows ---------------- */
  T.openJob(J.id); await sleep(20);
  ok(/Valuation: Full value, \$30,000, no deductible\./.test(sheet()), L('the job sheet: “Valuation: Full value, $30,000, no deductible.”'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);
  const C = T.custMoveOf(J, S());
  ok(C.quote.val && C.quote.val.kind === 'full' && C.quote.val.declared === 30000 && !('rate' in C.quote.val), L('the customer’s copy: the coverage, not the company’s numbers'));
  ok(T.valCust(C.quote.val) === 'Full value coverage: anything damaged or lost is repaired, replaced or paid for, up to $30,000.', L('the customer’s words'));
  // the crew lead's card and the bill they sign
  J.status = 'active'; J.d.moveDate = today; J.assign.crew = ['Marcus', 'Dee']; J.startedAt = Date.now() - 4 * 36e5; T.save();
  st().ui.role = 'lead'; st().ui.me = 'Marcus'; T.ui.tab = 'crew'; T.render(); await sleep(20);
  const card = $('#view .crewcard[data-job="' + J.id + '"]');
  ok(card && /Valuation: Full value, \$30,000, no deductible\./.test(card.textContent.replace(/\s+/g, ' ')), L('the crew lead’s quote says it'));
  click($('[data-act="flow:open"][data-id="' + J.id + '"]') || card.querySelector('[data-act="cr:finish"]')); await sleep(20);
  const fl = $('#flow').textContent.replace(/\s+/g, ' ');
  ok(/Full value coverage\. Anything damaged or lost is repaired, replaced or paid for, up to \$30,000\./.test(fl), L('the bill they sign: “Full value coverage. Anything damaged or lost is repaired, replaced or paid for, up to $30,000.”'));
  click('#flow [data-act="flow:close"]'); await sleep(5);
  st().ui.role = 'owner'; T.render(); await sleep(5);
  // Basic on the bill they sign
  const B = st().jobs.find((j) => j.d.name === 'Marcus Tull');
  B.d.val = 'basic'; B.quote = Object.assign({}, B.quote, { val: { kind: 'basic', lb: 0.6 } }); T.save();
  st().ui.role = 'lead'; st().ui.me = 'Marcus'; T.ui.tab = 'crew'; T.render(); await sleep(20);
  click($('[data-act="flow:open"][data-id="' + B.id + '"]')); await sleep(20);
  ok(/Basic coverage\. At no charge: anything damaged or lost is paid for at 60¢ a pound for each item, no more \(a 25-lb TV: \$15\)\./.test($('#flow').textContent.replace(/\s+/g, ' ')),
    L('Basic on the bill they sign: “At no charge: anything damaged or lost is paid for at 60¢ a pound for each item, no more (a 25-lb TV: $15).”'));
  click('#flow [data-act="flow:close"]'); await sleep(5);
  st().ui.role = 'owner'; T.render(); await sleep(5);

  /* ---------------- a damage claim ---------------- */
  J.status = 'done'; J.finishedAt = Date.now(); J.actualHours = 4;
  T.claimAdd(J, { item: 'Dresser (6-drawer)', what: 'Scratched top', amt: 400, from: 'customer', by: 'Hanley Ranch' }); T.save();
  T.openJob(J.id); await sleep(20);
  ok(/full value: up to \$30,000 for the move/.test(sheet()) && !/released value about/.test(sheet()), L('a claim on a Full value move: “full value: up to $30,000 for the move”'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);
  ok(!A.errors.length, L('no errors: ' + A.errors.join(' | ')));
  process.exit(summary(label) ? 1 : 0);
})();
