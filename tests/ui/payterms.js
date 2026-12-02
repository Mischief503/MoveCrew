// The card fee and the cash discount (batch 20, third part; Richie's boss's MoveitPro closeout list: "a card fee";
// Richie, Dec 1: "Both, as switches"). Run against either edition: node tests/ui/payterms.js <file> <label>. The hosted
// edition then takes cards with the card fee on (Stripe.js and the Edge Function are fakes, as in pay.js): a credit card
// typed in, the same card's fee turned down, a debit card, and a credit card on file.
const { load, ok, sleep, summary, clone } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'payterms';
const L = (m) => label + ': ' + m;
const hosted = /supabase/.test(file);
const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ') : '');

(async () => {
  const A = await load(file, {});
  const { w, $, $$, click, T, go } = A;
  const st = () => T.state(), S = () => st().settings;
  const flip = (k, on) => { const sw = $('input[role="switch"][data-s="opt.' + k + '"]'); sw.checked = on; sw.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const type = (sel, v) => { const e = $(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };

  /* ---------------- the switches: one or the other ---------------- */
  await go('settings', 'options'); await sleep(10);
  const fee = $('input[role="switch"][data-s="opt.cardFee"]'), disc = $('input[role="switch"][data-s="opt.cashDisc"]');
  ok(fee && disc && !fee.checked && !disc.checked && fee.closest('.optgrp').dataset.g === 'pay' && disc.closest('.optgrp').dataset.g === 'pay' && /56 of 66 on/.test($('#optCount').textContent),
    L('Options › Payments: Card fee on credit cards and Cash discount, both off to start (56 of 66 on)'));
  ok(T.payTermsWords(T.payTermsOf(S()), 500) === '' && !T.payTermsOf(S()).fee && !T.payTermsOf(S()).disc, L('off: quotes and bills say nothing about either'));
  flip('cardFee', true); await sleep(10);
  ok(S().opt.cardFee === true && $('[data-s="cardFeePct"]').value === '3' && !fee.closest('.opt').querySelector('.optn').hidden && /at most 3/.test(txt(fee.closest('.opt'))),
    L('the card fee on: 3% to start, at most 3'));
  ok(T.payTermsWords(T.payTermsOf(S()), 500) === 'Paying by credit card adds a 3% card fee. Debit cards, cash and checks don’t.', L('what the customer is told: “Paying by credit card adds a 3% card fee. Debit cards, cash and checks don’t.”'));
  S().cardFeePct = 5;
  ok(T.cardFeePctOf(S()) === 3, L('never more than 3%'));
  S().cardFeePct = 3;
  flip('cashDisc', true); await sleep(10);
  ok(S().opt.cashDisc === true && S().opt.cardFee === false && !fee.checked && fee.closest('.opt').classList.contains('off') && /Card fee turned off: a company uses one or the other\./.test(txt($('#toast'))),
    L('the cash discount on: the card fee goes off, and it says why'));
  ok(T.cashPrice(500) === 485 && T.cashDiscFor(485, 500) === 15 && T.cashDiscFor(97, 500) === 3 && T.cashDiscFor(1000, 500) === 0,
    L('the cash price is 3% off; the balance at the cash price settles it; less pays its share ($97 settles $100)'));
  ok(/^Pay by cash, check or Zelle and take 3% off: \$485(\.00)? instead of \$500(\.00)?\.$/.test(T.payTermsWords(T.payTermsOf(S()), 500)), L('what the customer is told: “Pay by cash, check or Zelle and take 3% off: $485 instead of $500.”'));

  /* ---------------- the office's quote, the customer app ---------------- */
  st().draft = Object.assign(T.blankDraft(), { name: 'Nadia Farouk', phone: '512-555-0110', from: '1502 E 6th, Austin', to: '34 Barton Hills Dr, Austin', miles: '5', items: { sofa3: 1, boxm: 10 } });
  T.ui.tab = 'quote'; T.ui.qstep = 3; T.render(); await sleep(15);
  ok(/Pay by cash, check or Zelle and take 3% off\./.test(txt($('#view'))), L('the office’s quote says it, for the customer on the phone'));
  S().opt.forms = false; S().opt.custTips = false; S().opt.byClock = false;
  const J = st().jobs.find((j) => j.status === 'done' && !T.stoIs(j));
  Object.assign(J, { payments: [], extras: [], materials: [] }); J.quote.total = 500; J.d.discount = '';
  const m = T.custMoveOf(J, S());
  ok(m.payTerms.disc === 3 && m.payTerms.fee === 0 && /Pay by cash, check or Zelle and take 3% off: \$485(\.00)? instead of \$500(\.00)?\./.test(txt(Object.assign(w.document.createElement('div'), { innerHTML: T.custDetailsHtml(m) }))),
    L('the customer app: their bill says the cash price'));

  /* ---------------- Collect payment: cash or check takes it off ---------------- */
  T.openJob(J.id); await sleep(15);
  click('#sheet [data-act="flow:open"]'); await sleep(30);
  if ($('#flow [data-act="flow:method"][data-m="other"]')) { click('#flow [data-act="flow:method"][data-m="other"]'); await sleep(15); }
  ok($('#flowAmt').value === '485.00' && /Cash, checks and Zelle take 3% off: \$485(\.00)? pays the \$500(\.00)? due\./.test(txt($('#flow'))),
    L('Cash or check starts at the cash price, $485, and says so'));
  type('#flowAmt', '49000'); await sleep(10);
  click('#flow [data-act="flow:pay"]'); await sleep(15);
  ok(/That is more than the cash price of \$485(\.00)? \(3% off the \$500(\.00)? balance\)\./.test(txt($('#flowErr'))) && !J.payments.length, L('more than the cash price is caught'));
  type('#flowAmt', '48500'); await sleep(10);
  click('#flow [data-act="flow:pay"]'); await sleep(20);
  const cd = (J.extras || []).find((e) => e.cash);
  ok(J.payments.length === 1 && J.payments[0].amt === 485 && cd && cd.amt === -15 && cd.label === 'Cash discount (3%)' && T.balOf(J) === 0 && J.status === 'paid',
    L('$485 cash: a $15 cash discount on the bill, nothing owed, and the job is paid'));
  ok(/and \$15(\.00)? off for paying cash/.test(txt($('#toast'))) && J.log.some((l) => /Cash discount: \$15(\.00)? off for paying \$485(\.00)? by cash, check or Zelle/.test(l.ev)), L('it says so, and the history keeps it'));
  click('#flow [data-act="flow:close"]'); await sleep(10);
  // the job sheet's Record a payment: part of it in cash
  Object.assign(J, { payments: [], extras: [], status: 'done' });
  T.openJob(J.id); await sleep(15);
  ok(/Cash price \$485/.test(txt($('#sheet'))) && /Cash, checks and Zelle take 3% off, as a credit on the bill\./.test(txt($('#sheet'))), L('the job sheet offers the cash price'));
  type('#payAmt', '9700'); $('#payMethod').value = 'Cash';
  click('#sheet [data-act="sh:addpay"]'); await sleep(15);
  ok(J.payments.length === 1 && J.payments[0].amt === 97 && (J.extras || []).find((e) => e.cash).amt === -3 && T.balOf(J) === 400, L('$97 in cash pays its share: $3 off, $400 left'));
  type('#payAmt', '10000'); $('#payMethod').value = 'Card (taken elsewhere)';
  click('#sheet [data-act="sh:addpay"]'); await sleep(15);
  ok(J.payments.length === 2 && (J.extras || []).filter((e) => e.cash).length === 1 && T.balOf(J) === 300, L('a card taken elsewhere takes nothing off'));
  ok(!A.errors.length, L('no errors: ' + A.errors.join(' | ')));

  if (hosted) await hostedFee();
  process.exit(summary(label) ? 1 : 0);
})();

/* ---------------- the hosted edition: the card fee at Collect payment ---------------- */
async function hostedFee() {
  const ORG = 'org-1', CARD = 'st_9f86d081884c7d659a2f', log = [], ctl = { funding: 'credit' };
  const day = (n) => { const d = new Date(Date.now() + n * 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const docs = [], put = (path, data) => { const [collection, doc_id] = path.split('/'); docs.push({ org_id: ORG, path, collection, doc_id, data, updated_at: new Date().toISOString() }); };
  put('meta/init', { ts: 1, mode: 'fresh' });
  put('org/settings', { company: 'Ace Moving', crew: ['Marcus', 'Dee'], leads: ['Marcus'], office: [{ name: 'Owner', kind: 'owner' }], contacts: { Owner: '512-555-0100' }, forms: [],
    trucks: [{ id: 't26', name: 'Box 1', cf: 1700 }], opt: { cardFee: true, custTips: false }, cardFeePct: 3 });
  put('jobs/j2', { id: 'j2', status: 'done', createdAt: Date.now() - 864e5, finishedAt: Date.now() - 6e5, startedAt: Date.now() - 4e6,
    d: { name: 'Lena Wu', phone: '512-555-0177', email: '', source: 'Google', moveDate: day(0), time: '08:00', from: '418 Oak St', to: '77 Ridge Rd', miles: '', flights: '', pack: false, crew: '', truckId: '', hoursOverride: '', discount: '', notes: '', custom: {} },
    quote: { total: 1000, cf: 500, crew: 3, hours: 4, lines: [{ label: 'Movers', amt: 1000 }], deposit: 0, nte: 1150, lbs: 3500, truckId: 't26', truckName: 'Box 1', nTrucks: 1, pct: 0.3, count: 10 },
    items: [], assign: { truckId: 't26', crew: ['Marcus', 'Dee'] }, tally: {}, payments: {}, signed: {}, extras: {}, crewNotes: {}, photos: {}, materials: {}, costs: {}, log: {} });
  put('vault/' + CARD, { id: CARD, cust: '5125550177', type: 'card', brand: 'Visa', last4: '4242', exp: '03/30', ts: 1, via: 'stripe', live: false, name: 'Lena Wu', jobs: ['j2'] });
  const db = { docs, access_requests: [], comm_log: [], comm_lines: [{ org_id: ORG, phone_number: '+15125550000', enabled: true }],
    members: [{ org_id: ORG, user_id: 'u-owner', email: 'o@x.com', staff: 'Owner', role: 'owner', ts: 1 }] };
  const setup = (w) => {
    w.Stripe = function () {
      return {
        elements() { return { update() { return Promise.resolve(); }, submit() { log.push(['submit']); return Promise.resolve({}); },
          create() { return { mount(el) { el.innerHTML = '<div class="fake-card">Stripe card box</div>'; }, unmount() {}, destroy() {} }; } }; },
        createPaymentMethod(o) { log.push(['pm', !!o.elements]); return Promise.resolve({ paymentMethod: { id: 'pm_' + ctl.funding, card: { brand: ctl.funding === 'credit' ? 'visa' : 'mastercard', last4: ctl.funding === 'credit' ? '1111' : '8210', funding: ctl.funding } } }); },
        confirmPayment(o) { log.push(['confirm', { cs: o.clientSecret, pm: o.confirmParams && o.confirmParams.payment_method, el: !!o.elements, redirect: o.redirect }]); return Promise.resolve({ paymentIntent: { id: 'pi_7', status: 'succeeded' } }); },
      };
    };
  };
  const reply = (b) => {
    if (b.action === 'pay_config') return { ok: true, ready: true, test: true, publishableKey: 'pk_test_1', reason: '' };
    if (b.action === 'pay_intent') { const f = b.pm === 'pm_credit' ? Math.round(b.amount * 3) / 100 : 0; return { ok: true, clientSecret: 'pi_7_secret_x', returnUrl: 'https://proj.supabase.co/functions/v1/tally-twilio/pay/done', amount: b.amount + f, fee: f, pct: f ? 3 : 0 }; }
    if (b.action === 'pay_saved') return b.fee == null ? { ok: false, feeAsk: true, fee: 30, pct: 3, amount: 1030, card: 'Visa ••4242', message: 'This is a credit card.' } : { ok: true, message: 'Charged $1,030.00 to Visa ••4242, with the $30.00 card fee.' };
    if (b.action === 'pay_check') return { ok: true, owed: 1000, fixed: 0 };
    return { ok: true, sent: 0 };
  };
  const B = await load(__dirname + '/../../build/tally-supabase.html', { db, org: ORG, me: { uid: 'u-owner', email: 'o@x.com' }, fnReply: reply, setup });
  const { $, click, T, w } = B;
  const flow = () => txt($('#flow')), calls = (a) => B.calls.fn.filter((c) => c.body.action === a);
  await sleep(60);
  click('[data-act="tab"][data-tab="jobs"]'); await sleep(20);
  click('[data-act="job:open"][data-id="j2"]'); await sleep(40);
  click('#sheet [data-act="flow:open"]'); await sleep(60);
  ok(T.cardFeeOn() && /A credit card adds the 3% card fee \(\$30 on \$1,000\); a debit card doesn’t\. Stripe checks the card, and Lena Wu sees the fee before it’s charged\./.test(flow()),
    L('site: the card on file says the 3% card fee ($30 on $1,000), before anything is charged'));
  click('#flow [data-act="flow:method"][data-m="link"]'); await sleep(30);
  ok(/No card fee on a pay link\./.test(flow()), L('site: a pay link says it adds no fee'));
  // a credit card typed in: read first, the fee shown, and turned down
  click('#flow [data-act="flow:method"][data-m="card"]'); await sleep(40);
  click('#flow [data-act="flow:pay"]'); await sleep(80);
  const ic = calls('pay_intent').pop();
  ok(log.some((x) => x[0] === 'pm' && x[1]) && ic && ic.body.pm === 'pm_credit' && ic.body.amount === 1000 && !log.some((x) => x[0] === 'confirm'), L('site: the card is read first, and the server gets it with the $1,000; nothing is confirmed yet'));
  ok($('#feeBox') && /Visa ending 1111 is a credit card\. A 3% card fee is added\./.test(flow()) && /Payment\$1,000/.test(flow()) && /Card fee \(3%\)\$30/.test(flow()) && /Total\$1,030/.test(flow()) && /Charge \$1,030/.test(txt($('#flow [data-act="flow:feeok"]'))),
    L('site: the fee and the total, before charging: Payment $1,000, Card fee (3%) $30, Total $1,030'));
  click('#flow [data-act="flow:feeno"]'); await sleep(40);
  ok(!$('#feeBox') && !log.some((x) => x[0] === 'confirm') && /Nothing was charged\. Pick another way to pay\./.test(txt($('#toast'))) && $('#flow [data-act="flow:method"][data-m="card"]').classList.contains('on'),
    L('site: Pay another way: nothing charged, back to the ways to pay'));
  // again, and agreed to
  click('#flow [data-act="flow:pay"]'); await sleep(80);
  click('#flow [data-act="flow:feeok"]'); await sleep(80);
  const cf = log.filter((x) => x[0] === 'confirm').pop();
  ok(cf && cf[1].cs === 'pi_7_secret_x' && cf[1].pm === 'pm_credit' && !cf[1].el && cf[1].redirect === 'if_required' && calls('pay_check').some((c) => c.body.pi === 'pi_7'),
    L('site: agreed: Stripe confirms the payment the server made, with that card, and the server records it'));
  ok(/Card charged \$1,030, with the \$30 card fee\./.test(txt($('#toast'))), L('site: “Card charged $1,030, with the $30 card fee.”'));
  // a debit card: straight through
  await sleep(1600);
  ctl.funding = 'debit';
  const n0 = log.filter((x) => x[0] === 'confirm').length;
  if (!$('#flow [data-act="flow:method"][data-m="card"]').classList.contains('on')) { click('#flow [data-act="flow:method"][data-m="card"]'); await sleep(40); }
  click('#flow [data-act="flow:pay"]'); await sleep(100);
  ok(log.filter((x) => x[0] === 'confirm').length === n0 + 1 && !$('#feeBox') && calls('pay_intent').pop().body.pm === 'pm_debit', L('site: a debit card goes straight through: no fee to show'));
  // a credit card on file: the server says the fee first, then charges it with the fee agreed to
  await sleep(1600);
  click('#flow [data-act="flow:method"][data-m="vault"]'); await sleep(30);
  click('#flow [data-act="flow:pay"]'); await sleep(60);
  const s1 = calls('pay_saved').pop();
  ok(s1 && s1.body.fee == null && $('#feeBox') && /Visa ••4242 is a credit card\./.test(flow()) && /Total\$1,030/.test(flow()), L('site: a card on file: the server says the fee first, and it shows'));
  click('#flow [data-act="flow:feeok"]'); await sleep(60);
  const s2 = calls('pay_saved').pop();
  ok(s2 !== s1 && s2.body.fee === 30 && s2.body.vaultId === CARD && /Charged \$1,030\.00 to Visa ••4242, with the \$30\.00 card fee\./.test(txt($('#toast'))), L('site: agreed: charged with the $30 fee the customer saw'));
  ok(!B.errors.length, L('site: no errors: ' + B.errors.join(' | ')));
}
