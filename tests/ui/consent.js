// Texting approval (batch 14, first part): the privacy policy and texting terms pages Twilio's campaign form asks for,
// the customer's yes to texts on the Get a quote form and on the office's quote, and Setup's Texting approval.
// Run against either edition: node tests/ui/consent.js <file> <label>. The hosted edition then opens the website's
// own pages: ?privacy=<company>, ?terms=<company>, and the form with its box, as a customer would.
const { load, ok, sleep, summary } = require('./lib');
const file = process.argv[2] || __dirname + '/../../build/tally-artifact.html', label = process.argv[3] || 'consent';
const L = (m) => label + ': ' + m;
const hosted = /supabase/.test(file);
const ORG = '0b5f3c2a-1111-4222-8333-944455556666';

(async () => {
  const A = await load(file, {});
  const { w, $, $$, click, T, go } = A;
  const st = () => T.state(), S = () => st().settings;
  const txt = (h) => { const d = w.document.createElement('div'); d.innerHTML = h; return d.textContent.replace(/\s+/g, ' '); };
  S().company = 'Ace Moving';

  /* ---------------- the words ---------------- */
  const talk = T.smsTalk('Ace Moving');
  ok(/^Ace Moving will text this number about your quote, your move day and your bill: usually 2 to 6 texts a move\. Message and data rates may apply\. Reply STOP to stop, or HELP for help\.$/.test(talk),
    L('the words the carriers want: the company, what it texts, how often, the rates, STOP and HELP'));
  const terms = txt(T.webDocHtml('terms', 'Ace Moving', '(512) 555-0000'));
  ok(/Ace Moving: texting terms/.test(terms) && /usually 2 to 6 texts a move/.test(terms) && /Message and data rates may apply\./.test(terms) && /Reply STOP at any time to stop/.test(terms) && /Reply HELP for help, or call or text us at \(512\) 555-0000\./.test(terms) && /Carriers aren’t liable/.test(terms),
    L('the texting terms: what, how often, cost, STOP and HELP with the company line, the carriers'));
  const priv = txt(T.webDocHtml('privacy', 'Ace Moving', ''));
  ok(/Ace Moving: privacy policy/.test(priv) && /No mobile information is shared with third parties or affiliates for marketing or promotional purposes\./.test(priv) && /We don’t sell your information\./.test(priv) && /we never see or keep your full card number/.test(priv) && /call us\./.test(priv),
    L('the privacy policy: the carriers’ sentence about mobile information, no selling, card numbers never kept'));

  /* ---------------- the Get a quote form ---------------- */
  await go('settings', 'webform'); await sleep(10);
  click('[data-act="wq:try"]'); await sleep(10);
  const box = $('#wqSms');
  ok(box && !box.checked && /Text me about my quote and move\./.test(box.closest('label').textContent) && /Privacy policy/.test(box.closest('label').textContent) && /Texting terms/.test(box.closest('label').textContent),
    L('the form’s box: unticked to start, with the words and links to the privacy policy and texting terms'));
  const set = (id, v) => { $('#' + id).value = v; };
  set('wqName', 'Sam Kowalski'); set('wqPhone', '512-555-0120'); set('wqFrom', '12 Elm St, Austin');
  T.ui.wqShown = Date.now() - 10000;
  box.checked = true;
  $('#wqForm').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await sleep(20);
  const lead = st().jobs.filter((j) => j.d.name === 'Sam Kowalski' && j.d.source === 'Website').pop();
  ok(lead && lead.d.sms && lead.d.sms.ok === true && lead.d.sms.how === 'web' && lead.log.some((l) => /said yes to texts/.test(l.ev)), L('ticked and sent: the lead keeps their yes'));
  ok(/They’ll text you there about your move too\./.test($('#view').textContent), L('the thanks says so'));

  /* ---------------- the office's quote, and the job sheet ---------------- */
  st().draft = Object.assign(T.blankDraft(), { name: 'Nadia Farouk', phone: '512-555-0110', from: '1502 E 6th, Austin', to: '34 Barton Hills Dr, Austin', miles: '5', items: { sofa3: 1, boxm: 10 } });
  T.ui.tab = 'quote'; T.ui.qstep = 1; T.render(); await sleep(15);
  const ob = $('[data-d="sms"]');
  ok(ob && !ob.checked && /They said yes to texts about their move/.test(ob.closest('label').textContent), L('the office’s quote: “They said yes to texts about their move”, unticked'));
  ob.checked = true; ob.dispatchEvent(new w.Event('input', { bubbles: true })); await sleep(5);
  ok(st().draft.sms && st().draft.sms.ok && st().draft.sms.how === 'office' && st().draft.sms.by === 'Owner', L('ticked: their yes, who took it and when'));
  T.ui.qstep = 3; T.render(); await sleep(10);
  click('[data-act="q:book"]'); await sleep(30);
  const J = st().jobs.filter((j) => j.d.name === 'Nadia Farouk').pop();
  T.openJob(J.id); await sleep(15);
  ok(/Said yes to texts about their move, to Owner, /.test($('#sheet').textContent), L('the job sheet: “Said yes to texts about their move, to Owner, …”'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);
  const P = st().jobs.find((j) => j.d.name === 'Priya Nair');
  T.openJob(P.id); await sleep(15);
  ok(/No yes to texts on record\. Tick it on the quote when they say yes\./.test($('#sheet').textContent), L('a job without one says so'));
  click('#sheet [data-act="sheet:close"]'); await sleep(5);

  /* ---------------- Setup › Texts and calls › Texting approval ---------------- */
  const a2p = txt(T.a2pHtml());
  ok(/Texting approval/.test(a2p) && /Privacy policy URL/.test(a2p) && /\?privacy=/.test(a2p) && /Terms and conditions URL/.test(a2p) && /\?terms=/.test(a2p) && /How people opt in/.test(a2p) && /Text me about my quote and move/.test(a2p) && (a2p.match(/Sample message \d/g) || []).length === 3 && /Low Volume Mixed/.test(a2p),
    L('Texting approval: the two links, the campaign description, how people opt in, the words, three sample texts, the use case'));
  ok(!A.errors.length, L('no errors: ' + A.errors.join(' | ')));

  if (hosted) await site();
  process.exit(summary(label) ? 1 : 0);
})();

/* ---------------- the website's own pages, as a customer opens them ---------------- */
async function site() {
  const asked = [];
  const reply = (b) => { asked.push(b); return b.probe ? { ok: true, company: 'Ace Moving', line: '(512) 555-0000' } : { ok: true, company: 'Ace Moving' }; };
  for (const k of ['privacy', 'terms']) {
    const A = await load(file, { hash: '?' + k + '=' + ORG, db: { docs: [], members: [], access_requests: [] }, me: null, fnReply: reply });
    await sleep(300);
    const t = (A.$('#login') || { textContent: '' }).textContent.replace(/\s+/g, ' ');
    ok(k === 'privacy' ? /Ace Moving: privacy policy/.test(t) && /No mobile information is shared/.test(t) : /Ace Moving: texting terms/.test(t) && /\(512\) 555-0000/.test(t),
      L('site: ?' + k + '=<company> shows the company’s ' + (k === 'privacy' ? 'privacy policy' : 'texting terms, with its company line')));
  }
  ok(asked.length >= 2 && asked.every((b) => b.org === ORG && b.probe === true), L('site: each page asks only for the company’s name and line'));
  const A = await load(file, { hash: '?quote=' + ORG, db: { docs: [], members: [], access_requests: [] }, me: null, fnReply: reply });
  await sleep(300);
  const sx = A.$('#login #wqSms'), lab = sx && sx.closest('label');
  ok(sx && !sx.checked && /Ace Moving will text this number/.test(lab.textContent) && lab.querySelector('a[href="?privacy=' + ORG + '"]') && lab.querySelector('a[href="?terms=' + ORG + '"]'),
    L('site: the Get a quote form’s box, in the company’s name, links to its own pages'));
  const set = (id, v) => { A.$('#login #' + id).value = v; };
  set('wqName', 'Lena Wu'); set('wqPhone', '512-555-0150'); set('wqFrom', '71 Maple Way, Austin');
  sx.checked = true;
  A.$('#login #wqForm').dispatchEvent(new A.w.Event('submit', { bubbles: true, cancelable: true })); await sleep(300);
  const sent = asked.filter((b) => !b.probe).pop();
  ok(sent && sent.sms === true && sent.name === 'Lena Wu', L('site: the request sends their yes'));
}
