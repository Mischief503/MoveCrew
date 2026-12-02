// Card payments in the Edge Function: an in-memory PostgREST (with pay_record and pay_reopen), a fake
// Stripe API that behaves like API version 2026-09-30.endive, and signed Stripe events.
// Run: deno run -A tests/function/pay.ts
// deno-lint-ignore-file no-explicit-any
(globalThis as any).__TALLY_TEST = true;
Deno.env.set("SUPABASE_URL", "https://proj.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
Deno.env.set("TWILIO_ACCOUNT_SID", "ACtest");
Deno.env.set("TWILIO_AUTH_TOKEN", "tok123");
const fn = await import("../../supabase/functions/tally-twilio/index.ts");
const BASE = "https://proj.supabase.co/functions/v1/tally-twilio";

let failures = 0, passes = 0;
function ok(c: unknown, m: string) { if (c) { passes++; console.log("PASS", m); } else { failures++; console.log("FAIL", m); } }

/* ---------- in-memory database ---------- */
const DB: Record<string, any[]> = { docs: [], members: [], orgs: [], comm_lines: [], comm_log: [], comm_job_state: [], pay_orgs: [], pay_customers: [], pay_links: [], pay_log: [], pay_config: [], pay_cards: [], pay_jobs: [], pay_locks: [], pay_accounts: [], pay_config_connect: [] };
const KEYS: Record<string, string[]> = { docs: ["org_id", "path"], orgs: ["id"], pay_orgs: ["org_id"], pay_customers: ["org_id", "cust_key", "livemode"], pay_links: ["token"], pay_log: ["pi"], pay_config: ["mode"], pay_cards: ["id"], pay_jobs: ["org_id", "job_id", "livemode"], pay_locks: ["org_id", "job_id"], pay_accounts: ["account_id"], pay_config_connect: ["mode"] };
let nextId = 1;
const clone = (o: any) => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
function getField(row: any, key: string) {
  if (key.indexOf("->") < 0) return row[key];
  const parts = key.split(/->>?/);
  let v = row[parts[0]];
  for (const p of parts.slice(1)) v = v == null ? v : v[p];
  return v == null ? v : String(v);
}
function matches(row: any, filters: [string, string][]) {
  return filters.every(([k, f]) => {
    const i = f.indexOf("."), op = f.slice(0, i), val = f.slice(i + 1), v = getField(row, k);
    if (op === "eq") return String(v) === val;
    if (op === "neq") return String(v) !== val;
    if (op === "is") return val === "true" ? v === true : val === "null" ? v == null : v === false;
    if (op === "gte") return String(v) >= val;
    if (op === "lt") return String(v) < val;
    if (op === "in") return val.replace(/^\(|\)$/g, "").split(",").indexOf(String(v)) >= 0;
    throw new Error("op " + op);
  });
}
// the same rules as supabase-payments.sql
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
  row.data = d; row.updated_at = new Date().toISOString();
  return d;
}
function payReopen(b: any) {
  const row = DB.docs.find((r) => r.org_id === b.o && r.path === "jobs/" + b.job);
  if (!row || row.data.status !== "paid") return false;
  const d = clone(row.data);
  d.status = "done";
  if (b.log_key && b.log_entry) { if (!d.log || typeof d.log !== "object") d.log = {}; d.log[b.log_key] = b.log_entry; }
  row.data = d;
  return true;
}
function restMock(method: string, u: URL, body: any, prefer: string) {
  const parts = u.pathname.split("/");
  if (parts[parts.length - 2] === "rpc") {
    const name = parts[parts.length - 1];
    if (name === "pay_record") return { status: 200, body: payRecord(body) };
    if (name === "pay_reopen") return { status: 200, body: payReopen(body) };
    // doc_patch: a JSON merge patch onto a document (RFC 7386: null takes a key out), as supabase-payments.sql does it
    if (name === "doc_patch") {
      const row = DB.docs.find((r) => r.org_id === body.o && r.path === body.p);
      if (!row) return { status: 200, body: false };
      const merge = (t: any, p: any): any => {
        const r = t && typeof t === "object" && !Array.isArray(t) ? clone(t) : {};
        Object.keys(p).forEach((k) => { const v = p[k]; if (v && typeof v === "object" && !Array.isArray(v)) r[k] = merge(r[k], v); else if (v === null) delete r[k]; else r[k] = clone(v); });
        return r;
      };
      row.data = merge(row.data, body.patch);
      return { status: 200, body: true };
    }
    return { status: 404, body: { message: "no function" } };
  }
  const table = parts.pop()!;
  const rows = DB[table];
  if (!rows) return { status: 404, body: { message: "no table " + table } };
  const filters: [string, string][] = []; let limit = 1e9, onConflict = "";
  u.searchParams.forEach((v, k) => {
    if (k === "select" || k === "order") return; if (k === "limit") { limit = +v; return; } if (k === "on_conflict") { onConflict = v; return; }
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
    hit.forEach((r) => Object.assign(r, clone(body)));
    return { status: 200, body: rep ? clone(hit) : null };
  }
  if (method === "DELETE") {
    DB[table] = rows.filter((r) => !matches(r, filters));
    return { status: 204, body: null };
  }
  return { status: 405, body: null };
}

/* ---------- a fake Stripe (API version 2026-09-30.endive) ---------- */
const stripeCalls: any[] = [];
const ST: any = { customers: [], sessions: {}, intents: {}, charges: {}, disputes: [], hooks: [], idem: {}, detached: [], n: 0 };
const PMS: Record<string, any> = {
  pm_ok: { id: "pm_ok", type: "card", customer: null, billing_details: { name: "Priya Nair" }, card: { brand: "visa", last4: "4242", exp_month: 3, exp_year: 2030, fingerprint: "fpA", funding: "credit" } },
  pm_ok2: { id: "pm_ok2", type: "card", customer: null, billing_details: { name: "Priya Nair" }, card: { brand: "visa", last4: "4242", exp_month: 4, exp_year: 2031, fingerprint: "fpA" } },
  pm_mc: { id: "pm_mc", type: "card", customer: null, billing_details: { name: null }, card: { brand: "mastercard", last4: "4444", exp_month: 1, exp_year: 2029, fingerprint: "fpB" } },
  pm_apple: { id: "pm_apple", type: "card", customer: null, card: { brand: "amex", last4: "0005", exp_month: 1, exp_year: 2029, fingerprint: "fpC", wallet: { type: "apple_pay" } } },
  // the card fee (batch 20c): a credit card and a debit card, typed in
  pm_credit: { id: "pm_credit", type: "card", customer: null, card: { brand: "visa", last4: "1111", exp_month: 2, exp_year: 2031, fingerprint: "fpCr", funding: "credit" } },
  pm_debit: { id: "pm_debit", type: "card", customer: null, card: { brand: "mastercard", last4: "8210", exp_month: 2, exp_year: 2031, fingerprint: "fpDb", funding: "debit" } },
  pm_bank: { id: "pm_bank", type: "us_bank_account", customer: null, us_bank_account: { last4: "6789", bank_name: "STRIPE TEST BANK" } },
  pm_auth: { id: "pm_auth", type: "card", customer: null, card: { brand: "visa", last4: "3184", exp_month: 1, exp_year: 2031, fingerprint: "fpD" } },
  pm_decline: { id: "pm_decline", type: "card", customer: null, card: { brand: "visa", last4: "9995", exp_month: 1, exp_year: 2031, fingerprint: "fpE" } },
  pm_other: { id: "pm_other", type: "card", customer: "cus_9", card: { brand: "visa", last4: "1881", exp_month: 1, exp_year: 2031, fingerprint: "fpF" } },
  pm_jsA: { id: "pm_jsA", type: "card", customer: null, billing_details: { name: "John Smith" }, card: { brand: "visa", last4: "1234", exp_month: 5, exp_year: 2030, fingerprint: "fpJ" } },
  pm_v25: { id: "pm_v25", type: "card", customer: null, billing_details: { name: "Priya Nair" }, card: { brand: "visa", last4: "5556", exp_month: 6, exp_year: 2030, fingerprint: "fpV" } },
  // tapped on the crew's phone (tap to pay): Stripe Terminal's card_present, a card and a phone's wallet
  pm_tap: { id: "pm_tap", type: "card_present", customer: null, card_present: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030, fingerprint: "fpT" } },
  pm_tapgp: { id: "pm_tapgp", type: "card_present", customer: null, card_present: { brand: "mastercard", last4: "4444", wallet: { type: "google_pay" } } },
};
let stripeDown = "";
const OPEN = ["requires_payment_method", "requires_confirmation", "requires_action", "requires_capture"];
function unflat(p: Record<string, string>, prefix: string) {
  const out: any = {};
  Object.keys(p).forEach((k) => { if (k.indexOf(prefix + "[") === 0) { const m = /^\[([^\]]+)\]$/.exec(k.slice(prefix.length)); if (m) out[m[1]] = p[k]; } });
  return out;
}
const expands = (p: Record<string, string>) => Object.keys(p).filter((k) => /^expand\[\d+\]$/.test(k)).map((k) => p[k]);
// a Checkout page's total: every line (the bill, and the crew's tip when there is one) times its quantity
function lineTotal(p: Record<string, string>) {
  let t = 0;
  for (let i = 0; p["line_items[" + i + "][price_data][unit_amount]"] != null; i++) t += +p["line_items[" + i + "][price_data][unit_amount]"] * (+p["line_items[" + i + "][quantity]"] || 1);
  return t;
}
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
function keepPm(pi: any, pm: string) {
  const sfu = pi.setup_future_usage || (pi.payment_method_options && pi.payment_method_options.card && pi.payment_method_options.card.setup_future_usage);
  if (sfu === "off_session" && PMS[pm]) PMS[pm].customer = pi.customer;
}
function stripeApi(method: string, path: string, p: Record<string, string>, h: any) {
  const reply = (status: number, b: any) => ({ status, body: b });
  if (stripeDown) return reply(stripeDown === "auth" ? 401 : 500, { error: { type: "api_error", message: "Invalid API Key provided: sk_t***" } });
  const live = /^Bearer (sk|rk)_live_/.test(String(h.Authorization || ""));
  const id = () => String(++ST.n), exp = expands(p), now = Math.floor(Date.now() / 1000);
  // endive took payment_method_types away from PaymentIntents and Checkout Sessions
  if (Object.keys(p).some((k) => /^payment_method_types\[/.test(k)) && (path === "/v1/payment_intents" || path === "/v1/checkout/sessions" || /\/confirm$/.test(path))) {
    return reply(400, { error: { type: "invalid_request_error", code: "payment_method_types_no_longer_supported", message: "payment_method_types is no longer supported on this API version." } });
  }
  let m: RegExpExecArray | null;
  if (method === "POST" && path === "/v1/customers") { const c = { id: "cus_" + (live ? "L" : "") + id(), name: p.name, phone: p.phone, email: p.email, metadata: unflat(p, "metadata"), livemode: live }; ST.customers.push(c); return reply(200, c); }
  if (method === "GET" && path === "/v1/webhook_endpoints") return reply(200, { data: clone(ST.hooks) });
  if (method === "POST" && path === "/v1/webhook_endpoints") {
    const events = Object.keys(p).filter((k) => /^enabled_events\[\d+\]$/.test(k)).map((k) => p[k]);
    const w = { id: "we_" + id(), url: p.url, enabled_events: events, api_version: p.api_version, status: "enabled", secret: "whsec_test_" + ST.n, livemode: live };
    ST.hooks.push(w); return reply(200, w);
  }
  if ((m = /^\/v1\/webhook_endpoints\/(\w+)$/.exec(path))) {
    const w = ST.hooks.find((x: any) => x.id === m![1]);
    if (method === "DELETE") { ST.hooks = ST.hooks.filter((x: any) => x.id !== m![1]); return reply(200, { id: m[1], deleted: true }); }
    if (!w) return reply(404, { error: { type: "invalid_request_error", message: "No such webhook endpoint" } });
    if (method === "POST") { const events = Object.keys(p).filter((k) => /^enabled_events\[\d+\]$/.test(k)).map((k) => p[k]); if (events.length) w.enabled_events = events; }
    const out = clone(w); delete out.secret; return reply(200, out);
  }
  if (method === "POST" && path === "/v1/checkout/sessions") {
    const sid = (live ? "cs_live_" : "cs_test_") + id();
    const s = { id: sid, object: "checkout.session", url: "https://checkout.stripe.com/c/pay/" + sid + "#fidkdWxOYHwnPyd1blpxYHZxWjA0", status: "open", payment_status: "unpaid",
      expires_at: +p.expires_at, payment_intent: null, metadata: unflat(p, "metadata"), amount_total: lineTotal(p), livemode: live, params: p };
    ST.sessions[sid] = s; return reply(200, s);
  }
  if ((m = /^\/v1\/checkout\/sessions\/(\w+)(\/expire)?$/.exec(path))) {
    const s = ST.sessions[m[1]];
    if (!s) return reply(404, { error: { type: "invalid_request_error", message: "No such checkout.session" } });
    if (method === "GET") return reply(200, s);
    if (s.status !== "open") return reply(400, { error: { type: "invalid_request_error", message: "Only Checkout Sessions with a status of open can be expired." } });
    if (s.paying) return reply(400, { error: { type: "invalid_request_error", message: "This Checkout Session has a payment in progress." } });
    s.status = "expired"; return reply(200, s);
  }
  if (method === "POST" && path === "/v1/payment_intents") {
    const key = h["Idempotency-Key"];
    if (key && ST.idem[key]) return clone(ST.idem[key]);
    const pid = "pi_" + id();
    const pi: any = { id: pid, object: "payment_intent", amount: +p.amount, currency: p.currency, customer: p.customer, metadata: unflat(p, "metadata"), livemode: live, created: now,
      status: "requires_payment_method", client_secret: pid + "_secret_abc", payment_method: p.payment_method || null, setup_future_usage: p.setup_future_usage || null,
      payment_method_options: { card: { setup_future_usage: p["payment_method_options[card][setup_future_usage]"] || null } }, params: p, amount_received: 0, latest_charge: null, last_payment_error: null };
    const sur = p["amount_details[surcharge][amount]"];
    if (sur != null) {
      const pmS = PMS[p.payment_method] || {}, max = Math.floor((+p.amount - +sur) * 0.03);
      if (ST.noSurcharge || !/\.preview$/.test(String(h["Stripe-Version"] || ""))) return reply(400, { error: { type: "invalid_request_error", param: "amount_details[surcharge]", message: "Surcharging isn't available on this account." } });
      if (!pmS.card || pmS.card.funding !== "credit") return reply(400, { error: { type: "invalid_request_error", param: "amount_details[surcharge][amount]", message: "Surcharging is only available for credit cards." } });
      if (+sur > max) return reply(400, { error: { type: "invalid_request_error", param: "amount_details[surcharge][amount]", message: "The surcharge amount is more than the maximum_amount." } });
      pi.amount_details = { surcharge: { amount: +sur, enforce_validation: p["amount_details[surcharge][enforce_validation]"] || "automatic", status: "available", maximum_amount: max } };
    }
    ST.intents[pid] = pi;
    let out: any;
    if (p.confirm === "true") {
      if (p.payment_method === "pm_auth" || p.payment_method === "pm_decline") {
        const auth = p.payment_method === "pm_auth";
        pi.last_payment_error = auth ? { code: "authentication_required", message: "This payment requires authentication." } : { code: "card_declined", decline_code: "insufficient_funds", message: "Your card has insufficient funds." };
        out = reply(402, { error: { type: "card_error", code: auth ? "authentication_required" : "card_declined", decline_code: auth ? "authentication_required" : "insufficient_funds", message: pi.last_payment_error.message, payment_intent: piView(pi, []) } });
      } else {
        pi.status = "succeeded"; pi.amount_received = pi.amount; makeCharge(pi);
        out = reply(200, piView(pi, exp));
      }
    } else out = reply(200, piView(pi, exp));
    if (key) ST.idem[key] = clone(out);
    return out;
  }
  if ((m = /^\/v1\/payment_intents\/(\w+)(\/cancel)?$/.exec(path))) {
    const pi = ST.intents[m[1]];
    if (!pi || !!pi.livemode !== live) return reply(404, { error: { type: "invalid_request_error", message: "No such payment_intent: '" + m[1] + "'" } });
    if (method === "GET") return reply(200, piView(pi, exp));
    if (OPEN.indexOf(pi.status) < 0) return reply(400, { error: { type: "invalid_request_error", code: "payment_intent_unexpected_state", message: "You cannot cancel this PaymentIntent because it has a status of " + pi.status + "." } });
    if (pi.checkout && pi.status !== "requires_capture") { ST.refusedCancels = (ST.refusedCancels || 0) + 1; return reply(400, { error: { type: "invalid_request_error", message: "This PaymentIntent was created by a Checkout Session. Expire the session instead." } }); }
    pi.status = "canceled"; pi.cancellation_reason = p.cancellation_reason;
    return reply(200, piView(pi, exp));
  }
  if (method === "GET" && path === "/v1/disputes") return reply(200, { data: clone(ST.disputes.filter((d: any) => d.payment_intent === p.payment_intent)) });
  // Stripe Terminal (tap to pay, batch 15b): a reader's connection token, and the account's locations
  if (method === "POST" && path === "/v1/terminal/connection_tokens") return reply(200, { object: "terminal.connection_token", secret: (live ? "pst_live_" : "pst_test_") + id() });
  if (method === "GET" && path === "/v1/terminal/locations") {
    const all = (ST.locations || []).filter((l: any) => !!l.livemode === live), lim = Math.min(100, +p.limit || 10);
    const from = p.starting_after ? all.findIndex((l: any) => l.id === p.starting_after) + 1 : 0, page = all.slice(from, from + lim);
    ST.locPages = (ST.locPages || 0) + 1;
    return reply(200, { object: "list", data: clone(page), has_more: from + lim < all.length });
  }
  if (method === "POST" && path === "/v1/terminal/locations") {
    const key = h["Idempotency-Key"];
    if (key && ST.idem[key]) return clone(ST.idem[key]);
    const a = unflat(p, "address");
    if (!p.display_name || !a.line1 || !a.city || !a.state || !a.postal_code || a.country !== "US") return reply(400, { error: { type: "invalid_request_error", message: "Missing required param: address." } });
    const loc = { id: "tml_" + id(), object: "terminal.location", display_name: p.display_name, address: a, metadata: unflat(p, "metadata"), livemode: live };
    ST.locations = (ST.locations || []).concat([loc]);
    const out = reply(200, loc);
    if (key) ST.idem[key] = clone(out);
    return out;
  }
  if (method === "POST" && path === "/v1/refunds") {
    const key = h["Idempotency-Key"];
    if (key && ST.idem[key]) return clone(ST.idem[key]);
    const pi = ST.intents[p.payment_intent];
    if (!pi || !!pi.livemode !== live) return reply(404, { error: { type: "invalid_request_error", message: "No such payment_intent: '" + p.payment_intent + "'" } });
    const ch = ST.charges[pi.latest_charge];
    if (!ch) return reply(400, { error: { type: "invalid_request_error", message: "This PaymentIntent does not have a successful charge to refund." } });
    const left = ch.amount - ch.amount_refunded, amt = p.amount ? +p.amount : left;
    if (amt > left) return reply(400, { error: { type: "invalid_request_error", code: "amount_too_large", message: "Refund amount is greater than unrefunded amount on charge." } });
    ch.amount_refunded += amt;
    const rf = { id: "re_" + id(), object: "refund", amount: amt, payment_intent: pi.id, charge: ch.id, status: "succeeded", reason: p.reason || null, metadata: unflat(p, "metadata") };
    ST.refunds = (ST.refunds || []).concat([rf]);
    const out = reply(200, rf);
    if (key) ST.idem[key] = clone(out);
    return out;
  }
  if (method === "GET" && (m = /^\/v1\/payment_methods\/(\w+)$/.exec(path))) { const pm = PMS[m[1]]; return pm ? reply(200, clone(pm)) : reply(404, { error: { type: "invalid_request_error", message: "No such PaymentMethod: '" + m[1] + "'" } }); }
  if (method === "POST" && (m = /^\/v1\/payment_methods\/(\w+)\/detach$/.exec(path))) {
    const pm = PMS[m[1]];
    if (!pm || !pm.customer) return reply(400, { error: { type: "invalid_request_error", message: "The payment method you provided is not attached to a customer so detachment is impossible." } });
    pm.customer = null; ST.detached.push(m[1]); return reply(200, clone(pm));
  }
  return reply(404, { error: { message: "fake stripe: no route " + method + " " + path } });
}
// the customer paying on a pay link's Stripe page
function customerPays(sid: string, pm: string, status = "succeeded") {
  const s = ST.sessions[sid];
  if (!s || s.status !== "open") throw new Error("session " + sid + " is " + (s && s.status));
  const p = s.params, pid = "pi_" + (++ST.n);
  const pi: any = { id: pid, object: "payment_intent", amount: s.amount_total, currency: "usd", customer: p.customer, metadata: unflat(p, "payment_intent_data[metadata]"), livemode: s.livemode,
    created: Math.floor(Date.now() / 1000), status, payment_method: pm, setup_future_usage: null, payment_method_options: { card: { setup_future_usage: p["payment_method_options[card][setup_future_usage]"] || null } },
    amount_received: status === "succeeded" ? s.amount_total : 0, latest_charge: null, last_payment_error: null, checkout: true };
  ST.intents[pid] = pi;
  if (status === "succeeded" || status === "processing") makeCharge(pi);
  keepPm(pi, pm);
  s.status = "complete"; s.payment_status = status === "succeeded" ? "paid" : "unpaid"; s.payment_intent = pid;
  return pi;
}
// the crew's phone taking a tap for a payment the server made (tap to pay: Stripe Terminal confirms it on the phone)
function taps(pid: string, pm = "pm_tap") {
  const pi = ST.intents[pid];
  pi.status = "succeeded"; pi.payment_method = pm; pi.amount_received = pi.amount;
  makeCharge(pi);
  return pi;
}
// the customer confirming a typed card in Stripe's card box
function confirms(pid: string, pm: string, status = "succeeded") {
  const pi = ST.intents[pid];
  pi.status = status; pi.payment_method = pm; pi.amount_received = status === "succeeded" ? pi.amount : 0;
  if (status === "succeeded" || status === "processing") makeCharge(pi);
  keepPm(pi, pm);
  return pi;
}

/* ---------- fake Twilio and auth ---------- */
const sent: any[] = [];
const USERS: Record<string, string> = { "tok-owner": "u-owner", "tok-boss": "u-boss", "tok-boss2": "u-boss2", "tok-dispatch": "u-dispatch", "tok-marcus": "u-marcus", "tok-dee": "u-dee", "tok-kim": "u-kim", "tok-stranger": "u-stranger" };
(globalThis as any).fetch = async (input: string, init: any = {}) => {
  const u = new URL(input), method = (init.method || "GET").toUpperCase();
  const reply = (status: number, b: any) => new Response(status === 204 ? null : b == null ? "" : JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (u.host === "api.stripe.com") {
    const h = init.headers || {};
    const p: Record<string, string> = method === "GET" ? Object.fromEntries(u.searchParams) : Object.fromEntries(new URLSearchParams(init.body || ""));
    stripeCalls.push({ method, path: u.pathname, p, idem: h["Idempotency-Key"], ver: h["Stripe-Version"], auth: h.Authorization });
    const r = stripeApi(method, u.pathname, p, h);
    return reply(r.status, r.body);
  }
  if (u.host === "api.twilio.com") {
    const p = Object.fromEntries(new URLSearchParams(init.body));
    const sid = "SM" + (sent.length + 1);
    sent.push({ sid, ...p });
    return reply(201, { sid, status: "queued" });
  }
  if (u.pathname === "/auth/v1/user") {
    const t = String(init.headers.Authorization || "").replace("Bearer ", "");
    return USERS[t] ? reply(200, { id: USERS[t] }) : reply(401, { message: "bad jwt" });
  }
  if (u.pathname.startsWith("/rest/v1/")) {
    const h = init.headers || {};
    if (h.Authorization !== "Bearer service") return reply(401, { message: "not service" });
    const r = restMock(method, u, init.body ? JSON.parse(init.body) : undefined, h.Prefer || "");
    return reply(r.status, r.body);
  }
  throw new Error("unexpected fetch " + input);
};

/* ---------- a company ---------- */
const ORG = "11111111-1111-1111-1111-111111111111", ORG2 = "22222222-2222-2222-2222-222222222222";
DB.orgs.push({ id: ORG, name: "Ace Moving" }, { id: ORG2, name: "Stranger Co" });
const settings = {
  company: "Ace Moving",
  contacts: { Owner: "512-555-0100", Dispatch: "512-555-0199", Marcus: "512-555-0101", Dee: "512-555-0102", Kim: "512-555-0106" },
  office: [{ name: "Owner", kind: "owner" }, { name: "Dispatch", kind: "dispatch" }], leads: ["Marcus", "Dee"],
  forms: [{ id: "f1", title: "Bill of lading", required: true }],
};
function job(id: string, over: any = {}) {
  return { id, status: "done", d: { name: "Priya Nair", phone: "512-555-0142", email: "priya@example.com", moveDate: "2026-10-06", time: "08:00" },
    quote: { total: 1200, deposit: 300 }, assign: { truckId: "", crew: ["Marcus", "Kim"] }, signed: { s1: { id: "s1", formId: "f1" } },
    payments: { p0: { id: "p0", amt: 200, method: "Cash", date: "2026-10-01", ts: 1 } }, extras: { e1: { id: "e1", label: "Stairs", amt: 50, ts: 1 } },
    materials: { m1: { id: "m1", name: "Boxes", qty: 3, price: 4.5, ts: 1 } }, log: {}, ...over };
}
function putDoc(org: string, path: string, data: any) {
  const [collection, doc_id] = path.split("/");
  const i = DB.docs.findIndex((r) => r.org_id === org && r.path === path);
  const row = { org_id: org, path, collection, doc_id, data: clone(data), updated_at: new Date().toISOString() };
  if (i >= 0) DB.docs[i] = row; else DB.docs.push(row);
}
const doc = (path: string, org = ORG) => (DB.docs.find((r) => r.org_id === org && r.path === path) || {}).data;
// a phone saving a cash payment onto a job
function cash(jobId: string, amt: number) { const j = doc("jobs/" + jobId); j.payments["c" + (++ST.n)] = { id: "c" + ST.n, amt, method: "Cash", date: "2026-10-06", ts: Date.now() }; putDoc(ORG, "jobs/" + jobId, j); }
const logs = (jobId: string) => Object.values(doc("jobs/" + jobId).log || {}).map((l: any) => l.ev);
putDoc(ORG, "org/settings", settings);
putDoc(ORG, "jobs/j1", job("j1"));   // 1200 + 50 stairs + 13.50 boxes = 1263.50, paid 200 -> 1063.50 owed
putDoc(ORG2, "org/settings", { company: "Stranger Co" });
putDoc(ORG2, "jobs/s1", job("s1"));
DB.members.push(
  { org_id: ORG, user_id: "u-owner", role: "owner", staff: "Owner" },
  { org_id: ORG, user_id: "u-boss", role: "owner", staff: "" },
  { org_id: ORG, user_id: "u-boss2", role: "owner", staff: "" },
  { org_id: ORG, user_id: "u-dispatch", role: "dispatch", staff: "Dispatch" },
  { org_id: ORG, user_id: "u-marcus", role: "lead", staff: "Marcus" },
  { org_id: ORG, user_id: "u-dee", role: "lead", staff: "Dee" },
  { org_id: ORG, user_id: "u-kim", role: "crew", staff: "Kim" },
  { org_id: ORG2, user_id: "u-stranger", role: "owner", staff: "Zed" },
);
async function app(tok: string, body: any) {
  const r = await fn.handle(new Request(BASE + "/app", { method: "POST", headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
}
async function getUrl(path: string) {
  const r = await fn.handle(new Request(BASE + path, { method: "GET", redirect: "manual" }));
  return { status: r.status, loc: r.headers.get("location") || "", text: r.status === 302 ? "" : await r.text(), type: r.headers.get("content-type") || "" };
}
function secretNow(mode = "test") { const r = DB.pay_config.find((x) => x.mode === mode); return r ? r.webhook_secret : ""; }
async function hook(event: any, o: { secret?: string; t?: number; raw?: string } = {}) {
  const raw = o.raw ?? JSON.stringify(event);
  const t = String(o.t ?? Math.floor(Date.now() / 1000));
  const sig = await fn.stripeSignature(o.raw ? JSON.stringify(event) : raw, o.secret ?? secretNow(event.livemode ? "live" : "test"), t);
  const r = await fn.handle(new Request(BASE + "/stripe", { method: "POST", headers: { "Stripe-Signature": "t=" + t + ",v1=" + sig + ",v0=deadbeef" }, body: raw }));
  return { status: r.status, text: await r.text() };
}
const piEvent = (pi: any, type = "payment_intent.succeeded") => ({ id: "evt_" + pi.id + type, type, livemode: !!pi.livemode, data: { object: { id: pi.id, object: "payment_intent", status: pi.status, metadata: pi.metadata, payment_method: pi.payment_method } } });
const chargeEvent = (pi: any, type = "charge.refunded") => ({ id: "evt_" + pi.latest_charge + type, type, livemode: !!pi.livemode, data: { object: { id: pi.latest_charge, object: "charge", payment_intent: pi.id } } });
const disputeEvent = (d: any, type: string) => ({ id: "evt_" + d.id + type, type, livemode: false, data: { object: { id: d.id, object: "dispute", payment_intent: d.payment_intent, status: d.status, amount: d.amount } } });
const lastCall = (path: string, method = "POST") => [...stripeCalls].reverse().find((c) => c.path === path && c.method === method);
const calls = (path: string, method = "POST") => stripeCalls.filter((c) => c.path === path && c.method === method).length;
const tokenOf = (url: string) => url.split("/p/")[1];
const linkRow = (url: string) => DB.pay_links.find((l) => l.token === tokenOf(url));
const sessionOf = (url: string) => ST.sessions[linkRow(url).session_id];
const lastIntent = () => ST.intents["pi_" + Math.max(...Object.keys(ST.intents).map((k) => +k.slice(3)).filter((n) => n > 0))];
const CARD_OK = await fn.cardId("pm_ok"), CARD_OK2 = await fn.cardId("pm_ok2");
// Priya's Stripe customer (test mode), made the first time she pays
const PRIYA = () => (ST.customers.find((c: any) => c.phone === "+15125550142" && !c.livemode) || {}).id;

/* ---------- helpers ---------- */
ok(fn.jobTotalCents(job("x")) === 126350, "total = quote + extras + priced materials, as the app adds it (1263.50)");
ok(fn.custKeyOf(job("x")) === "5125550142" && fn.custKeyOf({ d: { name: " Ann Lee " } }) === "ann lee", "customer key matches the app's");
ok(fn.methodLabel(PMS.pm_ok) === "Visa ••4242" && fn.methodLabel(PMS.pm_apple) === "Apple Pay (Amex ••0005)" && fn.methodLabel(PMS.pm_bank) === "Bank ••6789", "payment methods read the way the app writes them");
ok(fn.money(-12345) === "-$123.45" && fn.money(106350) === "$1,063.50", "money reads right, refunds included");
ok(fn.stripeForm({ a: 1, b: { c: "x", d: [5, { e: true }] }, z: undefined }).toString() === "a=1&b%5Bc%5D=x&b%5Bd%5D%5B0%5D=5&b%5Bd%5D%5B1%5D%5Be%5D=true", "nested fields are sent the way Stripe reads them");
ok(/^st_[0-9a-f]{20}$/.test(CARD_OK) && CARD_OK !== CARD_OK2 && CARD_OK.indexOf("pm_") < 0, "a card on file is known to the app by a name of our own, not Stripe's id");
{ // our webhook signatures agree with Stripe's own library
  const StripeLib = (await import("npm:stripe@17")).default;
  const lib = new StripeLib("sk_test_x");
  const raw = JSON.stringify({ id: "evt_1", type: "payment_intent.succeeded" });
  const header = await lib.webhooks.generateTestHeaderStringAsync({ payload: raw, secret: "whsec_lib" });
  ok(await fn.stripeSigOk(raw, header, ["whsec_lib"]), "a header made by Stripe's library passes our check");
  const t = String(Math.floor(Date.now() / 1000));
  const ours = "t=" + t + ",v1=" + await fn.stripeSignature(raw, "whsec_lib", t);
  let accepted = false;
  try { await lib.webhooks.constructEventAsync(raw, ours, "whsec_lib"); accepted = true; } catch { accepted = false; }
  ok(accepted, "and Stripe's library accepts a signature made our way");
  ok(!(await fn.stripeSigOk(raw, header, ["whsec_other"])), "the wrong secret fails");
  ok(!(await fn.stripeSigOk(raw + " ", header, ["whsec_lib"])), "a changed body fails");
  ok(!(await fn.stripeSigOk(raw, "t=" + (Number(t) - 600) + ",v1=" + await fn.stripeSignature(raw, "whsec_lib", String(Number(t) - 600)), ["whsec_lib"])), "a signature older than five minutes fails");
}

/* ---------- not set up ---------- */
let r = await app("tok-marcus", { action: "pay_config", org: ORG });
ok(r.body.ok && r.body.ready === false && r.body.reason === "no-key", "no Stripe key: payments are off");
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 100 });
ok(!r.body.ok && /not set up/.test(r.body.message) && stripeCalls.length === 0, "and nothing reaches Stripe");
Deno.env.set("STRIPE_SECRET_KEY", "sk_test_123");
Deno.env.set("STRIPE_PUBLISHABLE_KEY", "pk_test_456");
r = await app("tok-marcus", { action: "pay_config", org: ORG });
ok(r.body.ready === false && r.body.reason === "connect" && !r.body.publishableKey && r.body.connect && r.body.connect.state === "none", "key added, company neither on the platform's account nor connected: still off, and it can connect its own");
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 100 });
ok(!r.body.ok && /aren't set up for this company yet\. The owner connects Stripe in Setup › Payments/.test(r.body.message), "a company Richie hasn't turned on can't take cards: " + r.body.message);
r = await app("tok-marcus", { action: "pay_check", org: ORG, jobId: "j1" });
ok(!r.body.ok && /aren't set up for this company yet/.test(r.body.message), "or check payments");
DB.pay_orgs.push({ org_id: ORG, enabled: true });
r = await app("tok-kim", { action: "pay_config", org: ORG });
ok(r.body.ready === true && r.body.test === true && r.body.publishableKey === "pk_test_456", "turned on: ready, test mode, publishable key handed out");
Deno.env.set("STRIPE_PUBLISHABLE_KEY", "pk_live_456");
r = await app("tok-kim", { action: "pay_config", org: ORG });
ok(r.body.ready === true && r.body.publishableKey === "" && r.body.reason === "no-pk", "a live publishable key with a test secret key is not handed out");
Deno.env.set("STRIPE_PUBLISHABLE_KEY", "pk_test_456");

/* ---------- who may take payments ---------- */
r = await app("tok-kim", { action: "pay_link", org: ORG, jobId: "j1", amount: 100 });
ok(r.status === 403 && /leads and the office/.test(r.body.message), "base crew can't take payments");
r = await app("tok-dee", { action: "pay_link", org: ORG, jobId: "j1", amount: 100 });
ok(r.status === 403 && /your own jobs/.test(r.body.message), "a lead not on the job can't either");
r = await app("tok-stranger", { action: "pay_link", org: ORG, jobId: "j1", amount: 100 });
ok(r.status === 401, "someone from another company is turned away");
r = await app("tok-stranger", { action: "pay_link", org: ORG2, jobId: "s1", amount: 100 });
ok(!r.body.ok && /aren't set up for this company yet/.test(r.body.message), "and their own company can't charge into this Stripe account");
ok(stripeCalls.length === 0, "none of that reached Stripe");

/* ---------- amounts ---------- */
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 1063.51 });
ok(!r.body.ok && /more than the \$1,063\.50 still owed/.test(r.body.message), "a cent over what's owed is refused: " + r.body.message);
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 0.3 });
ok(!r.body.ok && /start at \$0\.50/.test(r.body.message), "under Stripe's 50-cent minimum is refused");
putDoc(ORG, "jobs/j2", job("j2", { signed: {} }));
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j2", amount: 100 });
ok(!r.body.ok && /signs the required forms first/.test(r.body.message), "a finished job with an unsigned required form can't be paid yet");

/* ---------- the owner's switches (Setup › Options) ---------- */
// An amount of 0 is refused only after every permission check has passed, so "Enter an amount." means allowed.
const allowed = (x: any) => x.body.message === "Enter an amount.";
putDoc(ORG, "org/settings", { ...settings, opt: { leadPay: false } });
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 100 });
ok(r.status === 403 && /The office collects payments in this company/.test(r.body.message), "Crew leads collect payment off: Marcus is turned away on his own job");
ok(allowed(await app("tok-dispatch", { action: "pay_link", org: ORG, jobId: "j1", amount: 0 })), "while dispatch still can");
putDoc(ORG, "org/settings", { ...settings, opt: { dispatchPay: false } });
r = await app("tok-dispatch", { action: "pay_link", org: ORG, jobId: "j1", amount: 100 });
ok(r.status === 403 && /Only the owner takes payments in this company/.test(r.body.message), "Dispatch can take payments off: dispatch is turned away");
ok(allowed(await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j1", amount: 0 })) && allowed(await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 0 })), "the owner and Marcus still can");
putDoc(ORG, "org/settings", { ...settings, opt: { forms: false } });
ok(allowed(await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j2", amount: 0 })), "Signatures before payment off: the job with an unsigned form can be paid");
putDoc(ORG, "org/settings", { ...settings, opt: { leadPay: true, dispatchPay: true, forms: true } });
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j2", amount: 100 });
ok(/signs the required forms first/.test(r.body.message), "switched back on, it waits for the signature again");
putDoc(ORG, "org/settings", settings);

/* ---------- a pay link, with the webhook made on first use ---------- */
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 300, save: true });
ok(r.body.ok && /^https:\/\/proj\.supabase\.co\/functions\/v1\/tally-twilio\/p\/[A-Za-z0-9]{10}$/.test(r.body.url), "a short link comes back: " + r.body.url);
const hookMade = lastCall("/v1/webhook_endpoints");
const hookEvents = Object.keys(hookMade.p).filter((k) => /^enabled_events/.test(k)).map((k) => hookMade.p[k]);
ok(hookMade && hookMade.p.url === BASE + "/stripe" && hookMade.p.api_version === fn.STRIPE_VERSION && hookEvents.length === fn.PAY_EVENTS.length + fn.MEMBER_EVENTS.length && fn.MEMBER_EVENTS.every((e: string) => hookEvents.indexOf(e) >= 0), "the server made its own Stripe webhook, pinned to our API version, for payments and memberships");
ok(["payment_intent.succeeded", "charge.refunded", "charge.dispute.created", "charge.dispute.closed"].every((e) => hookEvents.indexOf(e) >= 0), "it listens for refunds and disputes too");
ok(DB.pay_config.length === 1 && DB.pay_config[0].status === "ready" && DB.pay_config[0].webhook_secret === ST.hooks[0].secret && DB.pay_config[0].events === fn.PAY_EVENTS.concat(fn.MEMBER_EVENTS).join(","), "and keeps its signing secret where only the server can read it");
const cs = lastCall("/v1/checkout/sessions");
ok(cs && cs.p.mode === "payment" && cs.p["line_items[0][price_data][unit_amount]"] === "30000" && cs.p["line_items[0][price_data][currency]"] === "usd", "Stripe page for $300.00");
ok(cs.p["payment_intent_data[metadata][tally_org]"] === ORG && cs.p["payment_intent_data[metadata][tally_job]"] === "j1" && cs.p["payment_intent_data[metadata][tally_by]"] === "Marcus" && cs.p["payment_intent_data[metadata][tally_src]"] === "link" && cs.p["metadata[tally_link]"] === tokenOf(r.body.url), "the payment carries the company, job, link and who started it");
ok(cs.p["payment_method_options[card][setup_future_usage]"] === "off_session", "keeping the card on file was asked for");
ok(cs.p.success_url === BASE + "/pay/done" && cs.p["payment_intent_data[receipt_email]"] === "priya@example.com", "the customer lands on a thank-you page and gets an email receipt");
ok(cs.p.customer === ST.customers[0].id && ST.customers[0].phone === "+15125550142" && ST.customers[0].name === "Priya Nair", "a Stripe customer was made for Priya");
ok(!DB.pay_jobs.some((x) => x.job_id === "j1"), "the job isn't tied to a Stripe customer until a payment on it goes through");
const firstLink = linkRow(r.body.url);
ok(firstLink.cap_cents === 30000 && firstLink.amount_cents === 30000 && Date.parse(firstLink.expires_at) - Date.now() > 6.9 * 86400e3 && Date.parse(firstLink.session_expires) - Date.now() < 24 * 3600e3, "the link lasts a week; the Stripe page behind it less than a day");
ok(stripeCalls.every((c) => c.ver === fn.STRIPE_VERSION && c.auth === "Bearer sk_test_123"), "every Stripe call names our API version");
const firstUrl = r.body.url;
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 300, save: true });
ok(r.body.url === firstUrl && calls("/v1/checkout/sessions") === 1, "asking again gives the same link (a second tap or a redrawn screen)");
ok(calls("/v1/webhook_endpoints") === 1, "the webhook is made only once");
ok(calls("/v1/customers") === 1, "and the customer only once");

let g = await getUrl("/p/" + tokenOf(firstUrl));
ok(g.status === 302 && g.loc === sessionOf(firstUrl).url, "the short link opens the Stripe page");
g = await getUrl("/p/ZZZZZZZZZZ");
ok(g.status === 404 && /isn't valid/.test(g.text), "a made-up code says so");
g = await getUrl("/pay/done");
ok(g.status === 200 && /Payment received/.test(g.text) && /text\/plain/.test(g.type), "the thank-you page");

const firstSession = sessionOf(firstUrl);
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 1063.5, save: true });
ok(r.body.ok && r.body.url !== firstUrl && firstSession.status === "expired" && linkRow(firstUrl).status === "expired", "a link for a different amount replaces the old one, which stops working");
g = await getUrl("/p/" + tokenOf(firstUrl));
ok(g.status === 410 && /expired\. Ask Ace Moving/.test(g.text), "the old short link says it expired");
const balanceLink = r.body.url;

/* ---------- texting a link ---------- */
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 1063.5, save: true, text: true });
ok(r.body.ok && r.body.url === balanceLink && r.body.texted === false && /Text it from your phone/.test(r.body.message) && sent.length === 0, "no company line: the app is told to text it from the phone");
DB.comm_lines.push({ org_id: ORG, phone_number: "+15125550000", enabled: true });
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 1063.5, save: true, text: true });
const tx = sent[sent.length - 1];
ok(r.body.texted === true && tx && tx.To === "+15125550142" && tx.From === "+15125550000", "with a company line, the customer is texted from it");
ok(tx && tx.Body.indexOf("Ace Moving: Here is your secure payment link for $1,063.50: " + balanceLink) === 0, "the text reads right: " + (tx && tx.Body));
ok(DB.comm_log.some((x) => x.purpose === "paylink" && x.job_id === "j1" && x.staff === "Marcus"), "and it is logged on the job");
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 1063.5, save: true, text: true });
ok(r.body.ok && r.body.texted === false && /texted a moment ago/.test(r.body.message) && sent.length === 1, "tapping Text again right away doesn't text the customer twice");

/* ---------- Stripe events ---------- */
let h = await hook({ id: "evt_x", type: "payment_intent.succeeded", data: { object: {} } }, { secret: "whsec_wrong" });
ok(h.status === 400, "an event with a bad signature is refused");
h = await hook({ id: "evt_x", type: "payment_intent.succeeded", data: { object: {} } }, { t: Math.floor(Date.now() / 1000) - 900 });
ok(h.status === 400, "an old event is refused (no replays)");
// Priya pays the balance link with her card and agrees to keep it on file
const piPaid = customerPays(sessionOf(balanceLink).id, "pm_ok");
h = await hook(piEvent(piPaid));
let j = doc("jobs/j1");
const pay = j.payments["st_" + piPaid.id];
ok(h.status === 200 && pay && pay.amt === 1063.5 && pay.method === "Visa ••4242 (pay link) · test" && pay.stripe === piPaid.id && pay.by === "Marcus" && pay.live === false, "the payment lands on the job, marked as test money: " + JSON.stringify(pay));
ok(j.status === "paid", "and the finished job is now Paid");
ok(logs("j1").some((e) => e === "Payment $1,063.50 (Visa ••4242 (pay link) · test)"), "with a line in the job's history");
ok(DB.pay_log.find((x) => x.pi === piPaid.id)?.status === "succeeded", "the ledger has it");
ok(DB.pay_jobs.some((x) => x.job_id === "j1" && x.customer_id === PRIYA() && x.livemode === false), "and the payment that went through ties the job to her Stripe customer");
let card = doc("vault/" + CARD_OK);
ok(card && card.cust === "5125550142" && card.brand === "Visa" && card.last4 === "4242" && card.exp === "03/30" && card.name === "Priya Nair" && card.via === "stripe" && card.live === false && card.jobs.join() === "j1", "the card is on file for Priya: brand, last four, expiry, the name on it, the job: " + JSON.stringify(card));
ok(!/cus_|pm_|\d{12,}/.test(JSON.stringify({ ...card, ts: 0 })), "and nothing in the app's copy can be charged: no Stripe ids, no card number");
const reg = DB.pay_cards.find((x) => x.id === CARD_OK);
ok(reg && reg.customer_id === PRIYA() && reg.pm_id === "pm_ok" && reg.fingerprint === "fpA" && reg.job_id === "j1", "the server keeps which Stripe card it is");
h = await hook(piEvent(piPaid));
j = doc("jobs/j1");
ok(Object.keys(j.payments).length === 2 && Object.keys(j.log).length === 1, "the same event again changes nothing");
await hook({ id: "evt_cs", type: "checkout.session.completed", livemode: false, data: { object: { id: sessionOf(balanceLink).id, payment_intent: piPaid.id, payment_status: "paid", metadata: {} } } });
ok(linkRow(balanceLink).status === "paid", "the link is marked paid");
g = await getUrl("/p/" + tokenOf(balanceLink));
ok(g.status === 200 && /payment is done/.test(g.text), "and the short link says the bill is paid");
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 10 });
ok(!r.body.ok && /Nothing is owed/.test(r.body.message), "nothing owed: no more links");
ok(!stripeCalls.some((c) => Object.keys(c.p).some((k) => /^payment_method_types/.test(k))), "nothing ever sends payment_method_types, which this Stripe version refuses");

/* ---------- a lost save can't lead to charging twice ---------- */
const j1 = doc("jobs/j1");
delete j1.payments["st_" + piPaid.id]; j1.status = "done";
putDoc(ORG, "jobs/j1", j1);   // a phone saved an old copy of the job over the payment
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 100 });
ok(!r.body.ok && /Nothing is owed/.test(r.body.message), "the ledger still counts the payment, so nobody can charge it again");
r = await app("tok-marcus", { action: "pay_check", org: ORG, jobId: "j1" });
j = doc("jobs/j1");
ok(r.body.ok && r.body.fixed === 1 && j.payments["st_" + piPaid.id] && j.payments["st_" + piPaid.id].amt === 1063.5 && r.body.owed === 0, "a check puts the payment back on the job");

/* ---------- a card typed into the app ---------- */
putDoc(ORG, "jobs/j3", job("j3", { payments: {} }));
r = await app("tok-dispatch", { action: "pay_intent", org: ORG, jobId: "j3", amount: 500, save: false });
let piC = lastCall("/v1/payment_intents");
ok(r.body.ok && /^pi_\d+_secret_abc$/.test(r.body.clientSecret) && r.body.returnUrl === BASE + "/pay/done", "the app gets a client secret to confirm with Stripe");
ok(piC.p.amount === "50000" && piC.p["allowed_payment_method_types[0]"] === "card" && !("payment_method_types[0]" in piC.p) && piC.p["payment_method_options[card][setup_future_usage]"] === "none" && piC.p["metadata[tally_src]"] === "card", "cards only (the way this Stripe version takes it), $500.00, not kept on file");
ok(ST.customers.length === 1 && piC.p.customer === ST.customers[0].id, "the same Stripe customer, since it's the same Priya");
const typedA = lastIntent();
confirms(typedA.id, "pm_mc");
r = await app("tok-dispatch", { action: "pay_check", org: ORG, jobId: "j3", pi: typedA.id });
j = doc("jobs/j3");
ok(r.body.ok && j.payments["st_" + typedA.id]?.amt === 500 && j.payments["st_" + typedA.id]?.method === "Mastercard ••4444 · test" && r.body.owed === 763.5, "after Stripe confirms, a check records it right away: $763.50 left");
ok(!DB.pay_cards.some((x) => x.pm_id === "pm_mc") && !DB.docs.some((d) => d.collection === "vault" && d.data.last4 === "4444"), "a card the customer didn't agree to keep is not kept");
r = await app("tok-dispatch", { action: "pay_check", org: ORG, jobId: "j1", pi: typedA.id });
ok(!r.body.ok && /another job/.test(r.body.message), "a payment can't be claimed for a different job");
r = await app("tok-dispatch", { action: "pay_intent", org: ORG, jobId: "j3", amount: 800 });
ok(!r.body.ok && /more than the \$763\.50/.test(r.body.message), "the next payment can't go over what's left");
r = await app("tok-dispatch", { action: "pay_intent", org: ORG, jobId: "j3", amount: 100, save: true });
ok(r.body.ok && lastCall("/v1/payment_intents").p["payment_method_options[card][setup_future_usage]"] === "off_session", "ticking Keep asks Stripe to keep the card");
const typedB = lastIntent();
r = await app("tok-dispatch", { action: "pay_intent", org: ORG, jobId: "j3", amount: 50 });
const typedC = lastIntent();
ok(r.body.ok && typedB.status === "canceled" && DB.pay_log.find((x) => x.pi === typedB.id)?.status === "canceled", "starting again cancels your own unfinished card payment, so it can't be finished later on top");
r = await app("tok-marcus", { action: "pay_intent", org: ORG, jobId: "j3", amount: 763.5 });
ok(!r.body.ok && /Another payment of \$50\.00 on this job was started a moment ago/.test(r.body.message) && typedC.status === "requires_payment_method", "someone else's card payment in progress is held back from what can be charged: " + r.body.message);
typedC.created -= 20 * 60;   // left on the screen for 20 minutes
r = await app("tok-marcus", { action: "pay_intent", org: ORG, jobId: "j3", amount: 763.5 });
const typedD = lastIntent();
ok(r.body.ok && typedC.status === "canceled" && typedD.amount === 76350, "one left unfinished for 15 minutes is cancelled, and the payment goes ahead");

/* ---------- the card on file ---------- */
r = await app("tok-marcus", { action: "pay_saved", org: ORG, jobId: "j3", vaultId: CARD_OK, amount: 263.5 });
ok(!r.body.ok && /kept on file on another job\. The office can charge it/.test(r.body.message) && typedD.status === "canceled", "a crew lead can't charge a card kept on another job (and his card box payment was cancelled as he moved on)");
r = await app("tok-dispatch", { action: "pay_saved", org: ORG, jobId: "j3", vaultId: CARD_OK, amount: 263.5, nonce: "tap-0000001" });
let pc = lastCall("/v1/payment_intents");
j = doc("jobs/j3");
ok(r.body.ok && r.body.message === "Charged $263.50 to Visa ••4242.", "the office charges it: " + r.body.message);
ok(pc.p.off_session === "true" && pc.p.confirm === "true" && pc.p.payment_method === "pm_ok" && pc.p.customer === PRIYA() && /^tally-saved-[0-9a-f]{40}$/.test(pc.idem) && pc.idem.indexOf("tap-") < 0, "charged without the customer present, under a key the server works out (not one the phone sends)");
ok(Object.values(j.payments).some((p: any) => p.amt === 263.5 && /Visa ••4242/.test(p.method)), "and recorded on the job at once");
r = await app("tok-dispatch", { action: "pay_saved", org: ORG, jobId: "j3", vaultId: CARD_OK, amount: 263.5, nonce: "tap-0000002" });
ok(!r.body.ok && /just charged \$263\.50/.test(r.body.message), "the same amount again within two minutes is stopped as a double tap");
putDoc(ORG, "jobs/j9", job("j9", { payments: {} }));
const confirmsBefore = stripeCalls.filter((c) => c.path === "/v1/payment_intents" && c.p.confirm === "true").length;
const two = await Promise.all([1, 2].map(() => app("tok-owner", { action: "pay_saved", org: ORG, jobId: "j9", vaultId: CARD_OK, amount: 100 })));
const confirmsMade = stripeCalls.filter((c) => c.path === "/v1/payment_intents" && c.p.confirm === "true").length - confirmsBefore;
ok(confirmsMade === 1 && two.filter((x) => x.body.ok).length === 1 && two.some((x) => /just charged|Another payment is starting/.test(x.body.message)), "two phones charging the card at the same moment: one charge (" + confirmsMade + ")");
// Priya keeps the same card again on a new job (a typed card, kept): one entry, both jobs
putDoc(ORG, "jobs/j10", job("j10", { payments: {} }));
r = await app("tok-marcus", { action: "pay_intent", org: ORG, jobId: "j10", amount: 100, save: true });
const typedK = lastIntent();
confirms(typedK.id, "pm_ok2");
await hook(piEvent(typedK));
const vaultCards = DB.docs.filter((d) => d.collection === "vault" && d.data.via === "stripe" && d.data.last4 === "4242");
ok(vaultCards.length === 1 && vaultCards[0].doc_id === CARD_OK2 && vaultCards[0].data.exp === "04/31" && vaultCards[0].data.jobs.sort().join() === "j1,j10", "the same card kept again shows once, with its new expiry and both jobs");
r = await app("tok-marcus", { action: "pay_saved", org: ORG, jobId: "j10", vaultId: CARD_OK2, amount: 50 });
ok(r.body.ok && /Charged \$50\.00/.test(r.body.message), "the crew lead charges a card kept on file on his own job");
r = await app("tok-marcus", { action: "pay_saved", org: ORG, jobId: "j3", vaultId: CARD_OK2, amount: 50 });
ok(!r.body.ok && /another job/.test(r.body.message), "but not on another job");
putDoc(ORG, "jobs/j4", job("j4", { payments: {} }));
putDoc(ORG, "vault/v_fake", { id: "v_fake", cust: "5125550142", type: "card", brand: "Visa", last4: "1881", stripe: { cus: "cus_9", pm: "pm_other", live: false } });
r = await app("tok-owner", { action: "pay_saved", org: ORG, jobId: "j4", vaultId: "v_fake", amount: 100 });
ok(!r.body.ok && /can't be charged here/.test(r.body.message) && PMS.pm_other.customer === "cus_9" && !stripeCalls.some((c) => c.p.payment_method === "pm_other"), "a card entry written by a phone, with someone else's Stripe ids in it, charges nothing");
DB.pay_cards.push({ id: "st_other", org_id: ORG, cust_key: "5125550142", customer_id: "cus_9", pm_id: "pm_other", fingerprint: "fpF", name: "", job_id: "jx", livemode: false });
putDoc(ORG, "vault/st_other", { id: "st_other", cust: "5125550142", type: "card", brand: "Visa", last4: "1881", via: "stripe", live: false });
r = await app("tok-owner", { action: "pay_saved", org: ORG, jobId: "j4", vaultId: "st_other", amount: 100 });
ok(!r.body.ok && /belongs to a different customer/.test(r.body.message), "a card of a different Stripe customer can't be charged on this job");
for (const pmId of ["pm_auth", "pm_decline"]) {
  PMS[pmId].customer = PRIYA();
  DB.pay_cards.push({ id: "st_" + pmId, org_id: ORG, cust_key: "5125550142", customer_id: PRIYA(), pm_id: pmId, fingerprint: PMS[pmId].card.fingerprint, name: "", job_id: "j4", livemode: false });
  putDoc(ORG, "vault/st_" + pmId, { id: "st_" + pmId, cust: "5125550142", type: "card", brand: "Visa", last4: PMS[pmId].card.last4, via: "stripe", live: false });
}
r = await app("tok-marcus", { action: "pay_saved", org: ORG, jobId: "j4", vaultId: "st_pm_auth", amount: 100 });
ok(!r.body.ok && r.body.needLink === true && /pay link instead/.test(r.body.message), "the bank wants the customer to approve: the app is told to send a pay link");
r = await app("tok-marcus", { action: "pay_saved", org: ORG, jobId: "j4", vaultId: "st_pm_decline", amount: 100 });
ok(!r.body.ok && /declined: not enough money on the card/.test(r.body.message), "a decline says why in plain words");
ok(!Object.keys(doc("jobs/j4").payments).length, "and nothing is recorded");
ok(Object.values(ST.intents).filter((x: any) => x.metadata.tally_job === "j4" && x.metadata.tally_src === "saved").every((x: any) => x.status === "canceled" || x.status === "requires_payment_method"), "failed tries stay unpaid");
putDoc(ORG, "vault/v_old", { id: "v_old", cust: "5125550142", type: "card", brand: "Visa", last4: "1111" });
r = await app("tok-marcus", { action: "pay_saved", org: ORG, jobId: "j4", vaultId: "v_old", amount: 100 });
ok(!r.body.ok && /can't be charged here/.test(r.body.message), "an old demo card (last four only) can't be charged");
DB.docs = DB.docs.filter((d) => d.path !== "vault/st_pm_decline");
r = await app("tok-marcus", { action: "pay_saved", org: ORG, jobId: "j4", vaultId: "st_pm_decline", amount: 100 });
ok(!r.body.ok && /no longer on file/.test(r.body.message), "a card taken off the list in the app can't be charged");

/* ---------- the crew's tip, on the same payment as the bill (Richie, Nov 7) ---------- */
// "the tip should come before the final bill . give a sub total then ask for a tip then give the final total",
// everywhere the bill is paid: Collect payment sends the tip apart from the amount toward the bill
const tipJob = (id: string, over: any = {}) => job(id, { payments: {}, assign: { truckId: "", crew: ["Dee", "Kim"] }, ...over });
putDoc(ORG, "jobs/tp0", tipJob("tp0", { status: "booked" }));
putDoc(ORG, "jobs/tp1", tipJob("tp1"));   // Dee's crew; $1,263.50 owed
putDoc(ORG, "jobs/tp9", tipJob("tp9", { assign: { truckId: "", crew: [] } }));
const tipCalls = () => calls("/v1/payment_intents") + calls("/v1/checkout/sessions");
const tipCallsBefore = tipCalls();
r = await app("tok-dee", { action: "pay_intent", org: ORG, jobId: "tp0", amount: 300, tip: 20 });
ok(!r.body.ok && r.body.message === "A tip goes on the bill after the move.", "no tip on a deposit: the move isn't done yet");
r = await app("tok-dispatch", { action: "pay_link", org: ORG, jobId: "tp9", amount: 100, tip: 20 });
ok(!r.body.ok && r.body.message === "A tip goes on the bill after the move.", "nor with nobody on the crew to get it");
putDoc(ORG, "org/settings", { ...settings, opt: { custTips: false } });
r = await app("tok-dee", { action: "pay_link", org: ORG, jobId: "tp1", amount: 100, tip: 20 });
ok(!r.body.ok && r.body.message === "A tip goes on the bill after the move.", "nor when the company has tips switched off");
putDoc(ORG, "org/settings", settings);
r = await app("tok-dee", { action: "pay_intent", org: ORG, jobId: "tp1", amount: 1263.5, tip: 1263.51 });
ok(!r.body.ok && /That tip looks too big/.test(r.body.message), "a tip over the bill (and over $500) is taken for a typo");
ok(fn.tipCents(settings, tipJob("x"), 500).tipC === 50000 && fn.tipCents(settings, tipJob("x", { quote: { total: 100 } }), 500).tipC === 50000 && !!fn.tipCents(settings, tipJob("x", { quote: { total: 100 } }), 500.01).err, "up to $500 on any bill, or up to the bill when it's bigger");
ok(fn.tipCents(settings, tipJob("x", { status: "booked" }), 0).tipC === 0 && fn.tipCents(settings, tipJob("x"), "abc").tipC === 0 && fn.tipCents(settings, tipJob("x"), -5).tipC === 0, "no tip (or nonsense) is no tip, on any job");
ok(tipCalls() === tipCallsBefore, "none of that reached Stripe");
// a card typed into the app: the card box is for the final total
r = await app("tok-dee", { action: "pay_intent", org: ORG, jobId: "tp1", amount: 1263.5, tip: 150 });
const tpC = lastCall("/v1/payment_intents"), tpA = lastIntent();
ok(r.body.ok && r.body.amount === 1413.5 && r.body.tip === 150, "the card box is for $1,413.50: the bill's $1,263.50 and a $150 tip");
ok(tpC.p.amount === "141350" && tpC.p["metadata[tally_tip]"] === "15000" && tpC.p["metadata[tally_src]"] === "card" && /\+ tip$/.test(tpC.p.description), "one Stripe payment for both, the tip noted on it");
ok(DB.pay_log.find((x) => x.pi === tpA.id)?.source === "card;tip=15000" && DB.pay_log.find((x) => x.pi === tpA.id)?.amount_cents === 141350, "the ledger keeps the tip apart from the start");
confirms(tpA.id, "pm_mc");
r = await app("tok-dee", { action: "pay_check", org: ORG, jobId: "tp1", pi: tpA.id });
j = doc("jobs/tp1");
const tpPay = j.payments["st_" + tpA.id];
ok(r.body.ok && tpPay && tpPay.amt === 1263.5 && tpPay.tip === 150 && r.body.owed === 0, "written down as $1,263.50 toward the bill and a $150 tip; nothing owed, not $150 overpaid: " + JSON.stringify(tpPay));
ok(j.status === "paid" && logs("tp1").indexOf("Payment $1,263.50 and a $150.00 tip for the crew (Mastercard ••4444 · test)") >= 0, "the job is Paid, and its history says the tip");
ok(DB.pay_log.find((x) => x.pi === tpA.id)?.source === "card;tip=15000", "still apart once Stripe says it's paid");
// the card on file (Priya's Visa, kept again on j10)
putDoc(ORG, "jobs/tp4", tipJob("tp4"));
r = await app("tok-dispatch", { action: "pay_saved", org: ORG, jobId: "tp4", vaultId: CARD_OK2, amount: 1263.5, tip: 200 });
const tpS = lastCall("/v1/payment_intents");
j = doc("jobs/tp4");
const tpSaved: any = Object.values(j.payments).find((p: any) => p.stripe);
ok(r.body.ok && r.body.message === "Charged $1,463.50 to Visa ••4242, with a $200.00 tip for the crew.", "the card on file is charged the final total: " + r.body.message);
ok(tpS.p.amount === "146350" && tpS.p["metadata[tally_tip]"] === "20000" && tpS.p["metadata[tally_src]"] === "saved" && tpS.p.off_session === "true", "one charge for the bill and the tip, the tip noted on it");
ok(tpSaved && tpSaved.amt === 1263.5 && tpSaved.tip === 200 && DB.pay_log.find((x) => x.pi === tpSaved.stripe)?.source === "saved;tip=20000", "written down as the bill's $1,263.50 and the $200 tip");
r = await app("tok-dispatch", { action: "pay_saved", org: ORG, jobId: "tp4", vaultId: CARD_OK2, amount: 1263.5, tip: 200 });
ok(!r.body.ok && r.body.message === "This card was just charged $1,463.50. Check the bill before charging it again.", "the same again a moment later is still caught as a double tap");
// a pay link: the bill and the tip as two lines on Stripe's page
putDoc(ORG, "jobs/tp2", tipJob("tp2"));
r = await app("tok-dee", { action: "pay_link", org: ORG, jobId: "tp2", amount: 1000, tip: 25 });
const tpL = lastCall("/v1/checkout/sessions"), tLink = r.body.url;
ok(r.body.ok && r.body.amount === 1000 && r.body.tip === 25 && r.body.message === "Payment link ready for $1,025.00 (with a $25.00 tip for the crew).", "a link for $1,000 of the bill and a $25 tip: " + r.body.message);
ok(tpL.p["line_items[0][price_data][unit_amount]"] === "100000" && tpL.p["line_items[1][price_data][unit_amount]"] === "2500" && tpL.p["line_items[1][price_data][product_data][name]"] === "Tip for your crew" && sessionOf(tLink).amount_total === 102500, "Stripe's page: the bill and the tip, $1,025.00 in all");
ok(tpL.p["payment_intent_data[metadata][tally_tip]"] === "2500" && tpL.p["metadata[tally_tip]"] === "2500" && /\+ tip$/.test(tpL.p["payment_intent_data[description]"]), "the tip noted on the payment the page makes");
ok(linkRow(tLink).amount_cents === 100000 && linkRow(tLink).cap_cents === 100000 && linkRow(tLink).meta.tip === 2500, "the link keeps the bill's part and the tip apart");
r = await app("tok-dee", { action: "pay_link", org: ORG, jobId: "tp2", amount: 1000, tip: 25 });
ok(r.body.url === tLink, "asking again gives the same link");
r = await app("tok-dee", { action: "pay_link", org: ORG, jobId: "tp2", amount: 1000, tip: 30, text: true });
const tLink2 = r.body.url, tpTx = sent[sent.length - 1];
ok(tLink2 !== tLink && linkRow(tLink).status === "expired" && linkRow(tLink2).meta.tip === 3000, "a different tip is a new link, and the old one stops working");
ok(r.body.texted === true && tpTx.Body === "Ace Moving: Here is your secure payment link for $1,030.00 (your bill and the tip for your crew): " + tLink2, "the text says the total and what's in it: " + tpTx.Body);
const tpPaid = customerPays(sessionOf(tLink2).id, "pm_ok");
h = await hook(piEvent(tpPaid));
j = doc("jobs/tp2");
const tpLp = j.payments["st_" + tpPaid.id];
ok(tpPaid.amount === 103000 && tpLp && tpLp.amt === 1000 && tpLp.tip === 30 && DB.pay_log.find((x) => x.pi === tpPaid.id)?.source === "link;tip=3000", "paid on the page: $1,000 toward the bill and the $30 tip: " + JSON.stringify(tpLp));
r = await app("tok-dee", { action: "pay_check", org: ORG, jobId: "tp2" });
ok(r.body.ok && r.body.owed === 263.5 && j.status === "done", "$263.50 still owed: the tip doesn't count toward the bill");
// the link's page made again for what's owed when it's opened keeps the tip
putDoc(ORG, "jobs/tp3", tipJob("tp3"));
r = await app("tok-dee", { action: "pay_link", org: ORG, jobId: "tp3", amount: 1263.5, tip: 50 });
const tLink3 = r.body.url, tpS3 = sessionOf(tLink3);
cash("tp3", 200);
g = await getUrl("/p/" + tokenOf(tLink3));
const tpS3b = sessionOf(tLink3);
ok(g.status === 302 && tpS3.status === "expired" && tpS3b.id !== tpS3.id && tpS3b.params["line_items[0][price_data][unit_amount]"] === "106350" && tpS3b.params["line_items[1][price_data][unit_amount]"] === "5000" && tpS3b.amount_total === 111350 && tpS3b.params["payment_intent_data[metadata][tally_tip]"] === "5000",
  "after $200 in cash, the texted link opens to $1,063.50 and still the $50 tip");
// a card payment in progress elsewhere holds back only its bill's part
putDoc(ORG, "jobs/tp5", tipJob("tp5"));
r = await app("tok-dee", { action: "pay_intent", org: ORG, jobId: "tp5", amount: 1000, tip: 100 });
r = await app("tok-dispatch", { action: "pay_intent", org: ORG, jobId: "tp5", amount: 263.5 });
ok(r.body.ok, "Dee's $1,000 (and $100 tip) on the screen leaves $263.50 to charge, not $163.50");
r = await app("tok-owner", { action: "pay_intent", org: ORG, jobId: "tp5", amount: 0.51 });
ok(!r.body.ok && /started a moment ago/.test(r.body.message), "and nothing more past that");

/* ---------- a pay link asks for what is owed when it is opened ---------- */
putDoc(ORG, "jobs/j12", job("j12", { payments: {} }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j12", amount: 1263.5 });
const link12 = r.body.url, s12 = sessionOf(link12);
cash("j12", 200);   // the customer paid $200 cash instead, and the crew recorded it
g = await getUrl("/p/" + tokenOf(link12));
const s12b = sessionOf(link12);
ok(g.status === 302 && s12.status === "expired" && s12b.id !== s12.id && s12b.amount_total === 106350 && g.loc === s12b.url, "after $200 in cash, opening the texted link asks for $1,063.50, and the old page is closed");
ok(linkRow(link12).cap_cents === 126350 && linkRow(link12).amount_cents === 106350, "the link still remembers it was for up to $1,263.50");
g = await getUrl("/p/" + tokenOf(link12));
ok(g.status === 302 && g.loc === s12b.url, "opened again with nothing changed: the same page");
cash("j12", 300);
r = await app("tok-owner", { action: "pay_check", org: ORG, jobId: "j12" });
ok(r.body.ok && r.body.owed === 763.5 && s12b.status === "expired" && linkRow(link12).status === "open", "a check after more cash closes the page that asked too much; the link itself stays good");
g = await getUrl("/p/" + tokenOf(link12));
ok(g.status === 302 && sessionOf(link12).amount_total === 76350, "and opens to a page for $763.50");
cash("j12", 763.5);
g = await getUrl("/p/" + tokenOf(link12));
ok(g.status === 200 && /This bill is paid/.test(g.text), "paid in full another way: the link says so instead of taking money");
putDoc(ORG, "jobs/j14", job("j14", { payments: {} }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j14", amount: 500 });
const link14 = r.body.url;
const pi14 = customerPays(sessionOf(link14).id, "pm_apple");   // paid, and Stripe's message hasn't come yet
g = await getUrl("/p/" + tokenOf(link14));
ok(g.status === 200 && /payment is done/.test(g.text) && doc("jobs/j14").payments["st_" + pi14.id]?.amt === 500 && linkRow(link14).status === "paid", "opening a link already paid says so, and writes the payment down without waiting for Stripe's message");
putDoc(ORG, "jobs/j15", job("j15", { payments: {} }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j15", amount: 300, save: true });
const link15 = r.body.url, s15 = sessionOf(link15);
r = await app("tok-dispatch", { action: "pay_intent", org: ORG, jobId: "j15", amount: 900 });
ok(r.body.ok && s15.status === "open", "a $300 deposit link stays open while $900 goes on a card: both fit the $1,263.50 bill");
const typed15 = lastIntent();
r = await app("tok-dispatch", { action: "pay_intent", org: ORG, jobId: "j15", amount: 1000 });
ok(r.body.ok && typed15.status === "canceled" && s15.status === "expired", "a $1,000 card payment closes the deposit page, which would take more than the $263.50 left");
g = await getUrl("/p/" + tokenOf(link15));
ok(g.status === 302 && sessionOf(link15).amount_total === 26350, "opened while that card payment is going through, the link asks only for the $263.50 left");

/* ---------- payments that were abandoned or are still going ---------- */
putDoc(ORG, "jobs/j11", job("j11", { payments: {} }));
r = await app("tok-dispatch", { action: "pay_intent", org: ORG, jobId: "j11", amount: 300 });
const typed11 = lastIntent();
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j11", amount: 1263.5 });
ok(!r.body.ok && /Another payment of \$300\.00/.test(r.body.message), "a pay link for the whole bill waits for a card payment someone else is in the middle of");
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j11", amount: 963.5 });
ok(r.body.ok, "a link for the rest is fine");
confirms(typed11.id, "pm_mc", "requires_payment_method"); typed11.last_payment_error = { code: "card_declined" };
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j11", amount: 1263.5 });
ok(r.body.ok && typed11.status === "canceled", "once that card is declined it no longer holds anything back");
DB.pay_locks.push({ org_id: ORG, job_id: "j11", until: new Date(Date.now() + 60e3).toISOString() });
const t0 = Date.now();
r = await app("tok-owner", { action: "pay_intent", org: ORG, jobId: "j11", amount: 10 });
ok(!r.body.ok && /Another payment is starting on this job/.test(r.body.message) && Date.now() - t0 >= 4500, "while another payment is starting on the job, a second one waits, then says to try again");
DB.pay_locks[DB.pay_locks.length - 1].until = new Date(Date.now() - 1000).toISOString();
r = await app("tok-owner", { action: "pay_intent", org: ORG, jobId: "j11", amount: 10 });
ok(r.body.ok && !DB.pay_locks.some((x) => x.job_id === "j11"), "a lock left behind by a request that died lets go by itself");

/* ---------- refunds and disputes ---------- */
ST.charges[piPaid.latest_charge].amount_refunded = 10000;   // Richie refunds $100 in Stripe
h = await hook(chargeEvent(piPaid));
j = doc("jobs/j1");
ok(h.status === 200 && j.payments["rf_" + piPaid.id]?.amt === -100 && j.payments["rf_" + piPaid.id].method === "Refund · Visa ••4242 (pay link) · test", "a refund in Stripe shows on the bill as its own line, taking $100 off");
ok(DB.pay_log.find((x) => x.pi === piPaid.id)?.refunded_cents === 10000, "the ledger has the refund");
ok(j.status === "done" && logs("j1").some((e) => /^Refunded \$100\.00 of the \$1,063\.50 payment/.test(e)) && logs("j1").some((e) => e === "Back to Complete: $100.00 is owed again"), "the Paid job is Complete again, with $100 owed, and the history says why");
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j1", amount: 100 });
ok(r.body.ok, "and the $100 can be collected again");
ok(doc("vault/" + CARD_OK2) && !doc("vault/" + CARD_OK), "writing the refund down leaves the card list alone (the card's newer entry stays)");
const linesNow = logs("j1").length;
await hook(chargeEvent(piPaid));
ok(logs("j1").length === linesNow, "the same refund message again changes nothing");
ST.disputes.push({ id: "dp_1", amount: 50000, status: "needs_response", payment_intent: typedA.id });
ST.charges[typedA.latest_charge].disputed = true;
await hook(disputeEvent(ST.disputes[0], "charge.dispute.created"));
j = doc("jobs/j3");
ok(j.payments["dp_" + typedA.id]?.amt === -500 && j.payments["dp_" + typedA.id].method === "Disputed · Mastercard ••4444 · test" && logs("j3").some((e) => /^The customer disputed the \$500\.00 payment.*Stripe holds \$500\.00/.test(e)), "a dispute takes the money off the bill while the bank decides");
r = await app("tok-dispatch", { action: "pay_check", org: ORG, jobId: "j3" });
ok(r.body.owed === 1000, "so those $500 are owed again, on top of the $500 left: $1,000");
ST.disputes[0].status = "won";
await hook(disputeEvent(ST.disputes[0], "charge.dispute.closed"));
j = doc("jobs/j3");
ok(!j.payments["dp_" + typedA.id] && logs("j3").some((e) => /^Dispute closed: the \$500\.00 Stripe held came back/.test(e)), "won: the money is back and the line comes off");
ST.disputes[0].status = "lost";
await hook(disputeEvent(ST.disputes[0], "charge.dispute.closed"));
ok(doc("jobs/j3").payments["dp_" + typedA.id]?.method === "Dispute lost · Mastercard ••4444 · test", "lost: the line stays, marked lost");

/* ---------- bank payments: pending, then cleared or bounced ---------- */
putDoc(ORG, "jobs/j5", job("j5", { payments: {} }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j5", amount: 1263.5 });
const piB = customerPays(sessionOf(r.body.url).id, "pm_bank", "processing");
await hook(piEvent(piB, "payment_intent.processing"));
j = doc("jobs/j5");
ok(j.payments["st_" + piB.id]?.pending === true && j.payments["st_" + piB.id].method === "Bank ••6789 (pay link) · test" && j.status === "paid", "a bank payment shows as pending (and counts, as the app counts pending payments)");
piB.status = "succeeded"; piB.amount_received = 126350;
await hook(piEvent(piB));
j = doc("jobs/j5");
ok(j.payments["st_" + piB.id] && !j.payments["st_" + piB.id].pending && logs("j5").some((e) => /^Bank payment cleared/.test(e)), "when it clears, pending comes off");
putDoc(ORG, "jobs/j6", job("j6", { payments: {} }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j6", amount: 1263.5 });
const piF = customerPays(sessionOf(r.body.url).id, "pm_bank", "processing");
await hook(piEvent(piF, "payment_intent.processing"));
ok(doc("jobs/j6").payments["st_" + piF.id]?.pending === true && doc("jobs/j6").status === "paid", "another bank payment pending, the job Paid");
piF.status = "requires_payment_method"; piF.last_payment_error = { code: "insufficient_funds", message: "The account has insufficient funds." };
await hook(piEvent(piF, "payment_intent.payment_failed"));
j = doc("jobs/j6");
ok(!j.payments["st_" + piF.id] && logs("j6").some((e) => /did not go through/.test(e)) && DB.pay_log.find((x) => x.pi === piF.id)?.status === "requires_payment_method", "it bounced: taken off the job, and the history says so");
ok(j.status === "done" && logs("j6").some((e) => e === "Back to Complete: $1,263.50 is owed again"), "and the job is no longer Paid");

/* ---------- paid twice ---------- */
putDoc(ORG, "jobs/j16", job("j16", { payments: {} }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j16", amount: 1263.5 });
const s16 = sessionOf(r.body.url);
cash("j16", 1263.5);   // paid in cash while the customer was paying on the page
const pi16 = customerPays(s16.id, "pm_apple");
await hook(piEvent(pi16));
ok(logs("j16").some((e) => /That's \$1,263\.50 more than the bill: refund the difference in Stripe/.test(e)), "a payment over the bill says how much too much, so it can be refunded");

/* ---------- test jobs, live mode, keys ---------- */
putDoc(ORG, "jobs/t1", job("t1", { test: true, payments: {} }));
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "t1", amount: 100 });
ok(r.body.ok, "test mode: a test job can be paid with a test card");
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "t1", amount: 100, text: true });
ok(r.body.texted === false && /Test job: nothing is texted/.test(r.body.message), "but its made-up phone number is never texted");
Deno.env.set("STRIPE_SECRET_KEY", "sk_live_999");
Deno.env.set("STRIPE_PUBLISHABLE_KEY", "pk_live_456");
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "t1", amount: 100 });
ok(!r.body.ok && /Test job: no real charges/.test(r.body.message), "live mode: test jobs can't be charged");
r = await app("tok-dispatch", { action: "pay_saved", org: ORG, jobId: "j4", vaultId: CARD_OK2, amount: 100 });
ok(!r.body.ok && /saved in Stripe test mode/.test(r.body.message), "a card saved in test mode isn't charged with the live key: " + r.body.message);
putDoc(ORG, "jobs/j17", job("j17", { payments: {} }));
r = await app("tok-dispatch", { action: "pay_check", org: ORG, jobId: "j10" });
ok(r.body.ok && r.body.owed === 1263.5, "in live mode, test payments don't count toward a bill (j10 had $150 of test money)");
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j17", amount: 1263.5 });
const liveLink = r.body.url;
ok(r.body.ok && /^cs_live_/.test(linkRow(liveLink).session_id) && DB.pay_config.some((x) => x.mode === "live" && x.status === "ready") && ST.customers.some((c: any) => c.livemode && c.phone === "+15125550142"), "live mode makes its own webhook, customer and pages");
h = await hook(piEvent({ ...piB, livemode: false }));
ok(h.status === 200 && /other-mode/.test(h.text), "a test-mode event arriving after the switch to live is left alone");
g = await getUrl("/p/" + tokenOf(link15));
ok(g.status === 302 && /^cs_live_/.test(sessionOf(link15).id), "an open link made in test mode opens to a live page after the switch");
Deno.env.set("STRIPE_SECRET_KEY", "sk_test_123");
Deno.env.set("STRIPE_PUBLISHABLE_KEY", "pk_test_456");
stripeDown = "auth";
r = await app("tok-marcus", { action: "pay_link", org: ORG, jobId: "j4", amount: 50 });
ok(!r.body.ok && /did not accept the key/.test(r.body.message) && !/sk_t/.test(r.body.message), "a key Stripe refuses: clear message, key not shown");
stripeDown = "";

/* ---------- the person behind a payment ---------- */
putDoc(ORG, "jobs/j18", job("j18", { payments: {} }));
r = await app("tok-boss", { action: "pay_link", org: ORG, jobId: "j18", amount: 100 });
ok(r.body.ok && lastCall("/v1/checkout/sessions").p["payment_intent_data[metadata][tally_by]"] === "#owner" && linkRow(r.body.url).created_by === "#owner", "an owner without a staff name is filed as #owner, not as nobody");

/* ---------- taking a card off file ---------- */
r = await app("tok-marcus", { action: "pay_forget", org: ORG, vaultId: CARD_OK2 });
ok(r.status === 403, "a crew lead can't remove cards on file");
r = await app("tok-owner", { action: "pay_forget", org: ORG, vaultId: CARD_OK2 });
ok(r.body.ok && ST.detached.indexOf("pm_ok2") >= 0 && ST.detached.indexOf("pm_ok") >= 0 && DB.pay_cards.filter((x) => x.fingerprint === "fpA").every((x) => !x.pm_id) && !doc("vault/" + CARD_OK2), "the office removes it: taken off the customer in Stripe and off MoveCrew's list");
r = await app("tok-owner", { action: "pay_saved", org: ORG, jobId: "j10", vaultId: CARD_OK2, amount: 10 });
ok(!r.body.ok && /can't be charged here/.test(r.body.message), "and it can't be charged again");
PMS.pm_ok2.customer = PRIYA();   // even if Stripe still had it attached
await hook(piEvent(typedK));
ok(!doc("vault/" + CARD_OK2) && !DB.pay_cards.some((x) => x.id === CARD_OK2 && x.pm_id), "writing its payment down again doesn't put it back on file");
putDoc(ORG, "vault/" + CARD_OK2, { id: CARD_OK2, cust: "5125550142", type: "card", brand: "Visa", last4: "4242", via: "stripe", live: false });
r = await app("tok-owner", { action: "pay_saved", org: ORG, jobId: "j10", vaultId: CARD_OK2, amount: 10 });
ok(!r.body.ok && /can't be charged here/.test(r.body.message), "and a phone putting its entry back can't either");

/* ---------- two phones switching payments on at once make one webhook ---------- */
DB.pay_config = DB.pay_config.filter((x) => x.mode !== "test"); ST.hooks.push({ id: "we_stale", url: BASE + "/stripe", secret: "whsec_lost", enabled_events: [] });
const before = calls("/v1/webhook_endpoints");
const results = await Promise.all([1, 2, 3].map((i) => app("tok-owner", { action: "pay_link", org: ORG, jobId: "j4", amount: 10 + i })));
const made = calls("/v1/webhook_endpoints") - before;
ok(made === 1, "three at once: one webhook made (" + made + ")");
ok(results.filter((x) => x.body.ok).length >= 1 && results.filter((x) => !x.body.ok).every((x) => /being switched on|Another payment is starting/.test(x.body.message)), "the others are asked to try again in a minute");
ok(!ST.hooks.some((w: any) => w.id === "we_stale") && ST.hooks.filter((w: any) => w.url === BASE + "/stripe" && !w.livemode).length === 1, "an old webhook to the same address, whose secret was lost, is replaced");

/* ---------- the webhook is kept current ---------- */
const testCfg = () => DB.pay_config.find((x) => x.mode === "test");
const testHook = () => ST.hooks.find((w: any) => w.id === testCfg().webhook_id);
let nb = calls("/v1/webhook_endpoints");
testCfg().updated_at = new Date(Date.now() - 7 * 3600e3).toISOString();
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j4", amount: 20 });
ok(r.body.ok && calls("/v1/webhook_endpoints") === nb && stripeCalls.some((c) => c.method === "GET" && c.path === "/v1/webhook_endpoints/" + testCfg().webhook_id) && Date.now() - Date.parse(testCfg().updated_at) < 60e3, "every few hours the webhook is checked; a healthy one is left alone");
testCfg().events = "payment_intent.succeeded"; testHook().enabled_events = ["payment_intent.succeeded"];
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j4", amount: 21 });
ok(r.body.ok && testHook().enabled_events.length === fn.PAY_EVENTS.length + fn.MEMBER_EVENTS.length && testCfg().events === fn.PAY_EVENTS.concat(fn.MEMBER_EVENTS).join(","), "a webhook made by an older version is told about the new events (refunds, disputes, memberships) right away");
testCfg().updated_at = new Date(Date.now() - 7 * 3600e3).toISOString();
ST.hooks = ST.hooks.filter((w: any) => w.livemode);
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j4", amount: 22 });
ok(r.body.ok && calls("/v1/webhook_endpoints") === nb + 1 && testCfg().webhook_secret === testHook().secret, "one deleted in Stripe is made again, with its new secret");

/* ---------- too many in an hour ---------- */
for (let i = 0; i < 45; i++) DB.pay_log.push({ pi: "pi_flood" + i, org_id: ORG, job_id: "jx", amount_cents: 100, status: "canceled", by_staff: "Dee", created_at: new Date().toISOString() });
putDoc(ORG, "jobs/j8", job("j8", { payments: {}, assign: { truckId: "", crew: ["Dee"] } }));
r = await app("tok-dee", { action: "pay_link", org: ORG, jobId: "j8", amount: 100 });
ok(!r.body.ok && /a lot of payments this hour/.test(r.body.message), "runaway payment attempts are capped per person");

/* ---------- cash, a card going through and a link page, all at once ---------- */
putDoc(ORG, "jobs/j20", job("j20", { payments: {} }));   // $1,263.50 owed
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j20", amount: 863.5 });
const s20 = sessionOf(r.body.url);
r = await app("tok-dispatch", { action: "pay_intent", org: ORG, jobId: "j20", amount: 400 });
const typed20 = lastIntent();
ok(r.body.ok && s20.status === "open", "an $863.50 link page and a $400 card payment fit the $1,263.50 bill together");
cash("j20", 300);
r = await app("tok-owner", { action: "pay_check", org: ORG, jobId: "j20" });
ok(r.body.ok && typed20.status === "requires_payment_method" && s20.status === "expired", "after $300 cash, the link page is closed: with the card going through it would go over the bill");
cash("j20", 700);
r = await app("tok-owner", { action: "pay_check", org: ORG, jobId: "j20" });
ok(r.body.ok && typed20.status === "canceled" && r.body.owed === 263.5, "after $700 more, the $400 card payment no longer fits the $263.50 left and is called off");
DB.pay_locks.push({ org_id: ORG, job_id: "j20", until: new Date(Date.now() + 60e3).toISOString() });
r = await app("tok-owner", { action: "pay_check", org: ORG, jobId: "j20" });
ok(r.body.ok && r.body.busy === true, "a check that can't get to the job (a payment is starting) says it was busy, so the app asks again");
DB.pay_locks = DB.pay_locks.filter((x) => x.job_id !== "j20");

/* ---------- a link replaced while it was being opened ---------- */
putDoc(ORG, "jobs/j21", job("j21", { payments: {} }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j21", amount: 1263.5 });
const old21 = r.body.url;
linkRow(old21).session_expires = new Date(Date.now() - 10e3).toISOString();   // its page ran out, so opening it makes a new one
const pagesBefore21 = Object.keys(ST.sessions).length;
DB.pay_locks.push({ org_id: ORG, job_id: "j21", until: new Date(Date.now() + 60e3).toISOString() });   // the office is making a new link
const opening = getUrl("/p/" + tokenOf(old21));
await new Promise((res) => setTimeout(res, 300));
linkRow(old21).status = "expired";   // which replaces this one
DB.pay_locks = DB.pay_locks.filter((x) => x.job_id !== "j21");
g = await opening;
ok(g.status === 410 && /expired/.test(g.text) && Object.keys(ST.sessions).length === pagesBefore21, "it says it expired, and no new Stripe page is made for it");

/* ---------- customers without a phone number ---------- */
const noPhone = (id: string) => job(id, { payments: {}, d: { name: "John Smith", phone: "", email: "", moveDate: "2026-10-06", time: "08:00" } });
putDoc(ORG, "jobs/j22", noPhone("j22")); putDoc(ORG, "jobs/j23", noPhone("j23"));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j22", amount: 300, save: true });
const s22 = sessionOf(r.body.url);
ok(r.body.ok && s22.params["payment_intent_data[metadata][tally_cust]"] === "job:j22", "a customer without a phone is known to Stripe by the job alone, never by name");
const pi22 = customerPays(s22.id, "pm_jsA");
await hook(piEvent(pi22));
const cardJ = await fn.cardId("pm_jsA");
ok(doc("vault/" + cardJ)?.cust === "job:j22", "the card kept on file names the job it belongs to");
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j23", amount: 300 });
const s23 = sessionOf(r.body.url);
ok(r.body.ok && s23.params.customer !== s22.params.customer, "another John Smith gets a Stripe customer of his own");
r = await app("tok-owner", { action: "pay_saved", org: ORG, jobId: "j23", vaultId: cardJ, amount: 100 });
ok(!r.body.ok && /different customer/.test(r.body.message), "and the first John Smith's card can't be charged on his job");

/* ---------- what a phone can't do to a bill ---------- */
putDoc(ORG, "jobs/j24", job("j24", { payments: { n1: { id: "n1", amt: -500, method: "Cash", ts: 1 } } }));
r = await app("tok-owner", { action: "pay_check", org: ORG, jobId: "j24" });
ok(r.body.ok && r.body.owed === 1263.5, "a negative payment written by a phone doesn't raise what is owed: " + r.body.owed);
putDoc(ORG, "jobs/j25", job("j25", { payments: {}, quote: { total: 1200, nte: 1380, deposit: 300 } }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j25", amount: 300, save: true });
await hook(piEvent(customerPays(sessionOf(r.body.url).id, "pm_v25")));   // a $300 deposit, card kept on file
const card25 = await fn.cardId("pm_v25");
const j25 = doc("jobs/j25"); j25.extras.e9 = { id: "e9", label: "Extra", amt: 3000, ts: 2 }; putDoc(ORG, "jobs/j25", j25);   // the bill grows to $4,263.50
// Richie, Oct 25: "Whatever price the move ends up is what the lead needs to charge the customer"
r = await app("tok-marcus", { action: "pay_saved", org: ORG, jobId: "j25", vaultId: card25, amount: 3963.51 });
ok(!r.body.ok && /more than the \$3,963\.50 still owed/.test(r.body.message), "a crew lead can't charge a card on file for more than is owed: " + r.body.message);
r = await app("tok-marcus", { action: "pay_saved", org: ORG, jobId: "j25", vaultId: card25, amount: 3963.5 });
pc = lastCall("/v1/payment_intents");
ok(r.body.ok && /^Charged \$3,963\.50 to /.test(r.body.message) && pc.p.amount === "396350" && pc.p.off_session === "true" && pc.p.payment_method === "pm_v25",
  "a crew lead charges the card on file for the whole bill, $4,263.50, past the quote's $1,380 estimated top price: " + r.body.message);
r = await app("tok-dispatch", { action: "pay_check", org: ORG, jobId: "j25" });
ok(r.body.ok && r.body.owed === 0, "nothing is left to pay: " + r.body.owed);
r = await app("tok-dispatch", { action: "pay_saved", org: ORG, jobId: "j25", vaultId: card25, amount: 10 });
ok(!r.body.ok && /Nothing is owed/.test(r.body.message), "so the card can't be charged again: " + r.body.message);

/* ---------- two owners without a staff name ---------- */
putDoc(ORG, "jobs/j26", job("j26", { payments: {} }));
r = await app("tok-boss", { action: "pay_intent", org: ORG, jobId: "j26", amount: 400 });
const typed26 = lastIntent();
ok(r.body.ok && typed26.metadata.tally_uid === "u-boss", "a card payment carries the person's user id");
r = await app("tok-boss2", { action: "pay_link", org: ORG, jobId: "j26", amount: 300 });
ok(r.body.ok && typed26.status === "requires_payment_method", "so a second owner without a staff name doesn't call off the first one's card payment");

/* ---------- a pay link's own payment is left to its page ---------- */
putDoc(ORG, "jobs/j27", job("j27", { payments: {} }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j27", amount: 500 });
const s27 = sessionOf(r.body.url);
const pi27: any = { id: "pi_page27", object: "payment_intent", amount: 50000, currency: "usd", customer: s27.params.customer, metadata: unflat(s27.params, "payment_intent_data[metadata]"),
  livemode: false, created: Math.floor(Date.now() / 1000) - 3600, status: "requires_payment_method", payment_method: null, latest_charge: null,
  last_payment_error: { code: "card_declined", message: "Your card was declined." }, payment_method_options: {}, checkout: true };
ST.intents.pi_page27 = pi27;   // the customer's card was declined on the page an hour ago
await hook(piEvent(pi27, "payment_intent.payment_failed"));
const refusedBefore = ST.refusedCancels || 0;
r = await app("tok-owner", { action: "pay_check", org: ORG, jobId: "j27" });
ok(r.body.ok && (ST.refusedCancels || 0) === refusedBefore && pi27.status === "requires_payment_method", "a check doesn't try to cancel it (Stripe wouldn't): closing the page is what stops it");

/* ---------- Stripe's message waits its turn ---------- */
putDoc(ORG, "jobs/j28", job("j28", { payments: {} }));
r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j28", amount: 500 });
const pi28 = customerPays(sessionOf(r.body.url).id, "pm_apple");
DB.pay_locks.push({ org_id: ORG, job_id: "j28", until: new Date(Date.now() + 60e3).toISOString() });
const t28 = Date.now();
setTimeout(() => { DB.pay_locks = DB.pay_locks.filter((x) => x.job_id !== "j28"); }, 1000);
h = await hook(piEvent(pi28));
ok(h.status === 200 && Date.now() - t28 >= 900 && doc("jobs/j28").payments["st_" + pi28.id]?.amt === 500, "a payment message arriving while the job is busy waits for it, then is written down");

/* ---------- events that aren't ours ---------- */
const stray = { id: "pi_stray", object: "payment_intent", amount: 500, currency: "usd", metadata: { tally_org: "33333333-3333-3333-3333-333333333333", tally_job: "j1" }, livemode: false, created: 1, status: "succeeded", payment_method: null, latest_charge: null };
ST.intents.pi_stray = stray;
h = await hook(piEvent(stray));
ok(h.status === 200 && !DB.pay_log.some((x) => x.pi === "pi_stray"), "a payment naming a company that doesn't exist is ignored, not retried forever");

/* ---------- refunds from the app (batch 15) ---------- */
{
  putDoc(ORG, "jobs/j30", job("j30", { payments: {} }));
  r = await app("tok-owner", { action: "pay_link", org: ORG, jobId: "j30", amount: 500 });
  const pi30 = customerPays(sessionOf(r.body.url).id, "pm_apple");
  await hook(piEvent(pi30));
  ok(doc("jobs/j30").payments["st_" + pi30.id]?.amt === 500, "a $500 card payment on j30 to refund");
  const refund = (tok: string, x: any) => app(tok, { action: "pay_refund", org: ORG, jobId: "j30", pi: pi30.id, reason: "requested_by_customer", nonce: "tap-r000001", ...x });
  r = await refund("tok-owner", { amount: 100, reason: "duplicate" });
  let jr = doc("jobs/j30"), led = DB.pay_log.find((x) => x.pi === pi30.id);
  ok(r.body.ok && /^Refunded \$100\.00 to .+\. It shows on their statement in 5 to 10 days\.$/.test(r.body.message) && !/ · test/.test(r.body.message), "the owner refunds $100: " + r.body.message);
  ok((ST.refunds || []).length === 1 && ST.refunds[0].amount === 10000 && ST.refunds[0].reason === "duplicate" && ST.refunds[0].metadata.tally_by === "Owner" && ST.refunds[0].metadata.tally_job === "j30",
    "Stripe gives back $100 of that payment, why, and who");
  ok(jr.payments["rf_" + pi30.id]?.amt === -100 && led.refunded_cents === 10000 && logs("j30").some((e) => /^Refunded \$100\.00 of the \$500\.00 payment/.test(e)),
    "on the bill at once: its own line taking $100 off, in the ledger and the job's activity");
  r = await refund("tok-owner", { amount: 100, reason: "duplicate" });
  ok(r.body.ok && ST.refunds.length === 1 && DB.pay_log.find((x) => x.pi === pi30.id).refunded_cents === 10000, "the same tap sent again gives nothing back twice");
  r = await refund("tok-owner", { amount: 450, nonce: "tap-r000002" });
  ok(!r.body.ok && r.body.message === "That is more than the $400.00 left of that payment." && ST.refunds.length === 1, "more than is left: refused");
  r = await refund("tok-dispatch", { amount: 50, nonce: "tap-r000003" });
  ok(r.status === 403 && r.body.message === "Only the owner gives refunds in this company.", "dispatch: no refunds to start");
  putDoc(ORG, "org/settings", { ...doc("org/settings"), opt: { ...(doc("org/settings").opt || {}), dispatchRefund: true } });
  r = await refund("tok-dispatch", { amount: 50, nonce: "tap-r000003" });
  ok(r.body.ok && DB.pay_log.find((x) => x.pi === pi30.id).refunded_cents === 15000 && ST.refunds[1].metadata.tally_by === "Dispatch", "with Options › Dispatch can give refunds on, dispatch can");
  r = await refund("tok-marcus", { amount: 10, nonce: "tap-r000004" });
  ok(r.status === 403, "a crew lead can't");
  r = await refund("tok-owner", { amount: 10, nonce: "x" });
  ok(!r.body.ok && r.body.message === "Try again.", "a tap without its id is refused");
  r = await refund("tok-owner", { amount: 10, pi: "pi_999999", nonce: "tap-r000005" });
  ok(!r.body.ok && r.body.message === "That payment isn't on this job.", "a payment that isn't on this job");
  DB.pay_log.push({ pi: "pi_clearing", org_id: ORG, job_id: "j30", amount_cents: 20000, refunded_cents: 0, disputed_cents: 0, status: "processing", source: "link", method: "Bank ••6789", livemode: false, account: "" });
  r = await refund("tok-owner", { amount: 10, pi: "pi_clearing", nonce: "tap-r000006" });
  ok(!r.body.ok && /hasn't cleared yet/.test(r.body.message), "a bank payment still clearing waits");
  r = await refund("tok-owner", { amount: 350, nonce: "tap-r000007" });
  ok(r.body.ok && DB.pay_log.find((x) => x.pi === pi30.id).refunded_cents === 50000 && doc("jobs/j30").payments["rf_" + pi30.id]?.amt === -500, "the rest: all $500 back");
  r = await refund("tok-owner", { amount: 1, nonce: "tap-r000008" });
  ok(!r.body.ok && r.body.message === "That payment has been given back already.", "nothing left to give back");
  putDoc(ORG, "org/settings", { ...doc("org/settings"), opt: { ...(doc("org/settings").opt || {}), dispatchRefund: false } });
}

/* ---------- autopay for storage (batch 15) ---------- */
{
  const yday = new Date(Date.now() - 864e5).toISOString().slice(0, 10), tmr = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
  // one of Priya's cards still on file (not the test cards that ask for approval or are declined)
  const pc = DB.pay_cards.find((x) => x.customer_id === PRIYA() && x.pm_id && ["pm_auth", "pm_decline"].indexOf(x.pm_id) < 0 && doc("vault/" + x.id));
  ok(!!pc, "Priya has a card on file for autopay");
  const acct = (id: string, over: any = {}) => ({ id, status: "storage", createdAt: Date.now() - 40 * 864e5,
    d: { name: "Priya Nair", phone: "512-555-0142", email: "priya@example.com", jobType: "storage", moveDate: "", time: "",
      sto: { vaults: ["v1"], prices: { v1: 150 }, start: yday, since: yday, from: "", out: "", outJob: "", autopay: { vault: pc.id, label: "Visa ending 4242", by: "Owner", at: 1 } } },
    quote: { total: 0 }, assign: { truckId: "", crew: [] }, signed: {}, payments: {}, materials: {}, log: {},
    extras: { ["sm_" + yday]: { id: "sm_" + yday, label: "Storage: Unit #1", amt: 150, ts: 1 } }, ...over });
  putDoc(ORG, "jobs/s30", acct("s30"));
  const auto = (tok: string, jobId: string, bill: string) => app(tok, { action: "pay_auto", org: ORG, jobId, bill });
  const autoIntents = () => Object.values(ST.intents).filter((x: any) => /^auto:/.test(String(x.metadata && x.metadata.tally_src || ""))).length;
  r = await auto("tok-owner", "s30", "sm_" + yday);
  let a = doc("jobs/s30"), row = DB.pay_log.find((x) => x.job_id === "s30");
  ok(r.body.ok && r.body.tried === true && /^Charged \$150\.00 to /.test(r.body.message), "the bill: the card on file is charged what's owed, $150: " + r.body.message);
  ok(row && row.source === "auto:sm_" + yday && row.status === "succeeded" && row.amount_cents === 15000, "the ledger knows it was autopay, for that bill");
  const line: any = Object.values(a.payments).find((x: any) => x && x.stripe);
  ok(line && line.amt === 150 && / \(autopay\) · test$/.test(line.method) && a.status === "storage", "on the account: $150 paid, (autopay) — and it stays in storage");
  ok(a.d.sto.autoTry && a.d.sto.autoTry.bill === "sm_" + yday && a.d.sto.autoTry.ok === true && !("skip" in a.d.sto.autoTry) && a.d.sto.autopay.vault === pc.id && a.d.sto.vaults[0] === "v1",
    "how it went is on the account (and the rest of its storage is as it was)");
  const n1 = autoIntents();
  r = await auto("tok-dispatch", "s30", "sm_" + yday);
  ok(r.body.tried === true && /already ran/.test(r.body.message) && autoIntents() === n1, "another office phone asking for the same bill: no second charge");
  r = await auto("tok-marcus", "s30", "sm_" + yday);
  ok(r.status === 403, "only the office runs autopay");
  r = await auto("tok-owner", "s30", "sm_" + tmr);
  ok(!r.body.ok && r.body.message === "That bill isn't due.", "a bill that isn't there yet");
  r = await auto("tok-owner", "j30", "sm_" + yday);
  ok(!r.body.ok && r.body.message === "That isn't a storage account.", "a move isn't a storage account");
  putDoc(ORG, "jobs/s31", acct("s31", { d: { ...acct("s31").d, sto: { ...acct("s31").d.sto, autopay: undefined } } }));
  r = await auto("tok-owner", "s31", "sm_" + yday);
  ok(!r.body.ok && r.body.message === "Autopay is off on this account.", "autopay off: nothing");
  // a declined card: said once, on the account and in its activity, and not tried again for that bill
  PMS["pm_decline"].customer = PRIYA();
  putDoc(ORG, "vault/st_pm_decline", { id: "st_pm_decline", cust: "5125550142", type: "card", brand: "Visa", last4: PMS["pm_decline"].card.last4, via: "stripe", live: false });
  putDoc(ORG, "jobs/s32", acct("s32", { d: { ...acct("s32").d, sto: { ...acct("s32").d.sto, autopay: { vault: "st_pm_decline", label: "Visa ending 0002" } } } }));
  r = await auto("tok-owner", "s32", "sm_" + yday);
  a = doc("jobs/s32");
  ok(!r.body.ok && r.body.tried === true && /declined: not enough money on the card/.test(r.body.message) && a.d.sto.autoTry.ok === false && /declined/.test(a.d.sto.autoTry.msg) &&
    logs("s32").some((e) => e.indexOf("Autopay didn't go through for the " + yday + " bill: The card was declined: not enough money on the card") === 0), "declined: said on the account and in its activity");
  const n2 = autoIntents();
  r = await auto("tok-owner", "s32", "sm_" + yday);
  ok(r.body.tried === true && !r.body.ok && autoIntents() === n2, "and not tried again for that bill");
  putDoc(ORG, "jobs/s33", acct("s33", { payments: { c1: { id: "c1", amt: 150, method: "Cash", date: yday, ts: 2 } } }));
  r = await auto("tok-owner", "s33", "sm_" + yday);
  ok(r.body.ok && r.body.nothing === true && !DB.pay_log.some((x) => x.job_id === "s33"), "paid already: nothing to charge");
  const cs = fn.custSto(doc("org/settings"), doc("jobs/s30"));
  ok(cs && cs.autopay && cs.autopay.label === "Visa ending 4242" && fn.custSto(doc("org/settings"), doc("jobs/s31")).autopay === null, "the customer's copy says which card pays");
}

/* ---------- tap to pay (batch 15b) ---------- */
{
  // the shop address as Stripe takes an address
  const ua = fn.usAddress;
  const a1 = ua("418 Oak St, Suite 2, Portland, OR 97201, USA");
  ok(a1 && a1.line1 === "418 Oak St" && a1.line2 === "Suite 2" && a1.city === "Portland" && a1.state === "OR" && a1.postal_code === "97201" && a1.country === "US",
    "a shop address with a suite and the country: " + JSON.stringify(a1));
  const a2 = ua("  77 Ridge Rd,  Austin , tx  78701-1234 "), a3 = ua("418 Oak St, Portland OR 97201");
  ok(a2 && a2.line1 === "77 Ridge Rd" && !("line2" in a2) && a2.city === "Austin" && a2.state === "TX" && a2.postal_code === "78701" && a3 && a3.city === "Portland" && a3.state === "OR",
    "extra spaces, a lowercase state, a ZIP+4, no comma before the state");
  ok(ua("418 Oak St Portland OR 97201") === null && ua("Portland, OR 97201") === null && ua("") === null && ua("418 Oak St, Portland, Oregon") === null,
    "an address that isn't street, city, state and ZIP: none");
  ok(fn.methodLabel(PMS.pm_tap) === "Visa ••4242" && fn.methodLabel(PMS.pm_tapgp) === "Google Pay (Mastercard ••4444)", "a tapped card, or a phone's wallet, reads like a card");

  // the phone's reader signing in
  const tok = (t: string) => app(t, { action: "pay_tap_token", org: ORG });
  r = await tok("tok-marcus");
  ok(r.status === 200 && r.body.ok && /^pst_test_\d+$/.test(r.body.secret) && r.body.live === false && r.body.account === "" && calls("/v1/terminal/connection_tokens") === 1,
    "a crew lead's phone gets a connection token for its reader (test mode, the platform's account)");
  r = await tok("tok-kim");
  ok(r.status === 403 && !r.body.secret && calls("/v1/terminal/connection_tokens") === 1, "a mover's phone doesn't");
  const S0 = doc("org/settings");
  putDoc(ORG, "org/settings", { ...S0, opt: { ...(S0.opt || {}), leadPay: false } });
  r = await tok("tok-marcus");
  ok(r.status === 403 && r.body.message === "The office collects payments in this company.", "leads not collecting payment: no reader for them");
  putDoc(ORG, "org/settings", { ...S0, opt: { ...(S0.opt || {}), payTap: false } });
  r = await tok("tok-owner");
  ok(!r.body.ok && r.body.message === "Tap to pay is off in Options." && calls("/v1/terminal/connection_tokens") === 1, "Options › Tap to pay off: no reader");
  r = await app("tok-marcus", { action: "pay_tap", org: ORG, jobId: "j1", amount: 100 });
  ok(!r.body.ok && r.body.message === "Tap to pay is off in Options.", "and no tap payments");
  putDoc(ORG, "org/settings", S0);

  // Ace's own location is found among the account's (a second page of them), not made again
  ST.locations = [];
  for (let i = 0; i < 100; i++) ST.locations.push({ id: "tml_other" + i, object: "terminal.location", display_name: "Someone else", address: {}, metadata: { tally_org: "44444444-4444-4444-4444-4444444444" + String(i).padStart(2, "0") }, livemode: false });
  ST.locations.push({ id: "tml_ace", object: "terminal.location", display_name: "Ace Moving", address: {}, metadata: { tally_org: ORG }, livemode: false });
  putDoc(ORG, "jobs/j40", job("j40", { payments: {} }));   // 1263.50 owed
  const tap = (t: string, jobId: string, x: any = {}) => app(t, { action: "pay_tap", org: ORG, jobId, ...x });
  const pages0 = ST.locPages || 0, nIntents = Object.keys(ST.intents).length;
  r = await tap("tok-marcus", "j40", { amount: 300, tip: 45 });
  const pi40 = ST.intents[r.body.pi], c40 = lastCall("/v1/payment_intents");
  ok(r.body.ok && r.body.clientSecret === r.body.pi + "_secret_abc" && r.body.location === "tml_ace" && r.body.live === false && r.body.account === "" && r.body.merchant === "Ace Moving" &&
    r.body.amount === 345 && r.body.tip === 45, "Marcus starts a $300 tap with a $45 tip: the payment, Ace's location, and the name on Stripe's tap screen");
  ok((ST.locPages || 0) - pages0 === 2 && calls("/v1/terminal/locations") === 0, "Ace's location was on the second page of the account's: found, nothing made");
  ok(c40.p["allowed_payment_method_types[0]"] === "card_present" && !("allowed_payment_method_types[1]" in c40.p) && c40.p.capture_method === "automatic" && c40.p.amount === "34500" &&
    !Object.keys(c40.p).some((k) => /^payment_method_types|^payment_method_options/.test(k)) && c40.p["metadata[tally_src]"] === "tap" && c40.p["metadata[tally_tip]"] === "4500" &&
    c40.p["metadata[tally_by]"] === "Marcus" && Object.keys(ST.intents).length === nIntents + 1, "a card or phone tap, this Stripe version's way: card_present, taken at once, $345 with the tip");
  const row40 = DB.pay_log.find((x) => x.pi === pi40.id);
  ok(row40 && row40.source === "tap;tip=4500" && row40.status === "requires_payment_method" && row40.by_staff === "Marcus" && !doc("jobs/j40").payments["st_" + pi40.id],
    "in the ledger as a tap, waiting for it; nothing on the bill yet");
  // the phone took the tap and says so
  taps(pi40.id);
  r = await app("tok-marcus", { action: "pay_check", org: ORG, jobId: "j40", pi: pi40.id });
  const line40 = doc("jobs/j40").payments["st_" + pi40.id];
  ok(r.body.ok && line40 && line40.amt === 300 && line40.tip === 45 && line40.method === "Visa ••4242 (tap to pay) · test" && DB.pay_log.find((x) => x.pi === pi40.id).status === "succeeded",
    "on the bill once the phone says it went through: $300 and the crew's $45, Visa ••4242 (tap to pay)");
  ok(logs("j40").some((e) => e === "Payment $300.00 and a $45.00 tip for the crew (Visa ••4242 (tap to pay) · test)"), "and in the job's activity");

  // a tap that didn't happen holds the amount back from the office until it's called off
  r = await tap("tok-marcus", "j40", { amount: 900 });
  const piX = r.body.pi;
  ok(r.body.ok && r.body.location === "tml_ace" && ST.locPages - pages0 === 2, "a second tap: the location is known now, no looking again");
  r = await tap("tok-owner", "j40", { amount: 900 });
  ok(!r.body.ok && /^Another payment of \$900\.00 on this job was started a moment ago/.test(r.body.message), "while Marcus's tap is open, the office can't start the same $900");
  r = await app("tok-dispatch", { action: "pay_tap_cancel", org: ORG, jobId: "j40", pi: piX });
  ok(r.status === 403 && ST.intents[piX].status === "requires_payment_method", "only the one who started it calls it off");
  r = await app("tok-marcus", { action: "pay_tap_cancel", org: ORG, jobId: "j40", pi: piX });
  ok(r.body.ok && r.body.piStatus === "canceled" && ST.intents[piX].status === "canceled" && DB.pay_log.find((x) => x.pi === piX).status === "canceled", "Marcus's phone calls it off: canceled at Stripe and in the ledger");
  r = await tap("tok-owner", "j40", { amount: 900 });
  ok(r.body.ok, "and the office can take it now");
  const piO = r.body.pi;
  taps(piO, "pm_tapgp");
  r = await app("tok-owner", { action: "pay_tap_cancel", org: ORG, jobId: "j40", pi: piO });
  ok(r.body.ok && r.body.piStatus === "succeeded" && doc("jobs/j40").payments["st_" + piO]?.method === "Google Pay (Mastercard ••4444) (tap to pay) · test",
    "a tap that went through after all isn't called off: it's written down");
  r = await app("tok-owner", { action: "pay_tap_cancel", org: ORG, jobId: "j40", pi: DB.pay_log.find((x) => x.job_id === "j30").pi });
  ok(!r.body.ok && r.body.message === "That payment isn't on this job.", "only a tap on this job is called off");
  r = await tap("tok-owner", "j40", { amount: 100 });
  ok(!r.body.ok && /more than the \$63\.50 still owed/.test(r.body.message), "past what's owed: refused, as for any card");

  // another company on the platform's account: its location is made from its shop address, once
  DB.pay_orgs.push({ org_id: ORG2, enabled: true });
  const tap2 = () => app("tok-stranger", { action: "pay_tap", org: ORG2, jobId: "s1", amount: 50 });
  r = await tap2();
  ok(!r.body.ok && /needs the shop's address first, written as street, city, state and ZIP \(Setup › Company\)/.test(r.body.message) && calls("/v1/terminal/locations") === 0,
    "no shop address: it says what's needed, and nothing is made");
  putDoc(ORG2, "org/settings", { company: "Stranger Co", shopAddress: "9 Elm Ave, Unit B, Salem, OR 97301" });
  r = await tap2();
  const loc2 = lastCall("/v1/terminal/locations");
  ok(r.body.ok && /^tml_\d+$/.test(r.body.location) && r.body.location !== "tml_ace" && r.body.merchant === "Stranger Co" && loc2.p.display_name === "Stranger Co" &&
    loc2.p["address[line1]"] === "9 Elm Ave" && loc2.p["address[line2]"] === "Unit B" && loc2.p["address[city]"] === "Salem" && loc2.p["address[state]"] === "OR" &&
    loc2.p["address[postal_code]"] === "97301" && loc2.p["address[country]"] === "US" && loc2.p["metadata[tally_org]"] === ORG2 && /^tally-loc-/.test(loc2.idem),
    "its location: made from the shop address, marked as its own");
  r = await app("tok-stranger", { action: "pay_tap_cancel", org: ORG2, jobId: "s1", pi: r.body.pi });
  r = await tap2();
  ok(r.body.ok && calls("/v1/terminal/locations") === 1, "and made once");
  await app("tok-stranger", { action: "pay_tap_cancel", org: ORG2, jobId: "s1", pi: r.body.pi });
  DB.pay_orgs.splice(DB.pay_orgs.findIndex((x) => x.org_id === ORG2), 1);
}

/* ---------- the card fee (batch 20c) ---------- */
{
  // the earlier payments are an hour old, so the hour's limit on payments doesn't get in the way here
  const hourAgo = new Date(Date.now() - 3700e3).toISOString();
  DB.pay_log.forEach((x) => { x.created_at = hourAgo; }); DB.pay_links.forEach((x) => { x.created_at = hourAgo; });
  const S0 = doc("org/settings");
  putDoc(ORG, "org/settings", { ...S0, opt: { ...(S0.opt || {}), cardFee: true }, cardFeePct: 3 });
  putDoc(ORG, "jobs/jF1", job("jF1", { payments: {} }));   // 1263.50 owed
  // a credit card typed in, read on the phone first
  r = await app("tok-owner", { action: "pay_intent", org: ORG, jobId: "jF1", amount: 500, pm: "pm_credit", save: true });
  let fc = lastCall("/v1/payment_intents");
  const fA = lastIntent();
  ok(r.body.ok && r.body.fee === 15 && r.body.pct === 3 && r.body.amount === 515, "a credit card typed in: the server says the 3% card fee, $15.00 on $500.00, $515.00 in all");
  ok(fc.p.amount === "51500" && fc.p["amount_details[surcharge][amount]"] === "1500" && fc.p["amount_details[surcharge][enforce_validation]"] === "enabled" && fc.ver === fn.STRIPE_PREVIEW &&
    fc.p.payment_method === "pm_credit" && fc.p["metadata[tally_fee]"] === "1500" && !fc.p.confirm, "the payment carries it as Stripe's surcharge, checked by Stripe, on the preview API version, and waits for the phone");
  ok(calls("/v1/payment_methods/pm_credit", "GET") === 1 && fA.amount_details && fA.amount_details.surcharge.status === "available", "Stripe was asked about the card itself");
  ok(DB.pay_log.find((x) => x.pi === fA.id)?.source === "card;fee=1500" && DB.pay_log.find((x) => x.pi === fA.id)?.amount_cents === 51500, "the ledger keeps the fee like a tip");
  confirms(fA.id, "pm_credit");
  r = await app("tok-owner", { action: "pay_check", org: ORG, jobId: "jF1", pi: fA.id });
  j = doc("jobs/jF1");
  const eA = j.payments["st_" + fA.id];
  ok(eA && eA.amt === 500 && eA.fee === 15 && r.body.owed === 763.5, "written down: $500.00 off the bill, the $15.00 card fee its own, $763.50 still owed");
  ok(logs("jF1").some((x) => /Payment \$500\.00 and a \$15\.00 card fee \(Visa ••1111/.test(x)), "the job's history says the fee");
  const CARD_CR = await fn.cardId("pm_credit");
  ok(!!doc("vault/" + CARD_CR), "kept on file, as the customer agreed");
  const ccA = fn.custCopy(ORG, doc("org/settings"), j, { company: "Ace Moving", phone: "", paidC: 50000 });
  ok(ccA.payTerms.fee === 3 && ccA.payTerms.disc === 0 && ccA.pays.some((p: any) => p.amt === 500 && p.fee === 15), "the customer app is told about the card fee, and sees it on the receipt");
  // a debit card: no fee
  r = await app("tok-owner", { action: "pay_intent", org: ORG, jobId: "jF1", amount: 100, pm: "pm_debit" });
  fc = lastCall("/v1/payment_intents");
  ok(r.body.ok && r.body.fee === 0 && r.body.amount === 100 && fc.p.amount === "10000" && !("amount_details[surcharge][amount]" in fc.p) && fc.ver === fn.STRIPE_VERSION, "a debit card: no fee, the usual API version");
  // a card on file: the fee is said first, then charged when the phone asks again with it
  const before = calls("/v1/payment_intents");
  r = await app("tok-owner", { action: "pay_saved", org: ORG, jobId: "jF1", vaultId: CARD_CR, amount: 200, nonce: "fee-00001" });
  ok(!r.body.ok && r.body.feeAsk && r.body.fee === 6 && r.body.amount === 206 && /Visa ••1111/.test(r.body.card) && calls("/v1/payment_intents") === before, "a credit card on file: the fee comes first ($6.00, $206.00 in all), and nothing is charged");
  r = await app("tok-owner", { action: "pay_saved", org: ORG, jobId: "jF1", vaultId: CARD_CR, amount: 200, nonce: "fee-00002", fee: 5 });
  ok(!r.body.ok && r.body.feeAsk && r.body.fee === 6 && calls("/v1/payment_intents") === before, "asked again with a different fee: it says the fee again, and doesn't charge");
  r = await app("tok-owner", { action: "pay_saved", org: ORG, jobId: "jF1", vaultId: CARD_CR, amount: 200, nonce: "fee-00003", fee: 6 });
  fc = lastCall("/v1/payment_intents");
  j = doc("jobs/jF1");
  ok(r.body.ok && r.body.message === "Charged $206.00 to Visa ••1111, with the $6.00 card fee." && fc.p.amount === "20600" && fc.p["amount_details[surcharge][amount]"] === "600" && fc.p.confirm === "true",
    "with the fee the customer saw: charged, $206.00: " + r.body.message);
  ok(Object.values(j.payments).some((p: any) => p.amt === 200 && p.fee === 6), "and written down: $200.00 off the bill, the $6.00 fee its own");
  // Stripe won't take a surcharge (the card, the account or the version): charged without it, and said so
  putDoc(ORG, "jobs/jF2", job("jF2", { payments: {} }));
  ST.noSurcharge = true;
  r = await app("tok-owner", { action: "pay_saved", org: ORG, jobId: "jF2", vaultId: CARD_CR, amount: 100, nonce: "fee-00004", fee: 3 });
  fc = lastCall("/v1/payment_intents");
  ok(r.body.ok && /^Charged \$100\.00 to Visa ••1111\. Stripe didn't take a card fee on this card, so none was added\.$/.test(r.body.message) && fc.p.amount === "10000" && !("amount_details[surcharge][amount]" in fc.p),
    "when Stripe won't take the fee, the card is charged without it: " + r.body.message);
  ST.noSurcharge = false;
  // a refund gives back the fee in step: $103.00 of the $515.00 is $100.00 of the bill and $3.00 of the fee
  r = await app("tok-owner", { action: "pay_refund", org: ORG, jobId: "jF1", pi: fA.id, amount: 103, nonce: "rf-fee-0001" });
  j = doc("jobs/jF1");
  ok(r.body.ok && /^Refunded \$103\.00 to Visa ••1111, \$3\.00 of it the card fee\./.test(r.body.message), "a refund says the card fee's share: " + r.body.message);
  ok(j.payments["rf_" + fA.id]?.amt === -100 && j.payments["fb_" + fA.id]?.fee === -3 && j.payments["fb_" + fA.id]?.amt === 0, "the bill gets $100.00 back, and the fee's $3.00 goes back on its own line");
  r = await app("tok-owner", { action: "pay_check", org: ORG, jobId: "jF1" });
  ok(r.body.ok && r.body.owed === 663.5, "what's owed goes up by the bill's $100.00 only: " + r.body.owed);
  const sp = fn.backSplit(60000, 50000, 1500, 5000), sp2 = fn.backSplit(10300, 50000, 1500, 0);
  ok(sp.bill === 50000 && sp.fee === 1500 && sp.tip === 5000 && sp2.bill === 10000 && sp2.fee === 300, "shared out: the bill and the fee in step, then the tip");
  // off again: a card read first adds nothing, and Stripe isn't asked about it
  putDoc(ORG, "org/settings", { ...S0, cardFeePct: 3 });
  const pmAsks = calls("/v1/payment_methods/pm_credit", "GET");
  r = await app("tok-owner", { action: "pay_intent", org: ORG, jobId: "jF2", amount: 50, pm: "pm_credit" });
  ok(r.body.ok && r.body.fee === 0 && calls("/v1/payment_methods/pm_credit", "GET") === pmAsks, "with the card fee off, no fee, and Stripe isn't asked about the card");
  const ccB = fn.custCopy(ORG, { ...S0, opt: { ...(S0.opt || {}), cashDisc: true } }, doc("jobs/jF2"), { company: "Ace Moving", phone: "", paidC: 0 });
  ok(ccB.payTerms.fee === 0 && ccB.payTerms.disc === 3, "the cash discount instead: the customer app is told its 3%");
  r = await app("tok-owner", { action: "pay_intent", org: ORG, jobId: "jF2", amount: 50, pm: "card_123" });
  ok(!r.body.ok && /Check the card details/.test(r.body.message), "a card that isn't one of Stripe's is turned away");
  putDoc(ORG, "org/settings", S0);
}

/* ---------- routing ---------- */
const post = await fn.handle(new Request(BASE + "/stripe", { method: "GET" }));
ok(post.status === 405, "the Stripe route only takes POST");
ok(!DB.pay_locks.length, "no payment lock is left behind");

console.log("\n" + passes + " passed, " + failures + " failed");
if (failures) Deno.exit(1);
