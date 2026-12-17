// The customer side in the Edge Function (Oct 28): a customer signed in with the email on their move sees their moves in
// every company, books a quote, signs a form ahead, pays the deposit or the bill with a tip for the crew on the
// company's Stripe page, and the tip stays apart from the bill (refunds and disputes too). An in-memory PostgREST, a
// fake Stripe (API version 2026-09-30.endive) and signed Stripe events, as in pay.ts.
// Run: deno run -A tests/function/cust.ts
// deno-lint-ignore-file no-explicit-any
(globalThis as any).__TALLY_TEST = true;
Deno.env.set("SUPABASE_URL", "https://proj.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("TWILIO_ACCOUNT_SID", "ACtest");
Deno.env.set("TWILIO_AUTH_TOKEN", "tok123");
Deno.env.set("TALLY_TZ", "UTC");
const fn = await import("../../supabase/functions/tally-twilio/index.ts");
const BASE = "https://proj.supabase.co/functions/v1/tally-twilio";

let failures = 0, passes = 0;
function ok(c: unknown, m: string) { if (c) { passes++; console.log("PASS", m); } else { failures++; console.log("FAIL", m); } }

/* ---------- in-memory database ---------- */
const DB: Record<string, any[]> = { docs: [], members: [], orgs: [], comm_lines: [], comm_log: [], comm_job_state: [], pay_orgs: [], pay_customers: [], pay_links: [], pay_log: [], pay_config: [], pay_cards: [], pay_jobs: [], pay_locks: [], pay_accounts: [] };
const KEYS: Record<string, string[]> = { docs: ["org_id", "path"], orgs: ["id"], pay_orgs: ["org_id"], pay_customers: ["org_id", "cust_key", "livemode"], pay_links: ["token"], pay_log: ["pi"], pay_config: ["mode"], pay_cards: ["id"], pay_jobs: ["org_id", "job_id", "livemode"], pay_locks: ["org_id", "job_id"] };
let nextId = 1;
const clone = (o: any) => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
function getField(row: any, key: string) {
  if (key.indexOf("->") < 0) return row[key];
  const parts = key.split(/->>?/);
  let v = row[parts[0]];
  for (const p of parts.slice(1)) v = v == null ? v : v[p];
  return v == null ? v : String(v);
}
// PostgREST's like: * is any run of characters, and SQL's own _ and % are wildcards too
const likeRe = (pat: string) => new RegExp("^" + pat.split("").map((ch) => ch === "*" || ch === "%" ? ".*" : ch === "_" ? "." : ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("") + "$", "i");
function matches(row: any, filters: [string, string][]) {
  return filters.every(([k, f]) => {
    const i = f.indexOf("."), op = f.slice(0, i), val = f.slice(i + 1), v = getField(row, k);
    if (op === "eq") return String(v) === val;
    if (op === "neq") return String(v) !== val;
    if (op === "is") return val === "true" ? v === true : val === "null" ? v == null : v === false;
    if (op === "gte") return String(v) >= val;
    if (op === "lt") return String(v) < val;
    if (op === "in") return val.replace(/^\(|\)$/g, "").split(",").indexOf(String(v)) >= 0;
    if (op === "ilike") return v != null && likeRe(val).test(String(v));
    throw new Error("op " + op);
  });
}
const ilikes: string[] = [];
function payRecord(b: any) {
  const row = DB.docs.find((r) => r.org_id === b.o && r.path === "jobs/" + b.job);
  if (!row) return null;
  const d = clone(row.data);
  const old = d.payments && d.payments[b.pay_id];
  if (b.payment != null && old && String(old.amt) === String(b.payment.amt) && !!old.pending === !!b.payment.pending && (old.method || "") === (b.payment.method || "")) return d;
  if (b.payment == null && !old) return d;
  if (!d.payments || typeof d.payments !== "object" || Array.isArray(d.payments)) d.payments = {};
  if (b.payment == null) delete d.payments[b.pay_id]; else d.payments[b.pay_id] = b.payment;
  if (b.log_key && b.log_entry) { if (!d.log || typeof d.log !== "object") d.log = {}; d.log[b.log_key] = b.log_entry; }
  if (b.mark_paid && d.status === "done") d.status = "paid";
  row.data = d; row.updated_at = new Date().toISOString() + (nextId++);
  return d;
}
function payReopen(b: any) {
  const row = DB.docs.find((r) => r.org_id === b.o && r.path === "jobs/" + b.job);
  if (!row || row.data.status !== "paid") return false;
  const d = clone(row.data);
  d.status = "done";
  if (b.log_key && b.log_entry) { if (!d.log || typeof d.log !== "object") d.log = {}; d.log[b.log_key] = b.log_entry; }
  row.data = d; row.updated_at = new Date().toISOString() + (nextId++);
  return true;
}
function restMock(method: string, u: URL, body: any, prefer: string) {
  const parts = u.pathname.split("/");
  if (parts[parts.length - 2] === "rpc") {
    const name = parts[parts.length - 1];
    if (name === "pay_record") return { status: 200, body: payRecord(body) };
    if (name === "pay_reopen") return { status: 200, body: payReopen(body) };
    return { status: 404, body: { message: "no function" } };
  }
  const table = parts.pop()!;
  const rows = DB[table];
  if (!rows) return { status: 404, body: { message: "no table " + table } };
  const filters: [string, string][] = []; let limit = 1e9, onConflict = "";
  u.searchParams.forEach((v, k) => {
    if (k === "select" || k === "order") return; if (k === "limit") { limit = +v; return; } if (k === "on_conflict") { onConflict = v; return; }
    if (/^ilike\./.test(v)) ilikes.push(v);
    filters.push([k, v]);
  });
  const rep = prefer.indexOf("return=representation") >= 0;
  if (method === "GET") return { status: 200, body: clone(rows.filter((r) => matches(r, filters)).slice(0, limit)) };
  if (method === "POST") {
    const list = Array.isArray(body) ? body : [body], added: any[] = [];
    for (const r0 of list) {
      const r = clone(r0);
      if (!r.created_at && table !== "docs" && table !== "pay_config") r.created_at = new Date().toISOString();
      if (table === "pay_config" && !r.updated_at) r.updated_at = new Date().toISOString();
      if (table === "pay_config" && r.events == null) r.events = "";
      if (table === "comm_log") { r.id = nextId++; }
      const keys = (onConflict ? onConflict.split(",") : KEYS[table]) || [];
      const hit = keys.length ? rows.find((x) => keys.every((k) => String(x[k]) === String(r[k]))) : null;
      if (hit) {
        if (prefer.indexOf("ignore-duplicates") >= 0) continue;
        if (prefer.indexOf("merge-duplicates") >= 0) { delete r.created_at; Object.assign(hit, r); added.push(hit); continue; }
        return { status: 409, body: { message: "duplicate key" } };
      }
      rows.push(r); added.push(r);
    }
    return { status: 201, body: rep ? clone(added) : null };
  }
  if (method === "PATCH") {
    const hit = rows.filter((r) => matches(r, filters));
    hit.forEach((r) => { Object.assign(r, clone(body)); if (table === "docs") r.updated_at = String(body.updated_at || new Date().toISOString()) + "#" + (nextId++); });
    return { status: 200, body: rep ? clone(hit) : null };
  }
  if (method === "DELETE") {
    DB[table] = rows.filter((r) => !matches(r, filters));
    return { status: 204, body: null };
  }
  return { status: 405, body: null };
}

/* ---------- a fake Stripe ---------- */
const stripeCalls: any[] = [];
const ST: any = { customers: [], sessions: {}, intents: {}, charges: {}, disputes: [], hooks: [], idem: {}, n: 0 };
const PMS: Record<string, any> = {
  pm_gpay: { id: "pm_gpay", type: "card", customer: null, card: { brand: "visa", last4: "4242", exp_month: 3, exp_year: 2030, fingerprint: "fpG", wallet: { type: "google_pay" } } },
  pm_ok: { id: "pm_ok", type: "card", customer: null, card: { brand: "mastercard", last4: "4444", exp_month: 3, exp_year: 2030, fingerprint: "fpM" } },
};
function unflat(p: Record<string, string>, prefix: string) {
  const out: any = {};
  Object.keys(p).forEach((k) => { if (k.indexOf(prefix + "[") === 0) { const m = /^\[([^\]]+)\]$/.exec(k.slice(prefix.length)); if (m) out[m[1]] = p[k]; } });
  return out;
}
const expands = (p: Record<string, string>) => Object.keys(p).filter((k) => /^expand\[\d+\]$/.test(k)).map((k) => p[k]);
function piView(pi: any, exp: string[]) {
  const v = clone(pi);
  delete v.params;
  if (exp.indexOf("payment_method") >= 0 && typeof v.payment_method === "string" && PMS[v.payment_method]) v.payment_method = clone(PMS[v.payment_method]);
  if (exp.indexOf("latest_charge") >= 0 && typeof v.latest_charge === "string") v.latest_charge = clone(ST.charges[v.latest_charge]);
  return v;
}
function makeCharge(pi: any) {
  if (pi.latest_charge) return;
  const cid = "ch_" + (++ST.n);
  ST.charges[cid] = { id: cid, object: "charge", payment_intent: pi.id, amount: pi.amount, amount_refunded: 0, disputed: false, livemode: pi.livemode };
  pi.latest_charge = cid;
}
// the line items of a Checkout Session, as Stripe reads the form fields
function itemsOf(p: Record<string, string>) {
  const out: any[] = [];
  for (let i = 0; p["line_items[" + i + "][quantity]"] !== undefined; i++) {
    out.push({ qty: +p["line_items[" + i + "][quantity]"], amount: +p["line_items[" + i + "][price_data][unit_amount]"], name: p["line_items[" + i + "][price_data][product_data][name]"] });
  }
  return out;
}
function stripeApi(method: string, path: string, p: Record<string, string>, _h: any) {
  const reply = (status: number, b: any) => ({ status, body: b });
  const id = () => String(++ST.n), exp = expands(p);
  if (Object.keys(p).some((k) => /^payment_method_types\[/.test(k))) return reply(400, { error: { type: "invalid_request_error", message: "payment_method_types is no longer supported on this API version." } });
  let m: RegExpExecArray | null;
  if (method === "POST" && path === "/v1/customers") { const c = { id: "cus_" + id(), name: p.name, phone: p.phone, email: p.email, metadata: unflat(p, "metadata") }; ST.customers.push(c); return reply(200, c); }
  if (method === "GET" && path === "/v1/webhook_endpoints") return reply(200, { data: clone(ST.hooks) });
  if (method === "POST" && path === "/v1/webhook_endpoints") {
    const events = Object.keys(p).filter((k) => /^enabled_events\[\d+\]$/.test(k)).map((k) => p[k]);
    const w = { id: "we_" + id(), url: p.url, enabled_events: events, status: "enabled", secret: "whsec_test_" + ST.n };
    ST.hooks.push(w); return reply(200, w);
  }
  if ((m = /^\/v1\/webhook_endpoints\/(\w+)$/.exec(path))) { const w = ST.hooks.find((x: any) => x.id === m![1]); if (!w) return reply(404, { error: { message: "No such webhook endpoint" } }); const out = clone(w); delete out.secret; return reply(200, out); }
  if (method === "POST" && path === "/v1/checkout/sessions") {
    const sid = "cs_test_" + id(), items = itemsOf(p);
    const s = { id: sid, object: "checkout.session", url: "https://checkout.stripe.com/c/pay/" + sid, status: "open", payment_status: "unpaid", expires_at: +p.expires_at,
      payment_intent: null, metadata: unflat(p, "metadata"), amount_total: items.reduce((a, x) => a + x.qty * x.amount, 0), items, livemode: false, params: p };
    ST.sessions[sid] = s; return reply(200, s);
  }
  if ((m = /^\/v1\/checkout\/sessions\/(\w+)(\/expire)?$/.exec(path))) {
    const s = ST.sessions[m[1]];
    if (!s) return reply(404, { error: { type: "invalid_request_error", message: "No such checkout.session" } });
    if (method === "GET") return reply(200, s);
    if (s.status !== "open") return reply(400, { error: { type: "invalid_request_error", message: "Only Checkout Sessions with a status of open can be expired." } });
    s.status = "expired"; return reply(200, s);
  }
  if ((m = /^\/v1\/payment_intents\/(\w+)(\/cancel)?$/.exec(path))) {
    const pi = ST.intents[m[1]];
    if (!pi) return reply(404, { error: { type: "invalid_request_error", message: "No such payment_intent" } });
    if (method === "GET") return reply(200, piView(pi, exp));
    if (pi.checkout) return reply(400, { error: { type: "invalid_request_error", message: "This PaymentIntent was created by a Checkout Session. Expire the Checkout Session instead." } });
    pi.status = "canceled"; return reply(200, piView(pi, exp));
  }
  if (method === "GET" && path === "/v1/disputes") return reply(200, { data: clone(ST.disputes.filter((d: any) => d.payment_intent === p.payment_intent)) });
  return reply(404, { error: { message: "fake stripe: no route " + method + " " + path } });
}
// the customer paying on Stripe's page: with Google Pay, here
function customerPays(sid: string, pm = "pm_gpay") {
  const s = ST.sessions[sid];
  if (!s || s.status !== "open") throw new Error("session " + sid + " is " + (s && s.status));
  const p = s.params, pid = "pi_" + (++ST.n);
  const pi: any = { id: pid, object: "payment_intent", amount: s.amount_total, currency: "usd", customer: p.customer, metadata: unflat(p, "payment_intent_data[metadata]"), livemode: false,
    created: Math.floor(Date.now() / 1000), status: "succeeded", payment_method: pm, payment_method_options: { card: {} }, amount_received: s.amount_total, latest_charge: null, last_payment_error: null, checkout: true };
  ST.intents[pid] = pi;
  makeCharge(pi);
  s.status = "complete"; s.payment_status = "paid"; s.payment_intent = pid;
  return pi;
}

/* ---------- auth, Twilio, and the network ---------- */
const sent: any[] = [];
const USERS: Record<string, any> = {
  "tok-priya": { id: "u-priya", email: "Priya.Nair@gmail.com", email_confirmed_at: "2026-10-01T00:00:00Z", user_metadata: { full_name: "Priya Nair" } },
  "tok-sam": { id: "u-sam", email: "sam@example.com", email_confirmed_at: "2026-10-01T00:00:00Z" },
  "tok-unconfirmed": { id: "u-x", email: "priyanair@gmail.com" },
  "tok-owner": { id: "u-owner", email: "owner@acemoving.com", email_confirmed_at: "2026-10-01T00:00:00Z" },
};
(globalThis as any).fetch = async (input: string, init: any = {}) => {
  const u = new URL(input), method = (init.method || "GET").toUpperCase();
  const reply = (status: number, b: any) => new Response(status === 204 ? null : b == null ? "" : JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (u.host === "api.stripe.com") {
    const h = init.headers || {};
    const p: Record<string, string> = method === "GET" ? Object.fromEntries(u.searchParams) : Object.fromEntries(new URLSearchParams(init.body || ""));
    stripeCalls.push({ method, path: u.pathname, p, acct: h["Stripe-Account"] || "" });
    const r = stripeApi(method, u.pathname, p, h);
    return reply(r.status, r.body);
  }
  if (u.host === "api.twilio.com") { const p = Object.fromEntries(new URLSearchParams(init.body)); sent.push(p); return reply(201, { sid: "SM" + sent.length, status: "queued" }); }
  if (u.pathname === "/auth/v1/user") {
    const t = String(init.headers.Authorization || "").replace("Bearer ", "");
    return USERS[t] ? reply(200, USERS[t]) : reply(401, { message: "bad jwt" });
  }
  if (u.pathname.startsWith("/rest/v1/")) {
    const h = init.headers || {};
    if (h.Authorization !== "Bearer service") return reply(401, { message: "not service" });
    const r = restMock(method, u, init.body ? JSON.parse(init.body) : undefined, h.Prefer || "");
    return reply(r.status, r.body);
  }
  throw new Error("unexpected fetch " + input);
};
async function app(tok: string, body: any) {
  const r = await fn.handle(new Request(BASE + "/app", { method: "POST", headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
}
async function getUrl(path: string) {
  const r = await fn.handle(new Request(BASE + path, { method: "GET", redirect: "manual" }));
  return { status: r.status, text: r.status === 302 ? "" : await r.text() };
}
function secretNow() { const r = DB.pay_config.find((x) => x.mode === "test"); return r ? r.webhook_secret : ""; }
async function hook(event: any) {
  const raw = JSON.stringify(event), t = String(Math.floor(Date.now() / 1000));
  const sig = await fn.stripeSignature(raw, secretNow(), t);
  const r = await fn.handle(new Request(BASE + "/stripe", { method: "POST", headers: { "Stripe-Signature": "t=" + t + ",v1=" + sig }, body: raw }));
  return { status: r.status, text: await r.text() };
}
const sessionDone = (sid: string, pid: string) => ({ id: "evt_" + sid, type: "checkout.session.completed", livemode: false, data: { object: { id: sid, object: "checkout.session", payment_intent: pid, metadata: ST.sessions[sid].metadata } } });
const chargeEvent = (pi: any) => ({ id: "evt_r" + pi.latest_charge + (++ST.n), type: "charge.refunded", livemode: false, data: { object: { id: pi.latest_charge, object: "charge", payment_intent: pi.id } } });

/* ---------- two companies, and Priya's moves in both ---------- */
const ORG = "11111111-1111-1111-1111-111111111111", ORG2 = "22222222-2222-2222-2222-222222222222";
DB.orgs.push({ id: ORG, name: "Ace Moving" }, { id: ORG2, name: "Blue Van Co" });
const settings: any = {
  company: "Ace Moving", reviewUrl: "https://g.page/r/ace-review",
  contacts: { Owner: "512-555-0100", Dispatch: "512-555-0199", Marcus: "512-555-0101" },
  office: [{ name: "Owner", kind: "owner" }, { name: "Dispatch", kind: "dispatch" }], leads: ["Marcus"],
  trucks: [{ id: "t26", name: "Box 1 (26 ft)", cf: 1700 }], truckDay: { start: "07:00", hours: 12, jobs: 4, gap: 60 },
  forms: [{ id: "f_deliv", title: "Delivery receipt", kind: "text", text: "Delivered.", required: true },
    { id: "f_agree", title: "Moving agreement", kind: "text", text: "I agree to the quote.", required: true, ahead: true },
    { id: "f_scan", title: "Inventory form", kind: "pages", pageIds: ["pg1"], required: true, ahead: true }],
};
function putDoc(org: string, path: string, data: any) {
  const [collection, doc_id] = path.split("/");
  const i = DB.docs.findIndex((r) => r.org_id === org && r.path === path);
  const row = { org_id: org, path, collection, doc_id, data: clone(data), updated_at: new Date().toISOString() + "#" + (nextId++) };
  if (i >= 0) DB.docs[i] = row; else DB.docs.push(row);
}
const doc = (path: string, org = ORG) => (DB.docs.find((r) => r.org_id === org && r.path === path) || {}).data;
const logs = (jobId: string, org = ORG) => Object.values(doc("jobs/" + jobId, org).log || {}).map((l: any) => l.ev);
const later = new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10), past = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);
function job(id: string, over: any = {}) {
  return { id, status: "quoted", d: { name: "Priya Nair", phone: "512-555-0142", email: "priya.nair+moving@gmail.com", moveDate: later, time: "09:00", from: "418 Oak St", to: "77 Ridge Rd", notes: "Gate code 4411" },
    quote: { total: 1000, deposit: 250, crew: 3, hours: 4, nTrucks: 1, nte: 1150, flat: false, lines: [{ label: "3 movers, 4 hr at $195/hr", amt: 780 }, { label: "Truck and fuel", amt: 220 }] },
    items: [{ id: "sofa3", name: "Sofa (3-seat)", cf: 55, qty: 1 }], assign: { truckId: "", crew: [] }, signed: {}, payments: {}, extras: {}, materials: {},
    costs: { c1: { id: "c1", label: "Dump fee", amt: 65 } }, crewNotes: { n1: { id: "n1", who: "Marcus", text: "Stairs are narrow" } }, log: {}, ...over };
}
putDoc(ORG, "org/settings", settings);
putDoc(ORG, "formpages/pg1", { id: "pg1", data: "data:image/jpeg;base64,AAAA" });
putDoc(ORG, "jobs/q1", job("q1"));                                                                           // an open quote
putDoc(ORG, "jobs/b1", job("b1", { status: "booked", d: { ...job("x").d, email: "PRIYANAIR@gmail.com", moveDate: later, time: "15:00" } }));   // booked (after the quote's 4 hours and the hour between moves), the deposit due
putDoc(ORG, "jobs/d1", job("d1", { status: "done", d: { ...job("x").d, email: "priyanair@googlemail.com", moveDate: past }, assign: { truckId: "t26", crew: ["Marcus", "Kim"] },
  signed: { s1: { id: "s1", formId: "f_deliv" }, s2: { id: "s2", formId: "f_agree" }, s3: { id: "s3", formId: "f_scan" } }, payments: { p0: { id: "p0", amt: 250, method: "Cash", date: past, ts: 1 } } }));   // moved, 750 due
putDoc(ORG, "jobs/l1", job("l1", { status: "lost" }));
putDoc(ORG, "jobs/o1", job("o1", { d: { ...job("x").d, email: "priyanair2@gmail.com" } }));                 // someone else
putDoc(ORG, "jobs/o2", job("o2", { d: { ...job("x").d, email: "xpriyanair@gmail.com" } }));                 // someone else again
putDoc(ORG2, "org/settings", { company: "Blue Van Co", opt: { custBook: false, custTips: false } });
putDoc(ORG2, "jobs/z1", job("z1", { d: { ...job("x").d, email: "priya.nair@gmail.com" } }));
DB.comm_lines.push({ org_id: ORG, phone_number: "+15125550000", enabled: true });

/* ---------- emails ---------- */
ok(fn.emailKey("Priya.Nair+moving@GMAIL.com") === "priyanair@gmail.com" && fn.emailKey("priyanair@googlemail.com") === "priyanair@gmail.com", "a Gmail address is the same mailbox with or without dots or a +tag, on either Google domain");
ok(fn.emailKey("Sam.K+x@Example.com") === "sam.k+x@example.com" && fn.emailKey("not an email") === "" && fn.emailKey("@x.com") === "" && fn.emailKey("a b@x.com") === "", "any other address is just lowercased, and nonsense is nobody");
ok(JSON.stringify(fn.custPatterns("priyanair@gmail.com")) === JSON.stringify(["p*r*i*y*a*n*a*i*r*@gmail.com", "p*r*i*y*a*n*a*i*r*@googlemail.com"]) && fn.custPatterns("sam@example.com")[0] === "sam@example.com", "the database is asked loosely for Gmail, then each match is checked exactly");

/* ---------- who may ask ---------- */
let r = await app("tok-unconfirmed", { action: "cust_list" });
ok(r.status === 401, "an email that was never confirmed is nobody's");
r = await app("nobody", { action: "cust_list" });
ok(r.status === 401, "and no sign-in is turned away");

/* ---------- their moves ---------- */
r = await app("tok-priya", { action: "cust_list" });
const ids = (r.body.moves || []).map((m: any) => m.org.slice(0, 1) + ":" + m.id).sort().join(",");
ok(r.body.ok && ids === "1:b1,1:d1,1:q1,2:z1", "Priya sees her moves in both companies, written any way Gmail allows, and nobody else's, nor the lost one: " + ids);
ok(r.body.email === "Priya.Nair@gmail.com" && r.body.name === "Priya Nair", "with her name from her Google account");
const q1 = r.body.moves.find((m: any) => m.id === "q1"), b1 = r.body.moves.find((m: any) => m.id === "b1"), d1 = r.body.moves.find((m: any) => m.id === "d1"), z1 = r.body.moves.find((m: any) => m.id === "z1");
const flat = JSON.stringify(r.body.moves);
ok(!/Gate code|Dump fee|Stairs are narrow|"log"|"costs"|"crewNotes"|"assign"/.test(flat), "her copy has none of the company's own: the notes, the costs, the crew's notes, the activity, who's on the crew");
ok(q1.company === "Ace Moving" && q1.phone === "+15125550000" && z1.company === "Blue Van Co" && z1.phone === "", "each says its company, and the company line to call or text");
ok(q1.quote.total === 1000 && q1.quote.nte === 1150 && q1.quote.lines.length === 2 && q1.quote.deposit === 250 && q1.items[0].name === "Sofa (3-seat)" && q1.book === true && q1.tips === true && q1.review === "https://g.page/r/ace-review", "the quote, its lines, what's moving, and the company's switches and review page");
ok(z1.book === false && z1.tips === false && z1.review === "", "the other company's switches are its own");
ok(b1.bill.deposit === 250 && b1.bill.due === 1000 && d1.bill.paid === 250 && d1.bill.due === 750 && d1.crew.lead === "Marcus" && d1.crew.n === 2, "what's owed: the deposit on the booked move, the bill on the moved one, and the crew (the lead's first name, how many)");
const agree = b1.forms.find((f: any) => f.id === "f_agree"), scan = b1.forms.find((f: any) => f.id === "f_scan"), deliv = b1.forms.find((f: any) => f.id === "f_deliv");
ok(agree.ahead && !agree.signed && agree.text === "I agree to the quote." && scan.pages[0] === "data:image/jpeg;base64,AAAA" && !deliv.ahead, "the forms: the ones to sign ahead, with their pages for a booked move, and the one signed with the crew");
ok(ilikes.length > 0 && ilikes.every((x) => /^ilike\./.test(x)), "found by asking the database for that email");

/* ---------- booking a quote ---------- */
r = await app("tok-sam", { action: "cust_book", org: ORG, jobId: "q1" });
ok(r.status === 404 && !doc("jobs/q1").cust, "Sam can't book Priya's quote");
r = await app("tok-priya", { action: "cust_book", org: ORG2, jobId: "z1" });
ok(!r.body.ok && /Call or text Blue Van Co to book it/.test(r.body.message) && doc("jobs/z1", ORG2).status === "quoted", "a company that books its own quotes says so: " + r.body.message);
// the truck is busy then: a booked move that overlaps 9:00 for 4 hours
putDoc(ORG, "jobs/x9", { ...job("x9", { status: "booked", d: { ...job("x").d, email: "other@example.com", time: "10:00" } }) });
r = await app("tok-priya", { action: "cust_book", org: ORG, jobId: "q1" });
ok(!r.body.ok && /That time just filled up/.test(r.body.message) && doc("jobs/q1").status === "quoted", "no room on the trucks then: " + r.body.message);
DB.docs = DB.docs.filter((x) => x.path !== "jobs/x9");
const sentBefore = sent.length;
r = await app("tok-priya", { action: "cust_book", org: ORG, jobId: "q1" });
const q1d = doc("jobs/q1");
ok(r.body.ok && q1d.status === "booked" && q1d.cust.bookedAt > 0 && logs("q1").indexOf("Booked by the customer in the customer app") >= 0 && logs("q1").indexOf("Status: Booked") >= 0, "she books it: booked, and the activity says it was the customer");
ok(sent.length - sentBefore === 2 && sent.slice(sentBefore).every((t) => /Priya Nair booked their move for .* in the customer app\. Add the truck and crew in MoveCrew\./.test(t.Body)), "the office is texted: the owner and dispatch (" + (sent.length - sentBefore) + ")");
r = await app("tok-priya", { action: "cust_book", org: ORG, jobId: "q1" });
ok(r.body.ok && logs("q1").filter((x) => /Booked by the customer/.test(x)).length === 1 && sent.length - sentBefore === 2, "a second tap books nothing twice");
putDoc(ORG, "jobs/q2", job("q2", { d: { ...job("x").d, moveDate: past } }));
r = await app("tok-priya", { action: "cust_book", org: ORG, jobId: "q2" });
ok(!r.body.ok && /That day has passed/.test(r.body.message), "a day that has passed can't be booked");
// how long the price is good (Sales, batch 5, Nov 17): her copy says, and a price that ran out can't be booked
putDoc(ORG, "jobs/q3", job("q3", { quote: { ...job("x").quote, until: past }, survey: { at: Date.now() + 864e5, kind: "video", who: "Al", done: Date.now() } }));
putDoc(ORG, "jobs/q4", job("q4", { quote: { ...job("x").quote, until: later }, survey: { at: Date.now() + 864e5, kind: "voice", who: "Dee Ramos", by: "Owner", set: 1 } }));
r = await app("tok-priya", { action: "cust_list" });
{
  const q3c = r.body.moves.find((m: any) => m.id === "q3"), q4c = r.body.moves.find((m: any) => m.id === "q4"), b1c = r.body.moves.find((m: any) => m.id === "b1");
  ok(q3c.quote.until === past && q4c.quote.until === later && b1c.quote.until === "", "her copy says how long each open quote's price is good (a booked move's, nothing)");
  ok(q4c.survey && q4c.survey.kind === "voice" && q4c.survey.who === "Dee" && q4c.survey.at > Date.now() && !("by" in q4c.survey) && q3c.survey === null && b1c.survey === null,
    "and a walk-through call set from Sales (batch 6): its time, voice or video and the first name of who calls; not one that's done");
}
r = await app("tok-priya", { action: "cust_book", org: ORG, jobId: "q3" });
ok(!r.body.ok && r.body.message === "This price was good until " + fn.fmtDay(past) + ". Call or text Ace Moving for a new one." && doc("jobs/q3").status === "quoted", "a price that ran out can't be booked: " + r.body.message);
// no price yet (a website lead with her email): nothing to book (batch 6)
putDoc(ORG, "jobs/q5", job("q5", { status: "lead", quote: { total: 0, lines: [] } }));
r = await app("tok-priya", { action: "cust_book", org: ORG, jobId: "q5" });
ok(!r.body.ok && r.body.message === "Your price isn't set yet. Call or text Ace Moving for it." && doc("jobs/q5").status === "lead", "a lead with no price yet can't be booked: " + r.body.message);
DB.docs = DB.docs.filter((x) => x.path !== "jobs/q3" && x.path !== "jobs/q4" && x.path !== "jobs/q5");

/* ---------- signing ahead ---------- */
const SIG = "data:image/png;base64," + "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "b1", formId: "f_deliv", name: "Priya Nair", sig: SIG });
ok(!r.body.ok && /isn't one to sign ahead/.test(r.body.message), "the delivery receipt is signed with the crew, not ahead");
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "b1", formId: "f_agree", name: "Priya Nair", sig: "data:image/png;base64,xx" });
ok(!r.body.ok && /didn't come through/.test(r.body.message), "a signature that isn't one is refused");
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "b1", formId: "f_agree", name: "  Priya   Nair ", sig: SIG });
const sg = Object.values(doc("jobs/b1").signed).find((x: any) => x.formId === "f_agree") as any;
ok(r.body.ok && sg && sg.by === "customer" && sg.ahead === true && sg.name === "Priya Nair" && sg.sig === SIG && logs("b1").some((x) => /Signed ahead in the customer app: Moving agreement \(Priya Nair\)/.test(x)), "she signs the agreement ahead, kept like the crew's signatures");
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "b1", formId: "f_agree", name: "Priya Nair", sig: SIG });
ok(r.body.ok && Object.values(doc("jobs/b1").signed).filter((x: any) => x.formId === "f_agree").length === 1, "signing again changes nothing");

/* ---------- paying: not set up yet ---------- */
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "b1", kind: "deposit", amount: 25000, tip: 0 });
ok(!r.body.ok && /aren't set up yet/.test(r.body.message) && stripeCalls.length === 0, "no Stripe key: nothing reaches Stripe");
Deno.env.set("STRIPE_SECRET_KEY", "sk_test_123");
DB.pay_orgs.push({ org_id: ORG, enabled: true });

/* ---------- the deposit ---------- */
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "b1", kind: "deposit", amount: 20000, tip: 0 });
ok(!r.body.ok && r.body.changed && /What's owed now is \$250\.00/.test(r.body.message), "an out-of-date screen is told the amount to pay, not charged it: " + r.body.message);
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "b1", kind: "deposit", amount: 25000, tip: 500 });
ok(!r.body.ok && /A tip goes on the bill after the move/.test(r.body.message), "no tip on a deposit");
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "b1", kind: "deposit", amount: 25000, tip: 0, back: "https://mischief503.github.io/MoveCrew/" });
let cs = ST.sessions[r.body.url.split("/").pop()];
ok(r.body.ok && /^https:\/\/checkout\.stripe\.com\//.test(r.body.url) && cs.amount_total === 25000 && cs.items.length === 1 && /Ace Moving: deposit/.test(cs.items[0].name), "a Stripe page for the $250 deposit: " + r.body.url);
ok(cs.params.success_url === "https://mischief503.github.io/MoveCrew/?paid=b1" && cs.params.cancel_url === "https://mischief503.github.io/MoveCrew/" && cs.metadata.tally_src === "cust" && cs.metadata.tally_tip === "0" && cs.metadata.tally_uid === "u-priya", "it comes back to her app, and says it's hers, from the customer app");
ok(!Object.keys(cs.params).some((k) => /payment_method_types/.test(k)), "the page offers what Stripe allows for the company: Google Pay, Apple Pay, cards (no fixed list)");
const link1 = DB.pay_links.find((l) => l.session_id === cs.id);
ok(link1 && link1.created_by === fn.CUST_BY && link1.amount_cents === 25000 && link1.status === "open", "the page is kept like a pay link, so a payment elsewhere closes it");
let g = await getUrl("/p/" + link1.token);
ok(g.status === 410 && /Open the MoveCrew app to pay/.test(g.text), "its code isn't a pay link anyone can open");
// she pays with Google Pay
let pi = customerPays(cs.id);
let h = await hook(sessionDone(cs.id, pi.id));
let b1d = doc("jobs/b1"), e = b1d.payments["st_" + pi.id];
ok(h.status === 200 && e && e.amt === 250 && !e.tip && /Google Pay \(Visa ••4242\) \(customer app\)/.test(e.method) && b1d.status === "booked", "paid: $250 on the job, by Google Pay, from the customer app");
ok(DB.pay_links.find((l) => l.session_id === cs.id).status === "paid", "and the page is done");
r = await app("tok-priya", { action: "cust_list" });
ok(r.body.moves.find((m: any) => m.id === "b1").bill.deposit === 0, "her app shows the deposit paid");

/* ---------- the bill, with a tip ---------- */
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "d1", kind: "bill", amount: 75000, tip: 15000 });
cs = ST.sessions[r.body.url.split("/").pop()];
ok(r.body.ok && cs.amount_total === 90000 && cs.items.length === 2 && cs.items[1].name === "Tip for your crew" && cs.items[1].amount === 15000 && cs.metadata.tally_tip === "15000", "the bill and a $150 tip, each its own line: $900 in all");
ok(DB.pay_links.find((l) => l.session_id === cs.id).amount_cents === 75000, "the page counts as $750 toward the bill");
// she changes the tip: a new page, the old one closed
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "d1", kind: "bill", amount: 75000, tip: 11250 });
const cs2 = ST.sessions[r.body.url.split("/").pop()];
ok(r.body.ok && ST.sessions[cs.id].status === "expired" && cs2.amount_total === 86250, "a new tip gets a new page, and the old page closes");
pi = customerPays(cs2.id);
h = await hook(sessionDone(cs2.id, pi.id));
let d1d = doc("jobs/d1");
e = d1d.payments["st_" + pi.id];
ok(e && e.amt === 750 && e.tip === 112.5 && d1d.status === "paid", "paid: $750 toward the bill and a $112.50 tip, and the job is paid");
ok(logs("d1").some((x) => /Payment \$750\.00 and a \$112\.50 tip for the crew/.test(x)), "the activity: the payment and the tip");
const led = DB.pay_log.find((x) => x.pi === pi.id);
ok(led && led.amount_cents === 86250 && led.source === "cust;tip=11250" && fn.tipOfRow(led) === 11250, "the ledger keeps the whole payment, and the tip in it");
ok((await fn.owedCents(ORG, "d1")) === 0, "nothing owed: the tip didn't count toward the bill (and isn't $112.50 over it)");
r = await app("tok-priya", { action: "cust_list" });
const d1b = r.body.moves.find((m: any) => m.id === "d1");
ok(d1b.status === "paid" && d1b.bill.due === 0 && d1b.pays.some((p: any) => p.tip === 112.5 && p.amt === 750), "her app: paid, with the tip on the receipt");

/* ---------- a tip after the bill is paid ---------- */
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "d1", kind: "", amount: 0, tip: 4000 });
const cs3 = ST.sessions[r.body.url.split("/").pop()];
ok(r.body.ok && cs3.amount_total === 4000 && cs3.items.length === 1 && cs3.items[0].name === "Tip for your crew", "a tip on its own, after the bill is paid");
pi = customerPays(cs3.id);
await hook(sessionDone(cs3.id, pi.id));
d1d = doc("jobs/d1");
ok(d1d.payments["st_" + pi.id].amt === 0 && d1d.payments["st_" + pi.id].tip === 40 && d1d.status === "paid" && (await fn.owedCents(ORG, "d1")) === 0, "kept as a tip: $0 toward the bill, $40 to the crew");

/* ---------- a refund comes off the bill first, then the tip ---------- */
const tipped = Object.values(ST.intents).find((x: any) => x.amount === 86250) as any;
ST.charges[tipped.latest_charge].amount_refunded = 86250;
await hook(chargeEvent(tipped));
d1d = doc("jobs/d1");
const rf = d1d.payments["rf_" + tipped.id], rt = d1d.payments["rt_" + tipped.id];
ok(rf && rf.amt === -750 && rt && rt.amt === 0 && rt.tip === -112.5 && d1d.status === "done" && (await fn.owedCents(ORG, "d1")) === 75000, "refunded in full: $750 back off the bill (owed again) and the $112.50 tip back off the crew's");
ST.charges[tipped.latest_charge].amount_refunded = 20000;
await hook(chargeEvent(tipped));
d1d = doc("jobs/d1");
ok(d1d.payments["rf_" + tipped.id].amt === -200 && !d1d.payments["rt_" + tipped.id] && (await fn.owedCents(ORG, "d1")) === 20000, "a $200 refund comes off the bill's part, and the crew keeps the tip");

/* ---------- the office's pay link never hands out her page ---------- */
DB.members.push({ org_id: ORG, user_id: "u-owner", role: "owner", staff: "Owner" });
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "d1", kind: "bill", amount: 20000, tip: 1000 });
const mine = DB.pay_links.find((l) => l.session_id === r.body.url.split("/").pop());
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "d1", amount: 200 });
const office = DB.pay_links.find((l) => r.body.url && l.token === r.body.url.split("/p/")[1]);
ok(r.body.ok && office && office.token !== mine.token && office.created_by !== fn.CUST_BY, "the office's own link for the same $200 is a new one, not her page with her tip");
ok(DB.pay_links.find((l) => l.token === mine.token).status === "expired", "and replaces hers, so the bill can't be paid twice");

/* ---------- back from Stripe, the review page, and her profile ---------- */
r = await app("tok-priya", { action: "cust_check", org: ORG, jobId: "d1" });
ok(r.body.ok, "back from Stripe's page, the move is brought up to date");
r = await app("tok-priya", { action: "cust_reviewed", org: ORG, jobId: "d1", how: "went" });
ok(r.body.ok && doc("jobs/d1").cust.reviewAt > 0 && logs("d1").indexOf("The customer app took them to the review page") >= 0, "the app took her to the review page: written down once");
r = await app("tok-priya", { action: "cust_reviewed", org: ORG, jobId: "d1", how: "not now" });
ok(logs("d1").filter((x) => /review/.test(x)).length === 1, "and only once");
r = await app("tok-priya", { action: "cust_profile", name: "Priya N. Nair", phone: "512-555-0199" });
ok(r.body.ok && r.body.changed === 4 && doc("jobs/q1").d.phone === "512-555-0199" && doc("jobs/q2").d.phone === "512-555-0199" && doc("jobs/b1").d.name === "Priya N. Nair" && doc("jobs/d1").d.phone === "512-555-0142" && doc("jobs/z1", ORG2).d.phone === "512-555-0199", "her new phone goes on her open moves (not the finished one), in both companies");
ok(doc("jobs/o1").d.phone === "512-555-0142", "and on nobody else's");
r = await app("tok-priya", { action: "cust_profile", name: "", phone: "" });
ok(!r.body.ok && /Put in your name/.test(r.body.message), "a profile needs a name");

/* ---------- the office texts a customer the app ---------- */
USERS["tok-kim"] = { id: "u-kim", email: "kim@acemoving.com", email_confirmed_at: "2026-10-01T00:00:00Z" };
DB.members.push({ org_id: ORG, user_id: "u-kim", role: "crew", staff: "Kim" });
r = await app("tok-kim", { action: "invite_app", org: ORG, jobId: "b1", url: "https://mischief503.github.io/MoveCrew/" });
ok(r.status === 403, "the crew don't text customers the app");
const before2 = sent.length;
r = await app("tok-owner", { action: "invite_app", org: ORG, jobId: "b1", url: "https://appassets.androidplatform.net/assets/index.html" });
ok(!r.body.ok && sent.length === before2, "never the Android app's own page");
r = await app("tok-owner", { action: "invite_app", org: ORG, jobId: "b1", url: "https://mischief503.github.io/MoveCrew/#x" });
const inv = sent[sent.length - 1];
ok(r.body.ok && sent.length === before2 + 1 && inv.To === "+15125550199" && /^Ace Moving: Hi Priya, your move is in the MoveCrew app: https:\/\/mischief503\.github\.io\/MoveCrew\/ Sign in with PRIYANAIR@gmail\.com to see it, book, sign and pay\./.test(inv.Body), "the owner texts Priya the app, from the company line: " + inv.Body);
r = await app("tok-owner", { action: "invite_app", org: ORG, jobId: "b1", url: "https://mischief503.github.io/MoveCrew/" });
ok(!r.body.ok && /a moment ago/.test(r.body.message) && sent.length === before2 + 1, "not twice in a row");
putDoc(ORG, "jobs/n1", job("n1", { d: { ...job("x").d, email: "" } }));
r = await app("tok-owner", { action: "invite_app", org: ORG, jobId: "n1", url: "https://mischief503.github.io/MoveCrew/" });
ok(!r.body.ok && /Put the customer's email on the job first/.test(r.body.message), "a job with no email: put it on first");

/* ---------- where Stripe sends her back ---------- */
ok(fn.custBack("https://mischief503.github.io/MoveCrew/#x", "d1") === "https://mischief503.github.io/MoveCrew/?paid=d1" && /\/pay\/done$/.test(fn.custBack("https://appassets.androidplatform.net/assets/index.html", "d1")) && /\/pay\/done$/.test(fn.custBack("javascript:alert(1)", "d1")), "back to the web page she paid from; never the Android app's own page, nor anything that isn't https");

/* ---------- a bigger crew: signed in the customer app until loading starts (Richie, Oct 29) ---------- */
settings.rates = { r2: 140, r3: 195, r4: 250 };
putDoc(ORG, "org/settings", settings);
const bq = { ...job("x").quote, kind: "local", rate: 195, crew: 3 };
putDoc(ORG, "jobs/bc1", job("bc1", { status: "booked", d: { ...job("x").d, email: "priyanair@gmail.com", time: "07:00" }, quote: bq, assign: { truckId: "t26", crew: ["Marcus", "Kim", "Dee", "Luis"] } }));
ok(fn.crewMostOf(doc("jobs/bc1")) === 4 && fn.crewRateOf(settings, doc("jobs/bc1"), 4) === 250 && fn.crewRateOf(settings, doc("jobs/bc1"), 3) === 195, "4 movers on a 3-man move: $250/hr for 4 (the quote's rate plus the rate card's difference)");
r = await app("tok-priya", { action: "cust_list" });
let bc = (r.body.moves || []).find((m: any) => m.id === "bc1"), cf = bc && bc.forms[0];
ok(cf && cf.id === "crew:4" && cf.kind === "crew" && cf.n === 4 && cf.rate === 250 && cf.qc === 3 && cf.qrate === 195 && cf.ahead === true && cf.signed === null && !/Kim|Dee|Luis/.test(JSON.stringify(bc)), "her copy: the bigger crew first among the forms to sign, with the movers and the rate, and none of their names");
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "bc1", formId: "crew:3", name: "Priya Nair", sig: SIG });
ok(!r.body.ok && r.body.message === "Your crew changed. Check it and sign again.", "a signature for a crew it isn't now is refused: " + r.body.message);
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "bc1", formId: "crew:4", name: "Priya Nair", sig: "data:image/png;base64,xx" });
ok(!r.body.ok && /didn't come through/.test(r.body.message), "no signature, nothing kept");
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "bc1", formId: "crew:4", name: "  Priya   Nair ", sig: SIG });
const csg: any = Object.values(doc("jobs/bc1").signed || {}).find((x: any) => x.formId === "crew:4") || {};
ok(r.body.ok && csg.n === 4 && csg.rate === 250 && csg.ahead === true && csg.by === "customer" && csg.name === "Priya Nair" && csg.title === "Bigger crew: 4 movers" && csg.sig === SIG && logs("bc1").indexOf("Signed ahead in the customer app: Bigger crew: 4 movers at $250/hr (Priya Nair)") >= 0, "signed: kept with the job's forms, as the crew lead's phone keeps it, and the activity says so");
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "bc1", formId: "crew:4", name: "Priya Nair", sig: SIG });
ok(r.body.ok && Object.values(doc("jobs/bc1").signed || {}).filter((x: any) => x.formId === "crew:4").length === 1, "signing again changes nothing");
r = await app("tok-priya", { action: "cust_list" });
bc = r.body.moves.find((m: any) => m.id === "bc1"); cf = bc.forms[0];
ok(cf.id === "crew:4" && cf.signed && cf.signed.name === "Priya Nair" && cf.signed.ahead === true, "her copy: signed");
// moving today, the crew on the way: still hers until loading starts; then the crew lead's
putDoc(ORG, "jobs/bc2", job("bc2", { status: "active", crewAsk: 1, startedAt: Date.now() - 20 * 60e3, phases: {}, d: { ...job("x").d, email: "priyanair@gmail.com", moveDate: new Date().toISOString().slice(0, 10) }, quote: bq, assign: { truckId: "t26", crew: ["Marcus", "Kim", "Dee", "Luis"] } }));
r = await app("tok-priya", { action: "cust_list" });
ok((r.body.moves.find((m: any) => m.id === "bc2").forms[0] || {}).id === "crew:4", "on the way: hers to sign");
const bc2 = doc("jobs/bc2"); bc2.phases = { loadStart: Date.now() }; putDoc(ORG, "jobs/bc2", bc2);
r = await app("tok-priya", { action: "cust_list" });
ok(!(r.body.moves.find((m: any) => m.id === "bc2").forms || []).some((f: any) => f.kind === "crew"), "loading started: not in her copy");
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "bc2", formId: "crew:4", name: "Priya Nair", sig: SIG });
ok(!r.body.ok && r.body.message === "Your crew lead has you sign for it on their phone.", "and not signed here: " + r.body.message);
bc2.phases = {}; putDoc(ORG, "jobs/bc2", bc2);
settings.opt = { ...(settings.opt || {}), forms: false }; putDoc(ORG, "org/settings", settings);
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "bc2", formId: "crew:4", name: "Priya Nair", sig: SIG });
ok(r.body.ok && Object.values(doc("jobs/bc2").signed || {}).some((x: any) => x.formId === "crew:4"), "before loading it's hers, and the forms switch doesn't change that (it's the bigger crew's own switch)");
settings.opt = { ...settings.opt, forms: true, crewSign: false }; putDoc(ORG, "org/settings", settings);
putDoc(ORG, "jobs/bc3", job("bc3", { status: "booked", d: { ...job("x").d, email: "priyanair@gmail.com", time: "07:00" }, quote: bq, assign: { truckId: "t26", crew: ["Marcus", "Kim", "Dee", "Luis"] } }));
r = await app("tok-priya", { action: "cust_list" });
ok(!(r.body.moves.find((m: any) => m.id === "bc3").forms || []).some((f: any) => f.kind === "crew"), "Options › Customer signs for a bigger crew off: nothing to sign");
r = await app("tok-priya", { action: "cust_sign", org: ORG, jobId: "bc3", formId: "crew:4", name: "Priya Nair", sig: SIG });
ok(!r.body.ok && r.body.message === "There's no bigger crew to sign for now.", "and nothing taken: " + r.body.message);
delete settings.opt.crewSign; putDoc(ORG, "org/settings", settings);
putDoc(ORG, "jobs/bc4", job("bc4", { status: "booked", d: { ...job("x").d, email: "priyanair@gmail.com", time: "07:00" }, quote: { ...bq, flat: true }, assign: { truckId: "t26", crew: ["Marcus", "Kim", "Dee", "Luis"] } }));
putDoc(ORG, "jobs/bc5", job("bc5", { status: "booked", d: { ...job("x").d, email: "priyanair@gmail.com", time: "07:00" }, quote: bq, assign: { truckId: "t26", crew: ["Marcus", "Kim", "Dee"] } }));
r = await app("tok-priya", { action: "cust_list" });
ok(!(r.body.moves.find((m: any) => m.id === "bc4").forms || []).some((f: any) => f.kind === "crew") && !(r.body.moves.find((m: any) => m.id === "bc5").forms || []).some((f: any) => f.kind === "crew"), "a flat price, or the crew as quoted: nothing to sign");

/* ---------- Book another move (Richie, Nov 7) ---------- */
// "the customer should see who their moving service was done by and should have a way to book another move . Then they
// can enter their items and summit to the company . The date can just be the range of days they can move . Then the
// company can contact them back to confirm the booking"
const dayN = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
r = await app("tok-priya", { action: "cust_list" });
const coAce = (r.body.companies || []).find((c: any) => c.org === ORG), coBlue = (r.body.companies || []).find((c: any) => c.org === ORG2);
ok(r.body.companies.length === 2 && coAce.name === "Ace Moving" && coAce.phone === "+15125550000" && coBlue.name === "Blue Van Co" && coBlue.phone === "", "each company she has moved with, and its line to call or text");
const sofaIt = coAce.catalog.find((i: any) => i.id === "sofa3");
ok(sofaIt && sofaIt.name === "Sofa (3-seat)" && sofaIt.cat === "Living room" && Object.keys(sofaIt).sort().join() === "cat,id,name" && coAce.catalog.length === fn.priceSettings(settings).catalog.length,
  "with its list of things to move, by room (names only, not the sizes its prices come from)");
const reqOf = (over: any = {}) => ({ action: "cust_request", org: ORG, jobId: "d1", from: "77 Ridge Rd", to: "2210 Lakeview Dr, Austin", d1: dayN(14), d2: dayN(21),
  items: { sofa3: 1, bedq: 2, dresser: 1 }, note: "Second floor, no elevator.", name: "Priya Nair", phone: "512-555-0144", ...over });
const jobCount = () => DB.docs.filter((x) => x.collection === "jobs").length;
const jobsAtStart = jobCount();
r = await app("tok-sam", reqOf());
ok(r.status === 404, "Sam can't ask for a move from Priya's");
r = await app("tok-priya", reqOf({ jobId: "o1" }));
ok(r.status === 404, "nor Priya from someone else's");
for (const [over, want] of [
  [{ from: "  " }, "Put in the pickup address."],
  [{ to: "" }, "Put in the drop-off address."],
  [{ d1: "soon" }, "Pick the days you can move."],
  [{ d1: dayN(-1) }, "The first day can't be in the past."],
  [{ d1: dayN(21), d2: dayN(14) }, "The last day comes after the first."],
  [{ d2: dayN(14 + 91) }, "Pick days within three months of each other."],
  [{ d1: dayN(370), d2: dayN(372) }, "Pick days within the next year."],
  [{ items: {} }, "Tap + on at least one thing that's moving."],
  [{ items: { "x-grand-piano": 2, sofa3: 0 } }, "Tap + on at least one thing that's moving."],
  [{ name: " " }, "Put in your name."],
  [{ phone: "555-0144" }, "Put in a phone number they can reach you at."],
] as [any, string][]) {
  r = await app("tok-priya", reqOf(over));
  ok(!r.body.ok && r.body.message === want, "turned back, saying what to fix: " + want);
}
ok(jobCount() === jobsAtStart, "none of that made a job");
const sentReq = sent.length;
r = await app("tok-priya", reqOf({ items: { sofa3: 1, bedq: 2, "x-grand-piano": 1, dresser: 1, tvstand: 150 } }));
const rqId = r.body.jobId, rq = doc("jobs/" + rqId);
ok(r.body.ok && /^r[A-Za-z0-9]{14}$/.test(rqId) && rq && jobCount() === jobsAtStart + 1, "she asks Ace Moving for another move: " + rqId);
ok(rq.status === "lead" && rq.d.source === "Customer app" && rq.d.moveDate === "" && rq.d.time === "" && rq.d.name === "Priya Nair" && rq.d.phone === "512-555-0144" && rq.d.email === "priyanair@googlemail.com" &&
  rq.d.from === "77 Ridge Rd" && rq.d.to === "2210 Lakeview Dr, Austin" && rq.d.notes === "From the customer: Second floor, no elevator." && rq.assign.crew.length === 0 && !rq.test,
  "a lead in the office's list: her name and phone, the addresses, the email on her move (so it's hers in the app), no day yet");
ok(rq.req.by === "customer" && rq.req.key === "priyanair@gmail.com" && rq.req.from === dayN(14) && rq.req.to === dayN(21) && rq.req.note === "Second floor, no elevator." && rq.req.at > 0 && !rq.req.quotedAt, "the days she can move, kept as her request");
const rqItems = Object.fromEntries(rq.d.items.map((x: any) => [x.id, x.q]));
ok(JSON.stringify(rqItems) === JSON.stringify({ sofa3: 1, bedq: 2, dresser: 1, tvstand: 99 }) && rq.items.length === 4 && rq.items.find((x: any) => x.id === "bedq").qty === 2 && rq.items.find((x: any) => x.id === "bedq").name === "Queen bed (frame + mattress)",
  "what's moving: the company's own things only, at most 99 of one: " + JSON.stringify(rqItems));
const rqPrice = fn.priceCalc({ ...rq.d, items: rqItems }, fn.priceSettings(settings));
ok(rq.quote && rq.quote.total > 0 && rq.quote.total === rqPrice.total && rq.quote.crew === rqPrice.crew, "priced the way the app prices it (" + rq.quote.total + "), for the office to firm up when they call");
const rqRange = fn.fmtDay(dayN(14)) + " to " + fn.fmtDay(dayN(21));
ok(logs(rqId).indexOf("Move request from the customer app: can move " + rqRange) >= 0, "its history says what she asked");
const rqTexts = sent.slice(sentReq);
ok(rqTexts.length === 2 && rqTexts.every((t) => t.Body === "Ace Moving: Priya Nair asked for another move in the customer app, any day " + rqRange + ". Call them at 512-555-0144 to set it up in MoveCrew.") && rqTexts.map((t) => t.To).sort().join() === "+15125550100,+15125550199",
  "the office is texted to call her back: " + (rqTexts[0] || {}).Body);
r = await app("tok-priya", { action: "cust_list" });
let rqm = r.body.moves.find((m: any) => m.id === rqId);
ok(rqm && rqm.status === "lead" && rqm.company === "Ace Moving" && rqm.req && rqm.req.from === dayN(14) && rqm.req.to === dayN(21) && rqm.req.note === "Second floor, no elevator." && rqm.req.quoted === false && !("key" in rqm.req) && rqm.items.length === 4,
  "her moves show the request, waiting for their call");
const rqDoc = doc("jobs/" + rqId); rqDoc.req.quotedAt = Date.now(); rqDoc.status = "quoted"; rqDoc.d.moveDate = dayN(15); putDoc(ORG, "jobs/" + rqId, rqDoc);
r = await app("tok-priya", { action: "cust_list" });
rqm = r.body.moves.find((m: any) => m.id === rqId);
ok(rqm.req.quoted === true && rqm.status === "quoted" && rqm.d.moveDate === dayN(15), "once the office makes the quote, her copy says so");
// Options › Texts › Move requests off: no text
settings.comms = { alerts: { custReq: false } }; putDoc(ORG, "org/settings", settings);
const sentOff = sent.length;
r = await app("tok-priya", reqOf({ jobId: "b1", d1: dayN(30), d2: dayN(30) }));
ok(r.body.ok && sent.length === sentOff && logs(r.body.jobId).indexOf("Move request from the customer app: can move " + fn.fmtDay(dayN(30))) >= 0, "the office's texts for it switched off: taken, not texted (one day is fine too)");
delete settings.comms; putDoc(ORG, "org/settings", settings);
// from a test move: a test job, and nobody texted
putDoc(ORG, "jobs/tm1", job("tm1", { status: "paid", test: true, d: { ...job("x").d, email: "priyanair@gmail.com", moveDate: past } }));
const sentTest = sent.length;
r = await app("tok-priya", reqOf({ jobId: "tm1" }));
ok(r.body.ok && doc("jobs/" + r.body.jobId).test === true && sent.length === sentTest, "asked from a test move: a test job, and nobody's texted");
const sentMany = sent.length, jobsMany = jobCount();
r = await app("tok-priya", reqOf());
ok(!r.body.ok && r.body.message === "Ace Moving has your requests from today. They'll call or text you." && sent.length === sentMany && jobCount() === jobsMany, "a fourth the same day isn't taken: a stuck button doesn't flood the office");
const sentBlue = sent.length;
r = await app("tok-priya", reqOf({ org: ORG2, jobId: "z1" }));
ok(r.body.ok && doc("jobs/" + r.body.jobId, ORG2).status === "lead" && doc("jobs/" + r.body.jobId, ORG2).d.source === "Customer app" && sent.length === sentBlue, "the other company takes hers too (its own count), with no company line to text from");

/* ---------- a labor-only job billed on an invoice, and a packing day (batch 9, Nov 21) ---------- */
putDoc(ORG, "jobs/lb1", job("lb1", { status: "done", d: { ...job("x").d, email: "priyanair@gmail.com", moveDate: past, jobType: "labor", laborKind: "unload", invoice: true, terms: "15", billTo: "Nair Design LLC" },
  quote: { total: 585, deposit: 0, crew: 3, hours: 3, nTrucks: 0, truckId: "", nte: 675, flat: false, lines: [{ label: "3 movers, 3 hr at $195/hr", amt: 585 }] }, inv: { no: 1004, at: "2026-11-02" },
  signed: { s1: { id: "s1", formId: "f_deliv" }, s2: { id: "s2", formId: "f_agree" }, s3: { id: "s3", formId: "f_scan" } } }));
putDoc(ORG, "jobs/pk1", job("pk1", { status: "quoted", d: { ...job("x").d, email: "priyanair@gmail.com", jobType: "packing", packFor: "b1" }, quote: { total: 740, deposit: 185, crew: 2, hours: 4, nTrucks: 0, nte: 855, flat: false, lines: [] } }));
r = await app("tok-priya", { action: "cust_list" });
const lb = r.body.moves.find((m: any) => m.id === "lb1"), pk = r.body.moves.find((m: any) => m.id === "pk1"), qq = r.body.moves.find((m: any) => m.id === "q1");
ok(lb && lb.type === "labor" && lb.labor === "unload" && lb.quote.trucks === 0 && lb.inv && lb.inv.no === 1004 && lb.inv.terms === 15 && lb.inv.due === "2026-11-17" && lb.bill.due === 585 && !/Nair Design/.test(JSON.stringify(lb.d)),
  "a labor-only job billed on an invoice: unloading only, no truck, invoice 1004, Net 15, due Nov 17");
ok(pk && pk.type === "packing" && pk.labor === "" && pk.inv === null && pk.quote.trucks === 0 && qq.type === "" && qq.inv === null && qq.quote.trucks === 1, "a packing day says so; a move is as before");
ok(fn.custKind({ d: { invoice: true } }).inv.terms === 30 && fn.custKind({ d: { invoice: true } }).inv.due === "" && fn.custKind({ d: { jobType: "storage" } }).type === "", "terms start at Net 30; no due date before it's done; only the kinds there are");
/* ---------- a move over more than one day (batch 10, Nov 22) ---------- */
putDoc(ORG, "jobs/md1", job("md1", { status: "booked", d: { ...job("x").d, email: "priyanair@gmail.com", days: [{ date: "2026-12-02", time: "09:00" }, { date: "", time: "" }, { date: "nope" }] } }));
r = await app("tok-priya", { action: "cust_list" });
const md = r.body.moves.find((m: any) => m.id === "md1");
ok(md && JSON.stringify(md.d.days) === JSON.stringify([{ date: "2026-12-02", time: "09:00" }]) && qq.d && Array.isArray(r.body.moves.find((m: any) => m.id === "q1").d.days) && r.body.moves.find((m: any) => m.id === "q1").d.days.length === 0,
  "a move over two days: her copy has day 2 (and only the days with a date); a one-day move has none");
/* ---------- damage reported in the customer app (batch 11, Nov 22) ---------- */
r = await app("tok-priya", { action: "cust_claim", org: ORG, jobId: "q1", item: "Dresser", what: "Scratched" });
ok(!r.body.ok && /once your move is done/.test(r.body.message), "not before the move is done: " + r.body.message);
r = await app("tok-priya", { action: "cust_claim", org: ORG, jobId: "d1", item: "", what: "Scratched" });
ok(!r.body.ok && r.body.message === "Say what was damaged.", "it needs what was damaged");
const sentClaim = sent.length;
r = await app("tok-priya", { action: "cust_claim", org: ORG, jobId: "d1", item: "  Dresser   (6-drawer) ", what: "Top scratched when they unloaded it.", amt: 250 });
const d1c = Object.values(doc("jobs/d1").claims || {}) as any[];
ok(r.body.ok && d1c.length === 1 && d1c[0].item === "Dresser (6-drawer)" && d1c[0].amt === 250 && d1c[0].from === "customer" && d1c[0].status === "open" && d1c[0].by === "Priya Nair" && logs("d1").indexOf("Damage claim from the customer app: Dresser (6-drawer), $250.00 claimed") >= 0,
  "a claim from the customer on the moved job, in its activity");
ok(sent.length > sentClaim && /reported damage in the customer app: Dresser \(6-drawer\), about \$250\.00/.test(sent[sent.length - 1].Body), "the office is texted: " + ((sent[sent.length - 1] || {}).Body || ""));
r = await app("tok-priya", { action: "cust_list" });
const d1m = r.body.moves.find((m: any) => m.id === "d1");
ok(d1m.claimsOn === true && d1m.claims.length === 1 && d1m.claims[0].status === "open" && !("by" in d1m.claims[0]), "her copy shows it, without who on the office side");
r = await app("tok-sam", { action: "cust_claim", org: ORG, jobId: "d1", item: "Lamp", what: "Broken" });
ok(r.status === 404 && (Object.values(doc("jobs/d1").claims || {}) as any[]).length === 1, "Sam can't report damage on Priya's move");
const old = doc("jobs/d1"); old.d.moveDate = "2026-01-02"; putDoc(ORG, "jobs/d1", old);
r = await app("tok-priya", { action: "cust_claim", org: ORG, jobId: "d1", item: "Lamp", what: "Broken" });
ok(!r.body.ok && /more than 30 days/.test(r.body.message), "more than 30 days after the move: " + r.body.message);
/* ---------- a long-distance move (batch 12, Nov 22) ---------- */
ok(fn.addrState("4410 N 24th St, Phoenix, AZ 85016") === "AZ" && fn.addrState("Austin, TX") === "TX" && fn.addrState("1 Main St, Portland, OR 97201, USA") === "OR" && fn.addrState("Portland") === "",
  "the state at the end of an address");
const ldq = { kind: "long", total: 5000, deposit: 0, crew: 3, hours: 8, nTrucks: 1, truckId: "t26", nte: 0, flat: false, lines: [{ label: "Line haul: 7,000 lb at $70 per 100 lb, 1,000 mi", amt: 5000 }],
  ld: { est: "nb", lbs: 7000, bill: 7000, min: 2000, rate: 70, fuel: 0, miles: 1000, cap: 5500 } };
putDoc(ORG, "jobs/ld1", job("ld1", { status: "done", d: { ...job("x").d, email: "priyanair@gmail.com", moveDate: past, from: "1 Main St, Portland, OR 97201", to: "2 Elm St, Phoenix, AZ 85016",
  ld: { est: "nb", w0: "2026-11-05", w1: "2026-11-10", day: "2026-11-06", crew: true }, days: [{ date: "2026-11-06", time: "08:00", ld: "deliver", set: true, back: 2, crew: true }] },
  quote: ldq, wt: { net: 9000, tare: 26000, gross: 35000 }, extras: { weight: { id: "weight", label: "By the weight: 9,000 lb net (estimated 7,000 lb)", amt: 1400, ts: 1 }, x1: { id: "x1", label: "Stairs", amt: 100, ts: 2 } },
  signed: { s1: { id: "s1", formId: "f_deliv" }, s2: { id: "s2", formId: "f_agree" }, s3: { id: "s3", formId: "f_scan" } } }));
r = await app("tok-priya", { action: "cust_list" });
const ldm = r.body.moves.find((m: any) => m.id === "ld1"), q1m = r.body.moves.find((m: any) => m.id === "q1");
ok(ldm && ldm.ldInfo && ldm.ldInfo.est === "nb" && ldm.ldInfo.net === 9000 && ldm.ldInfo.lbs === 7000 && ldm.ldInfo.inter === true && ldm.ldInfo.day === "2026-11-06" && ldm.ldInfo.w0 === "2026-11-05" && ldm.ldInfo.cap === 5500,
  "her copy of a long-distance move: non-binding, weighed 9,000 lb, interstate, delivered Nov 6");
ok(ldm.bill.total === 6500 && ldm.bill.due === 6500 && ldm.bill.now === 5600 && q1m.ldInfo === null && q1m.bill.now === q1m.bill.due,
  "at delivery she owes at most 110% of the estimate plus the stairs ($5,600 of $6,500); another move owes what's due");
const ldj = doc("jobs/ld1");
ok(fn.ldNowC(ldj, 650000, 0) === 560000 && fn.ldNowC(ldj, 90000, 560000) === 90000 && fn.ldNowC(ldj, 50000, 0) === 50000 && fn.ldNowC({ quote: { kind: "long", total: 5000, flat: true, ld: { est: "b" } } }, 600000, 0) === 600000,
  "what's due now: the 110% part, then the rest once that's paid; a bill inside it, or a binding one, all of it");
DB.docs = DB.docs.filter((x) => x.path !== "jobs/lb1" && x.path !== "jobs/pk1" && x.path !== "jobs/md1" && x.path !== "jobs/ld1");

/* ---------- a storage account (batch 13, Nov 22) ---------- */
const todayUtc = new Date().toISOString().slice(0, 10);
ok(fn.stoNextC("2026-01-31", "2026-02-28") === "2026-03-28" && fn.stoNextC("2026-12-02", "2026-12-02") === "2027-01-02" && fn.stoNextC("2026-12-02", "2026-12-01") === "2026-12-02" && fn.stoNextC("", "2026-12-01") === "",
  "the next storage bill: that day each month, the 28th at the latest, over the new year");
settings.sto = { units: [{ id: "v1", name: "Vault 1" }, { id: "v2", name: "Unit #2", size: "5x7x8 ft", rate: 150 }, { id: "v3", name: "Unit #3", size: "10x10 ft", rate: 200 }], rate: 150, fee: 0, addr: "9 Dock Rd" };
putDoc(ORG, "org/settings", settings);
const stoStart = "2026-09-02";
putDoc(ORG, "jobs/st1", job("st1", { status: "storage", d: { name: "Priya Nair", phone: "512-555-0142", email: "priyanair@gmail.com", moveDate: "", time: "", from: "9 Dock Rd", to: "", jobType: "storage",
    sto: { vaults: ["v1", "v2"], rate: 150, start: stoStart, since: "2026-09-01", from: "d1", out: "", outJob: "" } },
  quote: { total: 0, deposit: 0, crew: 0, hours: 0, nTrucks: 0, nte: 0, flat: true, kind: "storage", lines: [] }, costs: {}, crewNotes: {},
  extras: { "sm_2026-09-02": { id: "sm_2026-09-02", label: "Storage Sep 2 to Oct 1: 2 vaults at $150", amt: 300, ts: 1, sto: { from: "2026-09-02", to: "2026-10-01", n: 2, rate: 150 } },
    "sm_2026-10-02": { id: "sm_2026-10-02", label: "Storage Oct 2 to Nov 1: 2 vaults at $150", amt: 300, ts: 2, sto: { from: "2026-10-02", to: "2026-11-01", n: 2, rate: 150 } } },
  payments: { p1: { id: "p1", amt: 300, method: "Cash", date: "2026-09-03", ts: 3 } } }));
r = await app("tok-priya", { action: "cust_list" });
const stm = r.body.moves.find((m: any) => m.id === "st1");
ok(stm && stm.status === "storage" && stm.sto && stm.sto.n === 2 && stm.sto.names === "Unit #1, Unit #2" && stm.sto.monthly === 300 && stm.sto.rate === 150 && stm.sto.units[1].size === "5x7x8 ft" && stm.sto.units[0].price === 150 && stm.sto.since === "2026-09-01" && stm.sto.start === stoStart && stm.sto.day === 2 && stm.sto.addr === "9 Dock Rd",
  "her storage account is in her app: Unit #1 (the first version's Vault 1) and Unit #2, $300 a month (from before unit prices, $150 each), at the warehouse");
const stP = job("st2", { status: "storage", d: { name: "Priya Nair", phone: "512-555-0142", email: "priyanair@gmail.com", moveDate: "", time: "", from: "9 Dock Rd", to: "", jobType: "storage",
    sto: { vaults: ["v2", "v3"], prices: { v3: 180 }, start: stoStart, since: stoStart, from: "", out: "", outJob: "" } },
  quote: { total: 0, deposit: 0, crew: 0, hours: 0, nTrucks: 0, nte: 0, flat: true, kind: "storage", lines: [] }, costs: {}, crewNotes: {}, extras: {}, payments: {} });
const cpP = fn.custSto(settings, stP);
ok(cpP.monthly === 330 && cpP.units[0].name === "Unit #2" && cpP.units[0].price === 150 && cpP.units[1].size === "10x10 ft" && cpP.units[1].price === 180,
  "each unit at its price: Unit #3 kept at $180 for her (it's $200 now), Unit #2 at its $150: $330 a month");
ok(stm.sto.bills.length === 2 && stm.sto.bills[0].from === "2026-09-02" && stm.sto.bills[1].to === "2026-11-01" && stm.sto.next === fn.stoNextC(stoStart, todayUtc) && stm.bill.total === 600 && stm.bill.due === 300 && stm.forms.length === 0,
  "her copy: the bills, the next one (" + stm.sto.next + "), $300 owed, no forms");
ok(fn.custSto(settings, job("q9")) === null && r.body.moves.find((m: any) => m.id === "q1").sto === null, "a move has no storage part");
// a move into storage (batch 13d): before it goes in, the customer sees its units and a month
const tsJ = job("ts1", { status: "booked", d: { name: "Priya Nair", phone: "512-555-0142", email: "priyanair@gmail.com", moveDate: "2026-12-03", time: "08:00", from: "418 Oak St", to: "9 Dock Rd", toSto: true,
    stoPlan: { units: ["v1", "v3"], prices: { v1: 150, v3: 190 }, hand: false } } });
const tsP = fn.custStoPlan(settings, tsJ);
ok(tsP && tsP.monthly === 340 && tsP.units[0].name === "Unit #1" && tsP.units[1].name === "Unit #3" && tsP.units[1].size === "10x10 ft" && tsP.units[1].price === 190 && tsP.addr === "9 Dock Rd",
  "a move into storage: Unit #1 (the first version's Vault 1) and Unit #3 at the prices quoted, $340 a month, at the warehouse");
ok(fn.custStoPlan(settings, Object.assign({}, tsJ, { d: Object.assign({}, tsJ.d, { stoIn: { id: "sits1", words: "Unit #1, Unit #3" } }) })) === null &&
  fn.custStoPlan(settings, Object.assign({}, tsJ, { status: "lost" })) === null && fn.custStoPlan(settings, job("q9")) === null &&
  fn.custStoPlan(settings, Object.assign({}, tsJ, { d: Object.assign({}, tsJ.d, { jobType: "labor" }) })) === null && r.body.moves.find((m: any) => m.id === "q1").stoPlan === null,
  "not once it's in storage (its account shows instead), lost, a plain move or a labor job");
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "st1", kind: "bill", amount: 20000, tip: 0 });
ok(!r.body.ok && r.body.changed && /What's owed now is \$300\.00/.test(r.body.message), "paying storage: what's owed is the account's balance: " + r.body.message);
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "st1", kind: "bill", amount: 30000, tip: 1000 });
ok(!r.body.ok && /A tip goes on the bill after the move/.test(r.body.message), "no tip on storage");
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "st1", kind: "bill", amount: 30000, tip: 0 });
cs = ST.sessions[(r.body.url || "").split("/").pop()];
ok(r.body.ok && cs && cs.amount_total === 30000, "a Stripe page for the $300 she owes");
const stOut = doc("jobs/st1"); stOut.status = "done"; stOut.d.sto.out = todayUtc; putDoc(ORG, "jobs/st1", stOut);
r = await app("tok-priya", { action: "cust_pay", org: ORG, jobId: "st1", kind: "bill", amount: 30000, tip: 0 });
ok(r.body.ok && !/forms/.test(String(r.body.message || "")), "out of storage with $300 owed: she pays it, with no forms to sign first");
r = await app("tok-priya", { action: "cust_list" });
ok(r.body.moves.find((m: any) => m.id === "st1").sto.next === "" && r.body.moves.find((m: any) => m.id === "st1").sto.out === todayUtc, "out of storage: no next bill");
DB.docs = DB.docs.filter((x) => x.path !== "jobs/st1");

/* ---------- batch 25 (Dec 16): movers near the new home, and a thumbs up for a good customer ---------- */
{
  const ORG3 = "33333333-3333-3333-3333-333333333333", ORG4 = "44444444-4444-4444-4444-444444444444", ORG5 = "55555555-5555-5555-5555-555555555555";
  DB.orgs.push({ id: ORG3, name: "Hill Country Movers" }, { id: ORG4, name: "Quiet Movers" }, { id: ORG5, name: "Far Away Movers" });
  putDoc(ORG3, "org/settings", { company: "Hill Country Movers", opt: { suggestMe: true }, shopGeo: { lat: 29.8833, lon: -97.9414, addr: "1400 Hwy 123, San Marcos, TX" } });
  putDoc(ORG4, "org/settings", { company: "Quiet Movers", shopGeo: { lat: 29.99, lon: -97.88 } });                    // never asked to be suggested
  putDoc(ORG5, "org/settings", { company: "Far Away Movers", opt: { suggestMe: true }, shopGeo: { lat: 32.7767, lon: -96.797 } });   // Dallas
  DB.comm_lines.push({ org_id: ORG3, phone_number: "+15125557700", enabled: true });
  const d1row = DB.docs.find((x) => x.org_id === ORG && x.path === "jobs/d1"), d1was = clone(d1row.data);
  const setRow = DB.docs.find((x) => x.org_id === ORG && x.path === "org/settings"), setWas = clone(setRow.data);
  d1row.data.status = "done"; d1row.data.d.to = "120 Bunton Rd, Kyle, TX"; d1row.data.d.milesBack = "34";
  const KYLE = { lat: 29.9891, lon: -97.8772 };
  r = await app("tok-priya", { action: "cust_near", org: ORG, jobId: "d1", ...KYLE });
  const hc = r.body.near && r.body.near[0];
  ok(r.status === 200 && r.body.ok && r.body.far === true && r.body.near.length === 1 && hc.org === ORG3 && hc.name === "Hill Country Movers" && hc.miles === 8 && hc.phone === "+15125557700" &&
    hc.catalog.length === fn.priceSettings({}).catalog.length && Object.keys(hc.catalog[0]).sort().join() === "cat,id,name",
    "batch 25: 34 mi from Ace's shop (past 25), Priya sees the one mover near Kyle that asked to be suggested (8 mi), with its line and its list of things to move; not Quiet Movers (didn't ask), not Dallas (too far), not Ace");
  r = await app("tok-priya", { action: "cust_near", org: ORG, jobId: "d1" });
  ok(r.body.ok && r.body.far === true && r.body.near.length === 0, "no place for the new home: nothing to suggest");
  d1row.data.d.milesBack = "12";
  r = await app("tok-priya", { action: "cust_near", org: ORG, jobId: "d1", ...KYLE });
  ok(r.body.ok && r.body.far === false && r.body.near.length === 0, "a new home 12 mi from the shop: Ace still moves her, so nobody is suggested");
  setRow.data.suggestMi = 10;
  r = await app("tok-priya", { action: "cust_near", org: ORG, jobId: "d1", ...KYLE });
  ok(r.body.far === true && r.body.near.length === 1, "the company's own distance counts (10 mi): suggested again");
  setRow.data.opt = { ...(setRow.data.opt || {}), suggestOthers: false };
  r = await app("tok-priya", { action: "cust_near", org: ORG, jobId: "d1", ...KYLE });
  ok(r.body.ok && r.body.near.length === 0, "Ace switched off Show customers other MoveCrew movers: none");
  setRow.data = clone(setWas); d1row.data.d.milesBack = "34";
  r = await app("tok-sam", { action: "cust_near", org: ORG, jobId: "d1", ...KYLE });
  ok(r.status === 404, "Sam can't ask about Priya's move");
  r = await app("tok-priya", { action: "cust_near", org: ORG, jobId: "b1", ...KYLE });
  ok(r.body.ok && r.body.near.length === 0, "a move that isn't done yet suggests nobody");
  // she asks the suggested mover for a quote: a lead there, with her email so it shows in her app
  const before = DB.docs.filter((x) => x.org_id === ORG3 && x.collection === "jobs").length;
  r = await app("tok-priya", { ...reqOf({ from: "120 Bunton Rd, Kyle, TX", to: "8 Elm St, Buda, TX" }), to_org: ORG3 });
  const nl = DB.docs.find((x) => x.org_id === ORG3 && x.collection === "jobs" && x.doc_id === r.body.jobId);
  ok(r.body.ok && nl && DB.docs.filter((x) => x.org_id === ORG3 && x.collection === "jobs").length === before + 1 && nl.data.status === "lead" && nl.data.d.source === "MoveCrew customer app" &&
    nl.data.d.email === d1row.data.d.email && Object.values(nl.data.log).some((l: any) => /they moved near you/.test(l.ev)) && nl.data.req.by === "customer",
    "Ask for a quote: a lead at Hill Country Movers, from MoveCrew's customer app, with her email and the days she can move");
  ok(sent.some((m: any) => m.From === "+15125557700" && /found you in MoveCrew's customer app/.test(m.Body)) || !DB.docs.some((x) => x.org_id === ORG3 && x.path === "org/settings" && (x.data.office || []).length),
    "its office hears it from its own line when it has people to ring");
  r = await app("tok-priya", { ...reqOf(), to_org: ORG4 });
  ok(!r.body.ok && /isn't taking requests in the app/.test(r.body.message), "a mover that never asked to be suggested can't be sent one");
  r = await app("tok-priya", { action: "cust_list" });
  ok(r.body.moves.some((m: any) => m.org === ORG3) && r.body.companies.some((c: any) => c.org === ORG3), "her request to Hill Country Movers is in her app");
  ok(!JSON.stringify(r.body.moves).includes("thumb"), "her copy of her moves never carries a thumbs up");
  DB.docs = DB.docs.filter((x) => !(x.org_id === ORG3 && x.collection === "jobs"));
  d1row.data = d1was;

  // a thumbs up: the office sees how many a customer has, from every company, never which
  const T0 = Date.parse("2026-11-02T18:00:00Z"), T1 = Date.parse("2026-12-01T18:00:00Z");
  const q1pk = String(DB.docs.find((x) => x.org_id === ORG && x.path === "jobs/q1").data.d.phone).replace(/\D/g, "").slice(-10);   // her phone now (her profile changed it)
  putDoc(ORG2, "jobs/zt", job("zt", { status: "paid", d: { ...job("x").d, phone: "(" + q1pk.slice(0, 3) + ") " + q1pk.slice(3, 6) + "-" + q1pk.slice(6), email: "someone.else@example.com" }, thumb: { by: "Ray", at: T0, pk: q1pk, ek: "someoneelse@example.com" } }));
  putDoc(ORG, "jobs/dt", job("dt", { status: "paid", d: { ...job("x").d, phone: "", email: "Priya.Nair@gmail.com" }, thumb: { by: "Marcus", at: T1, pk: "", ek: "priyanair@gmail.com" } }));
  putDoc(ORG3, "jobs/tt", job("tt", { status: "paid", test: true, thumb: { by: "Test", at: T1 + 1, pk: q1pk, ek: "" } }));
  putDoc(ORG, "jobs/nn", job("nn", { d: { ...job("x").d, phone: "512-555-0999", email: "nobody@example.com" } }));
  r = await app("tok-owner", { action: "thumbs", org: ORG, jobIds: ["q1", "nn", "zz-not-there", "bad id!"] });
  ok(r.status === 200 && r.body.ok && r.body.thumbs.q1.n === 2 && r.body.thumbs.q1.last === T1 && r.body.thumbs.nn.n === 0 && r.body.thumbs["zz-not-there"].n === 0 && !("bad id!" in r.body.thumbs),
    "the office's count for Priya's quote: 2 thumbs up (Blue Van by her phone, Ace by her email), the last Dec 1; the test job doesn't count");
  ok(!JSON.stringify(r.body).includes("Blue Van") && !JSON.stringify(r.body).includes("Ray") && !JSON.stringify(r.body).includes(ORG2), "and never which company or crew gave them");
  r = await app("tok-owner", { action: "thumbs", org: ORG, jobIds: ["dt"] });
  ok(r.body.thumbs.dt.n === 0, "a job's own thumbs up isn't counted for it");
  r = await app("tok-kim", { action: "thumbs", org: ORG, jobIds: ["q1"] });
  ok(r.status === 403, "a crew member can't look customers up");
  setRow.data.opt = { ...(setRow.data.opt || {}), thumbs: false };
  r = await app("tok-owner", { action: "thumbs", org: ORG, jobIds: ["q1"] });
  ok(r.body.ok && Object.keys(r.body.thumbs).length === 0, "Thumbs up for good customers off: no counts");
  setRow.data = clone(setWas);
  DB.docs = DB.docs.filter((x) => ["jobs/zt", "jobs/dt", "jobs/tt", "jobs/nn"].indexOf(x.path) < 0);
}

/* ---------- batch 26 (Dec 16): Find another mover, in Book another move ---------- */
{
  const ORG3 = "33333333-3333-3333-3333-333333333333", ORG5 = "55555555-5555-5555-5555-555555555555";   // batch 25's movers: Hill Country (listed, San Marcos), Far Away (listed, Dallas); Quiet Movers isn't listed
  const setRow = DB.docs.find((x) => x.org_id === ORG && x.path === "org/settings"), setWas = clone(setRow.data);
  const hcRow = DB.docs.find((x) => x.org_id === ORG3 && x.path === "org/settings"), hcWas = clone(hcRow.data);
  const KYLE = { lat: 29.9891, lon: -97.8772 };
  r = await app("tok-priya", { action: "cust_list" });
  ok(r.body.companies.find((c: any) => c.org === ORG).others === true, "batch 26: her app hears that Ace shows customers other movers, so Book another move has Find another mover");
  r = await app("tok-priya", { action: "cust_movers", org: ORG, jobId: "d1", ...KYLE });
  const m0 = r.body.movers && r.body.movers[0];
  ok(r.status === 200 && r.body.ok && r.body.movers.length === 1 && m0.org === ORG3 && m0.name === "Hill Country Movers" && m0.miles === 8 && m0.town === "San Marcos" && m0.phone === "+15125557700" &&
    m0.catalog.length === fn.priceSettings({}).catalog.length, "no words: the listed movers within 60 mi of her pickup, with the miles, the town, the line and its items (not Quiet Movers, not Dallas, not Ace)");
  r = await app("tok-priya", { action: "cust_movers", org: ORG, jobId: "d1", ...KYLE, q: "  FAR   away " });
  ok(r.body.ok && r.body.movers.length === 1 && r.body.movers[0].org === ORG5 && r.body.movers[0].miles > 150, "words find a listed mover by name anywhere (any case, extra spaces), with how far it is: " + (r.body.movers[0] || {}).miles + " mi");
  r = await app("tok-priya", { action: "cust_movers", org: ORG, jobId: "d1", q: "san marcos" });
  ok(r.body.ok && r.body.movers.length === 1 && r.body.movers[0].org === ORG3 && r.body.movers[0].miles === null, "a town finds the listed movers whose shop is there; with no place for her pickup, no miles");
  r = await app("tok-priya", { action: "cust_movers", org: ORG, jobId: "d1", ...KYLE, q: "quiet" });
  ok(r.body.ok && r.body.movers.length === 0, "a mover that never asked to be listed isn't found, even by its name");
  r = await app("tok-priya", { action: "cust_movers", org: ORG, jobId: "d1" });
  ok(r.body.ok && r.body.movers.length === 0, "no place and no words: nothing");
  setRow.data.opt = { ...(setRow.data.opt || {}), suggestMe: true }; setRow.data.shopGeo = { lat: 30.2672, lon: -97.7431, addr: "1 Congress Ave, Austin, TX" };
  r = await app("tok-priya", { action: "cust_movers", org: ORG, jobId: "d1", ...KYLE, q: "a" });
  ok(r.body.ok && r.body.movers.length >= 2 && !r.body.movers.some((x: any) => x.org === ORG) && r.body.movers[0].org === ORG3, "never her own company, even when it's listed; nearest first");
  setRow.data = clone(setWas);
  setRow.data.opt = { ...(setRow.data.opt || {}), suggestOthers: false };
  r = await app("tok-priya", { action: "cust_movers", org: ORG, jobId: "d1", ...KYLE });
  ok(r.body.ok && r.body.off === true && r.body.movers.length === 0, "Ace switched off Show customers other MoveCrew movers: no search");
  r = await app("tok-priya", { action: "cust_list" });
  ok(r.body.companies.find((c: any) => c.org === ORG).others === false, "and her app hears it, so Find another mover isn't offered");
  setRow.data = clone(setWas);
  r = await app("tok-sam", { action: "cust_movers", org: ORG, jobId: "d1", ...KYLE });
  ok(r.status === 404, "Sam can't search from Priya's move");
  // she sends it to the mover she found: the lead and the office's text say she found them in a search
  hcRow.data = { ...hcRow.data, office: [{ name: "Hank", kind: "owner" }], contacts: { Hank: "512-555-7701" } };
  const sentBefore = sent.length;
  r = await app("tok-priya", { ...reqOf({ from: "120 Bunton Rd, Kyle, TX", to: "8 Elm St, Buda, TX" }), to_org: ORG3, via: "search" });
  const nl = DB.docs.find((x) => x.org_id === ORG3 && x.collection === "jobs" && x.doc_id === r.body.jobId);
  ok(r.body.ok && nl && nl.data.status === "lead" && nl.data.d.source === "MoveCrew customer app" && Object.values(nl.data.log).some((l: any) => /they found you in a search/.test(l.ev)),
    "sent to the mover she found: a lead at Hill Country Movers that says she found them in a search");
  const tx = sent.slice(sentBefore).find((m: any) => m.From === "+15125557700");
  ok(tx && /found you in MoveCrew's customer app and asked for a move/.test(tx.Body) && !/moved near you/.test(tx.Body), "its office is texted from its own line: " + (tx && tx.Body));
  hcRow.data = clone(hcWas);
  DB.docs = DB.docs.filter((x) => !(x.org_id === ORG3 && x.collection === "jobs"));
}

/* ---------- batch 27 (Dec 16): each bedroom its own room ---------- */
{
  DB.docs = DB.docs.filter((x) => !(x.collection === "jobs" && x.data && x.data.req && x.data.req.by === "customer"));   // today's requests so far (a few a day)
  const before = DB.docs.filter((x) => x.org_id === ORG && x.collection === "jobs").map((x) => x.doc_id);
  r = await app("tok-priya", reqOf({ beds: [{ bedq: 1 }, { bedq: 1, dresser: 1, sofa3: 1 }, { nosuch: 2 }, "junk", { dresser: 4 }, {}] }));
  const nl = DB.docs.find((x) => x.org_id === ORG && x.collection === "jobs" && before.indexOf(x.doc_id) < 0);
  ok(r.body.ok && nl && fn.canon(nl.data.d.beds) === fn.canon([{ bedq: 1 }, { bedq: 1, dresser: 1 }]),
    "batch 27: a request keeps its bedrooms: only the company's Bedroom things that are moving, adding up to them: " + JSON.stringify(nl && nl.data.d.beds));
  ok(nl && nl.data.d.items.find((x: any) => x.id === "bedq").q === 2 && nl.data.items.find((x: any) => x.id === "bedq").qty === 2, "and its counts are the totals, as before");
  // the customer's copy reads it room by room
  r = await app("tok-priya", { action: "cust_list" });
  const mv = r.body.moves.find((m: any) => m.id === (nl && nl.doc_id));
  ok(mv && fn.canon(mv.beds) === fn.canon([[{ name: "Queen bed (frame + mattress)", qty: 1 }], [{ name: "Queen bed (frame + mattress)", qty: 1 }, { name: "Dresser (6-drawer)", qty: 1 }]]),
    "the customer's copy has each bedroom, by name: " + JSON.stringify(mv && mv.beds));
  const old = r.body.moves.find((m: any) => m.id === "d1");
  ok(old && Array.isArray(old.beds) && old.beds.length === 0, "a move that was never split: no bedrooms");
  if (nl) DB.docs = DB.docs.filter((x) => x !== nl);
  const b4 = DB.docs.filter((x) => x.org_id === ORG && x.collection === "jobs").map((x) => x.doc_id);
  r = await app("tok-priya", reqOf({ beds: "all of them", d1: dayN(15), d2: dayN(16) }));
  const nl2 = DB.docs.find((x) => x.org_id === ORG && x.collection === "jobs" && b4.indexOf(x.doc_id) < 0);
  ok(r.body.ok && nl2 && !("beds" in nl2.data.d), "bedrooms that aren't a list: none kept, the request still goes");
  if (nl2) DB.docs = DB.docs.filter((x) => x !== nl2);
}

console.log(`\ncust: ${passes} passed, ${failures} failed`);
if (failures) Deno.exit(1);
