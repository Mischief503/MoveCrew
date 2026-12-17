// MoveCrew — the server side of the app (Supabase Edge Function, named tally-twilio for history)
// Text alerts, masked calling, callbacks to the office, the call/text log, quote distances,
// emergency alert texts, card payments through Stripe (on the platform's account or each company's
// own), and the membership each company pays MoveCrew, with MoveCrew admin.
//
// Secrets this function reads (Supabase › Edge Functions › Secrets):
//   TWILIO_ACCOUNT_SID   your Twilio Account SID (starts with AC)
//   TWILIO_AUTH_TOKEN    your Twilio Auth Token
//   GOOGLE_MAPS_KEY      a Google key with the Routes API on (quote distance lookup; optional)
//   STRIPE_SECRET_KEY    Stripe secret or restricted key (sk_test_, sk_live_, rk_test_, rk_live_)
//   STRIPE_PUBLISHABLE_KEY  the matching pk_ key, for typing a card into the app
//   STRIPE_WEBHOOK_SECRET   optional: only if you made the Stripe webhook yourself. Otherwise the
//                        function makes its own the first time a payment starts.
//   WALK_CAP_MB          optional: how much storage walk-through videos may fill before new ones stop (800 to start,
//                        for the free plan's 1 GB; raise it on a plan with more room)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   provided by Supabase automatically
//
// Deploy with "Enforce JWT verification" OFF: Twilio and Stripe cannot send a Supabase token.
// App requests are checked here instead (the signed-in user's token is verified on every call),
// every Twilio request is checked against Twilio's signature, and every Stripe event against
// Stripe's.
//
// Routes:
//   POST /app            the MoveCrew app: {action:'job'|'forms'|'short'|'call'|'line'|'pay_…', org, jobId}
//                        and a customer's own: {action:'cust_list'|'cust_book'|'cust_sign'|'cust_pay'|'cust_check'|'cust_reviewed'|'cust_profile'|'cust_request'|'cust_claim'|'cust_near'|'cust_movers'}
//                        and Sales: {action:'quote_text'|'sales_text', org, jobId, url | body} (any cust_… goes to the customer side)
//                        and {action:'sos', org, msgId, kind:'start'|'end'} for emergency alerts
//                        and walk-through video calls: {action:'walk_open'|'walk_poll'|'walk_offer'|'walk_end'|'walk_part'|
//                        'walk_saved', org, jobId, room, …} for the host, 'walk_watch'|'walk_remove' {id} and 'walk_sweep'
//   POST /lead           a website's Get a quote form (no sign-in: the company's link is the MoveCrew website with
//                        ?quote=<company>): {org, probe} for its name, then the request, which lands in Sales
//   POST /walk           the customer's side of a walk-through video call (walk.html, no sign-in; the link's code is the
//                        key): {action:'join'|'poll'|'answer'|'bye', w}
//   POST /stripe         Stripe events (payments finishing or failing, pay links used, refunds, disputes,
//                        memberships)
//   POST /stripe/connect Stripe events on the companies' own (connected) accounts
//   GET  /p/<code>       a short payment link: sends the customer to a Stripe page for what they owe now
//   GET  /pay/done       where the customer lands after paying
//   GET  /connect/done, /connect/again   back from Stripe's sign-up for a company's own account
//   GET  /member/done, /member/back      back from Stripe's membership checkout and billing pages
//   /twilio/bridge       masked call: your phone answered, ask for "press 1"
//   /twilio/connect      masked call: you pressed 1, dial the customer from the company number
//   /twilio/dialed       masked call: how the customer leg ended
//   /twilio/voice        someone called the company number: ring the office (and, for a company with MoveCrew's
//                        call center service, the call center's phones too)
//   /twilio/whisper      what the office hears before the caller is put through
//   /twilio/after        the office did not pick up: tell the caller, text the office, and put the call in Sales
//   /twilio/sms          someone texted the company number
//   /twilio/status       Twilio delivery and call-status reports
//   /cron/tomorrow       the evening-before texts, the quotes' follow-up texts, and walk-through videos 30 days after the
//                        move was paid; called by Supabase Cron with the
//                        header x-tally-cron: <TALLY_CRON_SECRET>
// (the /twilio/... and /cron/... routes are POST too)

const FN = "tally-twilio";
const CALLS_PER_HOUR = 20;
const FORMS_REPEAT_MS = 6 * 3600e3;
const SHORT_REPEAT_MS = 6 * 3600e3;

// deno-lint-ignore no-explicit-any
type J = any;

function env(k: string): string {
  // deno-lint-ignore no-explicit-any
  const d = (globalThis as any).Deno;
  return (d && d.env.get(k)) || "";
}
function base(): string {
  return env("TALLY_PUBLIC_URL") || (env("SUPABASE_URL").replace(/\/+$/, "") + "/functions/v1/" + FN);
}

/* ---------- responses ---------- */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(obj: J, status = 200): Response {
  return new Response(JSON.stringify(obj), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}
function xml(body: string): Response {
  return new Response('<?xml version="1.0" encoding="UTF-8"?><Response>' + body + "</Response>", {
    headers: { "Content-Type": "text/xml" },
  });
}
function x(s: unknown): string {
  return String(s == null ? "" : s).replace(/[<>&"']/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" } as J)[c]);
}

/* ---------- phone numbers and text ---------- */
export function e164(p: unknown): string {
  const raw = String(p || "").trim();
  const d = raw.replace(/\D/g, "");
  if (!d) return "";
  if (raw.startsWith("+")) return d.length >= 8 && d.length <= 15 ? "+" + d : "";
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d[0] === "1") return "+" + d;
  return "";
}
function last10(p: unknown): string {
  return String(p || "").replace(/\D/g, "").slice(-10);
}
// Plain characters only. One curly quote or dash turns a text into the 70-character
// unicode format and roughly doubles what it costs.
export function gsm(s: string): string {
  return String(s)
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/[\u00B7\u2022]/g, "-")
    .replace(/\u2192/g, "to")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .replace(/[^\x20-\x7E\n]/g, "")
    .replace(/[\[\]{}\\^~|`]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtDay(s: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
  if (!m) return "no date set";
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return DAYS[dt.getUTCDay()] + " " + MONS[dt.getUTCMonth()] + " " + dt.getUTCDate();
}
export function fmtTime(t: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || "");
  if (!m) return "";
  const h = +m[1];
  return ((h + 11) % 12 + 1) + ":" + m[2] + (h >= 12 ? " PM" : " AM");
}
function when(d: J): string {
  const t = fmtTime(d.time);
  return fmtDay(d.moveDate) + (t ? " at " + t : "");
}
function today(): string {
  const tz = env("TALLY_TZ") || "America/Los_Angeles";
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/* ---------- database (PostgREST with the service role) ---------- */
async function rest(method: string, path: string, body?: J, prefer?: string): Promise<J> {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const headers: Record<string, string> = { apikey: key, Authorization: "Bearer " + key };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (prefer) headers["Prefer"] = prefer;
  const r = await fetch(env("SUPABASE_URL").replace(/\/+$/, "") + "/rest/v1/" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const txt = await r.text();
  if (!r.ok) throw new Error("db " + r.status + ": " + txt.slice(0, 200));
  return txt ? JSON.parse(txt) : null;
}
const q = encodeURIComponent;
async function getDoc(org: string, path: string): Promise<J> {
  const rows = await rest("GET", "docs?select=data&org_id=eq." + q(org) + "&path=eq." + q(path) + "&limit=1");
  return rows && rows[0] ? rows[0].data : null;
}
async function lineFor(org: string): Promise<J> {
  const rows = await rest("GET", "comm_lines?select=*&org_id=eq." + q(org) + "&limit=1");
  return rows && rows[0] && rows[0].enabled ? rows[0] : null;
}
async function lineByNumber(num: string): Promise<J> {
  const rows = await rest("GET", "comm_lines?select=*&phone_number=eq." + q(num) + "&enabled=is.true&limit=1");
  return rows && rows[0] ? rows[0] : null;
}
async function logRow(row: J): Promise<J> {
  const rows = await rest("POST", "comm_log", row, "return=representation");
  return rows[0];
}
async function patchLog(id: unknown, patch: J): Promise<void> {
  patch.updated_at = new Date().toISOString();
  await rest("PATCH", "comm_log?id=eq." + q(String(id)), patch);
}
async function getLog(id: unknown): Promise<J> {
  const rows = await rest("GET", "comm_log?select=*&id=eq." + q(String(id)) + "&limit=1");
  return rows && rows[0] ? rows[0] : null;
}

/* ---------- people ---------- */
function contacts(S: J): Record<string, string> {
  return (S && S.contacts) || {};
}
function officeNames(S: J): string[] {
  return ((S && S.office) || []).map((o: J) => o.name).filter(Boolean);
}
function ringNames(S: J): string[] {
  const c = (S && S.comms) || {};
  const list = Array.isArray(c.ring) && c.ring.length ? c.ring : officeNames(S);
  return list.filter((n: string) => e164(contacts(S)[n]));
}
function alertOn(S: J, k: string): boolean {
  const a = (S && S.comms && S.comms.alerts) || {};
  return a[k] !== false;
}
function company(S: J): string {
  return gsm((S && S.company) || "MoveCrew");
}
function staffByPhone(S: J, from: string): string {
  const c = contacts(S), want = last10(from);
  if (!want) return "";
  return Object.keys(c).find((n) => last10(c[n]) === want) || "";
}
// The address texts link to, so a tap opens Job messages (or, for an emergency, the alert).
// Setup › Texts and calls fills it in.
export function appLink(S: J, origin?: string | null, hash = "messages"): string {
  // The Android app's own pages live at appassets.androidplatform.net, which no one else can open.
  const fromOrigin = origin && !/androidplatform\.net(:\d+)?\/?$/i.test(origin) ? origin : "";
  const raw = String((S && S.comms && S.comms.appUrl) || fromOrigin || "").trim();
  if (!/^https:\/\/[^\s"<>]+$/i.test(raw)) return "";
  return raw.replace(/#.*$/, "") + "#" + hash;
}
function slotOf(job: J): string {
  const d = job.d || {};
  return (d.moveDate || "") + " " + (d.time || "");
}
// The owner's on/off switches (Setup › Options, settings.opt): a missing key is on.
export function optOff(S: J, k: string): boolean {
  return !!(S && S.opt && S.opt[k] === false);
}
// Crew confirm their jobs: off, nobody is asked to confirm and the office isn't told who hasn't.
function confirmOn(S: J): boolean { return !optOff(S, "confirm"); }
export function isConfirmed(job: J, name: string): boolean {
  const c = job && job.confirm && job.confirm[name];
  return !!(c && c.for === slotOf(job));
}
function addDay(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + 1)).toISOString().slice(0, 10);
}
// who on a job's crew can run it: its leads, and the owner or dispatch on it
export function runnersOf(S: J, job: J): string[] {
  const crew: string[] = (job.assign && Array.isArray(job.assign.crew) && job.assign.crew) || [];
  const leads: string[] = (S && S.leads) || [], office = officeNames(S);
  return crew.filter((n) => leads.indexOf(n) >= 0 || office.indexOf(n) >= 0);
}
// the lead picked for the day (job.assign.lead, Nov 9: picked at Start job, or by the office, when more than one on
// the job can lead), while they're still on the crew and can lead
export function leadPicked(S: J, job: J): string {
  const p = job.assign && typeof job.assign.lead === "string" ? job.assign.lead : "";
  return p && runnersOf(S, job).indexOf(p) >= 0 ? p : "";
}
// who runs a job: the lead picked for the day, else the first lead on its crew, else the owner or dispatch on it
export function leadOf(S: J, job: J): string {
  const crew: string[] = (job.assign && job.assign.crew) || [];
  const leads: string[] = (S && S.leads) || [];
  return leadPicked(S, job) || crew.find((n) => leads.indexOf(n) >= 0) || crew.find((n) => officeNames(S).indexOf(n) >= 0) || "";
}
// "Marcus", "Marcus and Tanya", "Marcus, Kim and Tanya"
function andWords(a: string[]): string {
  return a.length < 2 ? (a[0] || "") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
}

/* ---------- Twilio ---------- */
// A call to Twilio that hangs is given up after 20 seconds, so one stuck text never holds up the
// rest (and a truck-down request always renews its claim well inside its 90 seconds).
export const limits = { twilioMs: 20e3 };
async function twilio(resource: string, params: Record<string, string>): Promise<J> {
  const sid = env("TWILIO_ACCOUNT_SID"), tok = env("TWILIO_AUTH_TOKEN");
  if (!sid || !tok) throw new Error("Twilio is not configured: add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN");
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), limits.twilioMs);
  try {
    const r = await fetch("https://api.twilio.com/2010-04-01/Accounts/" + sid + "/" + resource + ".json", {
      method: "POST",
      headers: { Authorization: "Basic " + btoa(sid + ":" + tok), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      signal: ctl.signal,
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((out && out.message) || "Twilio error " + r.status);
    return out;
  } catch (e) {
    if (ctl.signal.aborted) throw new Error("Twilio did not answer within " + Math.round(limits.twilioMs / 1000) + " seconds");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function twilioSignature(url: string, params: Record<string, string>, token: string): Promise<string> {
  let data = url;
  Object.keys(params).sort().forEach((k) => { data += k + params[k]; });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  let bin = "";
  sig.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/* ---------- sending a text, logged against the job ---------- */
async function sendText(o: { org: string; line: J; jobId?: string; purpose: string; staff?: string; party?: string; to: string; body: string }): Promise<J> {
  const to = e164(o.to);
  const row: J = {
    org_id: o.org, job_id: o.jobId || null, channel: "sms", direction: "out", purpose: o.purpose,
    staff: o.staff || null, party: o.party || o.staff || null, to_number: to || String(o.to || ""),
    from_number: o.line.phone_number, body: "", status: "queued",
  };
  if (!to) {
    row.status = "no-number";
    row.body = gsm(o.body);
    row.error = "No phone number saved for " + (o.staff || "this person") + " in Setup";
    return logRow(row);
  }
  let body = gsm(o.body);
  const prior = await rest("GET", "comm_log?select=id&org_id=eq." + q(o.org) + "&channel=eq.sms&direction=eq.out&to_number=eq." + q(to) + "&status=neq.failed&status=neq.no-number&limit=1");
  if (!prior || !prior.length) body += " Reply STOP to opt out.";
  row.body = body;
  const saved = await logRow(row);
  try {
    const m = await twilio("Messages", {
      To: to, From: o.line.phone_number, Body: body,
      StatusCallback: base() + "/twilio/status?log=" + saved.id,
    });
    await patchLog(saved.id, { sid: m.sid || null, status: m.status || "queued" });
    saved.sid = m.sid;
    saved.status = m.status || "queued";
  } catch (e) {
    await patchLog(saved.id, { status: "failed", error: String((e as Error).message || e).slice(0, 300) });
    saved.status = "failed";
  }
  return saved;
}

/* ---------- who is asking (app requests) ---------- */
async function whoIs(req: Request, org: string): Promise<J> {
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  const r = await fetch(env("SUPABASE_URL").replace(/\/+$/, "") + "/auth/v1/user", {
    headers: { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), Authorization: auth },
  });
  if (!r.ok) return null;
  const u = await r.json();
  if (!u || !u.id) return null;
  const rows = await rest("GET", "members?select=role,staff&org_id=eq." + q(org) + "&user_id=eq." + q(u.id) + "&limit=1");
  if (rows && rows[0]) return { uid: u.id, role: rows[0].role, staff: rows[0].staff || "", email: String(u.email || "") };
  // MoveCrew's call center team, in a company with the service (supabase-callcenter.sql)
  const cc = await ccAgentFor(u.id, org);
  return cc ? { uid: u.id, role: "callcenter", staff: cc.name, phone: cc.phone, email: String(u.email || ""), cc: true } : null;
}
// Someone on MoveCrew's call center team working for this company ({name, phone}), or null: not on the team,
// the company hasn't the service, or the database hasn't supabase-callcenter.sql yet.
async function ccAgentFor(uid: string, org: string): Promise<J> {
  if (!uid || !org) return null;
  try {
    const [t, on] = await Promise.all([
      rest("GET", "tally_cc_team?select=name,email,phone&user_id=eq." + q(uid) + "&limit=1"),
      rest("GET", "cc_orgs?select=org_id&org_id=eq." + q(org) + "&limit=1"),
    ]);
    if (!(t && t[0] && on && on[0])) return null;
    return { name: String(t[0].name || "").trim() || String(t[0].email || "").split("@")[0] || "Call center", phone: String(t[0].phone || "") };
  } catch {
    return null;
  }
}

/* ---------- the app's actions ---------- */
async function stateOf(org: string, jobId: string): Promise<J> {
  const rows = await rest("GET", "comm_job_state?select=*&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&limit=1");
  return rows && rows[0] ? rows[0] : null;
}
// Claims the next state for a job. Returns false if another request got there first,
// so two devices saving at the same moment never send the same text twice.
async function claim(org: string, jobId: string, prev: J, next: J): Promise<boolean> {
  const now = new Date().toISOString();
  if (!prev) {
    const rows = await rest("POST", "comm_job_state?on_conflict=org_id,job_id",
      { org_id: org, job_id: jobId, version: 1, updated_at: now, ...next }, "resolution=ignore-duplicates,return=representation");
    return !!(rows && rows.length);
  }
  const rows = await rest("PATCH",
    "comm_job_state?org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&version=eq." + prev.version,
    { ...next, version: prev.version + 1, updated_at: now }, "return=representation");
  return !!(rows && rows.length);
}

export async function checkJob(org: string, jobId: string, origin?: string | null): Promise<J> {
  const line = await lineFor(org);
  if (!line) return { ok: false, reason: "no-line" };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { ok: false, reason: "no-job" };
  if (job.test) return { ok: true, sent: 0, skipped: "test" };
  const d = job.d || {};
  const crew: string[] = ((job.assign && job.assign.crew) || []).slice().sort();
  const prev = await stateOf(org, jobId);
  const next = { crew, move_date: d.moveDate || null, move_time: d.time || null };
  const live = (job.status === "booked" || job.status === "active") && !!d.moveDate && d.moveDate >= today();
  const was = prev || { crew: [], move_date: null, move_time: null };
  const changed = JSON.stringify(was.crew || []) !== JSON.stringify(crew) || was.move_date !== next.move_date || was.move_time !== next.move_time;
  if (!changed) return { ok: true, sent: 0 };
  if (!(await claim(org, jobId, prev, next))) return { ok: true, sent: 0, raced: true };
  if (!live) return { ok: true, sent: 0, skipped: "not-upcoming" };

  const before: string[] = was.crew || [];
  const added = crew.filter((n) => before.indexOf(n) < 0);
  const removed = before.filter((n) => crew.indexOf(n) < 0);
  const moved = !!was.move_date && (was.move_date !== next.move_date || was.move_time !== next.move_time);
  const stayed = crew.filter((n) => added.indexOf(n) < 0);
  const co = company(S), name = gsm(d.name || "a job"), lead = leadOf(S, job);
  // the job's trucks (the first is assign.truckId, any others assign.more) and who drives each
  const a = job.assign || {}, tids: string[] = [];
  if (a.truckId) tids.push(a.truckId);
  (Array.isArray(a.more) ? a.more : []).forEach((x: string) => { if (x && tids.indexOf(x) < 0) tids.push(x); });
  const trucks: J[] = tids.map((id) => ((S && S.trucks) || []).find((t: J) => t.id === id)).filter(Boolean);
  const drives = (n: string): J | undefined => optOff(S, "drivers") ? undefined : trucks.find((t: J) => (a.drivers || {})[t.id] === n);
  const C = contacts(S), out: J[] = [];
  const link = appLink(S, origin);

  if (alertOn(S, "assigned")) {
    for (const n of added) {
      const bits = [co + ": You're on " + name + ", " + when(d) + "."];
      if (d.from) bits.push("Pickup " + gsm(d.from) + ".");
      const mine = drives(n);
      if (mine) bits.push("You drive " + gsm(mine.name) + ".");
      else if (trucks.length) bits.push((trucks.length > 1 ? "Trucks " : "Truck ") + trucks.map((t: J) => gsm(t.name)).join(", ") + ".");
      // more than one on the job who can lead, none picked yet: who can (whoever starts the job picks)
      const rs = runnersOf(S, job), open = rs.length > 1 && !leadPicked(S, job);
      if (open) bits.push(gsm(andWords(rs.indexOf(n) >= 0 ? ["You"].concat(rs.filter((x) => x !== n)) : rs)) + " can lead it.");
      else if (lead && lead !== n) bits.push("Lead " + gsm(lead) + ".");
      if (confirmOn(S)) bits.push(link ? "Confirm in MoveCrew: " + link : "Confirm in MoveCrew under Job messages.");
      out.push(await sendText({ org, line, jobId, purpose: "assigned", staff: n, to: C[n], body: bits.join(" ") }));
    }
    for (const n of removed) {
      out.push(await sendText({ org, line, jobId, purpose: "removed", staff: n, to: C[n],
        body: co + ": You're off " + name + " on " + fmtDay(was.move_date || d.moveDate) + ". No need to show up for it." }));
    }
  }
  if (moved && alertOn(S, "moved")) {
    const old = { moveDate: was.move_date, time: was.move_time };
    for (const n of stayed) {
      out.push(await sendText({ org, line, jobId, purpose: "moved", staff: n, to: C[n],
        body: co + ": " + name + " moved to " + when(d) + " (was " + when(old) + ")." + (d.from ? " Pickup " + gsm(d.from) + "." : "") +
          (!confirmOn(S) ? "" : link ? " Confirm the new time: " + link : " Confirm the new time in MoveCrew.") }));
    }
  }
  return { ok: true, sent: out.filter((r) => r.status !== "failed" && r.status !== "no-number").length, log: out.map((r) => r.id) };
}

function pendingForms(S: J, job: J): J[] {
  if (stoIsC(job)) return [];   // a storage account has no forms to sign
  if (optOff(S, "forms")) return [];   // Options › Signatures before payment is off
  const signed: J = job.signed || {};
  const done = Object.keys(signed).map((k) => signed[k] && signed[k].formId);
  return ((S && S.forms) || []).filter((f: J) => f.required && done.indexOf(f.id) < 0);
}

export async function checkForms(org: string, jobId: string): Promise<J> {
  const line = await lineFor(org);
  if (!line) return { ok: false, reason: "no-line" };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { ok: false, reason: "no-job" };
  if (job.test) return { ok: true, sent: 0, skipped: "test" };
  if (!alertOn(S, "forms")) return { ok: true, sent: 0, skipped: "off" };
  const unloaded = job.status === "active" && !!(job.phases && job.phases.unloadEnd);
  if (job.status !== "done" && !unloaded) return { ok: true, sent: 0, skipped: "not-finished" };
  const pend = pendingForms(S, job);
  if (!pend.length) return { ok: true, sent: 0, skipped: "signed" };
  const prev = await stateOf(org, jobId);
  if (prev && prev.forms_at && Date.now() - Date.parse(prev.forms_at) < FORMS_REPEAT_MS) return { ok: true, sent: 0, skipped: "recent" };
  const base0 = prev || { crew: [], move_date: null, move_time: null };
  if (!(await claim(org, jobId, prev, { crew: base0.crew || [], move_date: base0.move_date, move_time: base0.move_time, forms_at: new Date().toISOString() }))) {
    return { ok: true, sent: 0, raced: true };
  }
  const d = job.d || {}, lead = leadOf(S, job), C = contacts(S), out: J[] = [];
  const body = company(S) + ": " + gsm(d.name || "A job") + (unloaded ? " is unloaded but can't close: " : " is finished but ") + pend.length + " form" + (pend.length === 1 ? "" : "s") +
    " still need" + (pend.length === 1 ? "s" : "") + " the customer's signature (" + gsm(pend.map((f: J) => f.title).join(", ")) + ")." +
    (lead ? " " + gsm(lead) + " ran it." : "");
  const to = officeNames(S).filter((n) => n !== lead);
  for (const n of to) out.push(await sendText({ org, line, jobId, purpose: "forms", staff: n, to: C[n], body }));
  return { ok: true, sent: out.filter((r) => r.status !== "failed" && r.status !== "no-number").length };
}

// The movers on a job at a time, counted the way the app counts the bill's (web/index.html, billCrewAt): the people
// the office put on the job's crew, each for the whole job, and each person with a change on site from when they
// joined until they left (before their first change, they're on if it's a leave); a job nobody was put on (only
// people who joined on site, or no one): the quote's crew, plus who joined, less who left, up to then.
export function moversAt(job: J, t: number): number {
  const qc = Number(job.quote && job.quote.crew) || 2;
  const c0: unknown[] = job.assign && Array.isArray(job.assign.crew) ? job.assign.crew : [];
  const crew = c0.filter((n, i) => typeof n === "string" && n && c0.indexOf(n) === i) as string[];
  const A = vals(job.crewAdj).filter((e: J) => e && (e.d === 1 || e.d === -1) && Number(e.ts) > 0)
    .sort((a: J, b: J) => a.ts - b.ts || (a.at || 0) - (b.at || 0));
  const by: Record<string, J[]> = {};
  A.forEach((e: J) => { if (e.who) (by[e.who] = by[e.who] || []).push(e); });
  let put = 0, n = 0;
  crew.forEach((p) => { const E = by[p]; if (!E || E[0].d < 0) put++; });
  if (!put) {
    n = qc;
    A.forEach((e: J) => { if (e.ts <= t) n += e.d; });
    return Math.max(1, n);
  }
  A.forEach((e: J) => { if (!e.who && e.ts <= t) n += e.d; });
  crew.forEach((p) => { if (!by[p]) n++; });
  Object.keys(by).forEach((p) => {
    const E = by[p];
    let on = E[0].d < 0;
    E.forEach((e: J) => { if (e.ts <= t) on = e.d > 0; });
    if (on) n++;
  });
  return Math.max(1, n);
}

// A bigger crew (the app's crewForm and custCrewForm, web/index.html): more movers on the bill than the quote's crew,
// which the customer signs for, with their rate. Not at Start job (Richie, Oct 29: "either the customer can sign from
// their side before we leave or they can sign before the crew starts loading"): in the customer app until loading
// starts, else on the crew lead's phone. A signature for n movers covers any crew up to n; Options › Customer signs for
// a bigger crew. Counted the app's way: the most movers on the bill through the job (mvSteps), at the quote's rate plus
// the rate card's difference between the two crews (mvRate).
const crewBillsOf = (job: J): boolean => { const qt = job.quote || {}; return (qt.kind === "local" || qt.kind === "mileage") && !qt.flat && Number(qt.rate) > 0 && Number(qt.crew) > 0; };
const crewBillOld = (job: J): boolean => { const sg = job.clockAt && job.clockSig; return typeof sg === "string" && (sg.indexOf("c1:") === 0 || sg.indexOf("c2:") === 0); };
function crewCardOf(S: J, job: J, n: number): number {
  const R = job.crewRates || (S && S.rates) || {}, a2 = Number(R.r2) || 0, a3 = Number(R.r3) || 0, a4 = Number(R.r4) || 0;
  if (n >= 2 && n <= 4) return [a2, a3, a4][n - 2];
  if (n > 4) return a4 + (n - 4) * (a4 - a3);
  return Math.max(0, a2 - (2 - n) * (a3 - a2));
}
export function crewRateOf(S: J, job: J, n: number): number {
  const qt = job.quote || {};
  return Math.max(0, r2(Number(qt.rate) + crewCardOf(S, job, n) - crewCardOf(S, job, Number(qt.crew))));
}
export function crewMostOf(job: J): number {
  const st = Number(job.startedAt) || 0;
  let most = moversAt(job, st || Infinity);
  vals(job.crewAdj).forEach((e: J) => { if (e && (e.d === 1 || e.d === -1) && Number(e.ts) > 0 && st && e.ts > st) most = Math.max(most, moversAt(job, e.ts)); });
  return most;
}
const crewSignedOf = (job: J): number => vals(job.signed).reduce((a: number, x: J) => { const m = /^crew:(\d+)$/.exec(String((x && x.formId) || "")); return m ? Math.max(a, +m[1]) : a; }, 0);
const crewLoadedOf = (job: J): boolean => !!(job.phases && job.phases.loadStart);
// the bigger crew in the customer's copy: owed (signed: null) or signed; null when there's none, or once loading started
export function custCrewOf(S: J, job: J): J | null {
  if (!(job.status === "booked" || (job.status === "active" && !crewLoadedOf(job)))) return null;
  if (optOff(S, "crewSign") || !crewBillsOf(job) || crewBillOld(job) || (job.status === "active" && !job.crewAsk)) return null;
  const qt = job.quote || {}, qc = Number(qt.crew) || 2, n = crewMostOf(job);
  if (n <= qc) return null;
  const base = { kind: "crew", n, rate: crewRateOf(S, job, n), qc, qrate: r2(qt.rate), text: "", pages: [], ahead: true };
  if (n > crewSignedOf(job)) return { ...base, id: "crew:" + n, title: "Bigger crew: " + n + " movers", signed: null };
  const sg = vals(job.signed).filter((x: J) => { const m = /^crew:(\d+)$/.exec(String((x && x.formId) || "")); return m && +m[1] >= n && !x.waived; }).pop();
  return sg ? { ...base, id: String(sg.formId), title: String(sg.title || ""), signed: { name: String(sg.name || ""), ts: Number(sg.ts) || 0, ahead: !!sg.ahead } } : null;
}

// A short crew (Richie, Oct 25: "a short crew should alert the office"): a crew lead started the job with fewer
// movers than the quote's crew, or put in someone leaving and it dropped below. The office gets a text (Options ›
// Short crew alert), once for each crew size on a job in six hours (a second phone, a double tap). The crew is
// counted here, from the job as saved, not from what the phone says.
export async function checkShort(org: string, jobId: string): Promise<J> {
  const line = await lineFor(org);
  if (!line) return { ok: false, reason: "no-line" };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { ok: false, reason: "no-job" };
  if (job.test) return { ok: true, sent: 0, skipped: "test" };
  if (!alertOn(S, "short")) return { ok: true, sent: 0, skipped: "off" };
  if (job.status !== "active") return { ok: true, sent: 0, skipped: "not-running" };
  const qc = Number(job.quote && job.quote.crew) || 0, n = moversAt(job, Date.now());
  if (!(qc > 0) || n >= qc) return { ok: true, sent: 0, skipped: "not-short" };
  const what = n + " mover" + (n === 1 ? "" : "s") + " on it, quoted for " + qc;
  const since = new Date(Date.now() - SHORT_REPEAT_MS).toISOString();
  const prev = (await rest("GET", "comm_log?select=body&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&purpose=eq.short&created_at=gte." + q(since) + "&limit=50")) || [];
  if (prev.some((r: J) => String(r.body || "").indexOf(what) >= 0)) return { ok: true, sent: 0, skipped: "recent" };
  const d = job.d || {}, lead = leadOf(S, job), C = contacts(S), out: J[] = [];
  const body = company(S) + ": " + gsm(d.name || "A job") + " is short: " + what + "." + (lead ? " " + gsm(lead) + " is running it." : "");
  const to = officeNames(S).filter((x) => x !== lead);
  for (const x of to) out.push(await sendText({ org, line, jobId, purpose: "short", staff: x, to: C[x], body }));
  return { ok: true, sent: out.filter((r) => r.status !== "failed" && r.status !== "no-number").length };
}

export function etaGreeting(name: string): string {
  const n = String(name || "").trim();
  if (!n || /&|\b(and|family|inc|llc|law|co|company|corp|group)\b/i.test(n)) return "Hello";
  return "Hi " + n.split(/\s+/)[0];
}
function clockIn(ms: number): string {
  const tz = env("TALLY_TZ") || "America/Los_Angeles";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(ms)).replace(/\u202f/g, " ");
  } catch {
    return "";
  }
}

// "We're on the way": texted to the customer when the crew starts the job.
async function sendEta(org: string, me: J, jobId: string, minutes: unknown): Promise<J> {
  const line = await lineFor(org);
  if (!line) return { ok: false, message: "The company line is not set up yet, so the arrival text did not go out." };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { ok: false, message: "That job is not available." };
  if (job.test) return { ok: false, message: "Test job: its phone numbers are made up, so nothing is sent." };
  const office = me.role === "owner" || me.role === "dispatch";
  const onJob = ((job.assign && job.assign.crew) || []).indexOf(me.staff) >= 0;
  if (!office && !onJob) return { ok: false, message: "You can only text customers on your own jobs." };
  const d = job.d || {};
  const cust = e164(d.phone);
  if (!cust) return { ok: false, message: "This job has no customer phone number." };
  const mins = Math.max(5, Math.min(240, Math.round(Number(minutes) || 30)));
  const since = new Date(Date.now() - 3 * 60e3).toISOString();
  const recent = await rest("GET", "comm_log?select=id&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&purpose=eq.eta&created_at=gte." + q(since) + "&limit=1");
  if (recent && recent.length) return { ok: false, message: (d.name || "The customer") + " was texted an arrival time a moment ago." };
  const at = clockIn(Date.now() + mins * 60e3);
  const body = company(S) + ": " + gsm(etaGreeting(d.name)) + ", your move crew is on the way and should arrive in about " + mins + " minutes" + (at ? ", around " + at : "") + ".";
  const r = await sendText({ org, line, jobId, purpose: "eta", staff: me.staff, party: d.name || "Customer", to: cust, body });
  if (r.status === "failed") return { ok: false, message: "The arrival text did not go out. Check Calls and texts on the job." };
  return { ok: true, message: "Texted " + (d.name || "the customer") + ": about " + mins + " minutes." };
}

// Office taps "Text a reminder" on a job: everyone on it who has not confirmed gets one.
async function remindJob(org: string, jobId: string, origin?: string | null): Promise<J> {
  const line = await lineFor(org);
  if (!line) return { ok: false, message: "The company line is not set up yet." };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { ok: false, message: "That job is not available." };
  if (!confirmOn(S)) return { ok: false, message: "Crew confirmations are off for this company (Setup › Options)." };
  if (job.test) return { ok: false, message: "Test job: its phone numbers are made up, so nothing is sent." };
  const d = job.d || {};
  if (job.status !== "booked" || !d.moveDate || d.moveDate < today()) return { ok: false, message: "Only upcoming booked jobs need confirming." };
  const crew: string[] = (job.assign && job.assign.crew) || [];
  const no = crew.filter((n) => !isConfirmed(job, n));
  if (!no.length) return { ok: true, message: "Everyone on this job has confirmed." };
  const since = new Date(Date.now() - 10 * 60e3).toISOString();
  const recent = await rest("GET", "comm_log?select=staff&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&purpose=eq.remind&created_at=gte." + q(since));
  const skip = (recent || []).map((r: J) => r.staff);
  const link = appLink(S, origin), C = contacts(S);
  let sent = 0;
  const later: string[] = [];
  for (const n of no) {
    if (skip.indexOf(n) >= 0) { later.push(n); continue; }
    const r = await sendText({ org, line, jobId, purpose: "remind", staff: n, to: C[n],
      body: company(S) + ": Please confirm " + gsm(d.name || "your job") + ", " + when(d) + (link ? ": " + link : ", in MoveCrew under Job messages.") });
    if (r.status !== "failed" && r.status !== "no-number") sent++;
  }
  if (!sent && later.length) return { ok: false, message: gsm(later.join(", ")) + " got a reminder in the last 10 minutes." };
  return { ok: sent > 0, message: sent ? "Reminder texted to " + sent + " " + (sent === 1 ? "person" : "people") + "." : "Nobody could be texted. Check phone numbers in Setup." };
}

// Evening before: each person on tomorrow's jobs gets one text; the office gets who has not confirmed.
export async function runTomorrow(): Promise<J> {
  const lines = await rest("GET", "comm_lines?select=*&enabled=is.true");
  const day = addDay(today());
  const since = new Date(Date.now() - 20 * 3600e3).toISOString();
  const report: J[] = [];
  for (const line of lines || []) {
    const org = line.org_id;
    const S = await getDoc(org, "org/settings");
    if (!alertOn(S, "tomorrow")) { report.push({ org, skipped: "off" }); continue; }
    const rows = await rest("GET", "docs?select=doc_id,data&org_id=eq." + q(org) + "&collection=eq.jobs&" + q("data->d->>moveDate") + "=eq." + q(day));
    const jobs = (rows || []).map((r: J) => ({ id: r.doc_id, job: r.data })).filter((x: J) => x.job && x.job.status === "booked" && !x.job.test)
      .sort((a: J, b: J) => String((a.job.d || {}).time || "") < String((b.job.d || {}).time || "") ? -1 : 1);
    if (!jobs.length) { report.push({ org, jobs: 0 }); continue; }
    const C = contacts(S), co = company(S), link = appLink(S);
    const people: Record<string, J[]> = {};
    jobs.forEach((x: J) => ((x.job.assign && x.job.assign.crew) || []).forEach((n: string) => { (people[n] = people[n] || []).push(x); }));
    const done = await rest("GET", "comm_log?select=staff,purpose&org_id=eq." + q(org) + "&purpose=in.(tomorrow,tomorrow-office)&created_at=gte." + q(since));
    const already = (done || []).map((r: J) => r.purpose + "|" + r.staff);
    let sent = 0;
    for (const n of Object.keys(people)) {
      if (already.indexOf("tomorrow|" + n) >= 0) continue;
      const list = people[n];
      const cfm = confirmOn(S), need = cfm && list.some((x: J) => !isConfirmed(x.job, n));
      const items = list.map((x: J) => { const d = x.job.d || {}; return gsm(d.name || "a job") + " at " + fmtTime(d.time) + (d.from ? " (" + gsm(d.from) + ")" : ""); }).join("; ");
      const body = co + ": Tomorrow you're on " + items + "." + (need ? (link ? " Please confirm: " + link : " Please confirm in MoveCrew under Job messages.") : cfm ? " You're confirmed. See you there." : " See you there.");
      const r = await sendText({ org, line, jobId: list.length === 1 ? list[0].id : undefined, purpose: "tomorrow", staff: n, to: C[n], body: body.slice(0, 600) });
      if (r.status !== "failed" && r.status !== "no-number") sent++;
    }
    const unconf: string[] = [];
    jobs.forEach((x: J) => ((x.job.assign && x.job.assign.crew) || []).forEach((n: string) => { if (!isConfirmed(x.job, n)) unconf.push(n + " (" + ((x.job.d || {}).name || "a job") + ")"); }));
    const noCrew = jobs.filter((x: J) => !((x.job.assign && x.job.assign.crew) || []).length).map((x: J) => (x.job.d || {}).name || "a job");
    const summary = co + ": Tomorrow: " + jobs.length + " job" + (jobs.length === 1 ? "" : "s") + ", " + Object.keys(people).length + " people." +
      (!confirmOn(S) ? "" : unconf.length ? " Not confirmed yet: " + gsm(unconf.join(", ")) + "." : " Everyone has confirmed.") +
      (noCrew.length ? " No crew yet: " + gsm(noCrew.join(", ")) + "." : "");
    for (const n of officeNames(S)) {
      if (already.indexOf("tomorrow-office|" + n) >= 0 || people[n]) continue;
      await sendText({ org, line, purpose: "tomorrow-office", staff: n, to: C[n], body: summary.slice(0, 600) });
    }
    report.push({ org, jobs: jobs.length, people: Object.keys(people).length, sent });
  }
  return { ok: true, day, report };
}

// Quote screen: driving miles and minutes between two addresses (Google Routes API, Essentials tier).
// At bill-out the start is where the truck is (the lead's phone), as a latitude and longitude.
export async function driveDistance(from: string | { lat: number; lng: number }, to: string): Promise<J> {
  const key = env("GOOGLE_MAPS_KEY");
  if (!key) return { ok: false, setup: true, message: "Distance lookup is not set up yet." };
  const here = typeof from === "object" && from !== null;
  const a = here ? "" : String(from || "").trim().slice(0, 200), b = String(to || "").trim().slice(0, 200);
  if ((!here && !a) || !b) return { ok: false, message: "Enter both addresses." };
  const origin = here ? { location: { latLng: { latitude: (from as J).lat, longitude: (from as J).lng } } } : { address: a };
  const r = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "routes.distanceMeters,routes.duration" },
    body: JSON.stringify({ origin, destination: { address: b }, travelMode: "DRIVE" }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) {
    const why = String((out && out.error && out.error.message) || "");
    if (r.status === 400 && /address|location|geocod/i.test(why)) return { ok: false, message: "Google Maps could not find one of those addresses." };
    console.error("routes", r.status, why);
    return { ok: false, message: "Google Maps did not answer (" + r.status + ")." };
  }
  const rt = out && out.routes && out.routes[0];
  if (!rt || rt.distanceMeters == null) return { ok: false, message: "No driving route between those addresses. Check them." };
  const secs = parseInt(String(rt.duration || "0"), 10) || 0;
  return { ok: true, src: "google", miles: Math.round(rt.distanceMeters / 1609.344 * 10) / 10, minutes: Math.round(secs / 60) };
}

// one of the company's own people the owner switched to the call center (Oct 28: Setup › Employees › Call center puts
// their name in the settings' ccStaff): a crew member or lead, never the office, who has more anyway
async function ccHouse(org: string, me: J, S?: J | null): Promise<boolean> {
  if (me.role !== "crew" && me.role !== "lead") return false;
  const s = S === undefined ? await getDoc(org, "org/settings") : S;
  return !!s && Array.isArray(s.ccStaff) && s.ccStaff.indexOf(me.staff) >= 0;
}
async function startCall(org: string, me: J, jobId: string): Promise<J> {
  const line = await lineFor(org);
  if (!line) return { ok: false, message: "The company line is not set up yet." };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { ok: false, message: "That job is not available." };
  if (job.test) return { ok: false, message: "Test job: its phone numbers are made up, so nothing is sent." };
  const office = me.role === "owner" || me.role === "dispatch";
  const onJob = ((job.assign && job.assign.crew) || []).indexOf(me.staff) >= 0;
  // the call center calls customers on open quotes and on the schedule (what it can see): MoveCrew's team, or one of the
  // company's own people the owner switched to the call center (Oct 28: their name in the settings' ccStaff)
  const cc = (me.role === "callcenter" || await ccHouse(org, me, S)) && ["lead", "quoted", "booked", "active"].indexOf(job.status) >= 0;
  if (!office && !onJob && !cc) return { ok: false, message: "You can only call customers on your own jobs." };
  // the call center's own phone is on MoveCrew's team list, not in the company's contacts
  const mine = e164(me.cc ? me.phone : contacts(S)[me.staff]);
  if (!mine) return { ok: false, message: me.cc ? "MoveCrew admin adds your phone number to the call center team first. The company line calls you, then connects you." : "Add your phone number in Setup first. The company line calls you, then connects you." };
  const cust = e164(job.d && job.d.phone);
  if (!cust) return { ok: false, message: "This job has no customer phone number." };
  const since = new Date(Date.now() - 3600e3).toISOString();
  const recent = await rest("GET", "comm_log?select=id&org_id=eq." + q(org) + "&channel=eq.call&purpose=eq.masked&staff=eq." + q(me.staff) + "&created_at=gte." + q(since) + "&limit=" + (CALLS_PER_HOUR + 1));
  if (recent && recent.length >= CALLS_PER_HOUR) return { ok: false, message: "That's a lot of calls this hour. Try again in a little while." };
  const row = await logRow({
    org_id: org, job_id: jobId, channel: "call", direction: "out", purpose: "masked", staff: me.staff,
    party: (job.d && job.d.name) || "Customer", to_number: cust, from_number: line.phone_number, status: "calling-you",
  });
  try {
    const c = await twilio("Calls", {
      To: mine, From: line.phone_number,
      Url: base() + "/twilio/bridge?log=" + row.id,
      StatusCallback: base() + "/twilio/status?log=" + row.id + "&leg=you",
      StatusCallbackEvent: "completed",
      Timeout: "25",
    });
    await patchLog(row.id, { sid: c.sid || null });
  } catch (e) {
    await patchLog(row.id, { status: "failed", error: String((e as Error).message || e).slice(0, 300) });
    return { ok: false, message: "Could not start the call: " + (e as Error).message };
  }
  return { ok: true, message: "Your phone will ring from the company line. Answer and press 1 to reach " + ((job.d && job.d.name) || "the customer") + "." };
}

/* ---------- truck down (the emergency beacon) ----------
   A crew tapped Truck down in the app. The alert itself is a chat message (k "sos") that the
   office's copies of MoveCrew show at once; these texts reach the office even with the app closed,
   with the truck, who sent it, and a map link to where they are.
   What was texted for an alert is kept in comm_job_state under the key "sos:<alert id>":
     crew       who was texted
     move_date  the hour's slot this alert took (see sosSlot)
     move_time  "sending" while a request is sending them, then "sent"
     forms_at   when the all-clear went out
   and every text is logged with job_id "sos:<alert id>", so asking again never texts anyone twice,
   and a request that died part way is finished by the next one. A request sending them renews its
   claim before each text, so one that is only slow is never taken over, and it stops as soon as
   another request has taken over or the all-clear has gone out. */
const SOS_FRESH_MS = 60 * 60e3;   // texts go out only for an alert sent in the last hour
const SOS_PER_HOUR = 6;           // alerts a company can text about in an hour
const SOS_STUCK_MS = 90e3;        // a "sending" left this long belongs to a request that died
function ownerName(S: J): string {
  const o = ((S && S.office) || []).find((x: J) => x && x.kind === "owner");
  return (o && o.name) || "Owner";
}
// The names a person goes by in MoveCrew. The app calls an owner by the owner's name in Setup, which
// can differ from the staff name on their sign-in (empty to start with, or a profile's name).
function namesOf(me: J, S: J): string[] {
  const out: string[] = me.staff ? [me.staff] : [];
  if (me.role === "owner" && out.indexOf(ownerName(S)) < 0) out.push(ownerName(S));
  return out;
}
export function sosPlace(loc: J): string {
  if (!loc || loc.lat == null || loc.lng == null) return "";
  const lat = Number(loc.lat), lng = Number(loc.lng);
  if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return "";
  const acc = Math.round(Number(loc.acc) || 0);
  return "https://maps.google.com/?q=" + lat.toFixed(5) + "," + lng.toFixed(5) +
    (acc > 0 && acc < 1e6 ? " (within " + (acc >= 1000 ? Math.round(acc / 100) / 10 + " km" : acc + " m") + ")" : "");
}
// The office (owner and dispatch), one text per phone number, never the sender's own.
export function sosPeople(S: J, from: string): string[] {
  const C = contacts(S), mine = e164(C[from]), seen = new Set<string>(), out: string[] = [];
  for (const n of officeNames(S)) {
    const num = e164(C[n]);
    if (n === from || !num || num === mine || seen.has(num)) continue;
    seen.add(num);
    out.push(n);
  }
  return out;
}
// One of the company's emergency-text slots for this hour. Each slot is a row of its own, so two
// alerts at the same moment can't both take the last one. Returns the slot's key, or "" when the
// hour's slots are used up. An alert whose texts all fail gives its slot back (sosFree).
async function sosSlot(org: string): Promise<string> {
  const hour = Math.floor(Date.now() / 3600e3), now = new Date().toISOString();
  await rest("DELETE", "comm_job_state?org_id=eq." + q(org) + "&job_id=like." + q("sosslot:*") + "&updated_at=lt." + q(new Date(Date.now() - 3 * 3600e3).toISOString()));
  for (let n = 0; n < SOS_PER_HOUR; n++) {
    const slot = "sosslot:" + hour + ":" + n;
    const rows = await rest("POST", "comm_job_state?on_conflict=org_id,job_id",
      { org_id: org, job_id: slot, version: 1, updated_at: now }, "resolution=ignore-duplicates,return=representation");
    if (rows && rows.length) return slot;
  }
  return "";
}
async function sosFree(org: string, slot: unknown): Promise<void> {
  if (typeof slot === "string" && slot.indexOf("sosslot:") === 0) await rest("DELETE", "comm_job_state?org_id=eq." + q(org) + "&job_id=eq." + q(slot));
}
// Who this alert's text (or its all-clear) has reached. Only texts Twilio took count: a request
// that died while handing one over leaves a log row without a message id, and that person is
// texted again rather than missed.
// maybe: count a text that was still being handed to Twilio too
async function sosTexted(org: string, key: string, purpose: string, maybe = false): Promise<string[]> {
  const rows = await rest("GET", "comm_log?select=staff,status,sid&org_id=eq." + q(org) + "&job_id=eq." + q(key) + "&purpose=eq." + q(purpose));
  return (rows || []).filter((r: J) => (maybe || r.sid) && r.status !== "failed" && r.status !== "no-number").map((r: J) => String(r.staff || ""));
}
const sosOk = (r: J) => r.status !== "failed" && r.status !== "no-number";

// The all-clear, to whoever got the alert. by: the names of the signed-in person who ended it, when known.
async function sosAllClear(org: string, S: J, a: J, key: string, by: string[]): Promise<J> {
  const prev = await stateOf(org, key);
  if (!prev) return { ok: true, sent: 0, skipped: "none-texted" };
  if (prev.forms_at) return { ok: true, sent: 0, already: true };
  // the request still sending the alert sends the all-clear when it finishes
  const sending = prev.move_time === "sending";
  if (sending && Date.now() - Date.parse(prev.updated_at) < SOS_STUCK_MS) return { ok: true, sent: 0, skipped: "start-in-progress" };
  const line = await lineFor(org);
  if (!line) return { ok: false, reason: "no-line", message: "The company line is not set up, so the all-clear did not go out." };
  // A start that died part way: the all-clear goes to whoever its texts may have reached, a text
  // Twilio was still being handed included (an all-clear too many beats one missing). Claiming
  // the all-clear also stops that start from sending any more.
  const crew: string[] = sending ? await sosTexted(org, key, "sos", true) : (prev.crew || []);
  if (!(await claim(org, key, prev, { crew: prev.crew, move_date: prev.move_date, move_time: prev.move_time, forms_at: new Date().toISOString() }))) {
    return { ok: true, sent: 0, raced: true };
  }
  if (!crew.length) return { ok: true, sent: 0, skipped: "none-texted" };
  return { ok: true, sent: await sosClearSend(org, S, a, key, line, crew.filter((n) => by.indexOf(n) < 0), by) };   // whoever closed it knows already
}
function sosClearBody(S: J, a: J, by: string[]): string {
  const from = String(a.from), co = company(S), at = clockIn(Number(a.ts) || Date.now());
  const truck = gsm(String(a.truck || "")).slice(0, 60) || "The truck";
  const byName = by.indexOf(from) >= 0 ? from : (by.find((n) => officeNames(S).indexOf(n) >= 0) || by[0] || "");
  return byName && byName !== from
    ? co + ": " + gsm(byName).slice(0, 60) + " closed the truck-down alert from " + gsm(from) + (at ? " (sent at " + at + ")" : "") + "."
    : byName
    ? co + ": All clear. " + truck + " is running again, " + gsm(from) + " says. The truck-down alert" + (at ? " from " + at : "") + " is over."
    : co + ": All clear. The truck-down alert from " + gsm(from) + (at ? " (sent at " + at + ")" : "") + " is over.";
}
// The all-clear to each of these people who hasn't had it yet.
async function sosClearSend(org: string, S: J, a: J, key: string, line: J, names: string[], by: string[]): Promise<number> {
  const had = await sosTexted(org, key, "sos-end", true), body = sosClearBody(S, a, by);
  let sent = 0;
  for (const n of names) {
    if (had.indexOf(n) >= 0) continue;
    if (sosOk(await sendText({ org, line, jobId: key, purpose: "sos-end", staff: n, party: String(a.from), to: contacts(S)[n], body }))) sent++;
  }
  return sent;
}
// A start that lost its claim part way. If that was the all-clear going out, the people this
// start texted after the all-clear had worked out who to tell get it too.
async function sosClearAfter(org: string, S: J, msgId: string, key: string, names: string[]): Promise<void> {
  if (!names.length) return;
  const cur = await stateOf(org, key);
  if (!cur || !cur.forms_at) return;
  const [a, line] = await Promise.all([getDoc(org, "chat/" + msgId), lineFor(org)]);
  if (a && a.end && line) await sosClearSend(org, S, a, key, line, names, []);
}

export async function sosText(org: string, me: J, msgId: string, kind: string, clientNow?: unknown): Promise<J> {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(msgId)) return { ok: false, message: "Missing alert", status: 400 };
  if (kind !== "start" && kind !== "end") return { ok: false, message: "Unknown step", status: 400 };
  const [S, a] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "chat/" + msgId)]);
  if (!a || a.k !== "sos" || typeof a.from !== "string" || !a.from) return { ok: false, message: "That alert is not available." };
  const names = namesOf(me, S), mine = names.indexOf(a.from) >= 0, office = me.role === "owner" || me.role === "dispatch";
  const key = "sos:" + msgId, from = a.from, C = contacts(S);

  if (kind === "end") {
    if (!a.end) return { ok: false, message: "That alert is still on." };
    if (!(mine || office)) return { ok: false, message: "Only the person who sent the alert, or the office, can end it.", status: 403 };
    return await sosAllClear(org, S, a, key, names);
  }

  if (!mine) return { ok: false, message: "Only the person who sent an alert can text about it.", status: 403 };
  if (a.end) return { ok: true, sent: 0, skipped: "ended" };
  // how old the alert is, by the clock of the phone that sent it (it may not agree with ours)
  const cn = Number(clientNow), age = (isFinite(cn) && cn > 0 ? cn : Date.now()) - Number(a.ts);
  if (!(age > -120e3 && age < SOS_FRESH_MS)) return { ok: false, message: "That alert is too old to text about." };
  const line = await lineFor(org);
  if (!line) return { ok: false, reason: "no-line", message: "The company line is not set up, so no texts went out." };
  // a crew trying it out on a test job: the office sees the alert in MoveCrew, but nobody is texted
  if (a.jobId && /^[A-Za-z0-9_-]{1,40}$/.test(String(a.jobId))) {
    const j = await getDoc(org, "jobs/" + a.jobId);
    if (j && j.test) return { ok: true, sent: 0, skipped: "test", names: [] };
  }
  const to = sosPeople(S, from);
  let prev = await stateOf(org, key);
  if (prev && prev.move_time !== "sending") return { ok: true, sent: 0, already: true, names: prev.crew || [] };
  if (prev && Date.now() - Date.parse(prev.updated_at) < SOS_STUCK_MS) return { ok: true, sent: 0, pending: true };
  if (!prev) {
    const slot = await sosSlot(org);
    if (!slot) return { ok: false, reason: "limit", message: "There have been a lot of truck-down alerts this hour." };
    // numbered from the clock rather than 1, so a claim made after an earlier one was let go never
    // shares a number a request still holding the old one could renew
    if (!(await claim(org, key, null, { crew: to, move_date: slot, move_time: "sending", version: Math.floor(Date.now() / 1000) }))) {
      await sosFree(org, slot);   // another request got this alert first, with a slot of its own
      return { ok: true, sent: 0, pending: true };
    }
  } else if (!(await claim(org, key, prev, { crew: to, move_date: prev.move_date, move_time: "sending" }))) {
    return { ok: true, sent: 0, pending: true };   // another request is finishing the stuck one
  }
  prev = await stateOf(org, key);
  if (!prev) return { ok: true, sent: 0, pending: true };
  const slot = prev.move_date;
  let ver = Number(prev.version);

  const truck = gsm(String(a.truck || "")).slice(0, 60), job = gsm(String(a.job || "")).slice(0, 60);
  const note = gsm(String(a.text || "")).slice(0, 160), place = sosPlace(a.loc), link = appLink(S, null, "sos"), num = e164(C[from]);
  const at = clockIn(Number(a.ts) || Date.now());
  const body = company(S) + " TRUCK DOWN: " + (truck || "A truck") + " is down. Sent by " + gsm(from) + (at ? " at " + at : "") +
    (job ? ", on the " + job + " job" : "") + "." +
    (note ? ' "' + note + '"' : "") +
    (place ? " Location: " + place + "." : " No location yet.") +
    (num ? " Call " + gsm(from) + ": " + num + "." : "") +
    (link ? " Live in MoveCrew: " + link : "");
  const got: string[] = [];
  let sent = 0;
  for (const n of to) {
    // the log, read again for each person: whoever a stuck request already texted is not texted twice
    if ((await sosTexted(org, key, "sos")).indexOf(n) >= 0) { got.push(n); continue; }
    // renew the claim, and stop if a newer request took over or the all-clear went out
    if (!(await claim(org, key, { version: ver }, { crew: to, move_date: slot, move_time: "sending" }))) {
      await sosClearAfter(org, S, msgId, key, got);
      return { ok: true, sent, pending: true };
    }
    ver++;
    if (sosOk(await sendText({ org, line, jobId: key, purpose: "sos", staff: n, party: from, to: C[n], body }))) { got.push(n); sent++; }
  }
  if (to.length && !got.length) {
    // nothing went out: let go of the claim and the hour's slot, so trying again really sends them
    const gone = await rest("DELETE", "comm_job_state?org_id=eq." + q(org) + "&job_id=eq." + q(key) + "&version=eq." + ver, undefined, "return=representation");
    if (gone && gone.length) await sosFree(org, slot);
    return { ok: false, reason: "failed", message: "The texts did not go out." };
  }
  if (!(await claim(org, key, { version: ver }, { crew: got, move_date: slot, move_time: "sent" }))) {
    await sosClearAfter(org, S, msgId, key, got);
    return { ok: true, sent, pending: true };
  }
  // ended while the texts were going out: the all-clear follows them
  const a2 = await getDoc(org, "chat/" + msgId);
  if (a2 && a2.end) await sosAllClear(org, S, a2, key, []);
  return to.length ? { ok: true, sent, names: got } : { ok: true, sent: 0, names: [], reason: "no-numbers" };
}

/* ---------- card payments (Stripe) ----------
   Three ways to pay, all started from the app and all ending in the same place:
   - a pay link: a Stripe page the customer opens from a text or a QR code (/p/<code>)
   - a card typed into the app (Stripe's own card box; card numbers never touch MoveCrew)
   - a card kept on file earlier, charged again for the rest of the bill
   Stripe tells this function when money moves (POST /stripe), and the function writes the payment
   onto the job, keeps a ledger (pay_log) and keeps the cards customers agreed to keep on file
   (pay_cards; the app only ever sees a card's brand, last four, expiry and name).
   What is still owed is always worked out here, from the job and the ledger, never from the app.
   One payment starts on a job at a time (pay_locks), and before it starts the job is brought up to
   date with Stripe, so two phones, or a phone and a pay link, can't take the same money twice.
   A pay link is not one Stripe page: when it is opened it asks for what is owed right then, so a bill
   settled in cash, or lowered, can't be paid again from an old text.
   Whose Stripe account: the keys in Supabase are the platform's (MoveCrew's owner). A company listed in
   pay_orgs takes payments on that account directly. Every other company connects its own Stripe
   account (Stripe Connect: Setup > Payments > Connect with Stripe), and its payments are made on that
   account ("direct charges", the Stripe-Account header): the money is the company's, it pays Stripe's
   fees, and Stripe carries the risk on it. MoveCrew takes no cut: companies pay MoveCrew a membership instead. pay_accounts says which account is whose, and every payment,
   pay link and card on file remembers the account it is on (`account`, '' for the platform). */
export const STRIPE_VERSION = "2026-09-30.endive";
export const STRIPE_V2_VERSION = STRIPE_VERSION;   // Stripe's v2 API (connected accounts, their sign-up links): generally available in this version
// The card fee (batch 20c): Stripe's surcharges on card payments are in public preview, on its preview API versions (from
// 2026-03-25.preview): a payment with a surcharge in it is made on the preview version of the release above. If Stripe
// ever won't take it, the payment is made without the fee (feeIntent), and the function's log says why.
export const STRIPE_PREVIEW = "2026-09-30.preview";
const ACCT_RE = /^acct_[A-Za-z0-9]{6,40}$/;
export const CONNECT_EVENTS = ["account.updated", "account.application.deauthorized"];
export const PAY_EVENTS = ["payment_intent.succeeded", "payment_intent.processing", "payment_intent.payment_failed",
  "payment_intent.canceled", "checkout.session.completed", "checkout.session.expired", "charge.refunded",
  "charge.refund.updated", "charge.dispute.created", "charge.dispute.closed", "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated"];
// the membership companies pay MoveCrew: subscriptions on the platform's own account
export const MEMBER_EVENTS = ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
  "invoice.paid", "invoice.payment_failed"];
const PAY_PER_HOUR = 40;
const MIN_CENTS = 50;
const LINK_DAYS = 7;            // how long a pay link works
const PAGE_HOURS = 23;          // how long one Stripe page behind it works (Stripe allows a day at most)
const LOCK_MS = 30e3;           // one payment starting per job; the lock lets go by itself after this
const STALE_MS = 15 * 60e3;     // a card payment started and not finished in this long is abandoned
const BUSY = "Another payment is starting on this job. Try again in a moment.";
const PAYING = "A pay link for this job is being paid right now. Check the bill in a minute.";
const nowIso = () => new Date().toISOString();

export function stripeMode(): "" | "test" | "live" {
  const k = env("STRIPE_SECRET_KEY");
  if (/^(sk|rk)_live_/.test(k)) return "live";
  if (/^(sk|rk)_test_/.test(k)) return "test";
  return "";
}
const liveNow = () => stripeMode() === "live";
function publishableKey(): string {
  const pk = env("STRIPE_PUBLISHABLE_KEY"), m = stripeMode();
  return m && pk.indexOf("pk_" + m + "_") === 0 ? pk : "";
}
// Stripe takes form fields: a[b][c]=v, and lists as a[0]=x.
export function stripeForm(obj: J, pre = "", out: URLSearchParams = new URLSearchParams()): URLSearchParams {
  for (const k of Object.keys(obj || {})) {
    const v = obj[k], key = pre ? pre + "[" + k + "]" : k;
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      v.forEach((x, i) => { if (x && typeof x === "object") stripeForm(x, key + "[" + i + "]", out); else out.append(key + "[" + i + "]", String(x)); });
    } else if (typeof v === "object") stripeForm(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}
class StripeError extends Error {
  status: number; err: J;
  constructor(status: number, err: J) { super((err && err.message) || "Stripe error " + status); this.status = status; this.err = err || {}; }
}
// acct: a company's own (connected) Stripe account; '' for the platform's own
async function stripe(method: string, path: string, params?: J, idem?: string, acct = "", ver = ""): Promise<J> {
  const key = env("STRIPE_SECRET_KEY");
  if (!key) throw new StripeError(0, { message: "Stripe is not set up yet." });
  const headers: Record<string, string> = { Authorization: "Bearer " + key, "Stripe-Version": ver || STRIPE_VERSION };
  if (acct) {
    if (!ACCT_RE.test(acct)) throw new StripeError(0, { message: "Unknown Stripe account" });
    headers["Stripe-Account"] = acct;
  }
  let url = "https://api.stripe.com/v1/" + path, body: string | undefined;
  if (params) {
    const f = stripeForm(params).toString();
    if (method === "GET") url += (url.indexOf("?") >= 0 ? "&" : "?") + f;
    else { body = f; headers["Content-Type"] = "application/x-www-form-urlencoded"; }
  }
  if (idem) headers["Idempotency-Key"] = idem;
  const r = await fetch(url, { method, headers, body });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new StripeError(r.status, out && out.error);
  return out;
}
// Stripe's v2 API: JSON both ways. Used to make a company's own Stripe account and its sign-up link.
async function stripeV2(method: string, path: string, body?: J, idem?: string): Promise<J> {
  const key = env("STRIPE_SECRET_KEY");
  if (!key) throw new StripeError(0, { message: "Stripe is not set up yet." });
  const headers: Record<string, string> = { Authorization: "Bearer " + key, "Stripe-Version": STRIPE_V2_VERSION };
  if (body) headers["Content-Type"] = "application/json";
  if (idem) headers["Idempotency-Key"] = idem;
  const r = await fetch("https://api.stripe.com/v2/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new StripeError(r.status, out && out.error);
  return out;
}
// Stripe answered no to this request (as opposed to Stripe or the network being in trouble)
function stripeNo(e: unknown): boolean { return e instanceof StripeError && e.status >= 400 && e.status < 500; }
// What a person sees when Stripe says no. Never includes a key.
function stripeTrouble(e: unknown): string {
  if (e instanceof SquareError) return e.status === 401 ? "Square turned MoveCrew down. The owner connects Square again in Setup › Payments." : "Square said: " + String(e.message || "no reason given").slice(0, 200);
  if (!(e instanceof StripeError)) return "Something went wrong on the server.";
  if (e.status === 401) return "Stripe did not accept the key. Check STRIPE_SECRET_KEY in Supabase.";
  if (e.status === 403) return "The Stripe key is missing a permission. See the payments setup guide.";
  return "Stripe said: " + String(e.message || "no reason given").slice(0, 200);
}
const DECLINES: J = {
  insufficient_funds: "not enough money on the card", expired_card: "the card has expired",
  incorrect_cvc: "the security code is wrong", incorrect_number: "the card number is wrong",
  lost_card: "the card was reported lost", stolen_card: "the card was reported stolen",
  card_velocity_exceeded: "the card is over its limit", processing_error: "a processing error; try again",
};

/* money, worked out the same way the app does it */
const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;
const cents = (n: unknown) => Math.round((Number(n) || 0) * 100);
function vals(m: J): J[] { return m && typeof m === "object" ? (Array.isArray(m) ? m : Object.values(m)) : []; }
export function jobTotalCents(job: J): number {
  const mats = r2(vals(job.materials).reduce((a: number, m: J) => a + (m && m.price != null ? (Number(m.qty) || 0) * (Number(m.price) || 0) : 0), 0));
  const ex = vals(job.extras).reduce((a: number, e: J) => a + (Number(e && e.amt) || 0), 0);
  return Math.round(r2((Number(job.quote && job.quote.total) || 0) + ex + mats) * 100);
}
function paidCents(payments: J): number {
  return Math.round(r2(vals(payments).reduce((a: number, p: J) => a + (Number(p && p.amt) || 0), 0)) * 100);
}
// In live mode, money from Stripe's test mode doesn't count: test payments made while trying MoveCrew out.
function counts(live: unknown): boolean { return !liveNow() || live !== false; }
// a customer's tip on the payment (the customer side, Oct 28): kept in the ledger's source as "cust;tip=<cents>"
export const tipOfRow = (r: J) => { const m = /(?:^|;)tip=(\d{1,9})(?:;|$)/.exec(String((r && r.source) || "")); return m ? Math.min(Number(m[1]), Number(r.amount_cents) || 0) : 0; };
// what a payment put toward the bill: less its tip, and less any refund or dispute (the bill's part first)
// the card fee on the payment (batch 20c): kept in the ledger's source like the tip, "card;fee=<cents>"
export const feeOfRow = (r: J) => { const m = /(?:^|;)fee=(\d{1,9})(?:;|$)/.exec(String((r && r.source) || "")); return m ? Math.min(Number(m[1]), Math.max(0, (Number(r.amount_cents) || 0) - tipOfRow(r))) : 0; };
// What goes back to the customer (back: refunded or disputed), shared out: the bill's part and its card fee's first, in
// step (the card brands want a refund to give back the same share of the fee), then the crew's tip.
export function backSplit(back: number, billC: number, feeC: number, tipC: number): J {
  const bf = billC + feeC, offBF = Math.min(Math.max(0, back), bf), bill = bf ? Math.round(offBF * billC / bf) : 0;
  return { bill, fee: offBF - bill, tip: Math.min(tipC, Math.max(0, back - offBF)) };
}
const netCents = (r: J) => {
  const t = tipOfRow(r), f = feeOfRow(r), bill = Math.max(0, (Number(r.amount_cents) || 0) - t - f);
  return Math.max(0, bill - backSplit((Number(r.refunded_cents) || 0) + (Number(r.disputed_cents) || 0), bill, f, t).bill);
};
// Paid so far: the job's own payments, except that a Stripe payment counts from the ledger (less any
// refund or dispute), so one that a phone's save happened to overwrite is still counted and can't be
// charged again.
function paidWithLedger(job: J, ledger: J[]): number {
  const L: J = {};
  (ledger || []).forEach((r: J) => { L[r.pi] = r; });
  let paid = 0;
  vals(job.payments).forEach((p: J) => {
    if (!p || (p.stripe && (L[p.stripe] || !counts(p.live)))) return;
    // only the server takes money off a bill (a refund, a dispute), and it counts those from the ledger:
    // a "payment" of zero or less written by a phone is ignored, so nobody can raise what is owed that way
    const c = cents(p.amt);
    if (c > 0) paid += c;
  });
  Object.keys(L).forEach((k) => {
    const r = L[k];
    if ((r.status === "succeeded" || r.status === "processing") && counts(r.livemode)) paid += netCents(r);
  });
  return paid;
}
async function ledgerFor(org: string, jobId: string): Promise<J[]> {
  return (await rest("GET", "pay_log?select=pi,amount_cents,refunded_cents,disputed_cents,status,livemode,source,account&org_id=eq." + q(org) + "&job_id=eq." + q(jobId))) || [];
}
// What is left to pay: below zero when more was paid than the bill.
async function balanceCents(org: string, jobId: string, job?: J): Promise<number> {
  const j = job || await getDoc(org, "jobs/" + jobId);
  if (!j) return 0;
  return jobTotalCents(j) - paidWithLedger(j, await ledgerFor(org, jobId));
}
export async function owedCents(org: string, jobId: string, job?: J): Promise<number> {
  return Math.max(0, await balanceCents(org, jobId, job));
}
export function money(c: number): string {
  return (c < 0 ? "-" : "") + "$" + (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
// the same history keys and customer keys the app makes
function strHash(s: string): string { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
function logKey(ts: number, ev: string): string { return "l" + ts.toString(36) + "_" + strHash(ev); }
export function custKeyOf(job: J): string {
  const d = (job && job.d) || {};
  const digits = String(d.phone || "").replace(/\D/g, "");
  return digits || String(d.name || "").trim().toLowerCase();
}
// Who the customer is to Stripe: their phone number or, without one, this job alone. A name is not
// enough, because two customers with the same name must never share a Stripe customer or its cards.
export function payKeyOf(job: J, jobId: string): string {
  const digits = String(((job && job.d) || {}).phone || "").replace(/\D/g, "");
  return digits.length >= 7 ? digits : "job:" + jobId;
}
function validEmail(s: unknown): string {
  const v = String(s || "").trim();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) && v.length <= 200 ? v : "";
}
function randToken(): string {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789", b = new Uint8Array(10);
  crypto.getRandomValues(b);
  return Array.from(b).map((x) => abc[x % abc.length]).join("");
}
async function sha(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(d).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
const BRANDS: J = { visa: "Visa", mastercard: "Mastercard", amex: "Amex", discover: "Discover", diners: "Diners Club", jcb: "JCB", unionpay: "UnionPay" };
export function methodLabel(pm: J): string {
  if (!pm || typeof pm !== "object") return "Card";
  if (pm.type === "card" && pm.card) {
    const c = pm.card, base = (BRANDS[c.brand] || "Card") + " ••" + (c.last4 || "");
    const w = c.wallet && c.wallet.type;
    return w === "apple_pay" ? "Apple Pay (" + base + ")" : w === "google_pay" ? "Google Pay (" + base + ")" : base;
  }
  // a card or a phone tapped on the crew's phone (tap to pay, batch 15b): Stripe Terminal's card_present
  if (pm.type === "card_present" && pm.card_present) {
    const c = pm.card_present, base = (BRANDS[c.brand] || "Card") + " ••" + (c.last4 || "");
    const w = c.wallet && c.wallet.type;
    return w === "apple_pay" ? "Apple Pay (" + base + ")" : w === "google_pay" ? "Google Pay (" + base + ")" : w === "samsung_pay" ? "Samsung Pay (" + base + ")" : base;
  }
  if (pm.type === "us_bank_account" && pm.us_bank_account) return "Bank ••" + (pm.us_bank_account.last4 || "");
  const names: J = { link: "Link", cashapp: "Cash App Pay", affirm: "Affirm", klarna: "Klarna", afterpay_clearpay: "Afterpay", paypal: "PayPal", amazon_pay: "Amazon Pay" };
  return names[pm.type] || String(pm.type || "Card");
}

/* who may take payments, and on which company */
// the name a payment is filed under: the person's staff name, or their role when they have none
function who(me: J): string { return String((me && me.staff) || "#" + ((me && me.role) || "staff")).slice(0, 200); }
// S given: the owner's switches too (Dispatch can take payments, Crew leads collect payment)
function canTakePay(me: J, job: J, S?: J): boolean {
  if (me.role === "owner") return true;
  if (me.role === "dispatch") return !(S && optOff(S, "dispatchPay"));
  return me.role === "lead" && ((job.assign && job.assign.crew) || []).indexOf(me.staff) >= 0 && !(S && optOff(S, "leadPay"));
}
async function payOrgOn(org: string): Promise<boolean> {
  const rows = await rest("GET", "pay_orgs?select=enabled&org_id=eq." + q(org) + "&limit=1");
  return !!(rows && rows[0] && rows[0].enabled);
}
// The company's own Stripe account in this mode (test or live), if it has connected one.
async function acctRow(org: string): Promise<J> {
  const rows = await rest("GET", "pay_accounts?select=*&org_id=eq." + q(org) + "&livemode=eq." + liveNow() + "&is_current=is.true&limit=1");
  return (rows && rows[0]) || null;
}
// Where a company's card payments go: {on, acct} ('' = the platform's own account), or why not.
async function payAccount(org: string): Promise<J> {
  if (await payOrgOn(org)) return { on: true, acct: "" };
  const row = await acctRow(org);
  if (!row) return { on: false, reason: "connect" };
  if (row.disabled_reason === "disconnected") return { on: false, reason: "connect-off", row };
  if (!row.charges_enabled) return { on: false, reason: "connect-pending", row };
  return { on: true, acct: row.account_id, row };
}
// why a company can't take cards, in words for the person trying
function payOffWhy(reason: string): string {
  if (reason === "connect-pending") return "Stripe is still checking this company's details, so cards can't be taken yet. The owner sees what's left in Setup › Payments.";
  if (reason === "connect-off") return "This company's Stripe account was disconnected from MoveCrew. The owner connects it again in Setup › Payments.";
  return "Card payments aren't set up for this company yet. The owner connects Stripe in Setup › Payments.";
}
// The account a company takes payments on now: '' (the platform's) or its connected account; null when neither.
async function currentAcct(org: string): Promise<string | null> {
  const sqa = await sqActive(org);
  if (sqa) return sqAcct(sqa.merchant_id);
  if (await payOrgOn(org)) return "";
  const row = await acctRow(org);
  return row ? row.account_id : null;
}
// A payment made on a company's own Stripe account is only written onto that company's jobs.
async function acctIsOrgs(org: string, acct: string): Promise<boolean> {
  const rows = await rest("GET", "pay_accounts?select=account_id&account_id=eq." + q(acct) + "&org_id=eq." + q(org) + "&limit=1");
  return !!(rows && rows[0]);
}
const orgsSeen = new Set<string>();
async function orgExists(org: string): Promise<boolean> {
  if (orgsSeen.has(org)) return true;
  const rows = await rest("GET", "orgs?select=id&id=eq." + q(org) + "&limit=1");
  if (rows && rows[0]) orgsSeen.add(org);
  return orgsSeen.has(org);
}
async function tooManyPays(org: string, by: string): Promise<boolean> {
  const since = new Date(Date.now() - 3600e3).toISOString(), lim = "&limit=" + (PAY_PER_HOUR + 1);
  const a = await rest("GET", "pay_log?select=pi&org_id=eq." + q(org) + "&by_staff=eq." + q(by) + "&created_at=gte." + q(since) + lim);
  const b = await rest("GET", "pay_links?select=token&org_id=eq." + q(org) + "&created_by=eq." + q(by) + "&created_at=gte." + q(since) + lim);
  return (a || []).length + (b || []).length >= PAY_PER_HOUR;
}
const TOO_MANY = "That's a lot of payments this hour. Try again in a little while.";
// Everything a payment needs checked before it starts. Returns {err, status?} or {S, job}.
async function payContext(org: string, me: J, jobId: string): Promise<J> {
  // the company's own Square account when its cards go through Square (Setup › Payments), else Stripe
  const sqa = await sqActive(org);
  let acct = "";
  if (sqa) acct = sqAcct(sqa.merchant_id);
  else {
    if (!stripeMode()) return { err: "Card payments are not set up yet." };
    const pa = await payAccount(org);
    if (!pa.on) return { err: payOffWhy(pa.reason) };
    acct = pa.acct;
  }
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { err: "That job is not available." };
  if (!canTakePay(me, job, S)) {
    const off = (me.role === "lead" && optOff(S, "leadPay")) || (me.role === "dispatch" && optOff(S, "dispatchPay"));
    return { status: 403, err: off ? (me.role === "lead" ? "The office collects payments in this company." : "Only the owner takes payments in this company.")
      : me.role === "lead" ? "You can only take payments on your own jobs." : "Crew leads and the office take payments." };
  }
  if (job.test && modeLive(acct)) return { err: "Test job: no real charges." };
  if (job.status === "lost") return { err: "This job is marked lost." };
  if ((job.status === "active" || job.status === "done") && pendingForms(S, job).length) return { err: "The customer signs the required forms first." };
  return { S, job, acct, sq: sqa };
}
// `reserved` is a card payment someone else on this job is in the middle of.
function amountTrouble(c: number, owed: number, reserved = 0): string {
  if (!(c > 0)) return "Enter an amount.";
  if (owed <= 0) return "Nothing is owed on this job.";
  if (c > owed) return "That is more than the " + money(owed) + " still owed.";
  if (c > owed - reserved) return "Another payment of " + money(reserved) + " on this job was started a moment ago. Wait a minute, then check the bill.";
  if (c < MIN_CENTS) return "Card payments start at " + money(MIN_CENTS) + ".";
  return "";
}
// The crew's tip on a payment of the bill (Richie, Nov 7: "the tip should come before the final bill . give a sub
// total then ask for a tip then give the final total", everywhere the bill is paid): the app sends it apart from the
// amount toward the bill, in dollars. Only once the move is done (the bill is final), with a crew on the job and the
// company's tips switched on; at most $500 or the bill.
export function tipCents(S: J, job: J, raw: unknown): J {
  const tipC = cents(raw);
  if (!(tipC > 0)) return { tipC: 0 };
  if (optOff(S, "custTips") || !(job.status === "done" || job.status === "paid") || !((job.assign && job.assign.crew) || []).length) return { err: "A tip goes on the bill after the move." };
  if (tipC > Math.max(50000, jobTotalCents(job))) return { err: "That tip looks too big. Check the amount." };
  return { tipC };
}
function payMeta(org: string, jobId: string, job: J, by: string, src: string, uid?: string): J {
  const md: J = { tally_org: org, tally_job: jobId, tally_cust: payKeyOf(job, jobId).slice(0, 400), tally_by: String(by || "").slice(0, 200), tally_src: src };
  if (uid) md.tally_uid = String(uid).slice(0, 64);
  return md;
}
function payWhat(S: J, job: J): string {
  const d = job.d || {};
  return (company(S) + " - " + gsm(d.name || "Moving job") + (d.moveDate ? " - " + d.moveDate : "")).slice(0, 300);
}

/* one payment starting per job at a time */
async function lockJob(org: string, jobId: string): Promise<string> {
  const until = new Date(Date.now() + LOCK_MS).toISOString();
  const got = await rest("POST", "pay_locks?on_conflict=org_id,job_id", { org_id: org, job_id: jobId, until }, "resolution=ignore-duplicates,return=representation");
  if (got && got.length) return until;
  // a lock whose time ran out (a request that died holding it) is taken over
  const late = await rest("PATCH", "pay_locks?org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&until=lt." + q(nowIso()), { until }, "return=representation");
  return late && late.length ? until : "";
}
// Runs fn holding the job's lock, waiting up to waitMs for it. Null when the job stayed busy.
async function withJobLock<T>(org: string, jobId: string, fn: () => Promise<T>, waitMs = 5000): Promise<T | null> {
  const end = Date.now() + waitMs;
  let until = await lockJob(org, jobId);
  while (!until && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 200 + Math.random() * 200));
    until = await lockJob(org, jobId);
  }
  if (!until) return null;
  try {
    return await fn();
  } finally {
    await rest("DELETE", "pay_locks?org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&until=eq." + q(until)).catch(() => {});
  }
}

/* the server's own webhooks, made once per mode (test, live) the first time each is needed:
   - "platform": events on the platform's own Stripe account, at /stripe (table pay_config);
   - "connect": events on the companies' own (connected) accounts, at /stripe/connect (pay_config_connect),
     with the company's account in each event. */
type HookKind = "platform" | "connect";
const HOOKS: Record<HookKind, J> = {
  platform: { table: "pay_config", path: "/stripe", events: PAY_EVENTS.concat(MEMBER_EVENTS), description: "MoveCrew payments" },
  connect: { table: "pay_config_connect", path: "/stripe/connect", events: PAY_EVENTS.concat(CONNECT_EVENTS), description: "MoveCrew payments (companies' own Stripe accounts)" },
};
async function webhookSecrets(kind: HookKind = "platform"): Promise<string[]> {
  const out: string[] = [];
  if (kind === "platform" && env("STRIPE_WEBHOOK_SECRET")) out.push(env("STRIPE_WEBHOOK_SECRET"));
  const rows = await rest("GET", HOOKS[kind].table + "?select=webhook_secret,status");
  (rows || []).forEach((r: J) => { if (r.status === "ready" && r.webhook_secret) out.push(r.webhook_secret); });
  return out;
}
export async function ensureWebhook(kind: HookKind = "platform"): Promise<J> {
  if (kind === "platform" && env("STRIPE_WEBHOOK_SECRET")) return { ok: true };
  const mode = stripeMode();
  if (!mode) return { ok: false, message: "Card payments are not set up yet." };
  const H = HOOKS[kind], T = H.table, list0: string[] = H.events, events = list0.join(","), url = base() + H.path;
  const rows = await rest("GET", T + "?select=*&mode=eq." + mode + "&limit=1");
  const row = rows && rows[0];
  if (row && row.status === "ready" && row.webhook_secret) {
    // every few hours, and after an update that listens for more events, check the webhook is still there
    // and current (someone may have deleted or switched it off in Stripe)
    if (row.events === events && Date.now() - Date.parse(row.updated_at) < 6 * 3600e3) return { ok: true };
    let gone = false;
    try {
      const w = await stripe("GET", "webhook_endpoints/" + row.webhook_id);
      gone = !w || w.status === "disabled" || w.url !== url;
      if (!gone && (w.enabled_events || []).slice().sort().join(",") !== list0.slice().sort().join(",")) {
        await stripe("POST", "webhook_endpoints/" + row.webhook_id, { enabled_events: list0 });
      }
    } catch (e) {
      if (!(e instanceof StripeError && e.status === 404)) { console.error("stripe webhook check", e); return { ok: true }; }
      gone = true;
    }
    if (!gone) {
      await rest("PATCH", T + "?mode=eq." + mode, { events, updated_at: nowIso() });
      return { ok: true };
    }
  }
  const busy = { ok: false, message: "Card payments are being switched on. Try again in a minute." };
  if (row && Date.now() - Date.parse(row.updated_at) < 60e3) return busy;
  // claim the job of making it, so two phones starting payments at once don't make two webhooks
  const now = nowIso();
  const claimed = row
    ? await rest("PATCH", T + "?mode=eq." + mode + "&updated_at=eq." + q(row.updated_at), { status: "creating", updated_at: now }, "return=representation")
    : await rest("POST", T + "?on_conflict=mode", { mode, status: "creating", updated_at: now }, "resolution=ignore-duplicates,return=representation");
  if (!claimed || !claimed.length) return busy;
  try {
    const list = await stripe("GET", "webhook_endpoints", { limit: 100 });
    for (const w of (list && list.data) || []) if (w && w.url === url) await stripe("DELETE", "webhook_endpoints/" + w.id);
    const w = await stripe("POST", "webhook_endpoints", { url, enabled_events: list0, api_version: STRIPE_VERSION, description: H.description, connect: kind === "connect" ? true : undefined });
    if (!w || !w.secret) throw new StripeError(0, { message: "Stripe did not return a webhook secret" });
    await rest("PATCH", T + "?mode=eq." + mode, { webhook_id: w.id, webhook_secret: w.secret, status: "ready", events, updated_at: nowIso() });
    return { ok: true, created: true };
  } catch (e) {
    console.error("stripe webhook setup", kind, e);
    await rest("PATCH", T + "?mode=eq." + mode, { status: "creating", updated_at: new Date(0).toISOString() });
    return { ok: false, message: "Could not finish switching on card payments. " + stripeTrouble(e) };
  }
}
// the webhook a company's payments need: the platform's, or the one for companies' own accounts
const hookFor = (acct: string): Promise<J> => isSq(acct) ? Promise.resolve({ ok: true }) : ensureWebhook(acct ? "connect" : "platform");
export async function stripeSignature(raw: string, secret: string, t: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(t + "." + raw)));
  return Array.from(mac).map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function stripeSigOk(raw: string, header: string, secrets: string[], now = Date.now()): Promise<boolean> {
  let t = "";
  const v1: string[] = [];
  String(header || "").split(",").forEach((p) => {
    const i = p.indexOf("=");
    if (i < 0) return;
    const k = p.slice(0, i).trim(), v = p.slice(i + 1).trim();
    if (k === "t") t = v; else if (k === "v1") v1.push(v);
  });
  if (!/^\d{9,11}$/.test(t) || !v1.length || Math.abs(now / 1000 - Number(t)) > 300) return false;
  for (const s of secrets) {
    const want = await stripeSignature(raw, s, t);
    if (v1.some((x) => same(x, want))) return true;
  }
  return false;
}

/* the Stripe customer behind a MoveCrew customer (one per company, per test/live, per Stripe account: a
   customer lives on the account its payments are made on, so on a company's own account it is filed
   under "<account>|<key>") */
async function customerFor(org: string, job: J, jobId: string, acct = ""): Promise<string> {
  const key = payKeyOf(job, jobId), live = modeLive(acct), ck = acct ? acct + "|" + key : key;
  const find = () => rest("GET", "pay_customers?select=customer_id&org_id=eq." + q(org) + "&cust_key=eq." + q(ck) + "&livemode=eq." + live + "&limit=1");
  const rows = await find();
  if (rows && rows[0]) return rows[0].customer_id;
  const d = job.d || {};
  const c = isSq(acct) ? await sqCustomer(org, acct, key, d) : await stripe("POST", "customers", {
    name: String(d.name || "").trim().slice(0, 200) || undefined, phone: e164(d.phone) || undefined,
    email: validEmail(d.email) || undefined, metadata: { tally_org: org, tally_cust: key.slice(0, 400) },
  }, undefined, acct);
  await rest("POST", "pay_customers?on_conflict=org_id,cust_key,livemode", { org_id: org, cust_key: ck, customer_id: c.id, livemode: live, account: acct }, "resolution=ignore-duplicates");
  const again = await find();
  return (again && again[0] && again[0].customer_id) || c.id;
}
// The Stripe customer a job's payments go to. The job's first payment that goes through fixes it (see
// recordIntent), so a name or phone changed afterwards can't point the job at someone else's cards. If the
// company has moved to another Stripe account since, the customer there is found again the same way.
async function jobCustomer(org: string, jobId: string, job: J, acct = ""): Promise<J> {
  const live = modeLive(acct);
  const row = ((await rest("GET", "pay_jobs?select=cust_key,customer_id,account&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&livemode=eq." + live + "&limit=1")) || [])[0];
  if (row && (row.account || "") === acct) return { customer: row.customer_id, key: row.cust_key, bound: true };
  return { customer: await customerFor(org, job, jobId, acct), key: payKeyOf(job, jobId), bound: false };
}

/* cards kept on file: the server keeps which Stripe card each is (pay_cards); the app's list shows the
   brand, last four, expiry and the name on the card, and the jobs it was kept on */
// the app knows a card by a name of our own, never by Stripe's ids
export async function cardId(pmId: string): Promise<string> { return "st_" + (await sha("card|" + pmId)).slice(0, 20); }
async function saveCard(org: string, md: J, pi: J, pm: J, jobId: string, acct = ""): Promise<void> {
  if (!pm || pm.type !== "card" || !pm.card || !pm.customer) return;
  const opt = pi.payment_method_options && pi.payment_method_options.card;
  if ((pi.setup_future_usage || (opt && opt.setup_future_usage)) !== "off_session") return;
  const cust = String(md.tally_cust || "");
  if (!cust) return;
  const card = pm.card;
  await fileCard(org, {
    id: await cardId(pm.id), cust, customer: typeof pm.customer === "string" ? pm.customer : pm.customer.id, pmId: pm.id,
    fp: String(card.fingerprint || ""), name: String((pm.billing_details && pm.billing_details.name) || "").trim().slice(0, 120),
    ts: (Number(pm.created) || Number(pi.created) || 0) * 1000 || Date.now(), live: !!pi.livemode, acct, jobId, via: "stripe",
    brand: BRANDS[card.brand] || "Card", last4: String(card.last4 || ""),
    exp: card.exp_month && card.exp_year ? String(card.exp_month).padStart(2, "0") + "/" + String(card.exp_year).slice(-2) : "",
  });
}
// A card kept on file, whichever processor keeps it (Stripe's saveCard, Square's sqKeepCard): the server's own
// record of it (pay_cards) and the app's list entry (vault/<id>: brand, last four, expiry, name, the jobs it was
// kept on). f: {id, cust, customer, pmId, fp, name, ts, live, acct, jobId, via, brand, last4, exp}.
async function fileCard(org: string, f: J): Promise<void> {
  const { id, cust, customer, fp, live, jobId } = f;
  // kept already: this payment was written down before (a refund, a second message), or the card was
  // taken off the list since, which this must not undo
  if (((await rest("GET", "pay_cards?select=id&id=eq." + q(id) + "&limit=1")) || []).length) return;
  // the same card kept before (an earlier deposit, say) shows once on the list, as its newest entry
  const dupes = fp ? (await rest("GET", "pay_cards?select=id,job_id&org_id=eq." + q(org) + "&customer_id=eq." + q(customer) + "&fingerprint=eq." + q(fp) + "&livemode=eq." + live)) || [] : [];
  const docs = await Promise.all(dupes.map((r: J) => getDoc(org, "vault/" + r.id)));
  const jobs = Array.from(new Set([jobId].concat(dupes.map((r: J) => String(r.job_id || "")).filter(Boolean)))).slice(0, 20);
  const newer = docs.find((d: J) => d && Number(d.ts) > f.ts);
  if (newer) {
    await rest("POST", "docs?on_conflict=org_id,path", { org_id: org, path: "vault/" + newer.id, collection: "vault", doc_id: newer.id, data: { ...newer, jobs }, updated_at: nowIso() }, "resolution=merge-duplicates");
  } else {
    const data = { id, cust, type: "card", brand: f.brand, last4: f.last4, exp: f.exp, name: f.name, jobs, via: f.via, live, ts: f.ts };
    await rest("POST", "docs?on_conflict=org_id,path", { org_id: org, path: "vault/" + id, collection: "vault", doc_id: id, data, updated_at: nowIso() }, "resolution=merge-duplicates");
  }
  await rest("POST", "pay_cards?on_conflict=id", { id, org_id: org, cust_key: cust, customer_id: customer, pm_id: f.pmId, fingerprint: fp, name: f.name, job_id: jobId, livemode: live, account: f.acct }, "resolution=merge-duplicates");
  if (!newer) for (const r of dupes) if (r.id !== id) await rest("DELETE", "docs?org_id=eq." + q(org) + "&path=eq." + q("vault/" + r.id));
}

/* writing a payment down */
const WITHHELD = ["needs_response", "under_review", "lost"];   // disputes where Stripe has taken the money back
async function disputeOf(pid: string, acct = ""): Promise<J> {
  const list = await stripe("GET", "disputes", { payment_intent: pid, limit: 10 }, undefined, acct);
  let c = 0, lost = false;
  for (const d of (list && list.data) || []) {
    if (WITHHELD.indexOf(d.status) < 0) continue;
    c += Number(d.amount) || 0;
    if (d.status === "lost") lost = true;
  }
  return { cents: c, lost };
}
function sameEntry(a: J, b: J): boolean {
  return !!a && Number(a.amt) === Number(b.amt) && !!a.pending === !!b.pending && a.method === b.method && (Number(a.tip) || 0) === (Number(b.tip) || 0);
}
// The one place a Stripe payment is written down: the ledger; the job (the payment, and any refund or
// dispute as its own line taking money off); the card, when the customer agreed to keep it on file.
// Safe to call any number of times for the same payment, in any order. acct: the Stripe account the payment is
// on ('' for the platform's own).
export async function recordIntent(pi0: J, acct = ""): Promise<J> {
  let pi = pi0 || {};
  if (!pi.id || !/^pi_[A-Za-z0-9_]+$/.test(String(pi.id))) return { ok: false, skipped: "no-intent" };
  const whole = pi.metadata && pi.payment_method !== undefined && typeof pi.payment_method !== "string" &&
    pi.latest_charge !== undefined && typeof pi.latest_charge !== "string";
  if (!whole) pi = await stripe("GET", "payment_intents/" + pi.id, { expand: ["payment_method", "latest_charge"] }, undefined, acct);
  const md = pi.metadata || {};
  const org = String(md.tally_org || ""), jobId = String(md.tally_job || "");
  if (!/^[0-9A-Fa-f-]{36}$/.test(org) || !/^[A-Za-z0-9_-]{1,40}$/.test(jobId)) return { ok: false, skipped: "not-tally" };
  if (!(await orgExists(org))) return { ok: false, skipped: "no-company" };
  // a company's own Stripe account can write a payment's details itself (its owner has the Stripe
  // dashboard): its payments only ever land on that company's jobs
  if (acct && !(await acctIsOrgs(org, acct))) return { ok: false, skipped: "other-account" };
  const pm = pi.payment_method && typeof pi.payment_method === "object" ? pi.payment_method : null;
  const ch = pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
  const status = String(pi.status || ""), live = !!pi.livemode, paidNow = status === "succeeded" || status === "processing";
  const label = methodLabel(pm) + (md.tally_src === "link" ? " (pay link)" : md.tally_src === "cust" ? " (customer app)" : md.tally_src === "tap" ? " (tap to pay)" : /^auto:/.test(String(md.tally_src || "")) ? " (autopay)" : "") + (live ? "" : " · test");
  const amtC = status === "succeeded" ? (Number(pi.amount_received) || Number(pi.amount) || 0) : (Number(pi.amount) || 0);
  const refunded = paidNow && ch ? Math.min(amtC, Number(ch.amount_refunded) || 0) : 0;
  const dispute = paidNow && ch && ch.disputed ? await disputeOf(pi.id, acct) : { cents: 0, lost: false };
  // the crew's tip on the payment (the customer app's, or Collect payment's since Nov 7): only this server sets it
  const tipC = Math.round(Number(md.tally_tip) || 0);
  // the card fee on a credit card (batch 20c): only this server sets it
  const feeC = Math.round(Number(md.tally_fee) || 0);
  const err = pi.last_payment_error ? String(pi.last_payment_error.message || pi.last_payment_error.code || "").slice(0, 300) : null;
  const cus = typeof pi.customer === "string" ? pi.customer : pi.customer && pi.customer.id;
  const out = await writeDown({ lid: pi.id, org, jobId, acct, via: "Stripe", status, live, label, amtC, refunded, dispute, tipC, feeC, err,
    src: String(md.tally_src || ""), cust: String(md.tally_cust || ""), by: String(md.tally_by || ""), customer: cus || "" });
  if (out.ok && status === "succeeded") await saveCard(org, md, pi, pm, jobId, acct);
  return out;
}
// The one place a card payment is written down, whichever processor took it (Stripe's recordIntent, Square's
// sqRecord): the ledger (pay_log, under its own id `lid`); the job's customer, fixed by its first payment that goes
// through; the job (the payment, and any refund or dispute as its own line taking money off). Safe to call any
// number of times for the same payment, in any order. x: {lid, org, jobId, acct, via ('Stripe'|'Square'), status
// (Stripe's words: succeeded, processing, requires_payment_method, canceled), live, label, amtC, refunded,
// dispute {cents, lost}, tipC (the customer's tip in it), err, src, cust, by, customer}.
async function writeDown(x: J): Promise<J> {
  const { lid, org, jobId, acct, via, status, live, label, amtC } = x;
  const paidNow = status === "succeeded" || status === "processing";
  const refunded = paidNow ? Math.min(amtC, Number(x.refunded) || 0) : 0;
  const dispute = paidNow && x.dispute ? x.dispute : { cents: 0, lost: false };
  const disputed = Math.min(amtC - refunded, Number(dispute.cents) || 0);
  // a customer's tip for the crew, on the same payment (the customer app, or the crew's or the office's Collect
  // payment): the bill's part is the rest, and a refund or a dispute comes off the bill's part first, then the tip's
  // and the card fee on a credit card (batch 20c), the payment's own like the tip: a refund or a dispute comes off the
  // bill's part and the fee's in step, then the tip's (backSplit)
  const tipC = Math.max(0, Math.min(amtC, Math.round(Number(x.tipC) || 0))), feeC = Math.max(0, Math.min(amtC - tipC, Math.round(Number(x.feeC) || 0))), billC = amtC - tipC - feeC;
  const rfS = backSplit(refunded, billC, feeC, tipC), allS = backSplit(refunded + disputed, billC, feeC, tipC);
  const rfBill = rfS.bill, dpBill = allS.bill - rfS.bill, tipBack = allS.tip, feeBack = allS.fee;
  await rest("POST", "pay_log?on_conflict=pi", {
    pi: lid, org_id: org, job_id: jobId, amount_cents: amtC, refunded_cents: refunded, disputed_cents: disputed, status,
    source: String(x.src || "") + (tipC ? ";tip=" + tipC : "") + (feeC ? ";fee=" + feeC : ""), method: label, cust_key: String(x.cust || ""), by_staff: String(x.by || ""),
    livemode: live, error: x.err || null, updated_at: nowIso(), account: acct,
  }, "resolution=merge-duplicates");
  const cus = x.customer;
  if (paidNow && cus) {
    const bind = { cust_key: String(x.cust || ""), customer_id: cus, account: acct };
    await rest("POST", "pay_jobs?on_conflict=org_id,job_id,livemode", { org_id: org, job_id: jobId, livemode: live, ...bind }, "resolution=ignore-duplicates");
    // the company moved to another Stripe account since the job's first payment: its first payment there binds it
    // again (a refund on an old payment, written down later, doesn't move it back)
    if (acct === await currentAcct(org)) {
      await rest("PATCH", "pay_jobs?org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&livemode=eq." + live + "&account=neq." + q(acct), bind);
    }
  }
  const job = await getDoc(org, "jobs/" + jobId);
  if (!job) return { ok: false, reason: "no-job" };
  const pays = job.payments || {}, day = today(), now = Date.now();
  const changes: [string, J, string][] = [];
  const pid = "st_" + lid, have = pays[pid];
  if (paidNow) {
    // `stripe` names the ledger entry this line comes from, whichever processor took it (the database's job guard
    // keeps such lines as the server wrote them)
    const entry: J = { id: pid, amt: billC / 100, method: label, date: (have && have.date) || day, ts: (have && have.ts) || now, stripe: lid, by: String(x.by || ""), live };
    if (tipC) entry.tip = tipC / 100;
    if (feeC) entry.fee = feeC / 100;
    if (status === "processing") entry.pending = true;
    if (!sameEntry(have, entry)) {
      changes.push([pid, entry, (have && have.pending && !entry.pending ? "Bank payment cleared " : have ? "Payment updated " : "Payment ") + money(billC) + (tipC ? " and a " + money(tipC) + " tip for the crew" : "") + (feeC ? (tipC ? ", " : " and ") + "a " + money(feeC) + " card fee" : "") + " (" + label + ")"]);
    }
  } else if (have && (status === "requires_payment_method" || status === "canceled")) {
    changes.push([pid, null, "Payment of " + money(cents(have.amt)) + " did not go through (" + label + ")"]);
  }
  // a refund or a dispute is its own line on the bill, taking money off
  const side = (key: string, c: number, method: string, added: string, gone: string) => {
    const id = key + lid, h = pays[id];
    if (c > 0) {
      const e: J = { id, amt: -c / 100, method, date: (h && h.date) || day, ts: (h && h.ts) || now, stripe: lid, live };
      if (!sameEntry(h, e)) changes.push([id, e, added]);
    } else if (h) changes.push([id, null, gone]);
  };
  const rf = pays["rf_" + lid], dp = pays["dp_" + lid], rt = pays["rt_" + lid];
  side("rf_", rfBill, "Refund · " + label,
    "Refunded " + money(rfBill) + " of the " + money(amtC) + " payment (" + label + ")",
    "The refund of " + money(Math.abs(cents(rf && rf.amt))) + " did not go through (" + label + ")");
  side("dp_", dpBill, (dispute.lost ? "Dispute lost · " : "Disputed · ") + label,
    dispute.lost ? "Dispute lost: the bank gave " + money(dpBill) + " back to the customer (" + label + ")"
      : "The customer disputed the " + money(amtC) + " payment (" + label + "). " + via + " holds " + money(dpBill) + " until the bank decides",
    "Dispute closed: the " + money(Math.abs(cents(dp && dp.amt))) + " " + via + " held came back (" + label + ")");
  // the tip's part of a refund or a dispute: its own line, taking it off the crew's tip (nothing off the bill)
  if (tipBack > 0) {
    const e: J = { id: "rt_" + lid, amt: 0, tip: -tipBack / 100, method: "Tip back " + money(tipBack) + " · " + label, date: (rt && rt.date) || day, ts: (rt && rt.ts) || now, stripe: lid, live };
    if (!sameEntry(rt, e)) changes.push([e.id, e, money(tipBack) + " of the crew's tip went back to the customer (" + label + ")"]);
  } else if (rt) changes.push(["rt_" + lid, null, "The crew's tip stands again (" + label + ")"]);
  // the card fee's part of a refund or a dispute (batch 20c): its own line, giving the fee back (nothing off the bill)
  const fb = pays["fb_" + lid];
  if (feeBack > 0) {
    const e: J = { id: "fb_" + lid, amt: 0, fee: -feeBack / 100, method: "Card fee back " + money(feeBack) + " · " + label, date: (fb && fb.date) || day, ts: (fb && fb.ts) || now, stripe: lid, live };
    if (!sameEntry(fb, e)) changes.push([e.id, e, money(feeBack) + " of the card fee went back to the customer (" + label + ")"]);
  } else if (fb) changes.push(["fb_" + lid, null, "The card fee stands again (" + label + ")"]);
  if (!changes.length) {
    return { ok: true, org, job: jobId, recorded: false, status, label, amount: amtC / 100, owed: await owedCents(org, jobId, job) };
  }
  // the bill once these are on it
  const after = { ...pays };
  changes.forEach(([id, e]) => { if (e) after[id] = e; else delete after[id]; });
  const bal = jobTotalCents(job) - paidWithLedger({ ...job, payments: after }, await ledgerFor(org, jobId));
  const less = paidCents(after) < paidCents(pays);
  for (let i = 0; i < changes.length; i++) {
    const [id, e, ev0] = changes[i], last = i === changes.length - 1;
    const ev = ev0 + (last && bal < 0 && !less ? ". That's " + money(-bal) + " more than the bill: refund the difference in " + via + " if it was a mistake" : "");
    const ts = now + i;
    await rest("POST", "rpc/pay_record", { o: org, job: jobId, pay_id: id, payment: e, log_key: logKey(ts, ev), log_entry: { ts, ev }, mark_paid: last && bal <= 0 });
  }
  // money came off a Paid job (a bank payment bounced, a refund, a dispute): it is owed again
  if (less && bal > 0 && job.status === "paid") {
    const ts = now + changes.length, ev = "Back to Complete: " + money(bal) + " is owed again";
    await rest("POST", "rpc/pay_reopen", { o: org, job: jobId, log_key: logKey(ts, ev), log_entry: { ts, ev } });
  }
  return { ok: true, org, job: jobId, recorded: true, status, label, amount: amtC / 100, owed: Math.max(0, bal) };
}
// A card payment that was started and never finished: cancelled, so it can't be finished later on top of
// another payment.
async function cancelIntent(pi: J, acct = ""): Promise<void> {
  try {
    await recordIntent(await stripe("POST", "payment_intents/" + pi.id + "/cancel", { cancellation_reason: "abandoned", expand: ["payment_method", "latest_charge"] }, undefined, acct), acct);
  } catch (e) {
    if (!stripeNo(e)) throw e;
    await recordIntent({ id: pi.id }, acct);   // it moved on (paid, or already cancelled): write down where it is now
  }
}
// Ledger payments that are missing from the job (a phone's save got there first) go back on.
async function repairJob(org: string, jobId: string): Promise<number> {
  const job = await getDoc(org, "jobs/" + jobId);
  if (!job) return 0;
  const pays = job.payments || {};
  let n = 0;
  for (const r of await ledgerFor(org, jobId)) {
    if (!!r.livemode !== modeLive(r.account) || (r.status !== "succeeded" && r.status !== "processing")) continue;
    const missing = !pays["st_" + r.pi] || (Number(r.refunded_cents) > 0 && !pays["rf_" + r.pi]) || (Number(r.disputed_cents) > 0 && !pays["dp_" + r.pi]);
    if (missing) { if (isSq(r.account)) await sqSettleRow(org, r); else await recordIntent({ id: r.pi }, r.account || ""); n++; }
  }
  return n;
}

/* the Stripe pages behind pay links */
const sessionLive = (id: unknown) => /^(cs_live_|sqpl_live_)/.test(String(id || ""));
const pageEnds = (l: J) => l.session_expires || l.expires_at;
const capOf = (l: J) => Number(l.cap_cents == null ? l.amount_cents : l.cap_cents) || 0;
const pageUsable = (l: J) => isSq(l.account) ? !(l.meta && l.meta.closed) && sessionLive(l.session_id) === modeLive(l.account)
  : Date.parse(pageEnds(l)) > Date.now() && sessionLive(l.session_id) === liveNow();
async function mintSession(o: J): Promise<J> {
  const d = o.job.d || {}, tipC = Math.max(0, Math.round(Number(o.tipC) || 0));
  const md: J = { ...payMeta(o.org, o.jobId, o.job, o.by, "link"), tally_link: o.token };
  if (tipC) md.tally_tip = String(tipC);
  const nowS = Math.floor(Date.now() / 1000);
  const exp = Math.max(nowS + 31 * 60, Math.min(nowS + PAGE_HOURS * 3600, Math.floor((o.until || Infinity) / 1000)));
  const acct = o.acct || "";
  const lines: J[] = [{ quantity: 1, price_data: { currency: "usd", unit_amount: o.amt, product_data: { name: (company(o.S) + ": moving services").slice(0, 120), description: gsm(d.name || "Moving job").slice(0, 200) } } }];
  if (tipC) lines.push({ quantity: 1, price_data: { currency: "usd", unit_amount: tipC, product_data: { name: "Tip for your crew", description: "Split evenly between the movers on your move" } } });
  const s = await stripe("POST", "checkout/sessions", {
    mode: "payment", customer: o.cus, client_reference_id: o.jobId,
    line_items: lines,
    payment_intent_data: { metadata: md, description: payWhat(o.S, o.job) + (tipC ? " + tip" : ""), receipt_email: validEmail(d.email) || undefined },
    payment_method_options: o.save ? { card: { setup_future_usage: "off_session" } } : undefined,
    metadata: md, success_url: base() + "/pay/done", expires_at: exp,
  }, undefined, acct);
  if (!s.expires_at) s.expires_at = exp;
  return s;
}
// A pay link's Stripe page was paid: the link is done, and the payment is written down now.
async function sessionPaid(l: J, s: J): Promise<void> {
  await rest("PATCH", "pay_links?token=eq." + q(l.token) + "&status=eq.open", { status: "paid" });
  const pid = typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent && s.payment_intent.id;
  if (pid) await recordIntent({ id: pid }, l.account || "");
}
// Stops a Stripe page. "closed"; "paid" when the customer had just paid on it (written down now); or "open"
// when Stripe wouldn't stop it, most likely because a payment on it is going through.
async function closeSession(l: J): Promise<string> {
  if (isSq(l.account)) return await sqCloseLink(l);
  const acct = l.account || "";
  try {
    await stripe("POST", "checkout/sessions/" + l.session_id + "/expire", undefined, undefined, acct);
    return "closed";
  } catch (e) {
    if (!stripeNo(e)) throw e;
    let s: J = null;
    try { s = await stripe("GET", "checkout/sessions/" + l.session_id, undefined, undefined, acct); } catch (e2) { if (!stripeNo(e2)) throw e2; }
    if (s && s.status === "complete") { await sessionPaid(l, s); return "paid"; }
    return s && s.status === "open" ? "open" : "closed";
  }
}
// Pay link pages that would take more than `limit` are closed. The links stay good: opened again, they ask
// for what is owed then. Says whether a page turned out to be paid just now, or is being paid.
async function trimSessions(org: string, jobId: string, limit: number): Promise<J> {
  const out = { paid: false, busy: false };
  const links = (await rest("GET", "pay_links?select=*&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&status=eq.open")) || [];
  for (const l of links) {
    if (l.amount_cents <= limit || !pageUsable(l)) continue;
    const r = await closeSession(l);
    if (r === "paid") out.paid = true;
    else if (r === "open") out.busy = true;
    else await rest("PATCH", "pay_links?token=eq." + q(l.token), { session_expires: nowIso() });
  }
  return out;
}
// A link replaced by a newer one stops working.
async function retireLink(l: J): Promise<string> {
  const r = pageUsable(l) || (isSq(l.account) && !(l.meta && l.meta.closed)) ? await closeSession(l) : "closed";
  if (r === "closed") await rest("PATCH", "pay_links?token=eq." + q(l.token) + "&status=eq.open", { status: "expired" });
  return r;
}
// A new Stripe page behind a pay link, for amt, on the Stripe account the company takes payments on now (acct).
async function renewPage(l: J, job: J, S: J, amt: number, acct = ""): Promise<J> {
  if (pageUsable(l) || (isSq(l.account) && !(l.meta && l.meta.closed))) {
    const r = await closeSession(l);
    if (r !== "closed") return { state: r };
  }
  if (isSq(acct)) {
    const row = await sqRowFor(l.org_id, acct);
    if (!row || row.status !== "ready") return { state: "gone" };
    const pg = await sqMintLink({ row, org: l.org_id, jobId: l.job_id, job, S, token: l.token, amt, tipC: linkTip(l), kind: "", back: "" });
    const patch = { session_id: pg.id, url: pg.url, amount_cents: amt, session_expires: l.expires_at, account: acct, meta: { ...(l.meta || {}), order_id: pg.order_id, closed: false } };
    const kept = await rest("PATCH", "pay_links?token=eq." + q(l.token) + "&status=eq.open", patch, "return=representation");
    if (!kept || !kept.length) {   // replaced or paid meanwhile: the new Square page comes down
      await sq(row, "DELETE", "/v2/online-checkout/payment-links/" + q(sqLinkId(pg.id))).catch(() => {});
      return { state: "gone" };
    }
    return { state: "ready", link: { ...l, ...patch } };
  }
  const cus = (await jobCustomer(l.org_id, l.job_id, job, acct)).customer;
  const s = await mintSession({ org: l.org_id, jobId: l.job_id, job, S, by: l.created_by || "", token: l.token, amt, tipC: linkTip(l), save: !!l.save_card, cus, until: Date.parse(l.expires_at), acct });
  const patch = { session_id: s.id, url: s.url, amount_cents: amt, session_expires: new Date(s.expires_at * 1000).toISOString(), account: acct };
  const kept = await rest("PATCH", "pay_links?token=eq." + q(l.token) + "&status=eq.open", patch, "return=representation");
  if (!kept || !kept.length) {   // the link was replaced or paid meanwhile: its new page must not stay open
    await stripe("POST", "checkout/sessions/" + s.id + "/expire", undefined, undefined, acct).catch(() => {});
    return { state: "gone" };
  }
  return { state: "ready", link: { ...l, ...patch } };
}
// a pay link's current page is on the account the company takes payments on now
const pageOn = (l: J, acct: string) => (l.account || "") === acct;
// the crew's tip a pay link carries on top of the bill's part (amount_cents), in cents
const linkTip = (l: J) => Math.max(0, Math.round(Number(l && l.meta && l.meta.tip) || 0));

/* bringing a job up to date with Stripe */
const OPEN_PI = ["requires_payment_method", "requires_confirmation", "requires_action"];
// Card payments that finished or failed are written down, and pay link pages the customer has just paid on.
// Card payments left unfinished for 15 minutes, failed ones, and saved-card tries that stopped are cancelled.
// Before a payment starts (me given), this person's own unfinished ones are cancelled too (they are trying
// again); one someone else is in the middle of is counted in `reserved`, as is any when `reserve` is set.
async function settleJob(org: string, jobId: string, o: { me?: J; reserve?: boolean } = {}): Promise<J> {
  const live = liveNow();
  let reserved = 0;
  const inflight: J[] = [];
  const rows = (await rest("GET", "pay_log?select=pi,status,livemode,account&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) +
    "&status=in.(requires_payment_method,requires_confirmation,requires_action,processing)")) || [];
  for (const r of rows) {
    const acct = r.account || "";
    // a Square payment still going through (a bank payment, an approval): looked up again
    if (isSq(acct)) { if (!!r.livemode === sqLive()) await sqSettleRow(org, r); continue; }
    if (!!r.livemode !== live) continue;   // the other mode's payments can't be looked up with this key
    let pi: J;
    try {
      pi = await stripe("GET", "payment_intents/" + r.pi, { expand: ["payment_method", "latest_charge"] }, undefined, acct);
    } catch (e) {
      if (!(e instanceof StripeError && e.status === 404)) throw e;
      await rest("PATCH", "pay_log?pi=eq." + q(r.pi), { status: "canceled", updated_at: nowIso() });
      continue;
    }
    await recordIntent(pi, acct);
    const md = pi.metadata || {};
    // a pay link's payment belongs to its Stripe page, which is stopped by closing the page (Stripe
    // doesn't let Checkout's payments be cancelled on their own)
    if (OPEN_PI.indexOf(pi.status) < 0 || md.tally_src === "link" || md.tally_src === "cust") continue;
    const stale = Date.now() - (Number(pi.created) || 0) * 1000 > STALE_MS;
    const mine = !!o.me && (md.tally_uid ? md.tally_uid === o.me.uid : md.tally_by === who(o.me));
    if (stale || md.tally_src === "saved" || pi.last_payment_error || mine) await cancelIntent(pi, acct);
    else if (o.me || o.reserve) { reserved += Math.max(0, (Number(pi.amount) || 0) - (Math.round(Number(md.tally_tip) || 0)) - (Math.round(Number(md.tally_fee) || 0))); inflight.push({ pi, acct }); }
  }
  const links = (await rest("GET", "pay_links?select=*&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&status=eq.open")) || [];
  for (const l of links) {
    if (!pageUsable(l)) continue;
    if (isSq(l.account)) { await sqSettleLink(l); continue; }
    let s: J = null;
    try { s = await stripe("GET", "checkout/sessions/" + l.session_id, undefined, undefined, l.account || ""); } catch (e) { if (!stripeNo(e)) throw e; }
    if (s && s.status === "complete") await sessionPaid(l, s);
    else if (!s || s.status === "expired") await rest("PATCH", "pay_links?token=eq." + q(l.token), { session_expires: nowIso() });
  }
  return { reserved, inflight };
}
// Inside the job's lock, just before a card is charged: the job brought up to date, the amount checked
// against what is owed (less a payment someone else is in the middle of), and pay link pages that would
// ask for more than will be left closed.
async function readyToCharge(org: string, jobId: string, me: J, amt: number, job0: J): Promise<J> {
  const { reserved } = await settleJob(org, jobId, { me });
  const job = (await getDoc(org, "jobs/" + jobId)) || job0;
  let owed = await owedCents(org, jobId, job);
  let bad = amountTrouble(amt, owed, reserved);
  if (bad) return { ok: false, message: bad };
  const t = await trimSessions(org, jobId, owed - reserved - amt);
  if (t.busy) return { ok: false, message: PAYING };
  if (t.paid) {
    owed = await owedCents(org, jobId);
    bad = amountTrouble(amt, owed, reserved);
    if (bad) return { ok: false, message: bad };
  }
  return { ok: true, job, owed, reserved };
}

/* a company's own Stripe account (Stripe Connect) */
// what the app shows about it, from Stripe's account (the v1 view of it, which Stripe keeps for v2 accounts too)
export function acctState(a: J): J {
  const req = (a && a.requirements) || {};
  const due = ([] as string[]).concat(req.past_due || [], req.currently_due || []).map(String).filter((x, i, l) => l.indexOf(x) === i).slice(0, 30);
  return { charges_enabled: !!(a && a.charges_enabled), payouts_enabled: !!(a && a.payouts_enabled), details_submitted: !!(a && a.details_submitted),
    due, disabled_reason: String(req.disabled_reason || "").slice(0, 200) };
}
// brings the row up to date with Stripe when it is older than minAge ms; the old row if Stripe can't say
async function acctRefresh(row: J, minAge = 20e3): Promise<J> {
  if (Date.now() - (Number(Date.parse(row.updated_at)) || 0) < minAge) return row;
  try {
    const st = { ...acctState(await stripe("GET", "accounts/" + row.account_id)), updated_at: nowIso() };
    await rest("PATCH", "pay_accounts?account_id=eq." + q(row.account_id), st);
    return { ...row, ...st };
  } catch (e) {
    console.error("stripe account", e);
    return row;
  }
}
function connectView(row: J): J {
  const state = row.disabled_reason === "disconnected" ? "disconnected" : row.charges_enabled ? "ready" : row.details_submitted ? "review" : "started";
  return { state, due: row.due || [], disabled: row.disabled_reason || "", payouts: !!row.payouts_enabled };
}

/* ---------- Square: a company's own Square account (Nov 1, 2026) ----------
   Richie: "For payment processing i would also like to add remedy and square card . There should be a place where the
   company can link what they use then the app will auto use their connection for the payment". The owner connects the
   company's Square account in Setup › Payments, on Square's own sign-in page (OAuth: MoveCrew never sees the
   password). From then on the company's card payments go through Square: the card box (Square's Web Payments SDK,
   whose one-use token is charged here), cards kept on file (Square's Cards API, made from a payment), pay links and
   the customer app (Square's payment links, an order for each), and refunds and disputes made in Square come back
   by webhook. MoveCrew takes no cut. The owner can switch back to Stripe in Setup without disconnecting.
   Secrets (Supabase › Edge Functions › Secrets), from the app made in Square's Developer Console:
     SQUARE_APP_ID       the application ID (sandbox-sq0idb-… while trying it in Square's sandbox)
     SQUARE_APP_SECRET   the application secret
     SQUARE_WEBHOOK_KEY  the webhook subscription's signature key (optional: without it, a payment on a pay link is
                         picked up when someone looks at the job)
   Square's tokens for each company live in pay_square, sealed (AES-GCM) with a key made from SQUARE_APP_SECRET.
   Payments, links, cards and customers go in the same tables as Stripe's, on the account "sq:<merchant id>", and a
   payment is written down by the same writeDown, so what is owed and the job's lines work alike for both. */
export const SQUARE_VERSION = "2026-05-20";
export const SQ_SCOPES = ["MERCHANT_PROFILE_READ", "PAYMENTS_READ", "PAYMENTS_WRITE", "ORDERS_READ", "ORDERS_WRITE", "CUSTOMERS_READ", "CUSTOMERS_WRITE", "DISPUTES_READ"];
const SQ_SQL = "Square needs one step in the database first: run supabase-square.sql in the Supabase SQL editor.";
const SQ_ACCT = /^sq:[A-Za-z0-9_-]{4,64}$/;
export const isSq = (acct: unknown) => /^sq:/.test(String(acct || ""));
const sqAcct = (merchant: string) => "sq:" + merchant;
const sqPid = (lid: string) => String(lid || "").replace(/^sq_/, "");
const sqLinkId = (sid: string) => String(sid || "").replace(/^sqpl_(live|test)_/, "");
export function sqMode(): "" | "test" | "live" {
  const id = env("SQUARE_APP_ID");
  if (!id || !env("SQUARE_APP_SECRET")) return "";
  return /^sandbox-/.test(id) ? "test" : "live";
}
const sqLive = () => sqMode() === "live";
const sqHost = () => (sqLive() ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com");
// the mode a payment, link or card on this account is in: Square's sandbox or live; Stripe's test or live
const modeLive = (acct: unknown) => (isSq(acct) ? sqLive() : liveNow());
class SquareError extends Error {
  status: number; errors: J[]; payment: J;
  constructor(status: number, body: J) {
    const errs = body && Array.isArray(body.errors) ? body.errors : [];
    super(String((errs[0] && (errs[0].detail || errs[0].code)) || (body && body.message) || "Square error " + status));
    this.status = status; this.errors = errs; this.payment = (body && body.payment) || null;
  }
}
const sqNo = (e: unknown) => e instanceof SquareError && e.status >= 400 && e.status < 500;
const sqCode = (e: unknown) => (e instanceof SquareError && e.errors[0] ? String(e.errors[0].code || "") : "");

/* the tokens, sealed, and the sign-in's state, signed */
const b64 = (u: Uint8Array) => { let s = ""; u.forEach((x) => { s += String.fromCharCode(x); }); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (s: string) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function hmacB64(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg))));
}
async function sqKey(): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("movecrew-square-tokens|" + env("SQUARE_APP_SECRET")));
  return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function sqSeal(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sqKey(), new TextEncoder().encode(plain)));
  return "v1." + b64(iv) + "." + b64(ct);
}
export async function sqUnseal(sealed: string): Promise<string> {
  const m = /^v1\.([A-Za-z0-9+/=]+)\.([A-Za-z0-9+/=]+)$/.exec(String(sealed || ""));
  if (!m) return "";
  try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(m[1]) }, await sqKey(), unb64(m[2]))); } catch { return ""; }
}
// which company and who started Square's sign-in, for 15 minutes; signed, so it can't be made up
export async function sqState(org: string, uid: string, now = Date.now()): Promise<string> {
  const body = b64url(btoa(JSON.stringify({ o: org, u: uid, t: now, m: sqMode() })));
  return body + "." + b64url(await hmacB64("movecrew-square-state|" + env("SQUARE_APP_SECRET"), body));
}
async function sqStateOf(st: string): Promise<J> {
  const i = String(st || "").indexOf(".");
  if (i < 1) return null;
  const body = st.slice(0, i);
  if (!same(b64url(await hmacB64("movecrew-square-state|" + env("SQUARE_APP_SECRET"), body)), st.slice(i + 1))) return null;
  let o: J;
  try { o = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/"))); } catch { return null; }
  if (!o || !UUID_RE.test(String(o.o)) || typeof o.u !== "string" || !(Date.now() - Number(o.t) < 15 * 60e3) || o.m !== sqMode()) return null;
  return o;
}

/* each company's connection */
async function sqRows(filter: string): Promise<J[] | null> {   // null: the table isn't there yet
  try { return (await rest("GET", "pay_square?select=*&" + filter)) || []; } catch (e) { if (/^db 404/.test(String((e as Error).message))) return null; throw e; }
}
const sqWhere = (row: J) => "org_id=eq." + q(row.org_id) + "&merchant_id=eq." + q(row.merchant_id) + "&livemode=eq." + !!row.livemode;
async function sqRow(org: string): Promise<J> {
  if (!sqMode()) return null;
  return ((await sqRows("org_id=eq." + q(org) + "&livemode=eq." + sqLive() + "&is_current=is.true&limit=1")) || [])[0] || null;
}
// the connection a payment, link or card on account sq:<merchant> belongs to: the company's current one, or an
// older one (a refund on an old payment still lands)
async function sqRowFor(org: string, acct: string): Promise<J> {
  if (!sqMode() || !SQ_ACCT.test(String(acct || ""))) return null;
  return ((await sqRows("org_id=eq." + q(org) + "&merchant_id=eq." + q(acct.slice(3)) + "&livemode=eq." + sqLive() + "&limit=1")) || [])[0] || null;
}
// Square takes the company's cards now: connected, at a location that takes cards, and picked in Setup › Payments
async function sqActive(org: string): Promise<J> {
  const row = await sqRow(org);
  return row && row.status === "ready" && row.active !== false && row.location_id ? row : null;
}

/* Square's API, with the company's token */
async function sqOAuth(path: string, body: J, headers: Record<string, string> = {}): Promise<J> {
  const r = await fetch(sqHost() + path, { method: "POST", headers: { "Square-Version": SQUARE_VERSION, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new SquareError(r.status, out);
  return out;
}
const sqToken0 = (body: J) => sqOAuth("/oauth2/token", { client_id: env("SQUARE_APP_ID"), client_secret: env("SQUARE_APP_SECRET"), ...body });
async function sqFetch(token: string, method: string, path: string, body?: J): Promise<J> {
  const r = await fetch(sqHost() + path, { method, headers: { Authorization: "Bearer " + token, "Square-Version": SQUARE_VERSION, "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new SquareError(r.status, out);
  return out;
}
// The company's access token. Square's last 30 days; it is renewed when less than a week is left (the refresh token
// from Square's sign-in doesn't run out).
async function sqToken(row: J, force = false): Promise<string> {
  const tok = await sqUnseal(row.access_enc);
  if (tok && !force && Date.parse(row.expires_at || "") - Date.now() > 7 * 864e5) return tok;
  const rt = await sqUnseal(row.refresh_enc);
  if (!rt) throw new SquareError(401, { errors: [{ code: "UNAUTHORIZED", detail: "Square needs connecting again." }] });
  let t: J;
  try { t = await sqToken0({ grant_type: "refresh_token", refresh_token: rt }); } catch (e) {
    if (e instanceof SquareError && e.status === 401) await rest("PATCH", "pay_square?" + sqWhere(row), { status: "revoked", updated_at: nowIso() });
    throw e;
  }
  const patch: J = { access_enc: await sqSeal(String(t.access_token || "")), expires_at: t.expires_at || null, updated_at: nowIso() };
  if (t.refresh_token) patch.refresh_enc = await sqSeal(String(t.refresh_token));
  await rest("PATCH", "pay_square?" + sqWhere(row), patch);
  Object.assign(row, patch);
  return String(t.access_token || "");
}
async function sq(row: J, method: string, path: string, body?: J): Promise<J> {
  try { return await sqFetch(await sqToken(row), method, path, body); } catch (e) {
    if (!(e instanceof SquareError) || e.status !== 401) throw e;
    if (sqCode(e) === "ACCESS_TOKEN_EXPIRED") return await sqFetch(await sqToken(row, true), method, path, body);
    // the seller took MoveCrew's access back in Square: no more card payments until the owner connects again
    await rest("PATCH", "pay_square?" + sqWhere(row), { status: "revoked", updated_at: nowIso() });
    throw e;
  }
}

/* connecting, picking, disconnecting (the owner, in Setup › Payments) */
export async function sqConnect(org: string, me: J): Promise<J> {
  if (me.role !== "owner") return { ok: false, status: 403, message: "Only the owner connects the company's Square account." };
  if (!sqMode()) return { ok: false, message: "Square isn't set up on MoveCrew yet: SQUARE_APP_ID and SQUARE_APP_SECRET go in Supabase (the Square setup guide shows how)." };
  if ((await sqRows("limit=1")) === null) return { ok: false, message: SQ_SQL };
  const st = await sqState(org, String(me.uid || ""));
  return { ok: true, url: sqHost() + "/oauth2/authorize?client_id=" + q(env("SQUARE_APP_ID")) + "&scope=" + SQ_SCOPES.join("+") + "&state=" + q(st) + (sqLive() ? "&session=false" : "") };
}
const takesCards = (l: J) => !!l && l.status === "ACTIVE" && (l.capabilities || []).indexOf("CREDIT_CARD_PROCESSING") >= 0 && (!l.currency || l.currency === "USD");
// Where Square's sign-in sends the owner back: the code becomes the company's tokens, and the location cards are
// taken at is the seller's main one (or the first that takes cards).
export async function sqBack(url: URL): Promise<Response> {
  const st = sqMode() ? await sqStateOf(url.searchParams.get("state") || "") : null;
  if (!st) return text("This Square sign-in has expired. Go back to MoveCrew and press Connect with Square again.", 400);
  const err = url.searchParams.get("error");
  if (err) return text(err === "access_denied" ? "Square wasn't connected: the sign-in was cancelled.\n\nGo back to MoveCrew to try again." : "Square said: " + String(url.searchParams.get("error_description") || err).slice(0, 200) + "\n\nGo back to MoveCrew to try again.", 400);
  const code = url.searchParams.get("code") || "";
  if (!/^[A-Za-z0-9_-]{8,300}$/.test(code)) return text("Square didn't send a sign-in code. Go back to MoveCrew and try again.", 400);
  const own = await rest("GET", "members?select=role&org_id=eq." + q(st.o) + "&user_id=eq." + q(st.u) + "&limit=1");
  if (!(own && own[0] && own[0].role === "owner")) return text("Only the owner connects the company's Square account.", 403);
  let t: J;
  try { t = await sqToken0({ grant_type: "authorization_code", code }); } catch (e) {
    console.error("square sign-in", e);
    return text("Square didn't accept the sign-in. Go back to MoveCrew and press Connect with Square again.", 400);
  }
  const merchant = String(t.merchant_id || "");
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(merchant) || !t.access_token) return text("Square didn't say which account. Go back to MoveCrew and try again.", 400);
  let loc: J = null, biz = "";
  try {
    const main = (await sqFetch(t.access_token, "GET", "/v2/locations/main")).location;
    loc = takesCards(main) ? main : ((await sqFetch(t.access_token, "GET", "/v2/locations")).locations || []).find(takesCards) || null;
    biz = String(((await sqFetch(t.access_token, "GET", "/v2/merchants/" + q(merchant))).merchant || {}).business_name || "");
  } catch (e) { console.error("square locations", e); }
  const live = sqLive(), now = nowIso();
  // the company's earlier Square account stays on file for its old payments' refunds
  await rest("PATCH", "pay_square?org_id=eq." + q(st.o) + "&livemode=eq." + live + "&merchant_id=neq." + q(merchant), { is_current: false, updated_at: now });
  await rest("POST", "pay_square?on_conflict=org_id,merchant_id,livemode", {
    org_id: st.o, merchant_id: merchant, livemode: live, is_current: true, active: true, status: loc ? "ready" : "no-location",
    location_id: loc ? String(loc.id) : "", location_name: loc ? String(loc.name || "").slice(0, 120) : "", business_name: biz.slice(0, 120),
    access_enc: await sqSeal(String(t.access_token)), refresh_enc: t.refresh_token ? await sqSeal(String(t.refresh_token)) : "", expires_at: t.expires_at || null,
    created_by: String(st.u), updated_at: now,
  }, "resolution=merge-duplicates");
  if (!loc) return text("Square is connected, but this Square account can't take card payments yet.\n\nFinish setting up card payments in Square, then press Connect with Square again in MoveCrew.");
  const S = await getDoc(st.o, "org/settings");
  return text("Square is connected" + (biz ? " for " + biz : "") + (live ? "" : " (Square's sandbox: no real money moves)") + ".\n\nGo back to MoveCrew. Card payments for " + company(S) + " now go through Square, and Setup › Payments shows it.");
}
// the owner picks which one takes the company's cards: Square (connected) or Stripe
export async function sqUse(org: string, me: J, b: J): Promise<J> {
  if (me.role !== "owner") return { ok: false, status: 403, message: "Only the owner picks how the company takes cards." };
  const use = String((b && b.use) || "");
  if (use !== "square" && use !== "stripe") return { ok: false, message: "Pick Square or Stripe." };
  const row = await sqRow(org);
  if (!row || row.status !== "ready") return { ok: false, message: "Connect Square first." };
  await rest("PATCH", "pay_square?" + sqWhere(row), { active: use === "square", updated_at: nowIso() });
  return { ok: true, message: use === "square" ? "Card payments now go through Square." : "Card payments now go through Stripe." };
}
// MoveCrew lets go of the company's Square account (Square takes the access back too, unless another company in
// MoveCrew uses the same Square account). Payments already taken stay in Square.
export async function sqDisconnect(org: string, me: J): Promise<J> {
  if (me.role !== "owner") return { ok: false, status: 403, message: "Only the owner disconnects Square." };
  const row = await sqRow(org);
  if (!row) return { ok: true, message: "Square isn't connected." };
  const others = ((await sqRows("merchant_id=eq." + q(row.merchant_id) + "&livemode=eq." + !!row.livemode + "&status=eq.ready&org_id=neq." + q(org))) || []).length;
  if (!others) {
    try { await sqOAuth("/oauth2/revoke", { client_id: env("SQUARE_APP_ID"), merchant_id: row.merchant_id }, { Authorization: "Client " + env("SQUARE_APP_SECRET") }); }
    catch (e) { console.error("square revoke", e); }
  }
  await rest("PATCH", "pay_square?" + sqWhere(row), { status: "revoked", active: false, is_current: false, access_enc: "", refresh_enc: "", updated_at: nowIso() });
  return { ok: true, message: "Square is disconnected. Payments already taken stay in your Square account." };
}
// what Setup › Payments shows about Square
async function sqView(org: string): Promise<J> {
  const mode = sqMode();
  if (!mode) return null;
  const rows = await sqRows("org_id=eq." + q(org) + "&livemode=eq." + sqLive() + "&is_current=is.true&limit=1");
  if (rows === null) return { mode, table: false };
  const row = rows[0];
  const v: J = { mode, table: true, appId: env("SQUARE_APP_ID"), hooks: !!env("SQUARE_WEBHOOK_KEY") };
  if (row) v.conn = { state: row.status, active: row.active !== false, business: row.business_name || "", location: row.location_name || "", locationId: row.location_id || "" };
  return v;
}

/* a payment through Square, written down */
const SQ_BRANDS: J = { VISA: "Visa", MASTERCARD: "Mastercard", AMERICAN_EXPRESS: "Amex", DISCOVER: "Discover", DISCOVER_DINERS: "Diners Club", JCB: "JCB",
  CHINA_UNIONPAY: "UnionPay", INTERAC: "Interac", EFTPOS: "EFTPOS", SQUARE_GIFT_CARD: "Square gift card" };
export function sqLabel(p: J): string {
  const cd = (p && p.card_details) || {}, c = cd.card;
  if (c) {
    const base = (SQ_BRANDS[c.card_brand] || "Card") + " ••" + (c.last_4 || ""), w = String(cd.wallet_type || "");
    return /APPLE/.test(w) ? "Apple Pay (" + base + ")" : /GOOGLE/.test(w) ? "Google Pay (" + base + ")" : base;
  }
  if (p && p.source_type === "WALLET") {
    const b = String((p.wallet_details && p.wallet_details.brand) || "");
    return b === "CASH_APP" ? "Cash App Pay" : b === "AFTERPAY" ? "Afterpay" : "Wallet";
  }
  if (p && p.source_type === "BANK_ACCOUNT") {
    const sfx = p.bank_account_details && p.bank_account_details.ach_details && p.bank_account_details.ach_details.account_number_suffix;
    return "Bank" + (sfx ? " ••" + sfx : "");
  }
  return "Card";
}
// Square's states, in the words the ledger uses for Stripe's
// (a failed try is over, like a declined Stripe payment once it's cancelled, so it isn't looked up again)
const SQ_STATUS: J = { COMPLETED: "succeeded", APPROVED: "processing", PENDING: "processing", FAILED: "canceled", CANCELED: "canceled" };
const SQ_HELD = ["EVIDENCE_REQUIRED", "PROCESSING", "LOST", "ACCEPTED"];   // disputes where the bank has taken the money back
async function sqDisputeOf(row: J, pid: string): Promise<J> {
  let c = 0, lost = false, cursor = "", pages = 0;
  do {
    const r = await sq(row, "GET", "/v2/disputes?location_id=" + q(row.location_id) + (cursor ? "&cursor=" + q(cursor) : ""));
    for (const d of r.disputes || []) {
      if (!d || !d.disputed_payment || d.disputed_payment.payment_id !== pid || SQ_HELD.indexOf(d.state) < 0) continue;
      c += Number(d.amount_money && d.amount_money.amount) || 0;
      if (d.state === "LOST" || d.state === "ACCEPTED") lost = true;
    }
    cursor = String(r.cursor || "");
  } while (cursor && ++pages < 10);
  return { cents: c, lost };
}
// who and what a pay link's payment was: from the link (a payment on Square's page doesn't carry MoveCrew's notes)
function sqLinkCtx(l: J): J {
  const m = (l && l.meta) || {}, cust = l.created_by === CUST_BY;
  return { org: l.org_id, jobId: l.job_id, src: cust ? "cust" : "link", by: cust ? CUST_BY : l.created_by || "", cust: String(m.cust || ""), tipC: Math.max(0, Math.round(Number(m.tip) || 0)) };
}
// whose payment: MoveCrew's own records say (the ledger, or the pay link it came through), never the payment itself
async function sqCtxOf(p: J): Promise<J> {
  const led = ((await rest("GET", "pay_log?select=org_id,job_id,source,by_staff,cust_key,disputed_cents&pi=eq." + q("sq_" + p.id) + "&limit=1")) || [])[0];
  if (led) {
    const m = /(?:^|;)tip=(\d{1,9})(?:;|$)/.exec(String(led.source || ""));
    return { org: led.org_id, jobId: led.job_id, src: String(led.source || "").split(";")[0], by: led.by_staff || "", cust: led.cust_key || "", tipC: m ? Number(m[1]) : 0, held: Number(led.disputed_cents) || 0 };
  }
  if (p.order_id) {
    const l = ((await rest("GET", "pay_links?select=*&meta->>order_id=eq." + q(p.order_id) + "&limit=1")) || [])[0];
    if (l) return sqLinkCtx(l);
  }
  return null;
}
// The one place a Square payment is written down (Stripe's is recordIntent): which job from MoveCrew's records,
// the amounts and state from Square. o: who and what (when MoveCrew has just made the payment), {disputes: true} to
// look its disputes up now (a dispute event), or nothing (look it all up).
export async function sqRecord(p: J, row: J, o: J = {}): Promise<J> {
  if (!p || !/^[A-Za-z0-9_-]{4,80}$/.test(String(p.id || ""))) return { ok: false, skipped: "no-payment" };
  const ctx = o.org ? o : await sqCtxOf(p);
  if (!ctx) return { ok: false, skipped: "not-tally" };
  const org = String(ctx.org), jobId = String(ctx.jobId);
  if (!UUID_RE.test(org) || !/^[A-Za-z0-9_-]{1,40}$/.test(jobId)) return { ok: false, skipped: "not-tally" };
  if (!(await orgExists(org))) return { ok: false, skipped: "no-company" };
  // a payment on a company's Square account only ever lands on that company's jobs
  if (row.org_id !== org) return { ok: false, skipped: "other-account" };
  const status = SQ_STATUS[String(p.status || "")] || "canceled", live = !!row.livemode;
  const label = sqLabel(p) + (ctx.src === "link" ? " (pay link)" : ctx.src === "cust" ? " (customer app)" : /^auto:/.test(String(ctx.src || "")) ? " (autopay)" : "") + (live ? "" : " · test");
  const tot = p.total_money && p.total_money.amount != null ? Number(p.total_money.amount) : (Number(p.amount_money && p.amount_money.amount) || 0) + (Number(p.tip_money && p.tip_money.amount) || 0);
  const amtC = Math.max(0, Math.round(tot || 0)), refunded = Math.max(0, Math.round(Number(p.refunded_money && p.refunded_money.amount) || 0));
  const look = status === "succeeded" && (o.disputes || Number(ctx.held) > 0);
  const dispute = look ? await sqDisputeOf(row, p.id) : { cents: 0, lost: false };
  const errs = p.card_details && Array.isArray(p.card_details.errors) ? p.card_details.errors : [];
  const err = p.status === "FAILED" && errs[0] ? String(errs[0].code || "") + ": " + String(errs[0].detail || "").slice(0, 280) : null;
  return await writeDown({ lid: "sq_" + p.id, org, jobId, acct: sqAcct(row.merchant_id), via: "Square", status, live, label, amtC, refunded, dispute,
    tipC: ctx.tipC || 0, err, src: ctx.src || "", cust: ctx.cust || "", by: ctx.by || "", customer: String(p.customer_id || "") });
}
// a payment the ledger knows about, looked up again (it was pending, or a line for it went missing)
async function sqSettleRow(org: string, r: J): Promise<J> {
  const row = await sqRowFor(org, r.account);
  if (!row || row.status === "revoked") return null;
  let p: J;
  try { p = (await sq(row, "GET", "/v2/payments/" + q(sqPid(r.pi)))).payment; } catch (e) {
    if (!(e instanceof SquareError && e.status === 404)) throw e;
    await rest("PATCH", "pay_log?pi=eq." + q(r.pi), { status: "canceled", updated_at: nowIso() });
    return null;
  }
  return await sqRecord(p, row);
}

/* Square's payment links, behind MoveCrew's pay links (and the customer app's page) */
// what a link's order has been paid with: its payments, looked up
async function sqLinkPayments(row: J, l: J): Promise<J[]> {
  const oid = l.meta && l.meta.order_id;
  if (!oid) return [];
  const o = (await sq(row, "GET", "/v2/orders/" + q(oid))).order || {};
  const out: J[] = [];
  for (const t of o.tenders || []) {
    const id = t && (t.payment_id || t.id);
    if (id && /^[A-Za-z0-9_-]{4,80}$/.test(id)) { const p = (await sq(row, "GET", "/v2/payments/" + q(id))).payment; if (p) out.push(p); }
  }
  return out;
}
// "paid" (written down now), "open", or "gone" (Square no longer has it)
async function sqSettleLink(l: J): Promise<string> {
  const row = await sqRowFor(l.org_id, l.account);
  if (!row || row.status === "revoked") return "gone";
  let ps: J[];
  try { ps = await sqLinkPayments(row, l); } catch (e) {
    if (!sqNo(e)) throw e;
    await rest("PATCH", "pay_links?token=eq." + q(l.token), { session_expires: nowIso(), meta: { ...(l.meta || {}), closed: true } });
    return "gone";
  }
  let paid = false;
  for (const p of ps) {
    await sqRecord(p, row, sqLinkCtx(l));
    if (p.status === "COMPLETED" || p.status === "APPROVED" || p.status === "PENDING") paid = true;
  }
  if (!paid) return "open";
  await rest("PATCH", "pay_links?token=eq." + q(l.token) + "&status=eq.open", { status: "paid" });
  return "paid";
}
// stops a link's Square page: "closed", or "paid" when the customer had just paid on it (written down now)
async function sqCloseLink(l: J): Promise<string> {
  const row = await sqRowFor(l.org_id, l.account);
  if (!row || row.status === "revoked") return "closed";
  const st = await sqSettleLink(l);
  if (st === "paid") return "paid";
  if (st === "gone") return "closed";
  try { await sq(row, "DELETE", "/v2/online-checkout/payment-links/" + q(sqLinkId(l.session_id))); } catch (e) { if (!sqNo(e)) throw e; }
  await rest("PATCH", "pay_links?token=eq." + q(l.token), { meta: { ...(l.meta || {}), closed: true } });
  return "closed";
}
// A Square page for amt (and the customer's tip, its own line): an order for the job, paid on Square's page, which
// sends them back to `back` (MoveCrew's thank-you page, or the customer app).
async function sqMintLink(o: J): Promise<J> {
  const d = o.job.d || {}, lines: J[] = [];
  if (o.amt > 0) lines.push({ name: (company(o.S) + (o.kind === "deposit" ? ": deposit" : ": moving services")).slice(0, 120), quantity: "1", base_price_money: { amount: o.amt, currency: "USD" }, note: gsm(d.name || "Moving job").slice(0, 200) });
  if (o.tipC > 0) lines.push({ name: "Tip for your crew", quantity: "1", base_price_money: { amount: o.tipC, currency: "USD" }, note: "Split evenly between the movers on your move" });
  const pre: J = {};
  if (validEmail(d.email)) pre.buyer_email = validEmail(d.email);
  if (e164(d.phone)) pre.buyer_phone_number = e164(d.phone);
  const r = await sq(o.row, "POST", "/v2/online-checkout/payment-links", {
    idempotency_key: crypto.randomUUID(),
    order: { location_id: o.row.location_id, reference_id: o.jobId, line_items: lines, metadata: { tally_org: o.org, tally_job: o.jobId, tally_link: o.token } },
    checkout_options: { redirect_url: o.back || base() + "/pay/done", ask_for_shipping_address: false, allow_tipping: false },
    pre_populated_data: Object.keys(pre).length ? pre : undefined, payment_note: payWhat(o.S, o.job).slice(0, 500),
  });
  const pl = r.payment_link || {};
  if (!pl.id || !(pl.url || pl.long_url)) throw new SquareError(502, { errors: [{ code: "NO_LINK", detail: "Square did not return a payment link" }] });
  return { id: "sqpl_" + (sqLive() ? "live" : "test") + "_" + pl.id, url: String(pl.url || pl.long_url), order_id: String(pl.order_id || ""), expires: Date.now() + PAGE_HOURS * 3600e3 };
}

// a Square customer for a job's payments, made once per customer (customerFor files it, as for Stripe)
async function sqCustomer(org: string, acct: string, key: string, d: J): Promise<J> {
  const row = await sqRowFor(org, acct);
  if (!row || row.status !== "ready") throw new SquareError(401, { errors: [{ code: "UNAUTHORIZED", detail: "Square isn't connected." }] });
  const name = gsm(String(d.name || "")).trim().replace(/\s+/g, " "), sp = name.indexOf(" ");
  const r = await sq(row, "POST", "/v2/customers", {
    idempotency_key: "c" + (await sha([org, acct, key].join("|"))).slice(0, 40),
    given_name: (sp > 0 ? name.slice(0, sp) : name).slice(0, 100) || undefined, family_name: sp > 0 ? name.slice(sp + 1).slice(0, 100) : undefined,
    phone_number: e164(d.phone) || undefined, email_address: validEmail(d.email) || undefined, reference_id: key.slice(0, 40), note: "From MoveCrew",
  });
  return { id: String((r.customer || {}).id || "") };
}

/* taking a card through Square */
const SQ_DECLINES: J = {
  CARD_DECLINED: "the bank said no", GENERIC_DECLINE: "the bank said no", INSUFFICIENT_FUNDS: "not enough money on the card",
  CVV_FAILURE: "the security code is wrong", VERIFY_CVV_FAILURE: "the security code is wrong", ADDRESS_VERIFICATION_FAILURE: "the ZIP code doesn't match the card",
  VERIFY_AVS_FAILURE: "the ZIP code doesn't match the card", INVALID_EXPIRATION: "the expiry date is wrong", EXPIRATION_FAILURE: "the expiry date is wrong",
  CARD_EXPIRED: "the card has expired", INVALID_CARD: "the card number is wrong", PAN_FAILURE: "the card number is wrong",
  CARD_NOT_SUPPORTED: "this kind of card isn't taken", TRANSACTION_LIMIT: "the card is over its limit", INVALID_ACCOUNT: "the card's account is closed",
};
export function sqDecline(e: unknown): string {
  if (!(e instanceof SquareError)) return "The card was not charged.";
  const code = sqCode(e), cat = String((e.errors[0] && e.errors[0].category) || "");
  if (code === "CARD_TOKEN_EXPIRED" || code === "CARD_TOKEN_USED") return "The card form timed out. Type the card in again.";
  if (code === "CARD_DECLINED_VERIFICATION_REQUIRED") return "The customer's bank wants them to approve this one. Send them a pay link instead.";
  if (SQ_DECLINES[code]) return "The card was declined: " + SQ_DECLINES[code] + ".";
  if (cat === "PAYMENT_METHOD_ERROR") return "The card was declined: the bank said no.";
  if (e.status === 401 || e.status === 403) return "Square turned MoveCrew down. The owner connects Square again in Setup › Payments.";
  return "Square said: " + String((e.errors[0] && (e.errors[0].detail || e.errors[0].code)) || e.message || "no reason given").slice(0, 200);
}
// one charge: {payment} or {err, code, payment?} (Square says why a card was turned down)
async function sqPay(row: J, o: J): Promise<J> {
  try {
    const r = await sq(row, "POST", "/v2/payments", {
      source_id: o.source, idempotency_key: o.key, amount_money: { amount: o.amt, currency: "USD" }, location_id: row.location_id,
      tip_money: o.tipC > 0 ? { amount: o.tipC, currency: "USD" } : undefined,
      customer_id: o.customer || undefined, reference_id: o.jobId, note: payWhat(o.S, o.job).slice(0, 500), autocomplete: true,
      buyer_email_address: validEmail((o.job.d || {}).email) || undefined,
    });
    return { payment: r.payment };
  } catch (e) {
    if (e instanceof SquareError && e.status >= 400 && e.status < 500 && e.status !== 401) return { err: sqDecline(e), code: sqCode(e), payment: e.payment };
    throw e;
  }
}
function sqPaidMsg(p: J, amt: number, tipC = 0): J {
  if (p.status === "COMPLETED") return { ok: true, done: true, message: "Card charged " + money(amt) + (tipC > 0 ? ", with a " + money(tipC) + " tip for the crew" : "") + "." };
  if (p.status === "APPROVED" || p.status === "PENDING") return { ok: true, done: true, message: "Payment of " + money(amt) + " is processing." };
  return { ok: false, message: "The card was not charged." };
}
// A card typed into Square's card box: the box gives a one-use token, charged here for what the server agrees is owed.
async function sqCharge(org: string, me: J, jobId: string, c: J, b: J): Promise<J> {
  const amt = cents(b.amount), keep = !!b.save, by = who(me), row = c.sq, token = String(b.token || "");
  if (!(amt > 0)) return { ok: false, message: "Enter an amount." };
  const tp = tipCents(c.S, c.job, b.tip);
  if (tp.err) return { ok: false, message: tp.err };
  const tipC: number = tp.tipC;
  if (!/^[A-Za-z0-9:_+/=.-]{8,800}$/.test(token)) return { ok: false, message: "The card didn't come through. Type it in again." };
  if (await tooManyPays(org, by)) return { ok: false, message: TOO_MANY };
  const res = await withJobLock(org, jobId, async (): Promise<J> => {
    const ready = await readyToCharge(org, jobId, me, amt, c.job);
    if (!ready.ok) return ready;
    const job = ready.job, cu = await jobCustomer(org, jobId, job, c.acct);
    // the same card-box token never charges twice (Square keeps the key a day)
    const r = await sqPay(row, { source: token, amt, tipC, customer: cu.customer, jobId, job, S: c.S, key: "t" + (await sha(["card", org, jobId, token].join("|"))).slice(0, 40) });
    const ctx = { org, jobId, src: "card", by, cust: cu.key, tipC };
    if (r.payment) await sqRecord(r.payment, row, ctx);
    if (r.err) return { ok: false, message: r.err, needLink: r.code === "CARD_DECLINED_VERIFICATION_REQUIRED" };
    if (keep && r.payment.status === "COMPLETED") await sqKeepCard(org, row, r.payment, cu.customer, jobId, cu.key).catch((e) => console.error("square keep card", e));
    return sqPaidMsg(r.payment, amt + tipC, tipC);
  });
  return res || { ok: false, message: BUSY };
}
// the card that just paid, kept on file with Square for this customer (they agreed to it on the card box)
async function sqKeepCard(org: string, row: J, p: J, customer: string, jobId: string, cust: string): Promise<void> {
  if (!customer || !cust) return;
  const pc = (p.card_details && p.card_details.card) || {};
  const r = await sq(row, "POST", "/v2/cards", { idempotency_key: "k" + (await sha("card|" + p.id)).slice(0, 40), source_id: p.id,
    card: { customer_id: customer, cardholder_name: pc.cardholder_name || undefined, reference_id: jobId } });
  const cd = r.card || {};
  if (!cd.id) return;
  await fileCard(org, {
    id: "sq_" + (await sha("card|" + cd.id)).slice(0, 20), cust, customer, pmId: String(cd.id), fp: String(cd.fingerprint || ""),
    name: String(cd.cardholder_name || "").trim().slice(0, 120), ts: Date.now(), live: !!row.livemode, acct: sqAcct(row.merchant_id), jobId, via: "square",
    brand: SQ_BRANDS[cd.card_brand] || "Card", last4: String(cd.last_4 || ""),
    exp: cd.exp_month && cd.exp_year ? String(cd.exp_month).padStart(2, "0") + "/" + String(cd.exp_year).slice(-2) : "",
  });
}

/* Square's events: payments finishing, refunds and disputes made in Square, a seller taking MoveCrew's access back */
export async function sqSignature(url: string, raw: string, key: string): Promise<string> { return await hmacB64(key, url + raw); }
async function handleSquare(req: Request): Promise<Response> {
  const raw = await req.text(), key = env("SQUARE_WEBHOOK_KEY");
  if (!key || !sqMode() || !same(await sqSignature(base() + "/square", raw, key), req.headers.get("x-square-hmacsha256-signature") || "")) return text("Bad signature", 401);
  let ev: J;
  try { ev = JSON.parse(raw); } catch { return text("Bad request", 400); }
  const type = String((ev && ev.type) || ""), merchant = String((ev && ev.merchant_id) || ""), o = (ev && ev.data && ev.data.object) || {};
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(merchant)) return json({ received: true, skipped: "no-seller" });
  try {
    if (type === "oauth.authorization.revoked") {
      await rest("PATCH", "pay_square?merchant_id=eq." + q(merchant) + "&livemode=eq." + sqLive(), { status: "revoked", active: false, access_enc: "", refresh_enc: "", updated_at: nowIso() });
      return json({ received: true });
    }
    let pid = "", disputes = false;
    if (/^payment\./.test(type)) pid = o.payment && o.payment.id;
    else if (/^refund\./.test(type)) pid = o.refund && o.refund.payment_id;
    else if (/^dispute\./.test(type)) { const d = o.dispute || o; pid = d.disputed_payment && d.disputed_payment.payment_id; disputes = true; }
    if (!pid || !/^[A-Za-z0-9_-]{4,80}$/.test(String(pid))) return json({ received: true, skipped: "no-payment" });
    const ev0 = o.payment && o.payment.id === pid ? o.payment : null;
    const ctx = await sqCtxOf(ev0 || { id: pid });
    if (!ctx) return json({ received: true, skipped: "not-tally" });
    const row = ((await sqRows("org_id=eq." + q(ctx.org) + "&merchant_id=eq." + q(merchant) + "&livemode=eq." + sqLive() + "&limit=1")) || [])[0];
    if (!row) return json({ received: true, skipped: "other-account" });
    const work = async () => {
      // the payment as Square has it now (the event may be older than another one); the event's copy when MoveCrew's
      // access is gone (a refund after the company disconnected)
      let p = ev0;
      if (row.status !== "revoked") p = (await sq(row, "GET", "/v2/payments/" + q(pid)).catch((e) => { if (sqNo(e)) return null; throw e; }) || {}).payment || ev0;
      if (!p) return null;
      const rec = await sqRecord(p, row, { ...ctx, disputes });
      if (rec.ok && rec.org) {
        if (p.order_id && (p.status === "COMPLETED" || p.status === "APPROVED" || p.status === "PENDING")) await rest("PATCH", "pay_links?meta->>order_id=eq." + q(p.order_id) + "&status=eq.open", { status: "paid" });
        await trimSessions(rec.org, rec.job, rec.owed);
      }
      return rec;
    };
    if ((await withJobLock(ctx.org, ctx.jobId, work, 5000)) === null) await work();   // still busy: write it down anyway
  } catch (e) {
    console.error("square event", type, e);
    return text("Try again", 500);   // Square sends it again later
  }
  return json({ received: true });
}

/* the app's payment actions */
// Whether this company can take cards now, on which account, and (for a company's own account) where its
// Stripe sign-up stands. refresh: ask Stripe now (the owner just came back from Stripe's sign-up).
export async function payConfig(org: string, b: J = {}): Promise<J> {
  // a company that takes cards through its own Square account (Setup › Payments)
  const sqv = await sqView(org);
  if (sqv && sqv.conn && sqv.conn.state === "ready" && sqv.conn.active && sqv.conn.locationId) {
    return { ok: true, ready: true, provider: "square", test: sqv.mode !== "live", publishableKey: "", account: "", via: "square", reason: "", square: sqv };
  }
  const out = await payConfigStripe(org, b);
  if (sqv) out.square = sqv;
  out.provider = "stripe";
  return out;
}
async function payConfigStripe(org: string, b: J): Promise<J> {
  const mode = stripeMode(), test = mode === "test";
  if (!mode) return { ok: true, ready: false, test: false, publishableKey: "", reason: "no-key" };
  const pk = publishableKey();
  if (await payOrgOn(org)) return { ok: true, ready: true, test, publishableKey: pk, account: "", via: "platform", reason: pk ? "" : "no-pk" };
  let row = await acctRow(org);
  if (!row) return { ok: true, ready: false, test, publishableKey: "", reason: "connect", connect: { state: "none", due: [] } };
  // asked to (the owner is back from Stripe's sign-up, or pressed Check again): at most every 3 seconds
  if ((!row.charges_enabled || b.refresh) && row.disabled_reason !== "disconnected") row = await acctRefresh(row, b.refresh ? 3e3 : 20e3);
  const connect = connectView(row);
  if (connect.state === "disconnected") return { ok: true, ready: false, test, publishableKey: "", reason: "connect-off", connect };
  if (!row.charges_enabled) return { ok: true, ready: false, test, publishableKey: "", reason: "connect-pending", connect };
  return { ok: true, ready: true, test, publishableKey: pk, account: row.account_id, via: "connect", reason: pk ? "" : "no-pk", connect };
}
// The owner connects the company's own Stripe account: MoveCrew asks Stripe to make one (or picks up the one
// started before) and hands back Stripe's own sign-up page, where the owner gives Stripe the business
// details, the bank account for payouts and an ID check. MoveCrew never sees those.
export async function payConnect(org: string, me: J): Promise<J> {
  if (me.role !== "owner") return { ok: false, status: 403, message: "Only the owner connects the company's Stripe account." };
  const mode = stripeMode();
  if (!mode) return { ok: false, message: "Card payments are not set up yet." };
  if (await payOrgOn(org)) return { ok: false, message: "This company already takes card payments on MoveCrew's own Stripe account." };
  const wh = await ensureWebhook("connect");
  if (!wh.ok) return wh;
  let row = await acctRow(org);
  if (row && row.disabled_reason === "disconnected") {   // disconnected from MoveCrew in Stripe: start again with a new account
    await rest("PATCH", "pay_accounts?account_id=eq." + q(row.account_id), { is_current: false });
    row = null;
  }
  if (!row) {
    const live = liveNow(), S = await getDoc(org, "org/settings");
    const tries = ((await rest("GET", "pay_accounts?select=account_id&org_id=eq." + q(org) + "&livemode=eq." + live)) || []).length;
    const a = await stripeV2("POST", "core/accounts", {
      display_name: company(S).slice(0, 100), contact_email: validEmail(me.email) || undefined, dashboard: "full",
      identity: { country: "us" },
      configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
      defaults: { currency: "usd", responsibilities: { fees_collector: "stripe", losses_collector: "stripe" }, locales: ["en-US"] },
    }, "tally-acct-" + org + "-" + mode + "-" + tries);   // two taps make one account
    if (!a || !ACCT_RE.test(String(a.id || ""))) return { ok: false, message: "Stripe did not make the account. Try again in a minute." };
    await rest("POST", "pay_accounts?on_conflict=account_id", { account_id: a.id, org_id: org, livemode: live, is_current: true, created_by: who(me), updated_at: new Date(0).toISOString() }, "resolution=ignore-duplicates");
    row = (await acctRow(org)) || { account_id: a.id, updated_at: new Date(0).toISOString() };
  }
  row = await acctRefresh(row, 0);
  if (row.charges_enabled && row.details_submitted) return { ok: true, done: true, message: "Your Stripe account is connected. Manage it at dashboard.stripe.com." };
  const link = await stripeV2("POST", "core/account_links", {
    account: row.account_id,
    use_case: { type: "account_onboarding", account_onboarding: { configurations: ["merchant"], refresh_url: base() + "/connect/again", return_url: base() + "/connect/done" } },
  });
  if (!link || !/^https:\/\//.test(String(link.url || ""))) return { ok: false, message: "Stripe did not give a sign-up link. Try again in a minute." };
  return { ok: true, url: link.url };
}
/* ---------- the membership: what each company pays MoveCrew every month ----------
   A company starts with a free trial (tally_plan.trial_days, set when it is made). The owner starts the
   membership on Stripe's own checkout page (a Stripe subscription on the platform's account, with the
   rest of the trial still free) and manages the card and invoices on Stripe's billing page. MoveCrew's
   admins (tally_admins) see every company and set, per company, a test company (never pays), the fee
   waived, or a discount; they also set the price and the trial for new companies. A discount is a
   Stripe coupon on the subscription; waived and test companies get the 100% coupon, so a membership
   already running stops charging and starts again by itself if the switch goes off. Nobody is locked
   out when a trial ends: the owner is reminded. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIVE_SUB = ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"];
const toIso = (s: unknown) => (Number(s) > 0 ? new Date(Number(s) * 1000).toISOString() : null);
async function isAdmin(uid: string): Promise<boolean> {
  if (!UUID_RE.test(String(uid || ""))) return false;
  const rows = await rest("GET", "tally_admins?select=user_id&user_id=eq." + q(uid) + "&limit=1");
  return !!(rows && rows[0]);
}
async function planRow(): Promise<J> {
  const rows = await rest("GET", "tally_plan?select=monthly_cents,trial_days&id=eq.1&limit=1");
  const p = (rows && rows[0]) || {};
  return { monthly_cents: Number(p.monthly_cents) || 14900, trial_days: p.trial_days == null ? 14 : Number(p.trial_days) };
}
async function dealOf(org: string): Promise<J> {
  const rows = await rest("GET", "member_deals?select=*&org_id=eq." + q(org) + "&limit=1");
  return (rows && rows[0]) || { org_id: org, is_test: false, waived: false, discount_pct: 0, note: "" };
}
async function subOf(org: string, live = liveNow()): Promise<J> {
  const rows = await rest("GET", "member_subs?select=*&org_id=eq." + q(org) + "&livemode=eq." + live + "&limit=1");
  return (rows && rows[0]) || null;
}
async function orgRow(org: string): Promise<J> {
  const rows = await rest("GET", "orgs?select=id,name,created_at,trial_ends&id=eq." + q(org) + "&limit=1");
  return (rows && rows[0]) || null;
}
// Where a company stands. Pure, so the app's wording and the tests agree with the server.
export function memberState(org: J, deal: J, sub: J, plan: J, now = Date.now()): J {
  const d = deal || {}, s = sub || {};
  const pct = Math.max(0, Math.min(100, Math.round(Number(d.discount_pct) || 0)));
  const list = Number(plan && plan.monthly_cents) || 14900;
  const out: J = { list_cents: list, discount_pct: pct, price_cents: Math.round(list * (100 - pct) / 100), trial_ends: (org && org.trial_ends) || null };
  if (d.is_test) return { ...out, state: "test" };
  if (d.waived) return { ...out, state: "waived" };
  const st = String(s.status || "");
  if (s.subscription_id && LIVE_SUB.indexOf(st) >= 0) {
    return { ...out, state: st === "trialing" ? "trialing" : st === "active" ? "active" : st === "paused" ? "paused" : "past_due",
      period_end: s.current_period_end || null, cancel_at_period_end: !!s.cancel_at_period_end, billing_trial_end: s.trial_end || null };
  }
  const ends = Date.parse(String((org && org.trial_ends) || "")) || 0;
  return { ...out, state: ends > now ? "trial" : "ended", canceled: st === "canceled" };
}
// the subscription as Stripe has it, written down for the company it belongs to
async function memberFromSub(org: string, s: J): Promise<void> {
  if (!UUID_RE.test(org) || !s || !/^sub_/.test(String(s.id || ""))) return;
  const live = !!s.livemode, cur = await subOf(org, live);
  const curLive = cur && cur.subscription_id && cur.subscription_id !== s.id && LIVE_SUB.indexOf(String(cur.status)) >= 0;
  if (curLive && LIVE_SUB.indexOf(String(s.status)) >= 0) {
    // a second membership for the same company (two checkout pages paid): stop it, keep the first
    console.error("second membership subscription for", org, s.id, "kept", cur.subscription_id);
    await stripe("DELETE", "subscriptions/" + s.id).catch((e) => console.error("cancel second membership", e));
    return;
  }
  if (curLive) return;   // an old subscription's late event: the current one stays
  const it = (s.items && s.items.data && s.items.data[0]) || {};
  const row: J = { org_id: org, livemode: live, customer_id: String(typeof s.customer === "string" ? s.customer : (s.customer && s.customer.id) || ""),
    subscription_id: s.id, status: String(s.status || ""), price_id: String((it.price && it.price.id) || ""),
    current_period_end: toIso(it.current_period_end || s.current_period_end), cancel_at_period_end: !!s.cancel_at_period_end,
    trial_end: toIso(s.trial_end), updated_at: nowIso() };
  if (LIVE_SUB.indexOf(row.status) >= 0) Object.assign(row, { checkout_id: "", checkout_url: "", checkout_expires: null });
  await rest("POST", "member_subs?on_conflict=org_id,livemode", row, "resolution=merge-duplicates");
}
async function memberFromSession(org: string, cs: J): Promise<void> {
  const sid = typeof cs.subscription === "string" ? cs.subscription : cs.subscription && cs.subscription.id;
  if (!sid) return;
  await memberFromSub(org, await stripe("GET", "subscriptions/" + sid));
}
// Which company a Stripe subscription or customer is: our own label on it, else the customer we filed.
async function memberOrgOf(o: J): Promise<string> {
  const md = (o && o.metadata) || {};
  if (UUID_RE.test(String(md.tally_member || ""))) return String(md.tally_member);
  const cus = typeof o.customer === "string" ? o.customer : o.customer && o.customer.id;
  if (!/^cus_/.test(String(cus || ""))) return "";
  const rows = await rest("GET", "member_subs?select=org_id&customer_id=eq." + q(cus) + "&limit=1");
  return (rows && rows[0] && rows[0].org_id) || "";
}
// Stripe events about memberships (on the platform's own webhook). True when it was one.
async function memberEvent(type: string, o: J): Promise<boolean> {
  if (type === "checkout.session.completed" || type === "checkout.session.expired") {
    if (o.mode !== "subscription" && !(o.metadata && o.metadata.tally_member)) return false;
    const org = await memberOrgOf(o);
    if (!org || !(await orgExists(org))) return true;
    if (type === "checkout.session.completed") await memberFromSession(org, o);
    else await rest("PATCH", "member_subs?org_id=eq." + q(org) + "&checkout_id=eq." + q(String(o.id || "")), { checkout_id: "", checkout_url: "", checkout_expires: null, updated_at: nowIso() });
    return true;
  }
  if (/^customer\.subscription\./.test(type)) {
    const org = await memberOrgOf(o);
    if (org && await orgExists(org)) await memberFromSub(org, await stripe("GET", "subscriptions/" + o.id));
    return true;
  }
  if (type === "invoice.paid" || type === "invoice.payment_failed") {
    const det = (o.parent && o.parent.subscription_details) || {};
    const sid = typeof det.subscription === "string" ? det.subscription : (det.subscription && det.subscription.id) || (typeof o.subscription === "string" ? o.subscription : "");
    if (!/^sub_/.test(String(sid || ""))) return true;
    const s = await stripe("GET", "subscriptions/" + sid);
    const org = await memberOrgOf(s);
    if (org && await orgExists(org)) await memberFromSub(org, s);
    return true;
  }
  return false;
}
// what the server made in Stripe for the membership, per mode
async function planId(mode: string, kind: string): Promise<string> {
  const rows = await rest("GET", "tally_plan_stripe?select=stripe_id&mode=eq." + mode + "&kind=eq." + q(kind) + "&limit=1");
  return (rows && rows[0] && rows[0].stripe_id) || "";
}
async function planKeep(mode: string, kind: string, id: string): Promise<void> {
  await rest("POST", "tally_plan_stripe?on_conflict=mode,kind", { mode, kind, stripe_id: id, updated_at: nowIso() }, "resolution=merge-duplicates");
}
async function planPrice(mode: string, cents: number): Promise<string> {
  const kind = "price:" + cents, have = await planId(mode, kind);
  if (have) return have;
  let product = await planId(mode, "product");
  if (!product) {
    const p = await stripe("POST", "products", { name: "MoveCrew membership", description: "MoveCrew moving-company software, per company, monthly", metadata: { tally: "membership" } }, "tally-product-" + mode);
    product = p.id;
    await planKeep(mode, "product", product);
  }
  const pr = await stripe("POST", "prices", { product, unit_amount: cents, currency: "usd", recurring: { interval: "month" }, nickname: "MoveCrew membership " + money(cents) + "/month", metadata: { tally: "membership" } }, "tally-price-" + mode + "-" + cents);
  await planKeep(mode, kind, pr.id);
  return pr.id;
}
async function planCoupon(mode: string, pct: number): Promise<string> {
  const kind = "coupon:" + pct, have = await planId(mode, kind);
  if (have) return have;
  const id = "tally-pct-" + pct;
  try {
    await stripe("POST", "coupons", { id, percent_off: pct, duration: "forever", name: pct === 100 ? "MoveCrew: no charge" : "MoveCrew discount " + pct + "%" });
  } catch (e) {
    if (!(e instanceof StripeError && e.status === 400 && /already exists/i.test(e.message))) throw e;
  }
  await planKeep(mode, kind, id);
  return id;
}
// The company's membership subscription takes the discount it should have now (100% when waived or test).
async function memberSyncDiscount(org: string): Promise<void> {
  const mode = stripeMode();
  if (!mode) return;
  const sub = await subOf(org);
  if (!sub || !sub.subscription_id || LIVE_SUB.indexOf(String(sub.status)) < 0) return;
  const d = await dealOf(org);
  const pct = d.is_test || d.waived ? 100 : Math.max(0, Math.min(100, Math.round(Number(d.discount_pct) || 0)));
  const s = await stripe("POST", "subscriptions/" + sub.subscription_id, { discounts: pct > 0 ? [{ coupon: await planCoupon(mode, pct) }] : "", proration_behavior: "none" });
  await memberFromSub(org, s);
}
// Any member: whether this is a test company and whether you're a MoveCrew admin. The owner also gets the
// membership. refresh: ask Stripe now (the owner is back from Stripe's page).
export async function memberStatus(org: string, me: J, b: J = {}): Promise<J> {
  const admin = await isAdmin(me.uid), o = await orgRow(org);
  if (!o) return { ok: false, message: "Company not found." };
  const [deal, plan] = await Promise.all([dealOf(org), planRow()]);
  const out: J = { ok: true, admin, test: !!deal.is_test, name: o.name };
  if (me.role !== "owner") return out;
  let sub = stripeMode() ? await subOf(org) : null;
  if (b.refresh && sub && stripeMode()) {
    try {
      if (sub.subscription_id) await memberFromSub(org, await stripe("GET", "subscriptions/" + sub.subscription_id));
      else if (sub.checkout_id) {
        const cs = await stripe("GET", "checkout/sessions/" + sub.checkout_id);
        if (cs && cs.status === "complete") await memberFromSession(org, cs);
      }
      sub = await subOf(org);
    } catch (e) { console.error("membership refresh", e); }
  }
  return { ...out, ...memberState(o, deal, sub, plan), billing: !!(sub && sub.customer_id), payments: !!stripeMode() };
}
// The owner starts the membership on Stripe's checkout page.
export async function memberStart(org: string, me: J): Promise<J> {
  if (me.role !== "owner") return { ok: false, status: 403, message: "Only the owner starts the membership." };
  const mode = stripeMode();
  if (!mode) return { ok: false, message: "Membership payments aren't set up yet." };
  const o = await orgRow(org);
  if (!o) return { ok: false, message: "Company not found." };
  const [deal, plan] = await Promise.all([dealOf(org), planRow()]);
  let sub = await subOf(org);
  const m = memberState(o, deal, sub, plan);
  if (m.state === "test") return { ok: false, message: "This is a test company: there's no membership to pay." };
  if (m.state === "waived") return { ok: false, message: "MoveCrew waived this company's membership, so there's nothing to pay." };
  if (["active", "trialing", "past_due", "paused"].indexOf(m.state) >= 0) return { ok: false, portal: true, message: "The membership is already set up. Use Manage billing to change it." };
  const wh = await ensureWebhook("platform");
  if (!wh.ok) return wh;
  // a checkout page already open for this company: the same page again
  if (sub && sub.checkout_id && sub.checkout_url && Date.parse(sub.checkout_expires) > Date.now() + 5 * 60e3) {
    const cs = await stripe("GET", "checkout/sessions/" + sub.checkout_id).catch(() => null);
    if (cs && cs.status === "open") return { ok: true, url: sub.checkout_url };
    if (cs && cs.status === "complete") {
      await memberFromSession(org, cs);
      return { ok: true, done: true, message: "Your membership is set up." };
    }
  }
  const live = liveNow(), S = await getDoc(org, "org/settings");
  let cus = sub && sub.customer_id;
  if (!cus) {
    const c = await stripe("POST", "customers", { name: String(o.name || company(S)).slice(0, 200), email: validEmail(me.email) || undefined,
      description: "MoveCrew company " + org, metadata: { tally_member: org } }, "tally-member-cus-" + org + "-" + mode);
    cus = c.id;
    await rest("POST", "member_subs?on_conflict=org_id,livemode", { org_id: org, livemode: live, customer_id: cus, updated_at: nowIso() }, "resolution=merge-duplicates");
  }
  const price = await planPrice(mode, plan.monthly_cents);
  const coupon = m.discount_pct > 0 ? await planCoupon(mode, m.discount_pct) : "";
  // what's left of the free trial carries over (Stripe needs at least two days of it)
  const trialEnd = Math.floor((Date.parse(String(o.trial_ends || "")) || 0) / 1000);
  const cs = await stripe("POST", "checkout/sessions", {
    mode: "subscription", customer: cus, client_reference_id: org,
    line_items: [{ price, quantity: 1 }],
    discounts: coupon ? [{ coupon }] : undefined,
    subscription_data: { metadata: { tally_member: org }, trial_end: trialEnd > Date.now() / 1000 + 49 * 3600 ? trialEnd : undefined,
      description: "MoveCrew membership: " + String(o.name || "your company").slice(0, 100) },
    metadata: { tally_member: org },
    success_url: base() + "/member/done", cancel_url: base() + "/member/back",
  }, "tally-member-" + org + "-" + mode + "-" + strHash([cus, price, coupon, trialEnd].join("|")) + "-" + Math.floor(Date.now() / 60e3));   // a double tap gets the same page
  if (!cs || !/^https:\/\//.test(String(cs.url || ""))) return { ok: false, message: "Stripe did not give a checkout page. Try again in a minute." };
  await rest("POST", "member_subs?on_conflict=org_id,livemode", { org_id: org, livemode: live, customer_id: cus, checkout_id: cs.id, checkout_url: cs.url,
    checkout_expires: toIso(cs.expires_at) || new Date(Date.now() + 23 * 3600e3).toISOString(), updated_at: nowIso() }, "resolution=merge-duplicates");
  return { ok: true, url: cs.url };
}
// The owner's Stripe billing page: card, invoices, cancelling.
export async function memberPortal(org: string, me: J): Promise<J> {
  if (me.role !== "owner") return { ok: false, status: 403, message: "Only the owner manages the membership." };
  const mode = stripeMode();
  if (!mode) return { ok: false, message: "Membership payments aren't set up yet." };
  const sub = await subOf(org);
  if (!sub || !sub.customer_id) return { ok: false, message: "Start the membership first." };
  let conf = await planId(mode, "portal");
  if (!conf) {
    const c = await stripe("POST", "billing_portal/configurations", {
      business_profile: { headline: "MoveCrew membership" },
      features: { invoice_history: { enabled: true }, payment_method_update: { enabled: true }, subscription_cancel: { enabled: true, mode: "at_period_end" } },
      default_return_url: base() + "/member/back",
    }, "tally-portal-" + mode);
    conf = c.id;
    await planKeep(mode, "portal", conf);
  }
  const s = await stripe("POST", "billing_portal/sessions", { customer: sub.customer_id, configuration: conf, return_url: base() + "/member/back" });
  if (!s || !/^https:\/\//.test(String(s.url || ""))) return { ok: false, message: "Stripe did not give a billing page. Try again in a minute." };
  return { ok: true, url: s.url };
}

/* MoveCrew admin: every company, and what each pays */
const adminOnly = (): J => ({ ok: false, status: 403, message: "Only MoveCrew's admins can do that." });
function adminCompany(o: J, ctx: J): J {
  const deal = ctx.deals[o.id] || {}, sub = ctx.subs[o.id] || null;
  const st = memberState(o, deal, sub, ctx.plan);
  const acct = ctx.accts[o.id];
  const cards = ctx.payOrgs[o.id] ? "platform" : !acct ? "none" : acct.disabled_reason === "disconnected" ? "disconnected" : acct.charges_enabled ? "connected" : "connecting";
  return { id: o.id, name: o.name, created: o.created_at, trial_ends: o.trial_ends, owners: ctx.owners[o.id] || [], invited: ctx.invited[o.id] || [],
    members: ctx.count[o.id] || 0, test: !!deal.is_test, waived: !!deal.waived, discount_pct: Number(deal.discount_pct) || 0, note: deal.note || "",
    member: st, cards, cc: !!ctx.cc[o.id] };
}
async function adminContext(): Promise<J> {
  const live = liveNow();
  const [orgs, mem, deals, subs, inv, accts, payOrgs, plan] = await Promise.all([
    rest("GET", "orgs?select=id,name,created_at,trial_ends&order=created_at.desc&limit=1000"),
    rest("GET", "members?select=org_id,role,email&limit=20000"),
    rest("GET", "member_deals?select=*&limit=1000"),
    rest("GET", "member_subs?select=*&livemode=eq." + live + "&limit=1000"),
    rest("GET", "member_invites?select=org_id,email,claimed_at&limit=2000"),
    rest("GET", "pay_accounts?select=org_id,charges_enabled,disabled_reason&is_current=is.true&livemode=eq." + live + "&limit=1000"),
    rest("GET", "pay_orgs?select=org_id,enabled&limit=1000"),
    planRow(),
  ]);
  const ctx: J = { orgs: orgs || [], plan, deals: {}, subs: {}, owners: {}, invited: {}, count: {}, accts: {}, payOrgs: {}, cc: {}, team: null };
  // the call center service: which companies have it, and MoveCrew's team (null: no supabase-callcenter.sql yet)
  try {
    const [on, team] = await Promise.all([rest("GET", "cc_orgs?select=org_id&limit=1000"), ccTeam()]);
    (on || []).forEach((r: J) => { ctx.cc[r.org_id] = true; });
    ctx.team = team;
  } catch {
    ctx.team = null;
  }
  (mem || []).forEach((m: J) => { ctx.count[m.org_id] = (ctx.count[m.org_id] || 0) + 1; if (m.role === "owner") (ctx.owners[m.org_id] = ctx.owners[m.org_id] || []).push(m.email || ""); });
  (deals || []).forEach((d: J) => { ctx.deals[d.org_id] = d; });
  (subs || []).forEach((s: J) => { ctx.subs[s.org_id] = s; });
  (inv || []).forEach((i: J) => { if (!i.claimed_at) (ctx.invited[i.org_id] = ctx.invited[i.org_id] || []).push(i.email); });
  (accts || []).forEach((a: J) => { ctx.accts[a.org_id] = a; });
  (payOrgs || []).forEach((p: J) => { if (p.enabled) ctx.payOrgs[p.org_id] = true; });
  return ctx;
}
export async function adminList(me: J): Promise<J> {
  if (!(await isAdmin(me.uid))) return adminOnly();
  const ctx = await adminContext();
  let bill: J[] | null = null;
  try { if (ctx.team) bill = await ccBill(ctx.team); } catch (e) { console.error("call center billing", e); }
  return { ok: true, plan: ctx.plan, payments: stripeMode() || "", companies: ctx.orgs.map((o: J) => adminCompany(o, ctx)), team: ctx.team, ccBill: bill };
}
// One company's deal: test company, fee waived, discount, note, and the call center service. Any running
// membership follows at once.
export async function adminSet(me: J, b: J): Promise<J> {
  if (!(await isAdmin(me.uid))) return adminOnly();
  const org = String(b.target || "");
  if (!UUID_RE.test(org) || !(await orgRow(org))) return { ok: false, message: "Company not found." };
  if (b.cc !== undefined) {
    try {
      if (b.cc) await rest("POST", "cc_orgs?on_conflict=org_id", { org_id: org, on_by: String(me.email || "admin").slice(0, 200), on_at: nowIso() }, "resolution=ignore-duplicates");
      else await rest("DELETE", "cc_orgs?org_id=eq." + q(org));
    } catch (e) {
      console.error("call center switch", e);
      return { ok: false, message: CC_SQL };
    }
  }
  if (b.test === undefined && b.waived === undefined && b.discount === undefined && b.note === undefined) {
    const ctx0 = await adminContext(), o0 = ctx0.orgs.find((x: J) => x.id === org);
    return { ok: true, message: "Saved.", company: o0 ? adminCompany(o0, ctx0) : null };
  }
  const row: J = { org_id: org, updated_by: String(me.email || "admin").slice(0, 200), updated_at: nowIso() };
  if (b.test !== undefined) row.is_test = !!b.test;
  if (b.waived !== undefined) row.waived = !!b.waived;
  if (b.discount !== undefined) {
    const pct = Number(b.discount);
    if (!(pct >= 0 && pct <= 100) || Math.round(pct) !== pct) return { ok: false, message: "A discount is a whole percent from 0 to 100." };
    row.discount_pct = pct;
  }
  if (b.note !== undefined) row.note = String(b.note || "").slice(0, 500);
  await rest("POST", "member_deals?on_conflict=org_id", row, "resolution=merge-duplicates");
  let warn = "";
  try { await memberSyncDiscount(org); } catch (e) { console.error("membership discount", e); warn = " Stripe didn't take the change on the running membership yet: " + stripeTrouble(e); }
  const ctx = await adminContext(), o = ctx.orgs.find((x: J) => x.id === org);
  return { ok: true, message: "Saved." + warn, company: o ? adminCompany(o, ctx) : null };
}
/* ---------- the call center: MoveCrew's own team, for the companies MoveCrew admin switches it on for ----------
   Richie (Oct 22): "Call center is a service that the moving companys will be able to purchase to help get
   bookings . So call center will only be able to see companys that pay for that service ." He bills them himself.
   A person on the team is linked to their sign-in by claim_cc_team() when they open MoveCrew with that email. */
const CC_SQL = "The call center isn't set up in the database yet. Run supabase-callcenter.sql in the Supabase SQL editor first.";
/* What MoveCrew's call center booked for each company, by month, to bill them (Nov 17, Sales batch 4): for this
   month and the five before, the bookings MoveCrew's team made (bookedCC on the job from Nov 17; before that, a job
   it made as Booked) and the quotes it made. A company's own call center people work for the company, so their
   bookings don't count: the job says so (bookedCC.team), or else the name isn't on MoveCrew's team. Months are in
   Pacific time, MoveCrew's own. */
const PACIFIC_MONTH = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" });
export async function ccBill(team: J[], now = Date.now()): Promise<J[]> {
  const names = new Set(team.map((t: J) => String(t.name || "").trim().toLowerCase()).filter(Boolean));
  const ours = (by: unknown, flag?: unknown) => flag === true || (flag !== false && names.has(String(by || "").trim().toLowerCase()));
  const month = (ts: number) => PACIFIC_MONTH.format(new Date(ts)).slice(0, 7);
  const d = new Date(now), since = String(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 5, 1) - 864e5);
  const made = (await rest("GET", "docs?select=org_id,data&collection=eq.jobs&" + q("data->>createdCC") + "=eq.true&" + q("data->>createdAt") + "=gte." + since + "&limit=20000")) || [];
  const booked = (await rest("GET", "docs?select=org_id,data&collection=eq.jobs&" + q("data->bookedCC->>at") + "=gte." + since + "&limit=20000")) || [];
  const out: Record<string, Record<string, { quoted: number; booked: number }>> = {};
  const add = (org: string, m: string, k: "quoted" | "booked") => {
    const o = out[org] || (out[org] = {}), r = o[m] || (o[m] = { quoted: 0, booked: 0 });
    r[k]++;
  };
  for (const r of made) {
    const j = r.data || {}, logs = Array.isArray(j.log) ? j.log : Object.values(j.log || {});
    const first = logs.map((l: J) => /^Created as (Lead|Quoted|Booked) by (.+) \(call center\)$/.exec(String((l && l.ev) || ""))).find(Boolean);
    if (!first || !ours(first[2])) continue;
    if (first[1] !== "Lead") add(r.org_id, month(Number(j.createdAt) || 0), "quoted");
    if (first[1] === "Booked" && !j.bookedCC) add(r.org_id, month(Number(j.createdAt) || 0), "booked");   // before Nov 17
  }
  for (const r of booked) {
    const b = (r.data || {}).bookedCC || {};
    if (ours(b.by, b.team)) add(r.org_id, month(Number(b.at) || 0), "booked");
  }
  const first = month(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 5, 1) + 864e5);
  return Object.keys(out).map((org) => {
    const months: J = {};
    for (const m of Object.keys(out[org]).sort()) if (m >= first) months[m] = out[org][m];
    return { org, months };
  }).filter((x) => Object.keys(x.months).length);
}
async function ccTeam(): Promise<J[]> {
  const rows = await rest("GET", "tally_cc_team?select=email,name,phone,user_id,added_at&order=added_at.asc&limit=500");
  return (rows || []).map((r: J) => ({ email: r.email, name: r.name || "", phone: r.phone || "", signedIn: !!r.user_id, added: r.added_at }));
}
export async function adminCcAdd(me: J, b: J): Promise<J> {
  if (!(await isAdmin(me.uid))) return adminOnly();
  const name = String(b.name || "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 80) return { ok: false, message: "Give their name (up to 80 letters)." };
  const email = validEmail(b.email).toLowerCase();
  if (!email) return { ok: false, message: "Enter the email they sign in with." };
  const phone = String(b.phone || "").trim();
  if (phone && !e164(phone)) return { ok: false, message: "That phone number doesn't look right. Use the 10 digits, like 512-555-0107." };
  try {
    await rest("POST", "tally_cc_team?on_conflict=email", { email, name, phone: phone.slice(0, 40), added_by: String(me.email || "admin").slice(0, 200) }, "resolution=merge-duplicates");
    return { ok: true, message: name + " is on the call center team. They sign in to MoveCrew with " + email + ".", team: await ccTeam() };
  } catch (e) {
    console.error("call center team", e);
    return { ok: false, message: CC_SQL };
  }
}
export async function adminCcRemove(me: J, b: J): Promise<J> {
  if (!(await isAdmin(me.uid))) return adminOnly();
  const email = validEmail(b.email).toLowerCase();
  if (!email) return { ok: false, message: "Which person?" };
  try {
    await rest("DELETE", "tally_cc_team?email=eq." + q(email));
    return { ok: true, message: "Taken off the call center team. They see no company's work from now on.", team: await ccTeam() };
  } catch (e) {
    console.error("call center team", e);
    return { ok: false, message: CC_SQL };
  }
}
// The price and the free trial, for memberships started from now on.
export async function adminPlan(me: J, b: J): Promise<J> {
  if (!(await isAdmin(me.uid))) return adminOnly();
  const patch: J = { updated_by: String(me.email || "admin").slice(0, 200), updated_at: nowIso() };
  if (b.monthly !== undefined) {
    const c = Math.round(Number(b.monthly) * 100);
    if (!(c >= 100 && c <= 10000000)) return { ok: false, message: "The monthly price is from $1 to $100,000." };
    patch.monthly_cents = c;
  }
  if (b.trialDays !== undefined) {
    const d = Number(b.trialDays);
    if (!(d >= 0 && d <= 365) || Math.round(d) !== d) return { ok: false, message: "The free trial is 0 to 365 days." };
    patch.trial_days = d;
  }
  await rest("PATCH", "tally_plan?id=eq.1", patch);
  return { ok: true, message: "Saved. New memberships use it; running ones keep their price.", plan: await planRow() };
}
// A company for someone: they become its owner when they sign in with this email. With your own email
// (a test company, say) you're its owner at once.
export async function adminAdd(me: J, b: J): Promise<J> {
  if (!(await isAdmin(me.uid))) return adminOnly();
  const name = String(b.name || "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 120) return { ok: false, message: "Give the company a name (up to 120 letters)." };
  const email = validEmail(b.email).toLowerCase();
  if (!email) return { ok: false, message: "Enter the owner's email." };
  const plan = await planRow();
  const code = await rest("POST", "rpc/new_join_code", {});
  const made = await rest("POST", "orgs", { name, join_code: String(code || randToken().slice(0, 6).toUpperCase()), plan: "trial",
    trial_ends: new Date(Date.now() + plan.trial_days * 86400e3).toISOString() }, "return=representation");
  const org = made && made[0] && made[0].id;
  if (!org) return { ok: false, message: "Could not make the company. Try again." };
  if (b.test) await rest("POST", "member_deals?on_conflict=org_id", { org_id: org, is_test: true, waived: true, note: "Test company", updated_by: String(me.email || "admin").slice(0, 200), updated_at: nowIso() }, "resolution=merge-duplicates");
  const mine = email === String(me.email || "").toLowerCase();
  if (mine) await rest("POST", "members", { org_id: org, user_id: me.uid, email, staff: "", role: "owner" });
  else await rest("POST", "member_invites", { org_id: org, email, invited_by: String(me.email || "admin").slice(0, 200) });
  return { ok: true, org, mine, message: mine ? name + " is ready. You're its owner: switch to it from the company list." :
    name + " is ready. When " + email + " signs in to MoveCrew with that email, they go straight in as its owner." };
}
async function textedLately(org: string, jobId: string): Promise<boolean> {
  const since = new Date(Date.now() - 120e3).toISOString();
  const rows = await rest("GET", "comm_log?select=id&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&purpose=eq.paylink&created_at=gte." + q(since) + "&status=neq.failed&limit=1");
  return !!(rows && rows.length);
}

// A pay link: a short /p/<code> address for texts and QR codes, with a Stripe page behind it.
export async function payLink(org: string, me: J, jobId: string, b: J): Promise<J> {
  const c = await payContext(org, me, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  const amt = cents(b.amount), save = !!b.save && !c.sq, by = who(me), acct = c.acct;
  if (!(amt > 0)) return { ok: false, message: "Enter an amount." };
  const tp = tipCents(c.S, c.job, b.tip);
  if (tp.err) return { ok: false, message: tp.err };
  const tipC: number = tp.tipC;
  const wh = await hookFor(acct);
  if (!wh.ok) return wh;
  const res = await withJobLock(org, jobId, async (): Promise<J> => {
    const { reserved } = await settleJob(org, jobId, { me });
    const job = (await getDoc(org, "jobs/" + jobId)) || c.job;
    let owed = await owedCents(org, jobId, job);
    let bad = amountTrouble(amt, owed, reserved);
    if (bad) return { ok: false, message: bad };
    const open = (await rest("GET", "pay_links?select=*&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&status=eq.open")) || [];
    // the same request again (a second tap, the screen redrawn) gets the same link back
    const again = open.find((l: J) => l.created_by !== CUST_BY && capOf(l) === amt && linkTip(l) === tipC && !!l.save_card === save && Date.parse(l.expires_at) > Date.now() + 3600e3);
    if (again) {
      if (again.amount_cents === amt && pageUsable(again) && Date.parse(pageEnds(again)) > Date.now() + 15 * 60e3 && pageOn(again, acct)) return { ok: true, link: again };
      const r = await renewPage(again, job, c.S, amt, acct);
      if (r.state === "paid") return { ok: false, message: "That link was just paid. Check the bill." };
      if (r.state === "open") return { ok: false, message: PAYING };
      if (r.state === "gone") return { ok: false, message: BUSY };
      return { ok: true, link: r.link };
    }
    if (await tooManyPays(org, by)) return { ok: false, message: TOO_MANY };
    // one link per job: a new one replaces the others
    let paidNow = false;
    for (const l of open) {
      const r = await retireLink(l);
      if (r === "open") return { ok: false, message: PAYING };
      if (r === "paid") paidNow = true;
    }
    if (paidNow) {
      owed = await owedCents(org, jobId);
      bad = amountTrouble(amt, owed, reserved);
      if (bad) return { ok: false, message: bad };
    }
    const token = randToken(), until = Date.now() + LINK_DAYS * 86400e3;
    let link: J;
    if (c.sq) {
      const pg = await sqMintLink({ row: c.sq, org, jobId, job, S: c.S, token, amt, tipC, kind: "", back: "" });
      link = {
        token, org_id: org, job_id: jobId, session_id: pg.id, url: pg.url, amount_cents: amt, cap_cents: amt, save_card: false, created_by: by,
        status: "open", expires_at: new Date(until).toISOString(), session_expires: new Date(until).toISOString(), account: acct, meta: tipC ? { order_id: pg.order_id, tip: tipC } : { order_id: pg.order_id },
      };
    } else {
      const cus = (await jobCustomer(org, jobId, job, acct)).customer;
      const s = await mintSession({ org, jobId, job, S: c.S, by, token, amt, tipC, save, cus, until, acct });
      link = {
        token, org_id: org, job_id: jobId, session_id: s.id, url: s.url, amount_cents: amt, cap_cents: amt, save_card: save, created_by: by,
        status: "open", expires_at: new Date(until).toISOString(), session_expires: new Date(s.expires_at * 1000).toISOString(), account: acct,
      };
      if (tipC) link.meta = { tip: tipC };
    }
    await rest("POST", "pay_links", link);
    return { ok: true, link };
  });
  if (!res) return { ok: false, message: BUSY };
  if (!res.ok) return res;
  const url = base() + "/p/" + res.link.token, d = c.job.d || {};
  const out: J = { ok: true, url, amount: amt / 100, tip: tipC / 100, expiresAt: res.link.expires_at, texted: false, message: "Payment link ready for " + money(amt + tipC) + (tipC ? " (with a " + money(tipC) + " tip for the crew)" : "") + "." };
  if (b.text) {
    const line = await lineFor(org);
    if (!line) out.message = "Text it from your phone, or show the QR code.";
    else if (c.job.test) out.message = "Test job: nothing is texted.";
    else if (!e164(d.phone)) out.message = "This job has no customer phone number.";
    else if (await textedLately(org, jobId)) out.message = "The link was texted a moment ago. Give it a minute before sending it again.";
    else {
      const r = await sendText({ org, line, jobId, purpose: "paylink", staff: me.staff, party: d.name || "Customer", to: d.phone,
        body: company(c.S) + ": Here is your secure payment link for " + money(amt + tipC) + (tipC ? " (your bill and the tip for your crew)" : "") + ": " + url });
      out.texted = r.status !== "failed" && r.status !== "no-number";
      out.message = out.texted ? "Texted the payment link to " + (d.name || "the customer") + "." : "The text did not go out. Show the QR code instead.";
    }
  }
  return out;
}

// A card typed into the app: the app collects it with Stripe's card box, then this makes the payment for
// the amount the server agrees is owed. The app confirms it with Stripe directly.
/* ---------- the card fee (batch 20c, Dec 1) ----------
   From Richie's boss's MoveitPro closeout list ("a card fee"); Richie, Dec 1: "Both, as switches" (the card fee, or the
   cash discount, which is all in the app). Options › Card fee on credit cards: a percent on top of a credit card payment,
   at most 3% (the card brands' and Stripe's limit in the US), on the bill's part (never on the tip). Only a card the
   lead types in (pay_intent with the card read on the phone first, pm) or one on file (pay_saved): Stripe says from
   the card itself whether it's a credit card (feeFor), the payment carries the fee as Stripe's surcharge, which Stripe
   checks too (feeIntent), and the customer sees the fee before it's charged: the phone confirms the typed card's
   payment once they have; a card on file is charged when the phone asks again with the fee they saw. Never on pay
   links, tap to pay, Square or autopay. The fee is the payment's own, like the tip (metadata tally_fee, the ledger's
   "fee=<cents>", the job's payment line's fee), and a refund gives back its share (backSplit). */
const cardFeePctS = (S: J) => { const v = S && S.cardFeePct; return Math.min(3, Math.max(0, v == null || v === "" ? 3 : Number(v) || 0)); };
const cashDiscPctS = (S: J) => { const v = S && S.cashDiscPct; return Math.min(10, Math.max(0, v == null || v === "" ? 3 : Number(v) || 0)); };
// the card fee on amtC (the bill's part), when the company's card fee is on and the card is a credit card
async function feeFor(S: J, pmId: string, amtC: number, acct: string): Promise<J> {
  const pct = cardFeePctS(S);
  if (!optOn(S, "cardFee") || !(pct > 0) || !pmId) return { feeC: 0, pct: 0 };
  let pm: J = null;
  try { pm = await stripe("GET", "payment_methods/" + pmId, undefined, undefined, acct); } catch (e) { if (!stripeNo(e)) throw e; return { feeC: 0, pct: 0 }; }
  const card = (pm && pm.card) || {};
  if (card.funding !== "credit") return { feeC: 0, pct: 0, funding: String(card.funding || "") };
  return { feeC: Math.round(amtC * pct / 100), pct, funding: "credit", card: methodLabel(pm) };
}
// Stripe wouldn't take the surcharge (the card, the account, or the API version): the payment is made without the fee
const feeRefused = (e: unknown) => e instanceof StripeError && e.status === 400 && !!e.err && e.err.type === "invalid_request_error" &&
  (/^amount_details/.test(String(e.err.param || "")) || /surcharge|version/i.test(String(e.err.message || "")));
// A PaymentIntent with the card fee in it: the amount with the fee, the fee as Stripe's surcharge (checked by Stripe: a
// credit card, at most what's allowed), on the preview API version. The customer only ever pays less when it can't be.
async function feeIntent(params: J, feeC: number, idem: string | undefined, acct: string): Promise<J> {
  if (!(feeC > 0)) return { pi: await stripe("POST", "payment_intents", params, idem, acct), feeC: 0 };
  try {
    const pi = await stripe("POST", "payment_intents", { ...params, amount: params.amount + feeC, metadata: { ...(params.metadata || {}), tally_fee: String(feeC) },
      amount_details: { surcharge: { amount: feeC, enforce_validation: "enabled" } } }, idem ? idem + "-fee" : undefined, acct, STRIPE_PREVIEW);
    return { pi, feeC };
  } catch (e) {
    if (!feeRefused(e)) throw e;
    console.error("card fee not taken:", (e as StripeError).err && (e as StripeError).err.message);
    return { pi: await stripe("POST", "payment_intents", params, idem, acct), feeC: 0, refused: true };
  }
}
export async function payIntent(org: string, me: J, jobId: string, b: J): Promise<J> {
  const c = await payContext(org, me, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  if (c.sq) return await sqCharge(org, me, jobId, c, b);
  const amt = cents(b.amount), save = !!b.save, by = who(me), acct = c.acct;
  if (!(amt > 0)) return { ok: false, message: "Enter an amount." };
  // the card typed in, read on the phone first, when the card fee is on (batch 20c)
  const pmId = b.pm == null ? "" : String(b.pm);
  if (pmId && !/^pm_[A-Za-z0-9_]{4,80}$/.test(pmId)) return { ok: false, message: "Check the card details." };
  const tp = tipCents(c.S, c.job, b.tip);
  if (tp.err) return { ok: false, message: tp.err };
  const tipC: number = tp.tipC;
  if (!publishableKey()) return { ok: false, message: "Typing a card in needs STRIPE_PUBLISHABLE_KEY in Supabase. Use a pay link for now." };
  if (await tooManyPays(org, by)) return { ok: false, message: TOO_MANY };
  const wh = await hookFor(acct);
  if (!wh.ok) return wh;
  const res = await withJobLock(org, jobId, async (): Promise<J> => {
    const ready = await readyToCharge(org, jobId, me, amt, c.job);
    if (!ready.ok) return ready;
    const job = ready.job, cus = (await jobCustomer(org, jobId, job, acct)).customer;
    const md = payMeta(org, jobId, job, by, "card", me.uid);
    if (tipC) md.tally_tip = String(tipC);
    const fe = pmId ? await feeFor(c.S, pmId, amt, acct) : { feeC: 0, pct: 0 };
    const params: J = {
      amount: amt + tipC, currency: "usd", customer: cus, allowed_payment_method_types: ["card"],
      payment_method_options: { card: { setup_future_usage: save ? "off_session" : "none" } },
      metadata: md, description: payWhat(c.S, job) + (tipC ? " + tip" : ""), receipt_email: validEmail((job.d || {}).email) || undefined,
    };
    if (pmId) params.payment_method = pmId;
    const made = await feeIntent(params, fe.feeC, undefined, acct), pi = made.pi, feeC: number = made.feeC;
    await rest("POST", "pay_log?on_conflict=pi", { pi: pi.id, org_id: org, job_id: jobId, amount_cents: amt + tipC + feeC, status: pi.status || "requires_payment_method",
      source: "card" + (tipC ? ";tip=" + tipC : "") + (feeC ? ";fee=" + feeC : ""), cust_key: md.tally_cust, by_staff: by, livemode: !!pi.livemode, updated_at: nowIso(), account: acct }, "resolution=merge-duplicates");
    // the card box on the phone works on the same Stripe account the payment is on; with the fee, the phone shows it first
    return { ok: true, clientSecret: pi.client_secret, returnUrl: base() + "/pay/done", amount: (amt + tipC + feeC) / 100, tip: tipC / 100, fee: feeC / 100, pct: feeC ? fe.pct : 0,
      feeNot: !!made.refused, account: acct };
  });
  return res || { ok: false, message: BUSY };
}

// Tap to pay (batch 15b, Nov 25): the customer taps their card or phone on the back of the crew's Android phone (the
// MoveCrew app, with Stripe Terminal's Tap to Pay in it). The phone's reader works on the account the company's cards go
// to (its own Stripe account, or the platform's): the server hands the reader a connection token when it connects
// (pay_tap_token) and makes each payment (pay_tap: a card_present PaymentIntent the phone takes the tap for, on the
// company's Terminal location); the phone tells pay_check when it went through, and Stripe's event writes it down too,
// as for every card payment. A tap that was canceled or declined is called off at once (pay_tap_cancel), so it doesn't
// hold the amount back from anyone else. Stripe only: a company on Square uses its other ways.
const TAP_SQ = "Tap to pay works with Stripe, and this company's cards go through Square. Send a pay link or type the card in.";
const TAP_OFF = "Tap to pay is off in Options.";
// who may take a tap: the same people who take payments (the job itself is checked when the payment is made)
function tapWho(me: J, S: J): string {
  if (me.role === "owner") return "";
  if (me.role === "dispatch") return optOff(S, "dispatchPay") ? "Only the owner takes payments in this company." : "";
  if (me.role === "lead") return optOff(S, "leadPay") ? "The office collects payments in this company." : "";
  return "Crew leads and the office take payments.";
}
export async function payTapToken(org: string, me: J, _b: J): Promise<J> {
  if (await sqActive(org)) return { ok: false, message: TAP_SQ };
  if (!stripeMode()) return { ok: false, message: "Card payments are not set up yet." };
  const S = (await getDoc(org, "org/settings")) || {};
  const no = tapWho(me, S);
  if (no) return { ok: false, status: 403, message: no };
  if (optOff(S, "payTap")) return { ok: false, message: TAP_OFF };
  const pa = await payAccount(org);
  if (!pa.on) return { ok: false, message: payOffWhy(pa.reason) };
  const t = await stripe("POST", "terminal/connection_tokens", {}, undefined, pa.acct);
  return { ok: true, secret: String(t.secret || ""), live: liveNow(), account: pa.acct };
}
// The shop address in Setup › Company as Stripe wants an address: "418 Oak St, Suite 2, Portland, OR 97201" (a second
// part of the street, the country, and a ZIP+4 are fine). null when it isn't written that way.
export function usAddress(raw: string): J | null {
  const t = String(raw || "").replace(/\s+/g, " ").trim().replace(/,?\s*\b(U\.?S\.?A?\.?|United States( of America)?)$/i, "");
  const m = /^(.+?),\s*([^,]+?),?\s+([A-Za-z]{2})\.?,?\s+(\d{5})(?:-\d{4})?$/.exec(t);
  if (!m) return null;
  const street = m[1].split(/\s*,\s*/).filter(Boolean);
  if (!street.length || !/\d/.test(street[0])) return null;
  const out: J = { line1: street[0].slice(0, 200), city: m[2].trim().slice(0, 100), state: m[3].toUpperCase(), postal_code: m[4], country: "US" };
  if (street.length > 1) out.line2 = street.slice(1).join(", ").slice(0, 200);
  return out;
}
// Stripe wants every reader on a location, Tap to Pay's too: the company's own (metadata tally_org) on the account its
// cards go to, made from the shop address the first time.
const tapLocs = new Map<string, string>();
async function tapLocation(org: string, S: J, acct: string): Promise<J> {
  const k = org + "|" + acct + "|" + liveNow(), have = tapLocs.get(k);
  if (have) return { ok: true, id: have };
  let after = "";
  for (let i = 0; i < 10; i++) {
    const page = await stripe("GET", "terminal/locations", after ? { limit: 100, starting_after: after } : { limit: 100 }, undefined, acct);
    const list: J[] = (page && page.data) || [];
    const hit = list.find((l: J) => l && l.metadata && l.metadata.tally_org === org);
    if (hit) { tapLocs.set(k, String(hit.id)); return { ok: true, id: String(hit.id) }; }
    if (!page.has_more || !list.length) break;
    after = String(list[list.length - 1].id);
  }
  const a = usAddress(String((S && S.shopAddress) || ""));
  if (!a) return { ok: false, message: "Tap to pay needs the shop's address first, written as street, city, state and ZIP (Setup › Company): Stripe keeps where cards are taken." };
  const loc = await stripe("POST", "terminal/locations", { display_name: company(S).slice(0, 100), address: a, metadata: { tally_org: org } },
    "tally-loc-" + await sha([org, acct, liveNow(), JSON.stringify(a)].join("|")), acct);
  tapLocs.set(k, String(loc.id));
  return { ok: true, id: String(loc.id) };
}
export async function payTap(org: string, me: J, jobId: string, b: J): Promise<J> {
  const c = await payContext(org, me, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  if (c.sq) return { ok: false, message: TAP_SQ };
  if (optOff(c.S, "payTap")) return { ok: false, message: TAP_OFF };
  const amt = cents(b.amount), by = who(me), acct = c.acct;
  if (!(amt > 0)) return { ok: false, message: "Enter an amount." };
  const tp = tipCents(c.S, c.job, b.tip);
  if (tp.err) return { ok: false, message: tp.err };
  const tipC: number = tp.tipC;
  if (await tooManyPays(org, by)) return { ok: false, message: TOO_MANY };
  const wh = await hookFor(acct);
  if (!wh.ok) return wh;
  const loc = await tapLocation(org, c.S, acct);
  if (!loc.ok) return loc;
  const res = await withJobLock(org, jobId, async (): Promise<J> => {
    const ready = await readyToCharge(org, jobId, me, amt, c.job);
    if (!ready.ok) return ready;
    const job = ready.job, cus = (await jobCustomer(org, jobId, job, acct)).customer;
    const md = payMeta(org, jobId, job, by, "tap", me.uid);
    if (tipC) md.tally_tip = String(tipC);
    // Stripe Terminal's card or phone tap (this Stripe version names the way to pay in allowed_payment_method_types)
    const pi = await stripe("POST", "payment_intents", {
      amount: amt + tipC, currency: "usd", customer: cus, allowed_payment_method_types: ["card_present"], capture_method: "automatic",
      metadata: md, description: payWhat(c.S, job) + (tipC ? " + tip" : ""), receipt_email: validEmail((job.d || {}).email) || undefined,
    }, undefined, acct);
    await rest("POST", "pay_log?on_conflict=pi", { pi: pi.id, org_id: org, job_id: jobId, amount_cents: amt + tipC, status: pi.status || "requires_payment_method",
      source: "tap" + (tipC ? ";tip=" + tipC : ""), cust_key: md.tally_cust, by_staff: by, livemode: !!pi.livemode, updated_at: nowIso(), account: acct }, "resolution=merge-duplicates");
    // the phone's reader connects on this account and location and takes the tap for this payment, with the company's
    // name on Stripe's tap screen (test mode: a pretend reader, which taps a test Visa by itself)
    return { ok: true, clientSecret: pi.client_secret, pi: pi.id, location: loc.id, live: !!pi.livemode, account: acct, merchant: company(c.S), amount: (amt + tipC) / 100, tip: tipC / 100 };
  });
  return res || { ok: false, message: BUSY };
}
// A tap that didn't happen (canceled on the phone, declined, the phone gave up): called off now, so it doesn't hold the
// amount back from the office for a quarter of an hour. One that went through after all is written down instead.
export async function payTapCancel(org: string, me: J, jobId: string, b: J): Promise<J> {
  const pid = String(b.pi || "");
  if (!/^pi_[A-Za-z0-9_]{1,80}$/.test(pid)) return { ok: false, message: "Unknown payment." };
  const row = ((await rest("GET", "pay_log?select=*&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&pi=eq." + q(pid) + "&limit=1")) || [])[0];
  if (!row || String(row.source || "").split(";")[0] !== "tap") return { ok: false, message: "That payment isn't on this job." };
  if (row.by_staff !== who(me) && me.role !== "owner") return { ok: false, status: 403, message: "Only the person who started it calls it off." };
  if (!!row.livemode !== modeLive(row.account || "")) return { ok: false, message: "That payment was made in the other Stripe mode." };
  const out = await withJobLock(org, jobId, async (): Promise<J> => {
    const acct = row.account || "";
    const pi = await stripe("GET", "payment_intents/" + pid, { expand: ["payment_method", "latest_charge"] }, undefined, acct);
    if (OPEN_PI.indexOf(pi.status) >= 0) await cancelIntent(pi, acct);
    else await recordIntent(pi, acct);
    return { ok: true, piStatus: OPEN_PI.indexOf(pi.status) >= 0 ? "canceled" : String(pi.status || "") };
  });
  return out || { ok: false, message: BUSY };
}

// Refunds from the app (batch 15, Nov 22; until then they were made on Stripe's or Square's own page and came back by
// themselves). The owner, or dispatch with Options › Dispatch can give refunds, gives back all or part of a card payment
// on this job, through whichever processor took it, the payment's own account. It comes back through writeDown the
// way one made there does: its own line on the bill taking money off (the bill's part first, then the crew's tip),
// and a Paid job is owed again. One refund however many times a tap is sent: the key names the payment, the amount
// and the tap.
export const REFUND_WHY: Record<string, string> = { requested_by_customer: "The customer asked", duplicate: "Charged twice", fraudulent: "Fraud" };
export async function payRefund(org: string, me: J, jobId: string, b: J): Promise<J> {
  const S = await getDoc(org, "org/settings");
  if (!(me.role === "owner" || (me.role === "dispatch" && optOn(S, "dispatchRefund")))) {
    return { ok: false, status: 403, message: "Only the owner gives refunds in this company." };
  }
  const pi = String(b.pi || ""), amt = cents(b.amount), nonce = String(b.nonce || "");
  if (!/^(pi_[A-Za-z0-9_]{1,80}|sq_[A-Za-z0-9_-]{4,80})$/.test(pi)) return { ok: false, message: "Pick a card payment." };
  if (!(amt > 0)) return { ok: false, message: "Enter an amount." };
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(nonce)) return { ok: false, message: "Try again." };
  const why = REFUND_WHY[String(b.reason || "")] ? String(b.reason) : "requested_by_customer", by = who(me);
  if (await tooManyPays(org, by)) return { ok: false, message: TOO_MANY };
  const res = await withJobLock(org, jobId, async (): Promise<J> => {
    const row = ((await rest("GET", "pay_log?select=*&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&pi=eq." + q(pi) + "&limit=1")) || [])[0];
    if (!row) return { ok: false, message: "That payment isn't on this job." };
    if (row.status !== "succeeded") {
      return { ok: false, message: row.status === "processing" ? "That payment hasn't cleared yet. Refund it once it has." : "That payment didn't go through, so there's nothing to give back." };
    }
    const left = (Number(row.amount_cents) || 0) - (Number(row.refunded_cents) || 0) - (Number(row.disputed_cents) || 0);
    if (left <= 0) return { ok: false, message: "That payment has been given back already." };
    if (amt > left) return { ok: false, message: "That is more than the " + money(left) + " left of that payment." };
    const key = "tally-refund-" + await sha([org, jobId, pi, amt, nonce].join("|")), card = String(row.method || "the card").replace(/ · test$/, "");
    if (isSq(row.account)) {
      const sr = await sqRowFor(org, row.account);
      if (!sr || sr.status === "revoked") return { ok: false, message: "The Square account that took this payment isn't connected now. Refund it on Square's own page." };
      try {
        await sq(sr, "POST", "/v2/refunds", { idempotency_key: "r" + (await sha(key)).slice(0, 40), payment_id: sqPid(pi), amount_money: { amount: amt, currency: "USD" },
          reason: (REFUND_WHY[why] + " · " + by).slice(0, 190) });
      } catch (e) {
        if (sqNo(e)) return { ok: false, message: "Square didn't give it back: " + String((e as Error).message || "").slice(0, 200) };
        throw e;
      }
      await sqSettleRow(org, row);
    } else {
      if (!stripeMode()) return { ok: false, message: "Card payments are not set up." };
      if (!!row.livemode !== modeLive(row.account || "")) return { ok: false, message: "That payment was made in Stripe's " + (row.livemode ? "live" : "test") + " mode. Refund it on Stripe's own page." };
      const r = await stripe("POST", "refunds", { payment_intent: pi, amount: amt, reason: why, metadata: { tally_org: org, tally_job: jobId, tally_by: by } }, key, row.account || "");
      if (r && (r.status === "failed" || r.status === "canceled")) return { ok: false, message: "The refund didn't go through." };
      await recordIntent({ id: pi }, row.account || "");
    }
    // the card fee's share of it (batch 20c): a refund gives back the same share of the fee as of the bill
    const tipR = tipOfRow(row), feeR = feeOfRow(row), billR = (Number(row.amount_cents) || 0) - tipR - feeR, before = (Number(row.refunded_cents) || 0) + (Number(row.disputed_cents) || 0);
    const feeBack = feeR ? backSplit(before + amt, billR, feeR, tipR).fee - backSplit(before, billR, feeR, tipR).fee : 0;
    return { ok: true, message: "Refunded " + money(amt) + " to " + card + (feeBack > 0 ? ", " + money(feeBack) + " of it the card fee" : "") + ". It shows on their statement in 5 to 10 days." };
  });
  return res || { ok: false, message: BUSY };
}
// Autopay (batch 15): a storage account whose customer's card on file pays each bill by itself (the office turns it on
// with the customer's OK: d.sto.autopay {vault, label}). An office phone or computer asks when a bill is made (the
// app's stoAutoTick); this charges what's owed then, once for that bill however many ask: the key names the bill and
// the card, and a try for that bill already in the ledger (source "auto:<bill>", gone through or not) ends it. How it
// went goes on the account (d.sto.autoTry) for the office: the account, and Today when it didn't go through.
export async function payAuto(org: string, me: J, jobId: string, b: J): Promise<J> {
  if (me.role !== "owner" && me.role !== "dispatch") return { ok: false, status: 403, message: "The office runs autopay." };
  const bill = String(b.bill || "");
  if (!/^sm_\d{4}-\d{2}-\d{2}$/.test(bill)) return { ok: false, message: "Which bill?" };
  const job = await getDoc(org, "jobs/" + jobId);
  if (!job || !stoIsC(job)) return { ok: false, message: "That isn't a storage account." };
  const ap = ((job.d && job.d.sto) || {}).autopay || {};
  if (!ap.vault || !/^[A-Za-z0-9_-]{1,80}$/.test(String(ap.vault))) return { ok: false, message: "Autopay is off on this account." };
  if (!vals(job.extras).some((e: J) => e && e.id === bill) || bill.slice(3) > today()) return { ok: false, message: "That bill isn't due." };
  const src = "auto:" + bill;
  const tried = ((await rest("GET", "pay_log?select=pi,status&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&source=eq." + q(src) + "&limit=1")) || [])[0];
  if (tried) return { ok: tried.status === "succeeded" || tried.status === "processing", tried: true, message: "Autopay already ran for this bill." };
  const owed = await owedCents(org, jobId, job);
  if (owed <= 0) return { ok: true, nothing: true, message: "Nothing is owed." };
  const idem = "tally-auto-" + await sha([org, jobId, bill, ap.vault].join("|"));
  let out: J;
  try { out = await paySaved(org, me, jobId, { vaultId: String(ap.vault), amount: owed / 100 }, { src, idem }); } catch (e) { console.error("autopay", e); out = { ok: false, message: stripeTrouble(e) }; }
  delete out.status;
  const at = Date.now(), msg = String(out.message || "").slice(0, 200);
  const patch: J = { d: { sto: { autoTry: { bill, at, ok: !!out.ok, msg, skip: null } } } };
  if (!out.ok) { const ev = "Autopay didn't go through for the " + bill.slice(3) + " bill: " + msg.replace(/\.$/, ""); patch.log = { [logKey(at, ev)]: { ts: at, ev } }; }
  await rest("POST", "rpc/doc_patch", { o: org, p: "jobs/" + jobId, patch });
  return { ...out, tried: true };
}
// Charge a card kept on file for this job's customer. `auto` (autopay, batch 15): {src: "auto:<bill>", idem}, the ledger's
// source for it and the one key for that bill.
export async function paySaved(org: string, me: J, jobId: string, b: J, auto?: J): Promise<J> {
  const c = await payContext(org, me, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  const amt = cents(b.amount), by = who(me), acct = c.acct, live = modeLive(acct);
  if (!(amt > 0)) return { ok: false, message: "Enter an amount." };
  const tp = tipCents(c.S, c.job, b.tip);
  if (tp.err) return { ok: false, message: tp.err };
  const tipC: number = tp.tipC, tot = amt + tipC;
  const vid = String(b.vaultId || "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(vid)) return { ok: false, message: "Pick a saved card." };
  const card = ((await rest("GET", "pay_cards?select=*&org_id=eq." + q(org) + "&id=eq." + q(vid) + "&limit=1")) || [])[0];
  if (!card || !card.pm_id) return { ok: false, message: "That saved card can't be charged here. Use a pay link or the card itself." };
  if (!(await getDoc(org, "vault/" + vid))) return { ok: false, message: "That card is no longer on file." };
  if (isSq(card.account) !== isSq(acct)) return { ok: false, message: "That card was kept on file with " + (isSq(card.account) ? "Square" : "Stripe") + ", and cards go through " + (isSq(acct) ? "Square" : "Stripe") + " now. Use a pay link or the card itself." };
  if (!!card.livemode !== live) return { ok: false, message: "That card was saved in " + (isSq(acct) ? "Square's " + (card.livemode ? "live mode" : "sandbox") : "Stripe " + (card.livemode ? "live" : "test") + " mode") + " and can't be used now." };
  if ((card.account || "") !== acct) return { ok: false, message: "That card was kept on file on a different " + (isSq(acct) ? "Square" : "Stripe") + " account, so it can't be charged here. Use a pay link or the card itself." };
  // the card fee (batch 20c): on a credit card the customer sees it first, and the phone asks again with it to charge it
  const fe = auto || isSq(acct) ? { feeC: 0, pct: 0 } : await feeFor(c.S, card.pm_id, amt, acct);
  const feeC: number = fe.feeC, all = tot + feeC;
  if (feeC > 0 && (b.fee == null || cents(b.fee) !== feeC)) {
    return { ok: false, feeAsk: true, fee: feeC / 100, pct: fe.pct, amount: all / 100, card: fe.card || "This card",
      message: "This is a credit card: the " + fe.pct + "% card fee is " + money(feeC) + ", " + money(all) + " in all. Show the customer before charging it." };
  }
  if (await tooManyPays(org, by)) return { ok: false, message: TOO_MANY };
  const wh = await hookFor(acct);
  if (!wh.ok) return wh;
  const res = await withJobLock(org, jobId, async (): Promise<J> => {
    // the same amount charged to a card on this job a moment ago: most likely a double tap
    const since = new Date(Date.now() - 120e3).toISOString();
    // (a card on file's payments are "saved", or "saved;tip=<cents>" with the crew's tip)
    const isSaved = (r: J) => String((r && r.source) || "").split(";")[0] === "saved";
    const recent = ((await rest("GET", "pay_log?select=pi,source&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&amount_cents=eq." + all + "&status=in.(succeeded,processing)&created_at=gte." + q(since))) || []).filter(isSaved);
    if (recent.length) return { ok: false, message: "This card was just charged " + money(all) + ". Check the bill before charging it again." };
    const ready = await readyToCharge(org, jobId, me, amt, c.job);
    if (!ready.ok) return ready;
    const job = ready.job;
    const jc = await jobCustomer(org, jobId, job, acct);
    if (jc.customer !== card.customer_id) return { ok: false, message: "That card belongs to a different customer." };
    if (me.role === "lead" && card.job_id !== jobId) {
      const here = card.fingerprint ? await rest("GET", "pay_cards?select=id&org_id=eq." + q(org) + "&customer_id=eq." + q(card.customer_id) + "&fingerprint=eq." + q(card.fingerprint) + "&job_id=eq." + q(jobId) + "&limit=1") : [];
      if (!(here && here.length)) return { ok: false, message: "This card was kept on file on another job. The office can charge it, or send a pay link." };
    }
    // A crew lead charges a card on file for whatever the move came to, as the office does, up to what is
    // still owed (readyToCharge), even past the quote's estimated top price, which is a guide (Oct 24).
    // Richie, Oct 25: "Whatever price the move ends up is what the lead needs to charge the customer . If
    // the customer forgets to mention the crazy entry to the house that addes 3 hours thats not my problem
    // its the customers for not mentioning it when booking". (Until then a lead could charge one only up
    // to the estimated top price.)
    // one charge however many times this is sent: the key names the job, the card, the amount, the bill so far
    const tries = ((await rest("GET", "pay_log?select=pi,source&org_id=eq." + q(org) + "&job_id=eq." + q(jobId))) || []).filter(isSaved);
    const idem = auto ? String(auto.idem) : "tally-saved-" + await sha([org, jobId, card.pm_id, amt, jobTotalCents(job) - ready.owed, tries.length, live, acct].concat(tipC ? ["tip", tipC] : []).concat(feeC ? ["fee", feeC] : []).join("|"));
    const and = tipC ? ", with a " + money(tipC) + " tip for the crew" : "";
    if (c.sq) {
      const r = await sqPay(c.sq, { source: card.pm_id, amt, tipC, customer: card.customer_id, jobId, job, S: c.S, key: "s" + (await sha(idem)).slice(0, 40) });
      if (r.payment) await sqRecord(r.payment, c.sq, { org, jobId, src: auto ? String(auto.src) : "saved", by, cust: jc.key, tipC });
      if (r.err) return { ok: false, message: r.err, needLink: r.code === "CARD_DECLINED_VERIFICATION_REQUIRED" };
      const p = r.payment;
      if (p.status === "COMPLETED") return { ok: true, message: "Charged " + money(tot) + " to " + sqLabel(p) + and + "." };
      if (p.status === "APPROVED" || p.status === "PENDING") return { ok: true, message: "Payment of " + money(tot) + " is processing." };
      return { ok: false, message: "The card was not charged." };
    }
    const md = payMeta(org, jobId, job, by, auto ? String(auto.src) : "saved", me.uid);
    if (tipC) md.tally_tip = String(tipC);
    try {
      const made = await feeIntent({
        amount: tot, currency: "usd", customer: card.customer_id, payment_method: card.pm_id, off_session: true, confirm: true,
        metadata: md, description: payWhat(c.S, job) + (tipC ? " + tip" : ""), receipt_email: validEmail((job.d || {}).email) || undefined,
        expand: ["payment_method", "latest_charge"],
      }, feeC, idem, acct);
      const pi = made.pi, got = tot + made.feeC;
      await recordIntent(pi, acct);
      const what = methodLabel(pi.payment_method && typeof pi.payment_method === "object" ? pi.payment_method : null);
      const withFee = (made.feeC ? (tipC ? " and the " : ", with the ") + money(made.feeC) + " card fee" : "") + "." + (made.refused ? " Stripe didn't take a card fee on this card, so none was added." : "");
      if (pi.status === "succeeded") return { ok: true, message: "Charged " + money(got) + " to " + what + and + withFee };
      if (pi.status === "processing") return { ok: true, message: "Payment of " + money(got) + " is processing." };
      return { ok: false, message: "The card was not charged." };
    } catch (e) {
      if (e instanceof StripeError && e.err && e.err.type === "card_error") {
        if (e.err.payment_intent && e.err.payment_intent.id) await recordIntent({ id: e.err.payment_intent.id }, acct).catch(() => {});
        if (e.err.code === "authentication_required") {
          return { ok: false, needLink: true, message: "The customer's bank wants them to approve this one. Send them a pay link instead." };
        }
        const why = DECLINES[e.err.decline_code] || DECLINES[e.err.code] || "the bank said no";
        return { ok: false, message: "The card was declined: " + why + "." };
      }
      throw e;
    }
  });
  return res || { ok: false, message: BUSY };
}

// After the app finishes a card payment, records cash, or wonders whether a pay link was used: bring the
// job up to date with Stripe and the ledger, close pay link pages that ask for more than is owed now, and
// say what is still owed.
export async function payCheck(org: string, me: J, jobId: string, b: J): Promise<J> {
  const sqa = await sqActive(org);
  if (!sqa && !stripeMode()) return { ok: false, message: "Card payments are not set up yet." };
  const pa: J = sqa ? { on: true, acct: sqAcct(sqa.merchant_id) } : await payAccount(org);
  if (!pa.on) return { ok: false, message: payOffWhy(pa.reason) };
  const job = await getDoc(org, "jobs/" + jobId);
  if (!job) return { ok: false, message: "That job is not available." };
  if (!canTakePay(me, job)) return { ok: false, status: 403, message: "Crew leads and the office take payments." };
  const pid = sqa ? "" : String(b.pi || "");   // Square's payments are made by the server, never finished on the phone
  if (pid) {
    if (!/^pi_[A-Za-z0-9_]+$/.test(pid)) return { ok: false, message: "Unknown payment." };
    const md = (await stripe("GET", "payment_intents/" + pid, undefined, undefined, pa.acct)).metadata || {};
    if (md.tally_org !== org || md.tally_job !== jobId) return { ok: false, message: "That payment belongs to another job." };
  }
  const out = await withJobLock(org, jobId, async () => {
    // looked up again inside the lock, so an older state of the same payment can't be written over a newer one
    const rec = pid ? await recordIntent({ id: pid }, pa.acct) : null;
    const { inflight } = await settleJob(org, jobId, { reserve: true });
    const fixed = await repairJob(org, jobId);
    // a card payment going through on another phone that no longer fits the bill (cash came in, or the
    // bill was lowered) is called off; the ones that still fit hold their amount back from pay link pages
    const owed = await owedCents(org, jobId);
    let reserved = 0;
    for (const f of inflight) {
      const a = Number(f.pi.amount) || 0;
      if (a > owed - reserved) await cancelIntent(f.pi, f.acct);
      else reserved += a;
    }
    await trimSessions(org, jobId, owed - reserved);
    return { rec, fixed };
  }, 6000);
  const owed = (await owedCents(org, jobId)) / 100;
  // still busy: the app asks again in a moment
  if (!out) return { ok: true, busy: true, owed, fixed: 0, piStatus: "" };
  return { ok: true, owed, fixed: out.fixed, piStatus: (out.rec && out.rec.status) || "" };
}

// The office takes a card off file: it can't be charged again, here or in Stripe.
export async function payForget(org: string, me: J, b: J): Promise<J> {
  if (!(me.role === "owner" || me.role === "dispatch")) return { ok: false, status: 403, message: "Only the office removes cards on file." };
  const vid = String(b.vaultId || "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(vid)) return { ok: false, message: "Unknown card." };
  const card = ((await rest("GET", "pay_cards?select=*&org_id=eq." + q(org) + "&id=eq." + q(vid) + "&limit=1")) || [])[0];
  const all = !card || !card.pm_id ? [] : card.fingerprint
    ? (await rest("GET", "pay_cards?select=id,pm_id,livemode,account&org_id=eq." + q(org) + "&customer_id=eq." + q(card.customer_id) + "&fingerprint=eq." + q(card.fingerprint))) || []
    : [card];
  for (const r of all) {
    if (!r.pm_id) continue;
    if (isSq(r.account)) {
      const row = await sqRowFor(org, r.account);
      if (row && row.status !== "revoked" && !!r.livemode === sqLive() && /^[A-Za-z0-9:_-]{4,100}$/.test(r.pm_id)) {
        try { await sq(row, "POST", "/v2/cards/" + r.pm_id + "/disable", {}); } catch (e) { if (!sqNo(e)) throw e; }
      }
    } else if (stripeMode() && !!r.livemode === liveNow()) {
      try { await stripe("POST", "payment_methods/" + r.pm_id + "/detach", undefined, undefined, r.account || ""); } catch (e) { if (!stripeNo(e)) throw e; }
    }
    // the entry stays behind, emptied, so writing an old payment down again can't put the card back
    await rest("PATCH", "pay_cards?id=eq." + q(r.id) + "&org_id=eq." + q(org), { pm_id: "", job_id: "", name: "" });
    await rest("DELETE", "docs?org_id=eq." + q(org) + "&path=eq." + q("vault/" + r.id));
  }
  await rest("DELETE", "docs?org_id=eq." + q(org) + "&path=eq." + q("vault/" + vid));
  return { ok: true, message: "Card removed. It can't be charged again." };
}

function text(s: string, status = 200): Response {
  return new Response(s, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
// The short link a customer opens: sends them to a Stripe page for what they owe right now.
async function payRedirect(token: string): Promise<Response> {
  const rows = await rest("GET", "pay_links?select=*&token=eq." + q(token) + "&limit=1");
  const l = rows && rows[0];
  if (!l) return text("This payment link isn't valid. Ask the moving company for a new one.", 404);
  if (l.created_by === CUST_BY) return text("Open the MoveCrew app to pay. Your move and its bill are there.", 410);   // a customer's own page, from their app
  const S = await getDoc(l.org_id, "org/settings");
  const co = String((S && S.company) || "the moving company");
  if (l.status === "paid") return text("This payment is done. Thank you!");
  const job = await getDoc(l.org_id, "jobs/" + l.job_id);
  if (!job || job.status === "lost") return text("This payment link isn't valid anymore. Ask " + co + " for a new one.", 410);
  if (l.status !== "open" || Date.parse(l.expires_at) < Date.now()) {
    if ((await owedCents(l.org_id, l.job_id, job)) <= 0) return text("This bill is paid. Thank you!");
    return text("This payment link has expired. Ask " + co + " for a new one.", 410);
  }
  const sqa = await sqActive(l.org_id);
  const pa: J = sqa ? { on: true, acct: sqAcct(sqa.merchant_id) } : stripeMode() ? await payAccount(l.org_id) : { on: false };
  if (!pa.on || (job.test && modeLive(pa.acct))) return text("Card payments are paused right now. Ask " + co + " how to pay.", 503);
  const out = await withJobLock(l.org_id, l.job_id, async (): Promise<J> => {
    const { reserved } = await settleJob(l.org_id, l.job_id, { reserve: true });
    const cur = ((await rest("GET", "pay_links?select=*&token=eq." + q(token) + "&limit=1")) || [])[0] || l;
    if (cur.status === "paid") return { msg: "This payment is done. Thank you!" };
    // replaced by a newer link while this one waited its turn
    if (cur.status !== "open" || Date.parse(cur.expires_at) < Date.now()) return { msg: "This payment link has expired. Ask " + co + " for a new one.", status: 410 };
    const owed = await owedCents(l.org_id, l.job_id);
    if (owed <= 0) return { msg: "This bill is paid. Thank you!" };
    const want = Math.min(capOf(cur), owed - reserved);
    if (want < MIN_CENTS) {
      return reserved > 0
        ? { msg: "A payment on this bill is going through right now. Try the link again in a few minutes.", status: 409 }
        : { msg: "What's left on this bill (" + money(owed) + ") is too small to pay by card. Pay " + co + " directly.", status: 409 };
    }
    if (cur.amount_cents === want && pageUsable(cur) && Date.parse(pageEnds(cur)) > Date.now() + 10 * 60e3 && pageOn(cur, pa.acct)) return { url: cur.url };
    const r = await renewPage(cur, (await getDoc(l.org_id, "jobs/" + l.job_id)) || job, S, want, pa.acct);
    if (r.state === "paid") return { msg: "This payment is done. Thank you!" };
    if (r.state === "open") return { msg: "This payment is going through. Check back in a minute.", status: 409 };
    if (r.state === "gone") return { msg: "This payment link has expired. Ask " + co + " for a new one.", status: 410 };
    return { url: r.link.url };
  });
  if (!out) return text("Busy for a moment. Try the link again.", 503);
  if (out.msg) return text(out.msg, out.status || 200);
  return new Response(null, { status: 302, headers: { Location: out.url, "Cache-Control": "no-store" } });
}
async function handleStripe(req: Request, kind: HookKind = "platform"): Promise<Response> {
  const raw = await req.text();
  const secrets = await webhookSecrets(kind);
  if (!secrets.length || !(await stripeSigOk(raw, req.headers.get("stripe-signature") || "", secrets))) return text("Bad signature", 400);
  let ev: J;
  try { ev = JSON.parse(raw); } catch { return text("Bad request", 400); }
  // test events once the live keys are in (or the other way round) can't be looked up with this key
  if (!stripeMode() || !!(ev && ev.livemode) !== liveNow()) return json({ received: true, skipped: "other-mode" });
  const o = (ev && ev.data && ev.data.object) || {}, type = String((ev && ev.type) || "");
  const idOf = (x: J) => typeof x === "string" ? x : x && x.id;
  // events from a company's own Stripe account say which account; the platform's own never do
  const acct = kind === "connect" ? String((ev && ev.account) || "") : "";
  if (kind === "connect" && !ACCT_RE.test(acct)) return json({ received: true, skipped: "no-account" });
  try {
    if (kind === "platform" && await memberEvent(type, o)) return json({ received: true });
    if (kind === "connect" && type === "account.updated") {
      await rest("PATCH", "pay_accounts?account_id=eq." + q(acct), { ...acctState(o), updated_at: nowIso() });
      return json({ received: true });
    }
    if (kind === "connect" && type === "account.application.deauthorized") {
      // the company disconnected MoveCrew in its Stripe dashboard: no more card payments until it connects again
      await rest("PATCH", "pay_accounts?account_id=eq." + q(acct), { charges_enabled: false, disabled_reason: "disconnected", updated_at: nowIso() });
      return json({ received: true });
    }
    let pid = "";
    if (/^payment_intent\./.test(type)) pid = o.id;
    else if (type === "checkout.session.completed") {
      if (o.id) await rest("PATCH", "pay_links?session_id=eq." + q(o.id) + "&status=eq.open", { status: "paid" });
      pid = idOf(o.payment_intent);
    } else if (type === "checkout.session.expired") {
      if (o.id) await rest("PATCH", "pay_links?session_id=eq." + q(o.id), { session_expires: nowIso() });
    } else if (/^charge\./.test(type)) pid = idOf(o.payment_intent);
    if (pid) {
      // which job: from the event when it says, otherwise from the payment itself
      const md = (o.object === "payment_intent" || o.object === "checkout.session") && o.metadata ? o.metadata
        : ((await stripe("GET", "payment_intents/" + pid, undefined, undefined, acct)) || {}).metadata || {};
      const org = String(md.tally_org || ""), job = String(md.tally_job || "");
      if (/^[0-9A-Fa-f-]{36}$/.test(org) && /^[A-Za-z0-9_-]{1,40}$/.test(job) && await orgExists(org) && (!acct || await acctIsOrgs(org, acct))) {
        // written down inside the job's lock, so a check running at the same moment can't write an older
        // state of this payment over it; pay link pages that now ask for more than is left are closed
        const work = async () => {
          const rec = await recordIntent({ id: pid }, acct);
          if (rec.ok && rec.org) await trimSessions(rec.org, rec.job, rec.owed);
          return rec;
        };
        if ((await withJobLock(org, job, work, 5000)) === null) await recordIntent({ id: pid }, acct);   // still busy: write it down anyway
      }
    }
  } catch (e) {
    console.error("stripe event", type, e);
    return text("Try again", 500);   // Stripe sends it again later
  }
  return json({ received: true });
}

/* ---------- a new quote made on site by the crew lead ----------
   The app works a new quote out room by room on the crew lead's phone (rqBuild and calc in the app), and the
   customer signs it there. Only the office may change a job's quote (jobs_guard), so the lead's phone sends
   the signed quote here. This works the price out again the same way (rqBuildS, priceCalc): from the job,
   what's moving, and the rate card the job was quoted at. It saves it only when it comes to the total the
   customer signed, and keeps the quote it replaces in the job's history. With Options › Office approves new
   quotes, it also needs the office's yes, which the office writes into the job's quote (quote.rqOk), where
   only the office can write. tests/function/requote.ts checks this agrees with the app, case by case. */
// the app's defaults for what a price is worked out from (defaultSettings in the app)
export const PRICE_DEFAULTS: J = {
  rates: { r2: 140, r3: 195, r4: 250 }, minHours: 3, prod: 45, mph: 30, shopAddress: "", shopTravel: true, truckFee: 45, includedMiles: 20, mileRate: 1.5, stairFee: 25, packPerBox: 8, dishMin: 30, valRate: 10, valMinLb: 6, valDed: 0, taxPct: 0, depositPct: 25, ntePct: 15, opt: {},
  trucks: [{ id: "t26", name: "Box 1 (26 ft)", cf: 1700 }, { id: "t20", name: "Box 2 (20 ft)", cf: 1000 }, { id: "t16", name: "Van (16 ft)", cf: 800 }],
  catalog: [
    { id: "sofa3", name: "Sofa (3-seat)", cf: 55, cat: "Living room" },
    { id: "loveseat", name: "Loveseat", cf: 38, cat: "Living room" },
    { id: "chair", name: "Armchair", cf: 22, cat: "Living room" },
    { id: "recliner", name: "Recliner", cf: 30, cat: "Living room" },
    { id: "coffee", name: "Coffee table", cf: 10, cat: "Living room" },
    { id: "endtable", name: "End table", cf: 6, cat: "Living room" },
    { id: "tvstand", name: "TV stand", cf: 14, cat: "Living room" },
    { id: "tv", name: "TV (flat screen)", cf: 8, cat: "Living room" },
    { id: "bookcase", name: "Bookcase", cf: 18, cat: "Living room" },
    { id: "bedq", name: "Queen bed (frame + mattress)", cf: 62, cat: "Bedroom" },
    { id: "bedk", name: "King bed (frame + mattress)", cf: 78, cat: "Bedroom" },
    { id: "bedt", name: "Twin bed", cf: 36, cat: "Bedroom" },
    { id: "dresser", name: "Dresser (6-drawer)", cf: 35, cat: "Bedroom" },
    { id: "nightstand", name: "Nightstand", cf: 6, cat: "Bedroom" },
    { id: "wardrobe", name: "Armoire / wardrobe", cf: 40, cat: "Bedroom" },
    { id: "dintable", name: "Dining table", cf: 30, cat: "Dining" },
    { id: "dinchair", name: "Dining chair", cf: 5, cat: "Dining" },
    { id: "hutch", name: "China cabinet", cf: 40, cat: "Dining" },
    { id: "fridge", name: "Refrigerator", cf: 45, cat: "Kitchen & laundry" },
    { id: "washer", name: "Washer", cf: 30, cat: "Kitchen & laundry" },
    { id: "dryer", name: "Dryer", cf: 30, cat: "Kitchen & laundry" },
    { id: "desk", name: "Desk", cf: 25, cat: "Office" },
    { id: "ochair", name: "Office chair", cf: 8, cat: "Office" },
    { id: "filecab", name: "File cabinet", cf: 10, cat: "Office" },
    { id: "boxs", name: "Small box", cf: 1.5, cat: "Boxes" },
    { id: "boxm", name: "Medium box", cf: 3, cat: "Boxes" },
    { id: "boxl", name: "Large box", cf: 4.5, cat: "Boxes" },
    { id: "boxw", name: "Wardrobe box", cf: 10, cat: "Boxes" },
    { id: "dishpack", name: "Dish pack", cf: 5.2, cat: "Boxes" },
    { id: "piano", name: "Upright piano", cf: 60, cat: "Specialty", fee: 150 },
    { id: "treadmill", name: "Treadmill", cf: 40, cat: "Specialty", fee: 50 },
    { id: "safe", name: "Gun or fire safe", cf: 20, cat: "Specialty", fee: 100 },
    { id: "grill", name: "Grill", cf: 15, cat: "Specialty" },
    { id: "mirror", name: "Large mirror", cf: 5, cat: "Specialty" },
    { id: "bike", name: "Bicycle", cf: 12, cat: "Specialty" },
  ],
};
const numP = (v: unknown): number => { const n = parseFloat(v as string); return isFinite(n) ? n : 0; };
// the app's money(): $1,541, or $549.75 when there are cents
export function usd(n: number): string {
  n = Math.round((+n || 0) * 100) / 100;
  const neg = n < 0;
  n = Math.abs(n);
  const whole = Math.abs(n - Math.round(n)) < 0.005;
  return (neg ? "-" : "") + "$" + (whole ? Math.round(n).toLocaleString("en-US") : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
}
function fmtMi(x: number): string { x = Math.round(x * 10) / 10; return (Math.abs(x - Math.round(x)) < 0.05 ? Math.round(x) : x).toLocaleString("en-US"); }
// the app's canon(): the same text for the same data, whatever order its keys are in
export function canon(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  const o = v as J;
  return "{" + Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => JSON.stringify(k) + ":" + canon(o[k])).join(",") + "}";
}
// the app's opt(): a Setup › Options switch, or its default (these two start off)
function optOn(S: J, k: string): boolean {
  const o = (S && S.opt) || {};
  if (o[k] === true || o[k] === false) return o[k];
  if (k === "tax") return numP(S.taxPct) > 0;
  return ["photosReq", "rqOffice", "salesFollow", "dispatchRefund", "valuation", "perDiem", "closeOut", "cardFee", "cashDisc", "suggestMe"].indexOf(k) < 0;
}
// the settings a price is worked out from: what the company saved, over the app's defaults
export function priceSettings(saved: J): J {
  const S = Object.assign({}, PRICE_DEFAULTS, saved || {});
  if (!S.opt || typeof S.opt !== "object") S.opt = {};
  if (!S.rates || typeof S.rates !== "object") S.rates = PRICE_DEFAULTS.rates;
  if (!Array.isArray(S.trucks)) S.trucks = PRICE_DEFAULTS.trucks;
  if (!Array.isArray(S.catalog)) S.catalog = PRICE_DEFAULTS.catalog;
  return S;
}
// a job's details with its items as {id: how many}, the way the app holds them (docToJob)
function jobD(job: J): J {
  const d = Object.assign({}, (job && job.d) || {}), m: J = {};
  (Array.isArray(d.items) ? d.items : []).forEach((x: J) => { if (x && x.id) m[x.id] = x.q; });
  d.items = m;
  return d;
}
/* ---------- each bedroom its own room in the inventory (batch 27; Richie, Dec 16: "I would like the bedrooms to be
   separate on the inventory . Like master bedroom , bedroom 2 , bedroom 3"). The job's d.items still prices the move;
   d.beds splits Setup's Bedroom items by bedroom, the Master bedroom first (the app's bedsNorm). A request from the
   customer app and a new quote on site bring theirs: only Bedroom items still in Setup, whole numbers, twelve bedrooms
   at most. The customer's copy of a move reads it room by room. */
export function isBedCat(c: unknown): boolean { return /^(master\s+)?bed\s?rooms?$/i.test(String(c || "").trim()); }
export function bedsClean(raw: unknown, ok: (id: string) => boolean, max = 99): J[] {
  if (!Array.isArray(raw)) return [];
  const out: J[] = raw.slice(0, 12).map((b: unknown) => {
    const o: J = {};
    if (b && typeof b === "object" && !Array.isArray(b)) {
      for (const [id, n] of Object.entries(b as J)) {
        const q = Number(n);
        if (ok(id) && Number.isInteger(q) && q >= 1 && q <= max) o[id] = q;
      }
    }
    return o;
  });
  while (out.length > 1 && !Object.keys(out[out.length - 1]).length) out.pop();
  return out.length > 1 || (out[0] && Object.keys(out[0]).length) ? out : [];
}
// the app's bedsNorm: the bedrooms made to add up to the items (more counted than split goes in the Master bedroom)
export function bedsNormS(items: J, beds: unknown, ids: string[]): J[] {
  const B: J[] = (Array.isArray(beds) ? beds : []).slice(0, 12).map((b: J) => { const o: J = {}; ids.forEach((id) => { const n = Math.floor(Number(b && b[id]) || 0); if (n > 0) o[id] = n; }); return o; });
  if (!B.length) B.push({});
  ids.forEach((id) => {
    const want = Math.max(0, Math.floor(Number(items && items[id]) || 0));
    let have = B.reduce((a, b) => a + (b[id] || 0), 0);
    if (have < want) B[0][id] = (B[0][id] || 0) + (want - have);
    for (let k = B.length - 1; k >= 0 && have > want; k--) {
      const take = Math.min(B[k][id] || 0, have - want);
      if (take) { B[k][id] -= take; if (!B[k][id]) delete B[k][id]; have -= take; }
    }
  });
  return B;
}
// the bedrooms a request or a new quote brings, cleaned (bedsClean) and made to add up to its items (bedsNormS)
export function bedsFor(items: J, raw: unknown, ids: string[], max = 99): J[] {
  const set = new Set(ids), clean = bedsClean(raw, (id) => set.has(id) && Number(items[id]) > 0, max);
  if (!clean.length) return [];
  const B = bedsNormS(items, clean, ids);
  while (B.length > 1 && !Object.keys(B[B.length - 1]).length) B.pop();
  return B.length > 1 || Object.keys(B[0]).length ? B : [];
}
// a move's bedrooms for the customer's copy: [[{name, qty}], …], the Master bedroom first; none when it wasn't split
export function custBeds(S: J, job: J): J[] {
  const d = jobD(job);
  if (!Array.isArray(d.beds) || !d.beds.length) return [];
  const cat = priceSettings(S).catalog, names: J = {};
  (Array.isArray(job.items) ? job.items : []).forEach((it: J) => { if (it && it.id) names[it.id] = String(it.name || ""); });
  cat.forEach((it: J) => { if (it && it.id && !names[it.id]) names[it.id] = String(it.name || ""); });
  const ids = cat.filter((it: J) => it && isBedCat(it.cat)).map((it: J) => String(it.id));
  const B = bedsNormS(d.items, d.beds, ids).map((b) => Object.keys(b).filter((id) => names[id]).map((id) => ({ name: names[id], qty: b[id] })));
  while (B.length && !B[B.length - 1].length) B.pop();
  return B;
}
// the dish pack (batch 17, the app's isDish, dishMinOf, crewFor): packed in the minutes the company sets, which are in
// a move's hours when the crew packs (Packing service) and count toward its movers
const isDish = (it: J) => !!it && it.cat === "Boxes" && (it.id === "dishpack" || /dish\s*(pack|barrel)/i.test(String(it.name || "")));
const dishMinOf = (S: J) => (S.dishMin == null || S.dishMin === "" ? 30 : Math.max(0, numP(S.dishMin)));
const crewFor = (cf: number) => (cf < 350 ? 2 : cf < 1000 ? 3 : 4);
// the app's calc(), for a quote whose move type is set (d.moveKind)
// valuation coverage (batch 20, Nov 30): the app's valOf. Basic: 60¢ a pound for each item, no charge; Full value: what
// the customer declares, at least the company's least a pound times the weight, at its price for each $1,000.
export function valOfS(d: J, S: J, lbs: number): J | null {
  if (!optOn(S, "valuation") || d.jobType === "labor" || d.jobType === "packing" || d.jobType === "storage") return null;
  if (d.val !== "full") return { kind: "basic", lb: 0.6 };
  const rate = Math.max(0, numP(S.valRate)), minLb = Math.max(0, numP(S.valMinLb)), ded = Math.max(0, numP(S.valDed));
  const least = Math.ceil(numP(lbs) * minLb), declared = Math.max(least, Math.round(numP(d.valAmt)));
  return { kind: "full", declared, least, rate, minLb, ded, amt: Math.round(declared / 1000 * rate) };
}
export function priceCalc(d: J, S: J): J {
  let cf = 0, count = 0, boxes = 0, fees = 0;
  S.catalog.forEach((it: J) => { const q = d.items[it.id] || 0; if (!q) return; cf += q * it.cf; count += q; if (it.cat === "Boxes") boxes += q; if (it.fee) fees += q * it.fee; });
  const shopTravel = !!S.shopAddress && S.shopTravel !== false;
  const moveMi = numP(d.miles), legMi = shopTravel ? numP(d.milesOut) + numP(d.milesBack) : 0, miles = moveMi + legMi, flights = numP(d.flights);
  const kind = d.moveKind === "mileage" ? "mileage" : "local", mileage = kind === "mileage";
  let dishes = 0;
  if (d.pack && optOn(S, "packing")) S.catalog.forEach((it: J) => { if (isDish(it)) dishes += numP(d.items[it.id]); });
  const packH = dishes * dishMinOf(S) / 60;
  const crew = parseInt(d.crew, 10) || crewFor(cf + packH * S.prod);
  const raw = cf ? cf / (crew * S.prod) + packH / crew + (mileage ? 0 : miles / S.mph) : 0;
  let hours = cf ? Math.max(S.minHours, Math.ceil(raw * 2) / 2) : 0;
  if (numP(d.hoursOverride) > 0) hours = numP(d.hoursOverride);
  const trucks = S.trucks.slice().sort((a: J, b: J) => a.cf - b.cf);
  const truck = trucks.find((t: J) => t.id === d.truckId) || trucks.find((t: J) => cf * 1.08 <= t.cf) || trucks[trucks.length - 1] || { id: "", name: "No truck", cf: 1 };
  const nTrucks = Math.max(1, Math.ceil(cf * 1.08 / truck.cf));
  const pct = cf ? Math.min(1, cf / (nTrucks * truck.cf)) : 0;
  const lines: J[] = [], rate = S.rates["r" + crew] || 0, mileRate = numP(S.mileRate), billMi = Math.round(miles * 100) / 100;
  const vl = cf ? valOfS(d, S, cf * 7) : null;
  let fixed = 0;
  const add = (label: string, amt: number, k: string) => { lines.push({ label, amt, k }); if (k === "fixed") fixed += amt; };
  if (cf) {
    add(crew + " movers, " + hours + " hr" + (mileage ? " loading and unloading" : "") + " at " + usd(rate) + "/hr", Math.round(rate * hours), "hours");
    if (optOn(S, "truckFee")) add((nTrucks > 1 ? nTrucks + " trucks" : "Truck") + " and fuel", Math.round(S.truckFee * nTrucks), "fixed");
    if (mileage && miles > 0) add("Mileage: " + fmtMi(miles) + " mi" + (legMi ? " from the shop and back" : "") + " at " + usd(mileRate) + "/mi", Math.round(billMi * mileRate), "miles");
    if (flights > 0 && optOn(S, "stairs")) add("Stairs: " + flights + " flight" + (flights === 1 ? "" : "s"), Math.round(flights * S.stairFee), "fixed");
    if (d.pack && boxes > 0 && optOn(S, "packing")) add("Packing and materials: " + boxes + " boxes", Math.round(boxes * S.packPerBox), "fixed");
    if (fees > 0) add("Specialty items", Math.round(fees), "fixed");
    if (vl && vl.amt > 0) { add("Full value protection: " + usd(vl.declared) + " declared" + (vl.ded > 0 ? ", " + usd(vl.ded) + " deductible" : ""), vl.amt, "fixed"); lines[lines.length - 1].val = 1; }
    if (numP(d.discount) > 0) add("Discount", -Math.round(numP(d.discount)), "fixed");
  }
  const subtotal = lines.reduce((a, l) => a + l.amt, 0);
  const taxPct = optOn(S, "tax") ? numP(S.taxPct) : 0, tax = Math.round(subtotal * taxPct / 100);
  if (tax > 0) lines.push({ label: "Tax (" + taxPct + "%)", amt: tax, k: "tax" });
  const total = Math.max(0, subtotal + tax);
  const out: J = {
    cf, count, lbs: cf * 7, crew, hours, truckId: truck.id, truckName: truck.name, truckCf: truck.cf, nTrucks, pct, lines, total,
    nte: Math.ceil(total * (1 + S.ntePct / 100) / 5) * 5, deposit: optOn(S, "deposit") ? Math.ceil(total * S.depositPct / 100) : 0,
    kind, rate, miles: mileage ? billMi : 0, mileRate, fixed, taxPct, minHours: numP(S.minHours), flat: !optOn(S, "byClock"),
    shopTravel, backH: shopTravel && S.mph > 0 ? Math.round(numP(d.milesBack) / S.mph * 100) / 100 : 0, capNte: S.nteCap !== false,
    driveH: mileage && S.mph > 0 ? Math.round(miles / S.mph * 100) / 100 : 0,
  };
  if (dishes && cf) { out.dishes = dishes; out.dishMin = dishMinOf(S); }
  if (vl) out.val = vl;
  return out;
}
// the app's rqSettings(): the rate card the job was quoted at (the quote's own rates and fees)
function rqSettings(job: J, jd: J, S: J): J {
  const q0 = job.quote || {}, o = Object.assign({}, S.opt || {});
  const S2 = Object.assign({}, S, { rates: Object.assign({}, S.rates), opt: o });
  const crew = numP(q0.crew);
  if (crew && numP(q0.rate) > 0) S2.rates["r" + crew] = numP(q0.rate);
  if (q0.mileRate != null) S2.mileRate = numP(q0.mileRate);
  if (q0.taxPct != null) { S2.taxPct = numP(q0.taxPct); o.tax = numP(q0.taxPct) > 0; }
  if (q0.minHours != null) S2.minHours = numP(q0.minHours);
  if (q0.dishMin != null) S2.dishMin = numP(q0.dishMin);
  if (typeof q0.flat === "boolean") o.byClock = !q0.flat;
  if (typeof q0.capNte === "boolean") S2.nteCap = q0.capNte;
  if (typeof q0.shopTravel === "boolean") S2.shopTravel = q0.shopTravel;
  if (q0.val && typeof q0.val === "object") { o.valuation = true; if (q0.val.rate != null) S2.valRate = numP(q0.val.rate); if (q0.val.minLb != null) S2.valMinLb = numP(q0.val.minLb); if (q0.val.ded != null) S2.valDed = numP(q0.val.ded); }
  const L: J[] = Array.isArray(q0.lines) ? q0.lines : [];
  const line = (re: RegExp) => L.find((l) => l && re.test(String(l.label))) || null;
  if (L.length) {
    const tl = line(/^(\d+ trucks|Truck) and fuel$/);
    o.truckFee = !!tl;
    if (tl) S2.truckFee = numP(tl.amt) / Math.max(1, numP(q0.nTrucks));
    const fl = numP(jd.flights), sl = line(/^Stairs: /);
    if (sl && fl > 0) { o.stairs = true; S2.stairFee = numP(sl.amt) / fl; }
    const pl = line(/^Packing and materials: \d+ boxes$/), bx = pl ? parseInt(String(pl.label).replace(/\D+/g, ""), 10) : 0;
    if (pl && bx > 0) { o.packing = true; S2.packPerBox = numP(pl.amt) / bx; }
  }
  return S2;
}
// the app's rqBuild(): the new quote for what's moving, {d, q, items}
export function rqBuildS(job: J, S: J, dr: { items: Record<string, number>; flights: number; pack: boolean }): J {
  const q0 = job.quote || {}, jd = jobD(job), S2 = rqSettings(job, jd, S), d = JSON.parse(JSON.stringify(jd));
  d.items = Object.assign({}, dr.items);
  d.flights = numP(dr.flights) > 0 ? String(numP(dr.flights)) : "";
  d.pack = !!dr.pack;
  if (q0.crew) d.crew = String(q0.crew);
  if (q0.kind === "local" || q0.kind === "mileage") d.moveKind = q0.kind;
  if (job.assign && job.assign.truckId) d.truckId = job.assign.truckId;
  let cf1 = 0;
  S.catalog.forEach((it: J) => { cf1 += (d.items[it.id] || 0) * it.cf; });
  const ho = numP(jd.hoursOverride);
  d.hoursOverride = ho > 0 ? String(Math.max(numP(S2.minHours), Math.ceil(ho * cf1 / numP(q0.cf) * 2) / 2)) : "";
  const q = priceCalc(d, S2);
  q.deposit = numP(q0.deposit);
  const items = S2.catalog.filter((it: J) => d.items[it.id] > 0).map((it: J) => ({ id: it.id, name: it.name, cf: it.cf, qty: d.items[it.id] }));
  return { d, q, items };
}
// the app's rqKey(): what the office's yes is for, these items at this price
export function rqKeyS(items: { id: string; q: number }[], flights: string, pack: boolean, total: number): string {
  return strHash(canon({ items, flights, pack, total }));
}
export async function requote(org: string, me: J, jobId: string, b: J): Promise<J> {
  const office = me.role === "owner" || me.role === "dispatch";
  const no = (status: number, message: string): J => ({ ok: false, final: true, status, message });
  const [S0, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return no(404, "That job is not available.");
  const crew: string[] = (job.assign && job.assign.crew) || [];
  if (!office && !(me.role === "lead" && crew.indexOf(me.staff) >= 0)) return no(403, "Only the crew lead on this job can make a new quote on it.");
  const S = priceSettings(S0);
  if (optOff(S, "rqCrew")) return no(403, "New quotes on site are switched off (Setup › Options).");
  const rq = b.rq && typeof b.rq === "object" ? b.rq : {};
  const id = String(rq.id || "");
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return no(400, "The new quote didn't come through. Make it again.");
  // sent again after a dropped connection: it's already on the job
  if (job.rq && job.rq.id === id && job.rq.state === "done") return { ok: true, already: true, total: numP((job.quote || {}).total), message: "The new quote is on the job." };
  if (["booked", "active"].indexOf(job.status) < 0 || job.clockAt) return no(409, "This job can't take a new quote now: it has been billed out.");
  const q0 = job.quote || {};
  if (!(q0.kind === "local" || q0.kind === "mileage") || !(numP(q0.cf) > 0)) return no(409, "This job's quote can't be redone on site. The office can change it.");
  if (Math.abs(numP(rq.was) - numP(q0.total)) >= 0.005) return no(409, "The quote on this job changed while the new one was being made. Make the new quote again.");
  // what's moving: items still in Setup, whole numbers
  const rd = rq.d && typeof rq.d === "object" ? rq.d : {};
  if (!Array.isArray(rd.items) || rd.items.length > 400) return no(400, "The items didn't come through. Make the new quote again.");
  const cat: J = {};
  S.catalog.forEach((it: J) => { if (it && it.id) cat[it.id] = it; });
  const items: Record<string, number> = {};
  for (const x of rd.items) {
    if (!x || typeof x !== "object" || typeof x.id !== "string" || !cat[x.id]) continue;   // taken out of Setup meanwhile: not in the price, as in the app
    if (typeof x.q !== "number" || !Number.isInteger(x.q) || x.q < 1 || x.q > 999) return no(400, "An item's count didn't come through. Make the new quote again.");
    items[x.id] = x.q;
  }
  const beds = bedsFor(items, rd.beds, Object.keys(cat).filter((id) => isBedCat(cat[id].cat)), 999);   // the bedrooms (batch 27)
  const fl = rd.flights === "" || rd.flights == null ? 0 : Number(rd.flights);
  if (!Number.isInteger(fl) || fl < 0 || fl > 99) return no(400, "The stairs didn't come through. Make the new quote again.");
  const pack = rd.pack === true;
  // the customer's signature
  const sig = rq.sig && typeof rq.sig === "object" ? rq.sig : {};
  const name = String(sig.name || "").trim().slice(0, 120), img = String(sig.img || "");
  if (!name || img.length > 400000 || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img)) return no(400, "The customer's signature didn't come through. Have them sign again.");
  // the price, worked out again here: it has to be the one the customer signed
  const built = rqBuildS(job, S, { items, flights: fl, pack });
  if (!(built.q.cf > 0)) return no(400, "The new quote has nothing moving.");
  if (Math.abs(built.q.total - numP(rq.quote && rq.quote.total)) >= 0.005) {
    console.error("requote: price differs", jobId, built.q.total, rq.quote && rq.quote.total);
    return no(409, "The new price didn't come out the same at the office. Make the new quote again.");
  }
  const itemsArr = Object.keys(items).sort().map((k) => ({ id: k, q: items[k] }));
  // Options › Office approves new quotes: the office's yes, for these items at this price
  const yes = q0.rqOk && typeof q0.rqOk === "object" && q0.rqOk.id === id ? q0.rqOk : null;
  if (S.opt.rqOffice === true && !office) {
    if (!yes) return no(403, "This new quote needs the office's approval first.");
    if (yes.key !== rqKeyS(itemsArr, built.d.flights, pack, built.q.total) || Math.abs(numP(yes.total) - built.q.total) >= 0.005) return no(409, "This isn't the new quote the office approved. Make it again.");
  }
  const now = Date.now(), by = String((office ? me.staff || rq.by || "Office" : me.staff) || "").slice(0, 60);
  const when = (t: unknown) => (typeof t === "number" && t > 0 && t <= now + 6e4 ? t : now);
  const note = String(rq.note || "").trim().slice(0, 500);
  const changes = (Array.isArray(rq.changes) ? rq.changes : []).filter((c: unknown) => typeof c === "string").slice(0, 60).map((c: string) => c.slice(0, 160));
  const prevOk = job.rq && job.rq.id === id && job.rq.ok && typeof job.rq.ok === "object" ? job.rq.ok : null;
  const ok = yes ? { by: String(yes.by || "").slice(0, 60), ts: numP(yes.ts) || now, ...(prevOk && prevOk.note ? { note: String(prevOk.note).slice(0, 200) } : {}) } : null;
  const nq = built.q, jd = jobD(job), was = JSON.parse(JSON.stringify(q0));
  delete was.rqOk;
  // the quote replaced whole: a key the new one doesn't have (the office's yes) is removed
  const quote: J = {};
  Object.keys(q0).forEach((k) => { if (!(k in nq)) quote[k] = null; });
  Object.assign(quote, nq);
  const hist = (Array.isArray(job.quoteHist) ? job.quoteHist : []).concat([{
    id, ts: now, by, was, wasItems: job.items || [],
    wasD: { items: Object.keys(jd.items).filter((k) => jd.items[k] > 0).sort().map((k) => ({ id: k, q: jd.items[k] })), flights: jd.flights || "", pack: !!jd.pack, hoursOverride: jd.hoursOverride || "" },
    now: nq.total, why: note, changes, sign: { name, img, ts: when(sig.ts) }, ok,
  }]).slice(-10);
  const dNew: J = { items: itemsArr, flights: built.d.flights, pack, hoursOverride: built.d.hoursOverride };
  if (Array.isArray(rd.beds)) dNew.beds = beds;
  const rec: J = {
    id, by, ts: when(rq.ts), was: numP(q0.total), d: dNew, quote: nq, items: built.items, note, changes,
    state: "done", sig: { name, ts: when(sig.ts), by: me.staff || by }, ok, no: null, seen: null, applied: now, refused: null, cancel: null,
  };
  Object.keys(job.rq || {}).forEach((k) => { if (!(k in rec)) rec[k] = null; });
  const ev = "New quote on site by " + (by || "the crew") + ": " + usd(numP(q0.total)) + " → " + usd(nq.total) + ", signed by " + name;
  const saved = await rest("POST", "rpc/doc_patch", { o: org, p: "jobs/" + jobId, patch: { quote, items: built.items, d: dNew, quoteHist: hist, rq: rec, log: { [logKey(now, ev)]: { ts: now, ev } } } });
  if (saved !== true) return { ok: false, message: "The new quote couldn't be saved. Try again." };
  return { ok: true, total: nq.total, message: "The new quote is on the job." };
}

/* ---------- the storage units free for a move into storage (batch 13f, Nov 29). At Finish job the crew lead checks the
   units the move went into, and can tap on one it went into instead. A crew phone reads only the jobs it's on, so it
   asks here which of the company's units are free for the move, worked out as the phones that see every job work
   it out: in Setup › Storage, not in an open storage account, and not held for another move into storage booked
   before this one (a booked, running or finished move holds its units until its account opens, and the first one
   booked keeps a unit). Its own units count as free. ---------- */
const STO_HOLDS = ["booked", "active", "done", "paid"];
async function stoOpenUnits(org: string, me: J, jobId: string): Promise<J> {
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { ok: false, status: 404, message: "That job is not available." };
  const office = me.role === "owner" || me.role === "dispatch";
  if (!office && ((job.assign && job.assign.crew) || []).indexOf(me.staff) < 0) return { ok: false, status: 403, message: "Only the crew on this job can see its storage units." };
  const units: string[] = (S && S.sto && Array.isArray(S.sto.units) ? S.sto.units : []).map((u: J) => (u && typeof u.id === "string" ? u.id : "")).filter(Boolean);
  const base = "docs?select=doc_id,created:data->createdAt,sto:data->d->sto,plan:data->d->stoPlan,stoIn:data->d->stoIn,jobType:data->d->>jobType" +
    "&org_id=eq." + q(org) + "&collection=eq.jobs";
  const [accts, moves] = await Promise.all([
    rest("GET", base + "&data->d->>jobType=eq.storage&data->>status=eq.storage"),
    rest("GET", base + "&data->d->>toSto=eq.true&data->>status=in.(" + STO_HOLDS.join(",") + ")"),
  ]);
  const used: Record<string, true> = {}, held: Record<string, true> = {};
  const ids = (a: unknown): string[] => (Array.isArray(a) ? a.filter((id) => typeof id === "string" && !!id) : []);
  (accts || []).forEach((r: J) => ids(r.sto && r.sto.vaults).forEach((id) => { used[id] = true; }));
  // this move holds units itself: only the moves booked before it keep theirs from it
  const jd = job.d || {}, mine = !!jd.toSto && !jd.jobType && !jd.stoIn && STO_HOLDS.indexOf(job.status) >= 0, t0 = numP(job.createdAt);
  const before = (r: J) => { const t = numP(r.created); return t !== t0 ? t < t0 : String(r.doc_id) < jobId; };
  (moves || []).forEach((r: J) => {
    if (r.doc_id === jobId || r.jobType || r.stoIn || (mine && !before(r))) return;
    ids(r.plan && r.plan.units).forEach((id) => { held[id] = true; });
  });
  return { ok: true, open: units.filter((id) => !used[id] && !held[id]) };
}

async function handleApp(req: Request): Promise<Response> {
  let b: J;
  try { b = await req.json(); } catch { return json({ ok: false, message: "Bad request" }, 400); }
  if (/^cust_/.test(String((b && b.action) || ""))) return handleCust(req, b);   // a customer's own (the customer side)
  const org = String(b.org || ""), jobId = String(b.jobId || "");
  if (!org) return json({ ok: false, message: "Missing company" }, 400);
  const me = await whoIs(req, org);
  if (!me) return json({ ok: false, message: "Sign in again." }, 401);
  const office = me.role === "owner" || me.role === "dispatch";
  try {
    if (b.action === "line") {
      const l = await lineFor(org);
      return json({ ok: true, number: l ? l.phone_number : "", twilio: !!(env("TWILIO_ACCOUNT_SID") && env("TWILIO_AUTH_TOKEN")) });
    }
    if (b.action === "distance") {
      // quotes: the office and the call center (MoveCrew's team, or the company's own)
      if (!office && me.role !== "callcenter" && !(await ccHouse(org, me))) return json({ ok: false, message: "Only the office and the call center build quotes." }, 403);
      return json(await driveDistance(b.from, b.to));
    }
    if (b.action === "shop_distance") {
      // bill-out on a mileage move: from where the truck is now back to this company's own shop (the
      // shop comes from Setup, so the lookup can't be pointed anywhere else)
      if (!office && me.role !== "lead") return json({ ok: false, message: "Crew leads and the office bill out jobs." }, 403);
      const lat = Number(b.lat), lng = Number(b.lng);
      if (!(typeof b.lat === "number" && typeof b.lng === "number" && isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) {
        return json({ ok: false, message: "The phone's location didn't come through." }, 400);
      }
      const shop = String(((await getDoc(org, "org/settings")) || {}).shopAddress || "").trim();
      if (!shop) return json({ ok: false, message: "The shop address isn't in Setup yet." });
      return json(await driveDistance({ lat, lng }, shop));
    }
    if (b.action === "pay_config") return json(await payConfig(org, b));
    if (b.action === "pay_connect") {
      try {
        const out = await payConnect(org, me);
        const st = out.status;
        delete out.status;
        return json(out, typeof st === "number" ? st : 200);
      } catch (e) {
        console.error("pay_connect", e);
        return json({ ok: false, message: stripeTrouble(e) });
      }
    }
    // the company's own Square account (Setup › Payments, the owner)
    const sqActs: Record<string, (o: string, m: J, x: J) => Promise<J>> = {
      pay_sq_connect: (o: string, m: J) => sqConnect(o, m), pay_sq_use: sqUse, pay_sq_disconnect: (o: string, m: J) => sqDisconnect(o, m),
    };
    if (sqActs[b.action]) {
      try {
        const out = await sqActs[b.action](org, me, b);
        const st = out.status;
        delete out.status;
        return json(out, typeof st === "number" ? st : 200);
      } catch (e) {
        console.error(b.action, e);
        return json({ ok: false, message: stripeTrouble(e) });
      }
    }
    if (b.action === "sos") {
      const out = await sosText(org, me, String(b.msgId || ""), String(b.kind || ""), b.now);
      const st = out.status;
      delete out.status;
      return json(out, typeof st === "number" ? st : 200);
    }
    // the membership, and MoveCrew admin (every company; MoveCrew's admins only)
    const member: Record<string, (o: string, m: J, x: J) => Promise<J>> = {
      member_status: memberStatus, member_start: (o: string, m: J) => memberStart(o, m), member_portal: (o: string, m: J) => memberPortal(o, m),
      admin_list: (_o: string, m: J) => adminList(m), admin_set: (_o: string, m: J, x: J) => adminSet(m, x),
      admin_plan: (_o: string, m: J, x: J) => adminPlan(m, x), admin_add: (_o: string, m: J, x: J) => adminAdd(m, x),
      admin_cc_add: (_o: string, m: J, x: J) => adminCcAdd(m, x), admin_cc_remove: (_o: string, m: J, x: J) => adminCcRemove(m, x),
    };
    if (member[b.action]) {
      try {
        const out = await member[b.action](org, me, b);
        const st = out.status;
        delete out.status;
        return json(out, typeof st === "number" ? st : 200);
      } catch (e) {
        console.error(b.action, e);
        return json({ ok: false, message: stripeTrouble(e) });
      }
    }
    if (/^walk_/.test(String(b.action || ""))) {
      const out = await walkApp(org, me, jobId, b);
      const st = out.status;
      delete out.status;
      return json(out, typeof st === "number" ? st : 200);
    }
    // thumbs up from MoveCrew crews for leads, quotes and jobs (batch 25): several jobs at once, so no one job
    if (b.action === "thumbs") {
      const S = await getDoc(org, "org/settings");
      if (!(await salesMay(org, me, S || {}))) return json({ ok: false, message: "Only the office sees thumbs up." }, 403);
      if (!optOn(S || {}, "thumbs")) return json({ ok: true, thumbs: {} });
      return json(await thumbsFor(org, b.jobIds));
    }
    const pay: Record<string, (o: string, m: J, j: string, x: J) => Promise<J>> = {
      pay_link: payLink, pay_intent: payIntent, pay_saved: paySaved, pay_check: payCheck, pay_refund: payRefund, pay_auto: payAuto,
      pay_forget: (o: string, m: J, _j: string, x: J) => payForget(o, m, x),
      // tap to pay (batch 15b): the phone's reader signing in (no job), each payment, and calling one off
      pay_tap_token: (o: string, m: J, _j: string, x: J) => payTapToken(o, m, x), pay_tap: payTap, pay_tap_cancel: payTapCancel,
    };
    if (b.action !== "pay_forget" && b.action !== "pay_tap_token" && !/^[A-Za-z0-9_-]{1,40}$/.test(jobId)) return json({ ok: false, message: "Missing job" }, 400);
    if (pay[b.action]) {
      try {
        const out = await pay[b.action](org, me, jobId, b);
        const st = out.status;
        delete out.status;
        return json(out, typeof st === "number" ? st : 200);
      } catch (e) {
        console.error(b.action, e);
        return json({ ok: false, message: stripeTrouble(e) });
      }
    }
    if (b.action === "requote") {
      const out = await requote(org, me, jobId, b);
      const st = out.status;
      delete out.status;
      return json(out, typeof st === "number" ? st : 200);
    }
    if (b.action === "sto_open") {
      const out = await stoOpenUnits(org, me, jobId);
      const st = out.status;
      delete out.status;
      return json(out, typeof st === "number" ? st : 200);
    }
    if (b.action === "job") {
      if (!office) return json({ ok: false, message: "Only the owner and dispatch schedule crews." }, 403);
      return json(await checkJob(org, jobId, req.headers.get("origin")));
    }
    if (b.action === "quote_text" || b.action === "sales_text") {
      const out = await (b.action === "quote_text" ? quoteText : salesText)(org, me, jobId, b);
      const st = out.status;
      delete out.status;
      return json(out, typeof st === "number" ? st : 200);
    }
    if (b.action === "invite_app") {
      if (!office) return json({ ok: false, message: "Only the owner and dispatch text customers the app." }, 403);
      return json(await custInvite(org, me, jobId, b.url));
    }
    if (b.action === "forms") return json(await checkForms(org, jobId));
    if (b.action === "short") return json(await checkShort(org, jobId));
    if (b.action === "call") return json(await startCall(org, me, jobId));
    if (b.action === "eta") return json(await sendEta(org, me, jobId, b.minutes));
    if (b.action === "remind") {
      if (!office) return json({ ok: false, message: "Only the owner and dispatch send reminders." }, 403);
      return json(await remindJob(org, jobId, req.headers.get("origin")));
    }
    return json({ ok: false, message: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ ok: false, message: "Something went wrong on the server." }, 500);
  }
}

/* ---------- the customer side (Oct 28) ----------
   Richie: "I want there to be a customer side as well . Where they have a profile . Then they can have the app on there
   phone if they would like and pay with google pay"; "They open the app and sign in with their gmail . Their move will
   already be link to their gmail".
   A customer signs in to the MoveCrew app with the email on their move (Google, or a code by email). They are none of a
   company's people, so nothing of theirs goes through the members table or the docs rules: this is their only way in.
   Who they are comes from their sign-in (a confirmed email); their moves are the jobs with that email, in any company
   (custJobs); what they see of each is a customer's copy (custCopy, the same as the app's custMoveOf: never the crew's
   pay, the costs, the notes or the activity). What they can do: book an open quote (Options › Customers book their own
   quote), sign the forms marked to sign ahead, pay what's owed now (the deposit, or the bill once the move is done)
   with a tip for the crew, on the company's Stripe page (Google Pay, Apple Pay or a card), say the app took them to the
   review page, and keep their name and phone on their moves up to date.
   A tip rides on the same payment, apart from the bill: the payment says how much (metadata tally_tip), the ledger
   keeps it in its source ("cust;tip=<cents>"), and the job's entry carries it as `tip`. Refunds and disputes come off
   the bill's part first, then the tip's (an rt_ line). */
export const CUST_BY = "customer (app)";
const CUST_OPEN = ["lead", "quoted", "booked", "active"];
const CUST_SEEN = ["lead", "quoted", "booked", "active", "done", "paid", "storage"];
const CUST_PAGES_PER_HOUR = 12;
// an email the way it signs in: a Gmail address is the same mailbox with or without dots or a +tag (the app's emailKey)
export function emailKey(e: unknown): string {
  const s = String(e || "").trim().toLowerCase(), at = s.lastIndexOf("@");
  if (at < 1 || at >= s.length - 1 || /\s/.test(s)) return "";
  let u = s.slice(0, at), h = s.slice(at + 1);
  if (h === "gmail.com" || h === "googlemail.com") { u = u.split("+")[0].replace(/\./g, ""); h = "gmail.com"; }
  return u ? u + "@" + h : "";
}
// who is asking: someone signed in with a confirmed email ({uid, email, key, name, phone}), or null
async function custUser(req: Request): Promise<J> {
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  const r = await fetch(env("SUPABASE_URL").replace(/\/+$/, "") + "/auth/v1/user", { headers: { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), Authorization: auth } });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  if (!u || !u.id || !u.email || !(u.email_confirmed_at || u.confirmed_at)) return null;
  const key = emailKey(u.email);
  if (!key) return null;
  const m = u.user_metadata || {};
  return { uid: String(u.id), email: String(u.email), key, name: String(m.name || m.full_name || "").slice(0, 120), phone: String(m.phone || "").slice(0, 40) };
}
// PostgREST's ilike takes * for any run of characters: the email as it is, or for Gmail its letters with anything
// between them (dots, a +tag); each match is then checked exactly (emailKey)
export function custPatterns(key: string): string[] {
  const at = key.lastIndexOf("@"), u = key.slice(0, at), h = key.slice(at + 1), safe = (s: string) => s.replace(/[*,()"\\]/g, "");
  if (h === "gmail.com") { const loose = u.split("").map(safe).join("*") + "*"; return [loose + "@gmail.com", loose + "@googlemail.com"]; }
  return [safe(key)];
}
// the moves with this customer's email, in every company: [{org, id, job, at}]
export async function custJobs(key: string): Promise<J[]> {
  const out: J[] = [], seen = new Set<string>();
  for (const p of custPatterns(key)) {
    const rows = (await rest("GET", "docs?select=org_id,doc_id,data,updated_at&collection=eq.jobs&data->d->>email=ilike." + q(p) + "&limit=200")) || [];
    for (const r of rows) {
      const j = r.data || {}, k = r.org_id + "/" + r.doc_id;
      if (seen.has(k) || emailKey(j.d && j.d.email) !== key || CUST_SEEN.indexOf(j.status) < 0) continue;
      seen.add(k);
      out.push({ org: r.org_id, id: r.doc_id, job: j, at: r.updated_at });
    }
  }
  return out;
}
function custReviewUrl(S: J): string { const u = String((S && S.reviewUrl) || "").trim(); return /^https:\/\/[^\s<>"']+$/.test(u) ? u : ""; }
function ownerPhone(S: J): string { const ow = ((S && S.office) || []).find((o: J) => o && o.kind === "owner"); return ow ? String(contacts(S)[ow.name] || "") : ""; }
// a customer's copy of a move (the app's custMoveOf); paidC: what's paid, from the job and the ledger
// the price's last day (Sales, batch 5, Nov 17): a quote saved while Rate card › Quotes are good for (days) is set keeps it
// as quote.until; an open quote's only
export function quoteUntilOf(job: J): string {
  const u = String((job && job.quote && job.quote.until) || "");
  return /^\d{4}-\d{2}-\d{2}$/.test(u) && !!job && (job.status === "lead" || job.status === "quoted") ? u : "";
}
// a walk-through call set from Sales (batch 6, Nov 17), for her copy: while the lead is open and it isn't done
export function custSurvey(job: J, org?: string): J | null {
  const s = job && job.survey;
  if (!s || typeof s !== "object" || !(Number(s.at) > 0) || s.done || !(job.status === "lead" || job.status === "quoted")) return null;
  const out: J = { at: Number(s.at), kind: s.kind === "voice" ? "voice" : "video", who: String(s.who || "").split(" ")[0] };
  // a video walk-through's link (batch 7): the customer joins from their app too
  if (out.kind === "video" && org && typeof s.room === "string" && WALK_ROOM_RE.test(s.room) && job.id) out.w = org + "." + job.id + "." + s.room;
  return out;
}
// the kind of job (batch 9, Nov 21): '' a move, 'labor' (loading or unloading, d.laborKind) or 'packing'; and a job
// billed on an invoice with terms (d.invoice, d.terms in days, 30 when not set; job.inv = {no, at} once it's done)
const addDaysIso = (s: string, n: number) => { const t = new Date(s + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export function custKind(job: J): J {
  const d = (job && job.d) || {}, jt = d.jobType === "labor" || d.jobType === "packing" ? String(d.jobType) : "";
  const terms = d.terms === "" || d.terms == null ? 30 : Math.max(0, parseInt(String(d.terms), 10) || 0), at = String((job && job.inv && job.inv.at) || "");
  return { type: jt, labor: jt === "labor" ? (d.laborKind === "load" || d.laborKind === "unload" ? String(d.laborKind) : "both") : "",
    inv: d.invoice ? { no: Number(job.inv && job.inv.no) || 0, due: /^\d{4}-\d{2}-\d{2}$/.test(at) ? addDaysIso(at, terms) : "", terms } : null };
}
// Long-distance moves (batch 12, Nov 22): the customer's copy (ldInfo), and what's due at delivery on a non-binding one:
// at most 110% of the estimate plus what was added on the job (the bill-by-weight line not counted); the rest is billed
// 30 days after delivery. In cents, the same as the app's ldNow and ldNowDue.
const US_ST = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");
export function addrState(a: unknown): string {
  const s = String(a || "").toUpperCase();
  let m = s.match(/\b([A-Z]{2})\b\s*,?\s*(\d{5}(-\d{4})?)?\s*(,\s*(USA|US|UNITED STATES))?\s*$/);
  if (m && US_ST.indexOf(m[1]) >= 0) return m[1];
  const re = /\b([A-Z]{2})\s+\d{5}\b/g;
  let last = "";
  while ((m = re.exec(s))) if (US_ST.indexOf(m[1]) >= 0) last = m[1];
  return last;
}
function ldNb(job: J): boolean { const qt = job.quote || {}; return qt.kind === "long" && !qt.flat && !(qt.ld && qt.ld.est === "b"); }
export function ldCapC(job: J): number | null {
  if (!ldNb(job)) return null;
  const mats = r2(vals(job.materials).reduce((a: number, m: J) => a + (m && m.price != null ? (Number(m.qty) || 0) * (Number(m.price) || 0) : 0), 0));
  const ex = vals(job.extras).filter((e: J) => e && e.id !== "weight").reduce((a: number, e: J) => a + (Number(e && e.amt) || 0), 0);
  return Math.round(r2((Number(job.quote.total) || 0) * 1.1 + ex + mats) * 100);
}
export function ldNowC(job: J, owedC: number, paidC: number): number {
  const cap = ldCapC(job);
  if (cap == null || owedC + paidC <= cap) return owedC;
  const now = Math.min(owedC, cap - paidC);
  return now > 0 ? now : owedC;
}
function custLd(S: J, job: J): J | null {
  const qt = job.quote || {};
  if (qt.kind !== "long") return null;
  const L = qt.ld || {}, d = job.d || {}, ld = d.ld && typeof d.ld === "object" ? d.ld : {}, w = job.wt || {};
  const a = addrState(d.from), b = addrState(d.to), inter = ld.inter === true || ld.inter === false ? ld.inter : !!(a && b && a !== b);
  return { est: L.est === "b" ? "b" : "nb", w0: String(ld.w0 || ""), w1: String(ld.w1 || ""), day: String(ld.day || ""), lbs: Number(L.lbs) || 0,
    net: Number(w.net) > 0 ? Math.round(Number(w.net)) : 0, cap: r2(L.cap), inter, usdot: String((S && S.usdot) || ""), mc: String((S && S.mcNo) || "") };
}
// Storage (batch 13, Nov 22): a customer's things in the company's warehouse are a storage account, a job with
// d.jobType "storage" and status "storage" while they're in it (then "done" or "paid"). The warehouse has units
// (S.sto.units [{id, name "Unit #3", size, rate $ a month}]); d.sto has the account's units (vaults: their ids), each
// one's price from the day it went in (prices), the rate an account from before unit prices pays for each, and the
// first bill (the bills come on that day of each month, the 28th at the latest); each month's bill is an extra
// "sm_<date>". The customer's copy (sto) is the app's stoCustInfo.
export function stoIsC(job: J): boolean { return !!(job && job.d && job.d.jobType === "storage"); }
const STO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function stoDateKC(start: string, k: number): string {
  if (!k) return start;
  const m = Number(start.slice(5, 7)) - 1 + k, y = Number(start.slice(0, 4)) + Math.floor(m / 12), p = (n: number) => (n < 10 ? "0" : "") + n;
  return y + "-" + p((m % 12) + 1) + "-" + p(Math.min(28, Number(start.slice(8, 10))));
}
export function stoNextC(start: string, after: string): string {
  if (!STO_DAY_RE.test(start || "")) return "";
  for (let k = 0; k < 1200; k++) { const dt = stoDateKC(start, k); if (dt > after) return dt; }
  return "";
}
export function custSto(S: J, job: J): J | null {
  if (!stoIsC(job)) return null;
  const s = (job.d && job.d.sto) || {}, units: J[] = S && S.sto && Array.isArray(S.sto.units) ? S.sto.units : [];
  const vaults: string[] = Array.isArray(s.vaults) ? s.vaults.map(String) : [], rate = r2(s.rate), start = String(s.start || ""), open = job.status === "storage";
  const unitOf = (id: string): J => units.find((x: J) => x && x.id === id) || null;
  // the first version's "Vault 3" is "Unit #3" (Richie, Nov 22: "Stop calling them vaults and call them units")
  const name = (id: string) => { const u = unitOf(id); if (!u) return "A removed unit"; const n = String(u.name || "Unit"), m = /^Vault (\d+)$/.exec(n); return m && u.id === "v" + m[1] ? "Unit #" + m[1] : n; };
  // what a unit costs them a month: its price from the day it went in; an account from before unit prices pays its
  // rate; else the unit's price now (the app's stoPriceOf)
  const prices: J = s.prices && typeof s.prices === "object" ? s.prices : {};
  const price = (id: string) => { const p = prices[id]; if (p != null && p !== "") return r2(p); if (rate > 0) return rate; const u = unitOf(id); if (!u) return 0; const dflt = S.sto.rate != null && S.sto.rate !== "" ? S.sto.rate : 150; return r2(u.rate != null && u.rate !== "" ? u.rate : dflt); };
  const addr = String((S && S.sto && S.sto.addr) || "").trim() || String((S && S.shopAddress) || "").trim();
  const bills = vals(job.extras).filter((e: J) => e && /^sm_\d{4}-\d{2}-\d{2}$/.test(String(e.id || ""))).sort((a: J, b: J) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((e: J) => ({ from: String((e.sto && e.sto.from) || String(e.id).slice(3)), to: String((e.sto && e.sto.to) || ""), amt: r2(e.amt) }));
  return { since: String(s.since || start), start, day: Math.min(28, Number(start.slice(8, 10)) || 0), n: vaults.length, names: vaults.map(name).join(", "), rate,
    monthly: r2(vaults.reduce((a: number, id: string) => a + price(id), 0)), next: open ? stoNextC(start, today()) : "", out: String(s.out || ""), addr,
    units: vaults.map((id: string) => ({ name: name(id), size: String((unitOf(id) || {}).size || ""), price: price(id) })), bills,
    // autopay (batch 15): the card on file that pays each bill
    autopay: s.autopay && s.autopay.vault ? { label: String(s.autopay.label || "Your card on file").slice(0, 60) } : null };
}
// A move into storage (batch 13d, Nov 22): a move with d.toSto ends at the warehouse, and d.stoPlan {units, prices}
// is the units it goes into, each at the price it was quoted at. Until its storage account opens (d.stoIn), the
// customer sees them on the move: the app's stoPlanCust.
export function custStoPlan(S: J, job: J): J | null {
  const d = (job && job.d) || {};
  if (!d.toSto || stoIsC(job) || d.jobType === "labor" || d.jobType === "packing" || d.stoIn || job.status === "lost") return null;
  const p = d.stoPlan || {}, ids: string[] = Array.isArray(p.units) ? p.units.filter((x: J) => typeof x === "string" && x) : [];
  if (!ids.length) return null;
  const units: J[] = S && S.sto && Array.isArray(S.sto.units) ? S.sto.units : [], prices: J = p.prices && typeof p.prices === "object" ? p.prices : {};
  const unitOf = (id: string): J => units.find((x: J) => x && x.id === id) || null;
  const name = (id: string) => { const u = unitOf(id); if (!u) return "A removed unit"; const n = String(u.name || "Unit"), m = /^Vault (\d+)$/.exec(n); return m && u.id === "v" + m[1] ? "Unit #" + m[1] : n; };
  const list = ids.map((id: string) => { const u = unitOf(id), x = prices[id]; return { name: name(id), size: String((u && u.size) || ""), price: r2(x != null && x !== "" ? x : u ? u.rate : 0) }; });
  const addr = String((S && S.sto && S.sto.addr) || "").trim() || String((S && S.shopAddress) || "").trim();
  return { units: list, monthly: r2(list.reduce((a: number, u: J) => a + u.price, 0)), addr };
}
export function custCopy(org: string, S: J, job: J, o: { company: string; phone: string; paidC: number; pages?: Record<string, string> }): J {
  const d = job.d || {}, qt = job.quote || {}, c = job.cust || {}, crew: string[] = (job.assign && job.assign.crew) || [], kind = custKind(job);
  const totalC = jobTotalCents(job), dueC = Math.max(0, totalC - o.paidC);
  const depC = job.status === "booked" && !(d.moveDate && String(d.moveDate) < today()) ? Math.max(0, cents(qt.deposit) - o.paidC) : 0;
  const signed = vals(job.signed).filter((x: J) => x && !x.waived), crewF = custCrewOf(S, job);
  const forms = stoIsC(job) ? [] : (crewF ? [crewF] : []).concat(optOff(S, "forms") ? [] : ((S && S.forms) || []).filter((f: J) => f && f.required).map((f: J) => {
    const sg = signed.find((x: J) => x.formId === f.id), text = f.kind === "text";
    return { id: String(f.id), title: String(f.title || ""), kind: text ? "text" : "pages", text: text ? String(f.text || "") : "",
      pages: text ? [] : (f.pageIds || []).map((id: string) => (o.pages && o.pages[id]) || ""), ahead: !!f.ahead,
      signed: sg ? { name: String(sg.name || ""), ts: Number(sg.ts) || 0, ahead: !!sg.ahead } : null };
  }));
  const pays = vals(job.payments).filter((p: J) => p && (p.stripe ? counts(p.live) : cents(p.amt) > 0 || Number(p.tip) > 0))
    .map((p: J) => ({ amt: r2(p.amt), tip: r2(p.tip), fee: r2(p.fee), method: String(p.method || ""), date: String(p.date || ""), ts: Number(p.ts) || 0 }));
  return {
    id: String(job.id || ""), org, company: o.company, phone: o.phone, status: job.status, test: !!job.test,
    type: kind.type, labor: kind.labor, inv: kind.inv,
    d: { name: String(d.name || ""), phone: String(d.phone || ""), email: String(d.email || ""), moveDate: String(d.moveDate || ""), time: String(d.time || ""), from: String(d.from || ""), to: String(d.to || ""),
      // a move over more than one day (batch 10): the days after the first
      days: (Array.isArray(d.days) ? d.days : []).filter((x: J) => x && /^\d{4}-\d{2}-\d{2}$/.test(String(x.date || ""))).map((x: J) => ({ date: String(x.date), time: String(x.time || "") })) },
    quote: { lines: (Array.isArray(qt.lines) ? qt.lines : []).map((l: J) => ({ label: String((l && l.label) || ""), amt: r2(l && l.amt) })),
      val: qt.val && typeof qt.val === "object" ? { kind: qt.val.kind === "full" ? "full" : "basic", declared: r2(qt.val.declared), ded: r2(qt.val.ded) } : null, total: r2(qt.total),
      nte: !qt.flat && qt.capNte !== false ? r2(qt.nte) : 0, deposit: r2(qt.deposit), crew: Number(qt.crew) || 0, hours: Number(qt.hours) || 0, trucks: qt.nTrucks === 0 ? 0 : Number(qt.nTrucks) || 1, flat: !!qt.flat, until: quoteUntilOf(job) },
    items: (Array.isArray(job.items) ? job.items : []).map((it: J) => ({ name: String((it && it.name) || ""), qty: Number(it && it.qty) || 0 })),
    beds: custBeds(S, job),
    bill: { total: totalC / 100, paid: o.paidC / 100, due: dueC / 100, deposit: depC / 100, now: ldNowC(job, dueC, o.paidC) / 100 },
    // a long-distance move (batch 12): the window or the delivery day, the estimate, the weight
    ldInfo: custLd(S, job),
    // a storage account (batch 13): the vaults, a month, the bills, the next one
    sto: custSto(S, job),
    // a move into storage, before it goes in (batch 13d): its units and a month
    stoPlan: custStoPlan(S, job),
    pays, forms,
    day: { startedAt: Number(job.startedAt) || 0, eta: (job.eta && Number(job.eta.at)) || 0, phases: job.phases && typeof job.phases === "object" ? job.phases : {}, finishedAt: Number(job.finishedAt) || 0 },
    crew: { lead: String(leadOf(S, job)).split(" ")[0], n: crew.length },
    tips: !optOff(S, "custTips"), book: !optOff(S, "custBook"),
    // the card fee or the cash discount (batch 20c): which one the company uses, and its percent
    payTerms: { fee: optOn(S, "cardFee") ? cardFeePctS(S) : 0, disc: optOn(S, "cashDisc") && !optOn(S, "cardFee") ? cashDiscPctS(S) : 0 },
    // damage claims (batch 11): whether they can report one, and theirs with where it stands
    claimsOn: !optOff(S, "claims"),
    claims: vals(job.claims).filter((x: J) => x && x.id).sort((a: J, b: J) => (Number(a.at) || 0) - (Number(b.at) || 0))
      .map((x: J) => ({ item: String(x.item || ""), what: String(x.what || ""), amt: r2(x.amt), status: String(x.status || "open"), paid: r2(x.paid), at: Number(x.at) || 0 })), review: custReviewUrl(S), reviewed: !!c.reviewAt, bookedBy: c.bookedAt ? "customer" : "",
    survey: custSurvey(job, org),
    req: job.req && typeof job.req === "object" ? { from: String(job.req.from || ""), to: String(job.req.to || ""), at: Number(job.req.at) || 0, note: String(job.req.note || ""), quoted: !!job.req.quotedAt } : null,
  };
}
const mapOf = (m: J): J => (m && typeof m === "object" && !Array.isArray(m) ? m : {});
function addLog(job: J, ts: number, ev: string): void { job.log = mapOf(job.log); job.log[logKey(ts, ev)] = { ts, ev }; }
async function custList(user: J): Promise<J> {
  const found = await custJobs(user.key), byOrg: Record<string, J[]> = {}, moves: J[] = [], companies: J[] = [];
  found.forEach((x) => { (byOrg[x.org] = byOrg[x.org] || []).push(x); });
  for (const org of Object.keys(byOrg)) {
    const [S0, orgRow, line] = await Promise.all([getDoc(org, "org/settings"), rest("GET", "orgs?select=name&id=eq." + q(org) + "&limit=1"), lineFor(org).catch(() => null)]);
    const S = S0 || {}, company = String(S.company || (orgRow && orgRow[0] && orgRow[0].name) || "Your mover");
    const phone = line ? String(line.phone_number || "") : ownerPhone(S);
    // the pages of forms to sign ahead, for a move that's booked
    const need = new Set<string>();
    if (byOrg[org].some((x) => x.job.status === "booked")) {
      (S.forms || []).forEach((f: J) => { if (f && f.required && f.ahead && f.kind !== "text") (f.pageIds || []).forEach((id: string) => { if (/^[A-Za-z0-9_-]{1,40}$/.test(id)) need.add(id); }); });
    }
    const pages: Record<string, string> = {};
    if (need.size) {
      const rows = (await rest("GET", "docs?select=doc_id,data&org_id=eq." + q(org) + "&collection=eq.formpages&doc_id=in.(" + Array.from(need).join(",") + ")")) || [];
      rows.forEach((r: J) => { pages[r.doc_id] = String((r.data && r.data.data) || ""); });
    }
    for (const x of byOrg[org]) {
      const paidC = paidWithLedger(x.job, await ledgerFor(org, x.id));
      moves.push(custCopy(org, S, { ...x.job, id: x.job.id || x.id }, { company, phone, paidC, pages }));
    }
    companies.push({ org, name: company, phone, others: optOn(S, "suggestOthers"), catalog: priceSettings(S).catalog.map((i: J) => ({ id: String(i.id), name: String(i.name || ""), cat: String(i.cat || "Other") })) });
  }
  return { ok: true, email: user.email, name: user.name, phone: user.phone, moves, companies };
}
/* Book another move (Richie, Nov 7: "the customer should see who their moving service was done by and should have a way
   to book another move . Then they can enter their items and summit to the company . The date can just be the range of
   days they can move . Then the company can contact them back to confirm the booking"). From one of their moves with a
   company, a customer asks that company for another: the addresses, the days they can move, what's moving (the
   company's own items), a note, their name and phone. It goes in as a lead (req: {at, by, key, from, to, note}), priced
   the way the app prices it (the office makes the real quote when they call back), and the office is texted. */
const CUST_REQ_PER_DAY = 3;
const isoDay = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && !isNaN(Date.parse(String(s) + "T00:00:00Z"));
const dayGap = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
export async function custRequest(user: J, org: string, jobId: string, b: J): Promise<J> {
  const c = await custJob(user, org, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  // or a mover the app suggested near their new home (batch 25): only one that asked to be suggested
  const dest = b.to_org && String(b.to_org) !== org && /^[0-9a-f-]{36}$/i.test(String(b.to_org)) ? String(b.to_org) : org;
  let S0 = c.S;
  if (dest !== org) {
    const S2 = await getDoc(dest, "org/settings");
    if (!S2 || !optOn(S2, "suggestMe")) return { ok: false, message: "That mover isn't taking requests in the app right now." };
    S0 = S2;
  }
  const S = priceSettings(S0), co = company(S0), near = dest !== org, found = near && String(b.via || "") === "search";   // found = Find another mover (batch 26)
  const line1 = (v: unknown, n: number) => String(v || "").trim().replace(/\s+/g, " ").slice(0, n);
  const from = line1(b.from, 200), to = line1(b.to, 200), name = line1(b.name, 120), phone = line1(b.phone, 40), note = String(b.note || "").trim().slice(0, 600);
  const d1 = String(b.d1 || ""), d2 = String(b.d2 || "") || d1, t = today();
  if (!from) return { ok: false, message: "Put in the pickup address." };
  if (!to) return { ok: false, message: "Put in the drop-off address." };
  if (!isoDay(d1) || !isoDay(d2)) return { ok: false, message: "Pick the days you can move." };
  if (d1 < t) return { ok: false, message: "The first day can't be in the past." };
  if (d2 < d1) return { ok: false, message: "The last day comes after the first." };
  if (dayGap(d1, d2) > 90) return { ok: false, message: "Pick days within three months of each other." };
  if (dayGap(t, d1) > 365) return { ok: false, message: "Pick days within the next year." };
  // what's moving: the company's own items only, 1 to 99 of each
  const ids = new Set(S.catalog.map((i: J) => String(i.id))), items: Record<string, number> = {};
  const raw = b.items && typeof b.items === "object" && !Array.isArray(b.items) ? b.items : {};
  for (const k of Object.keys(raw).slice(0, 200)) {
    const n = Math.floor(Number(raw[k]) || 0);
    if (ids.has(k) && n > 0) items[k] = Math.min(99, n);
  }
  if (!Object.keys(items).length) return { ok: false, message: "Tap + on at least one thing that's moving." };
  // each bedroom (batch 27): the company's Bedroom items that are moving
  const beds = bedsFor(items, b.beds, S.catalog.filter((i: J) => i && isBedCat(i.cat)).map((i: J) => String(i.id)));
  if (!name) return { ok: false, message: "Put in your name." };
  if (last10(phone).length < 10) return { ok: false, message: "Put in a phone number they can reach you at." };
  // a few a day, so a stuck button doesn't flood the office
  const since = String(Date.now() - 864e5);
  const lately = (await rest("GET", "docs?select=doc_id&org_id=eq." + q(dest) + "&collection=eq.jobs&data->req->>key=eq." + q(user.key) + "&data->req->>at=gte." + q(since) + "&limit=" + (CUST_REQ_PER_DAY + 1))) || [];
  if (lately.length >= CUST_REQ_PER_DAY) return { ok: false, message: co + " has your requests from today. They'll call or text you." };
  const ts = Date.now(), id = "r" + randToken() + randToken().slice(0, 4), d0 = c.job.d || {};
  const d: J = { name, phone, email: String(d0.email || user.email || ""), source: near ? "MoveCrew customer app" : "Customer app", moveDate: "", time: "", from, to, miles: "", milesOut: "", milesBack: "",
    flights: "", pack: false, crew: "", truckId: "", hoursOverride: "", discount: "", notes: note ? "From the customer: " + note : "", custom: {}, items, moveKind: "" };
  if (beds.length) d.beds = beds;
  const quote = priceCalc(d, S);
  const job: J = {
    id, status: "lead", createdAt: ts, d: { ...d, items: Object.keys(items).map((k) => ({ id: k, q: items[k] })) }, quote,
    items: S.catalog.filter((i: J) => items[i.id] > 0).map((i: J) => ({ id: i.id, name: i.name, cf: i.cf, qty: items[i.id] })),
    assign: { truckId: "", crew: [] }, tally: {}, payments: {}, signed: {}, extras: {}, crewNotes: {}, photos: {}, materials: {}, costs: {},
    req: { at: ts, by: "customer", key: user.key, from: d1, to: d2, note }, log: {},
  };
  const range = fmtDay(d1) + (d2 !== d1 ? " to " + fmtDay(d2) : "");
  addLog(job, ts, (found ? "Move request from MoveCrew’s customer app (they found you in a search)" : near ? "Move request from MoveCrew’s customer app (they moved near you)" : "Move request from the customer app") + ": can move " + range);
  if (c.job.test) job.test = true;
  await rest("POST", "docs", { org_id: dest, path: "jobs/" + id, collection: "jobs", doc_id: id, data: job, updated_at: nowIso() });
  // the office hears it, when the company line is set up
  try {
    const line = await lineFor(dest);
    if (line && !job.test && alertOn(S0, "custReq")) {
      for (const n of ringNames(S0)) {
        await sendText({ org: dest, line, jobId: id, purpose: "custreq", staff: n, to: contacts(S0)[n],
          body: co + ": " + gsm(name) + (found ? " found you in MoveCrew's customer app and asked for a move" : near ? " found you in MoveCrew's customer app (they just moved near you) and asked for a move" : " asked for another move in the customer app") +
            ", any day " + range + ". Call them at " + phone + " to set it up in MoveCrew." });
      }
    }
  } catch (e) { console.error("custreq text", e); }
  return { ok: true, jobId: id };
}
/* ---------- movers near the new home (batch 25, Dec 16) ----------
   Richie: "That app suggest a new company in the area of the new house". For a customer's finished move, when the new
   home is farther from the company's shop than Options › Show customers other MoveCrew movers says (suggestMi, 25
   to start; the quote's drive back to the shop, else a straight line, else the move's miles), up to three MoveCrew
   companies within 60 mi of the new home, from the ones that asked to be suggested (Options › Suggest us to customers
   moving near us, off to start), nearest first. The app sends where the new home is (its geocode); test companies are
   suggested only to a test company's customers. */
const NEAR_MI = 60;
export function geoMi(a: J, b: J): number {
  const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dn = (b.lon - a.lon) * r;
  const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dn / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
export function geoOf(g: J): J | null {
  if (!g || typeof g !== "object") return null;
  const lat = Number(g.lat), lon = Number(g.lon);
  return isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0) ? { lat, lon } : null;
}
export async function custNear(user: J, org: string, jobId: string, b: J): Promise<J> {
  const c = await custJob(user, org, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  const S = c.S || {}, job = c.job, d = job.d || {};
  if (!optOn(S, "suggestOthers") || ["done", "paid"].indexOf(job.status) < 0) return { ok: true, far: false, near: [] };
  const home = geoOf({ lat: b.lat, lon: b.lon }), shop = geoOf(S.shopGeo);
  const back = numP(d.milesBack), lim = numP(S.suggestMi) > 0 ? numP(S.suggestMi) : 25;
  const away = back > 0 ? back : shop && home ? geoMi(shop, home) : numP(d.miles);
  if (!(away > lim)) return { ok: true, far: false, near: [] };
  if (!home) return { ok: true, far: true, near: [] };
  const rows = (await rest("GET", "docs?select=org_id,data&path=eq." + q("org/settings") + "&data->opt->>suggestMe=eq.true&limit=500")) || [];
  const cands: J[] = [];
  for (const r of rows) {
    if (!r || r.org_id === org) continue;
    const S2 = r.data || {}, g = geoOf(S2.shopGeo);
    if (!g) continue;
    const mi = geoMi(home, g);
    if (mi <= NEAR_MI) cands.push({ org: r.org_id, S: S2, mi });
  }
  cands.sort((x, y) => x.mi - y.mi);
  const isTest = async (o: string) => { try { return !!(await dealOf(o)).is_test; } catch (_e) { return false; } };
  const near: J[] = [];
  let mineTest: boolean | null = job.test ? true : null;
  for (const x of cands) {
    if (near.length >= 3) break;
    if (await isTest(x.org)) {
      if (mineTest === null) mineTest = await isTest(org);
      if (!mineTest) continue;
    }
    const [orgRow, line] = await Promise.all([rest("GET", "orgs?select=name&id=eq." + q(x.org) + "&limit=1"), lineFor(x.org).catch(() => null)]);
    near.push(moverCard(x, orgRow, line));
  }
  return { ok: true, far: true, near };
}
// what the customer app shows of a listed mover: name, phone (the company line, else the owner's), miles, town, its items
function shopAddrOf(S: J): string { return String(S.shopAddress || (S.shopGeo && S.shopGeo.addr) || ""); }
export function townOfAddr(addr: string): string {
  const p = String(addr || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (p.length >= 3) return p[p.length - 2];
  if (p.length === 2) return /^[A-Za-z]{2}(\s+\d{5}(-\d{4})?)?$/.test(p[1]) ? p[0] : p[1];
  return "";
}
function moverCard(x: J, orgRow: J, line: J): J {
  return {
    org: x.org, name: String(x.S.company || (orgRow && orgRow[0] && orgRow[0].name) || "A mover near you"),
    phone: line ? String(line.phone_number || "") : ownerPhone(x.S), miles: x.mi == null ? null : Math.max(1, Math.round(x.mi)), town: townOfAddr(shopAddrOf(x.S)),
    catalog: priceSettings(x.S).catalog.map((i: J) => ({ id: String(i.id), name: String(i.name || ""), cat: String(i.cat || "Other") })),
  };
}
/* ---------- Find another mover (batch 26, Dec 16) ----------
   Richie: "During the box a new move process should have a option to search new companies". In Book another move, a
   customer of a company that shows customers other movers (Options › Show customers other MoveCrew movers) can look
   for another MoveCrew mover: with no words, the listed movers within 60 mi of the pickup (the app sends where it is),
   nearest first; with words, the listed movers whose name or shop address has them, anywhere, nearest first. Only
   companies that asked to be listed (Options › Suggest us to customers moving near us) and have a shop location; never
   their own company; test companies only for a test company's customers; ten at most. */
export async function custMovers(user: J, org: string, jobId: string, b: J): Promise<J> {
  const c = await custJob(user, org, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  const S = c.S || {}, job = c.job;
  if (!optOn(S, "suggestOthers")) return { ok: true, off: true, movers: [] };
  const at = geoOf({ lat: b.lat, lon: b.lon });
  const words = String(b.q || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 60);
  if (!at && !words) return { ok: true, movers: [] };
  const rows = (await rest("GET", "docs?select=org_id,data&path=eq." + q("org/settings") + "&data->opt->>suggestMe=eq.true&limit=500")) || [];
  const cands: J[] = [];
  for (const r of rows) {
    if (!r || r.org_id === org) continue;
    const S2 = r.data || {}, g = geoOf(S2.shopGeo);
    if (!g) continue;
    const mi = at ? geoMi(at, g) : null;
    if (words) {
      if (String(S2.company || "").toLowerCase().indexOf(words) < 0 && shopAddrOf(S2).toLowerCase().indexOf(words) < 0) continue;
    } else if (mi === null || mi > NEAR_MI) continue;
    cands.push({ org: r.org_id, S: S2, mi });
  }
  cands.sort((x, y) => (x.mi ?? 1e9) - (y.mi ?? 1e9) || String(x.S.company || "").localeCompare(String(y.S.company || "")));
  const isTest = async (o: string) => { try { return !!(await dealOf(o)).is_test; } catch (_e) { return false; } };
  const movers: J[] = [];
  let mineTest: boolean | null = job.test ? true : null;
  for (const x of cands) {
    if (movers.length >= 10) break;
    if (await isTest(x.org)) {
      if (mineTest === null) mineTest = await isTest(org);
      if (!mineTest) continue;
    }
    const [orgRow, line] = await Promise.all([rest("GET", "orgs?select=name&id=eq." + q(x.org) + "&limit=1"), lineFor(x.org).catch(() => null)]);
    movers.push(moverCard(x, orgRow, line));
  }
  return { ok: true, movers };
}
/* ---------- a thumbs up for a good customer (batch 25, Dec 16) ----------
   A crew lead (or the office) gives a customer a thumbs up after the move: job.thumb {by, at, pk: the phone's last 10
   digits, ek: the email key}. There's no thumbs down, and customers never see it. For the office (or the call center)
   with that customer's lead, quote or job open, this counts the thumbs up on that customer's other moves with every
   MoveCrew company: how many, and when the last was; never which company, crew or job. Test jobs don't count. */
export async function thumbsFor(org: string, ids0: unknown): Promise<J> {
  const ids = (Array.isArray(ids0) ? ids0 : []).map((x) => String(x || "")).filter((x) => /^[A-Za-z0-9_-]{1,64}$/.test(x)).slice(0, 60);
  if (!ids.length) return { ok: true, thumbs: {} };
  const rows = (await rest("GET", "docs?select=doc_id,data&org_id=eq." + q(org) + "&collection=eq.jobs&doc_id=in.(" + ids.join(",") + ")")) || [];
  const keys: Record<string, { pk: string; ek: string }> = {}, pks = new Set<string>(), eks = new Set<string>();
  rows.forEach((r: J) => {
    const jd = (r.data && r.data.d) || {}, p = last10(jd.phone), pk = p.length === 10 ? p : "", ek = jd.email ? emailKey(jd.email) : "";
    keys[r.doc_id] = { pk, ek };
    if (pk) pks.add(pk);
    if (ek) eks.add(ek);
  });
  const sel = "docs?select=org_id,doc_id,data&collection=eq.jobs&";
  const inList = (v: Set<string>) => "(" + Array.from(v).filter((x) => !/[,()"\\]/.test(x)).map(q).join(",") + ")";
  const [byP, byE] = await Promise.all([
    pks.size ? rest("GET", sel + "data->thumb->>pk=in." + inList(pks) + "&limit=1000") : Promise.resolve([]),
    eks.size ? rest("GET", sel + "data->thumb->>ek=in." + inList(eks) + "&limit=1000") : Promise.resolve([]),
  ]);
  const seen = new Set<string>(), all: J[] = [];
  ([] as J[]).concat(byP || [], byE || []).forEach((r: J) => {
    const k = r.org_id + "/" + r.doc_id, t = r.data && r.data.thumb;
    if (seen.has(k) || !t || typeof t !== "object" || (r.data && r.data.test)) return;
    seen.add(k);
    all.push({ org_id: r.org_id, doc_id: r.doc_id, thumb: t });
  });
  const out: Record<string, J> = {};
  for (const id of ids) {
    const k = keys[id];
    if (!k || (!k.pk && !k.ek)) { out[id] = { n: 0 }; continue; }
    let n = 0, last = 0;
    all.forEach((r: J) => {
      if (r.org_id === org && r.doc_id === id) return;
      const t = r.thumb;
      if ((k.pk && t.pk === k.pk) || (k.ek && t.ek === k.ek)) { n++; last = Math.max(last, Number(t.at) || 0); }
    });
    out[id] = last ? { n, last } : { n };
  }
  return { ok: true, thumbs: out };
}
// a customer reports damage after the move (batch 11): within 30 days of its last day, five on a move at most; the
// office is texted (Options > Texts > Damage reports from customers)
export async function custClaim(user: J, org: string, jobId: string, b: J): Promise<J> {
  const c = await custJob(user, org, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  const S0 = c.S, co = company(S0);
  if (optOff(S0, "claims")) return { ok: false, message: "Call or text " + co + " about it." };
  const line1 = (v: unknown, n: number) => String(v || "").trim().replace(/\s+/g, " ").slice(0, n);
  const item = line1(b.item, 80), what = String(b.what || "").trim().slice(0, 600), amt = Math.max(0, Math.min(1e6, Math.round((Number(b.amt) || 0) * 100) / 100));
  if (!item) return { ok: false, message: "Say what was damaged." };
  if (!what) return { ok: false, message: "Say what happened." };
  const ts = Date.now(), id = "c" + randToken().slice(0, 10);
  let name = "";
  const w = await custWrite(user, org, jobId, (job) => {
    if (job.status !== "done" && job.status !== "paid") return "You can report damage once your move is done.";
    const ds = (Array.isArray(job.d && job.d.days) ? job.d.days : []).filter((x: J) => x && isoDay(String(x.date || "")));
    const last = String((ds.length ? ds[ds.length - 1].date : job.d && job.d.moveDate) || "");
    if (!isoDay(last) || dayGap(last, today()) > 30) return "It's been more than 30 days since your move. Call or text " + co + " about it.";
    const cur = mapOf(job.claims);
    if (Object.keys(cur).length >= 5) return co + " has your claims on this move. They'll get back to you.";
    name = String((job.d && job.d.name) || "The customer");
    job.claims = { ...cur, [id]: { id, at: ts, by: name, from: "customer", item, what, amt, status: "open" } };
    addLog(job, ts, "Damage claim from the customer app: " + item + (amt ? ", $" + amt.toFixed(2) + " claimed" : ""));
    return job;
  });
  if (!w.ok) return w;
  try {
    const line = await lineFor(org);
    if (line && !(w.job && w.job.test) && alertOn(S0, "claim")) {
      for (const n of ringNames(S0)) {
        await sendText({ org, line, jobId, purpose: "claim", staff: n, to: contacts(S0)[n],
          body: co + ": " + gsm(name) + " reported damage in the customer app: " + gsm(item) + (amt ? ", about $" + amt.toFixed(2) : "") + ". It's on the job in MoveCrew." });
      }
    }
  } catch (e) { console.error("claim text", e); }
  return { ok: true };
}
// the customer's own move: {job, S} or {err, status}
async function custJob(user: J, org: string, jobId: string): Promise<J> {
  if (!/^[0-9A-Fa-f-]{36}$/.test(org) || !/^[A-Za-z0-9_-]{1,40}$/.test(jobId)) return { err: "That move isn't here.", status: 400 };
  const job = await getDoc(org, "jobs/" + jobId);
  if (!job || emailKey(job.d && job.d.email) !== user.key || CUST_SEEN.indexOf(job.status) < 0) return { err: "That move isn't on your account.", status: 404 };
  return { job, S: (await getDoc(org, "org/settings")) || {} };
}
// a change to the customer's job, written only if nobody saved the job meanwhile (else tried again on a fresh copy).
// fn returns the job to save, or words for why not.
async function custWrite(user: J, org: string, jobId: string, fn: (job: J) => J | string): Promise<J> {
  const path = "jobs/" + jobId;
  for (let i = 0; i < 4; i++) {
    const row = ((await rest("GET", "docs?select=data,updated_at&org_id=eq." + q(org) + "&path=eq." + q(path) + "&limit=1")) || [])[0];
    if (!row || !row.data) return { ok: false, message: "That move isn't here any more." };
    if (emailKey(row.data.d && row.data.d.email) !== user.key) return { ok: false, message: "That move isn't on your account." };
    const before = JSON.stringify(row.data), next = fn(JSON.parse(before));
    if (typeof next === "string") return { ok: false, message: next };
    if (JSON.stringify(next) === before) return { ok: true, job: next, same: true };
    const done = await rest("PATCH", "docs?org_id=eq." + q(org) + "&path=eq." + q(path) + "&updated_at=eq." + q(row.updated_at), { data: next, updated_at: nowIso() }, "return=representation");
    if (done && done.length) return { ok: true, job: next };
  }
  return { ok: false, message: "Your moving company was saving this move at the same moment. Try again." };
}
const hmOf = (t: unknown) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || "")); return m ? +m[1] * 60 + +m[2] : -1; };
// a labor or packing job takes no truck (quote.nTrucks 0)
const trucksOf = (j: J) => (j && j.quote && j.quote.nTrucks === 0 ? 0 : Math.max(1, Number(j.quote && j.quote.nTrucks) || 1));
const minsOf = (j: J) => Math.round(((Number(j.quote && j.quote.hours) || 3) + (j.quote && j.quote.kind === "mileage" ? Number(j.quote.driveH) || 0 : 0)) * 60);
// Still room on the trucks then? The moves booked that day whose time overlaps this one's (with the time between moves
// either side) and the trucks each takes, against the fleet; and no more moves in the day than each truck's day
// allows. (The app's day plan is finer, by truck size and slot; the office sees the booking in Needs scheduling.)
export async function custFull(org: string, S: J, job: J): Promise<boolean> {
  const d = job.d || {}, fleet = ((S && S.trucks) || []).length, s0 = hmOf(d.time);
  if (!fleet || !d.moveDate || s0 < 0) return false;
  const td = (S && S.truckDay) || {}, gap = Number(td.gap) >= 0 && td.gap !== "" && td.gap != null ? Number(td.gap) : 60, perTruck = Number(td.jobs) > 0 ? Number(td.jobs) : 4;
  const rows = (await rest("GET", "docs?select=doc_id,data&org_id=eq." + q(org) + "&collection=eq.jobs&data->>status=in.(booked,active)&data->d->>moveDate=eq." + q(String(d.moveDate)))) || [];
  const e0 = s0 + minsOf(job);
  let busy = 0, moves = 0;
  for (const r of rows) {
    const o = r.data || {};
    if (r.doc_id === job.id || o.id === job.id) continue;
    moves += trucksOf(o);
    const s = hmOf(o.d && o.d.time);
    if (s < 0) continue;
    if (s < e0 + gap && s0 < s + minsOf(o) + gap) busy += trucksOf(o);
  }
  return busy + trucksOf(job) > fleet || moves + trucksOf(job) > fleet * perTruck;
}
async function custBook(user: J, org: string, jobId: string): Promise<J> {
  const c = await custJob(user, org, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  const S = c.S, co = company(S);
  if (c.job.status === "booked" && c.job.cust && c.job.cust.bookedAt) return { ok: true };   // a second tap
  if (optOff(S, "custBook")) return { ok: false, message: "Call or text " + co + " to book it." };
  if (c.job.status !== "lead" && c.job.status !== "quoted") return { ok: false, message: "This quote was already booked or closed." };
  if (!(Number(c.job.quote && c.job.quote.total) > 0)) return { ok: false, message: "Your price isn't set yet. Call or text " + co + " for it." };
  const ut0 = quoteUntilOf(c.job);
  if (ut0 && ut0 < today()) return { ok: false, message: "This price was good until " + fmtDay(ut0) + ". Call or text " + co + " for a new one." };
  if (await custFull(org, S, c.job)) return { ok: false, message: "That time just filled up. Call or text " + co + " to pick another time." };
  const ts = Date.now();
  const w = await custWrite(user, org, jobId, (job) => {
    if (job.status === "booked" && job.cust && job.cust.bookedAt) return job;
    if (job.status !== "lead" && job.status !== "quoted") return "This quote was already booked or closed.";
    const d = job.d || {};
    if (!d.moveDate) return "Call or text " + co + " to pick a day first.";
    if (String(d.moveDate) < today()) return "That day has passed. Call or text " + co + " to pick a new one.";
    if (!(Number(job.quote && job.quote.total) > 0)) return "Your price isn't set yet. Call or text " + co + " for it.";
    const ut = quoteUntilOf(job);
    if (ut && ut < today()) return "This price was good until " + fmtDay(ut) + ". Call or text " + co + " for a new one.";
    job.status = "booked";
    job.cust = { ...mapOf(job.cust), bookedAt: ts };
    addLog(job, ts, "Status: Booked");
    addLog(job, ts + 1, "Booked by the customer in the customer app");
    return job;
  });
  if (!w.ok || w.same) return w.ok ? { ok: true } : w;
  // the office hears it, when the company line is set up: dispatch adds the truck and crew
  try {
    const line = await lineFor(org), d = w.job.d || {};
    if (line && !w.job.test && alertOn(S, "custBook")) {
      for (const n of ringNames(S)) {
        await sendText({ org, line, jobId, purpose: "custbook", staff: n, to: contacts(S)[n],
          body: co + ": " + gsm(d.name || "A customer") + " booked their move for " + when(d) + " in the customer app. Add the truck and crew in MoveCrew." });
      }
    }
  } catch (e) { console.error("custbook text", e); }
  return { ok: true };
}
async function custSign(user: J, org: string, jobId: string, b: J): Promise<J> {
  const c = await custJob(user, org, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  if (/^crew:\d+$/.test(String(b.formId || ""))) return custSignCrew(user, org, jobId, c.S, b);
  if (optOff(c.S, "forms")) return { ok: false, message: "There are no forms to sign." };
  const f = (c.S.forms || []).find((x: J) => x && x.id === b.formId && x.required && x.ahead);
  if (!f) return { ok: false, message: "That form isn't one to sign ahead." };
  const name = String(b.name || "").trim().replace(/\s+/g, " ").slice(0, 120), sig = String(b.sig || "");
  if (!name) return { ok: false, message: "Type your name." };
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]{40,}$/.test(sig) || sig.length > 400000) return { ok: false, message: "The signature didn't come through. Sign again." };
  const ts = Date.now(), id = "c" + randToken(), ev = "Signed ahead in the customer app: " + String(f.title || "a form") + " (" + name + ")";
  const w = await custWrite(user, org, jobId, (job) => {
    if (CUST_OPEN.indexOf(job.status) < 0 || job.status === "active") return "Your crew goes over the forms with you now.";
    const signed = mapOf(job.signed);
    if (vals(signed).some((x: J) => x && x.formId === f.id && !x.waived)) return job;   // signed already
    signed[id] = { id, formId: f.id, title: String(f.title || ""), name, sig, ts, by: "customer", ahead: true };
    job.signed = signed;
    addLog(job, ts, ev);
    return job;
  });
  return w.ok ? { ok: true } : w;
}
// the bigger crew, signed in the customer app: the one the job owes now, until loading starts (custCrewOf)
async function custSignCrew(user: J, org: string, jobId: string, S: J, b: J): Promise<J> {
  const name = String(b.name || "").trim().replace(/\s+/g, " ").slice(0, 120), sig = String(b.sig || "");
  if (!name) return { ok: false, message: "Type your name." };
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]{40,}$/.test(sig) || sig.length > 400000) return { ok: false, message: "The signature didn't come through. Sign again." };
  const ts = Date.now(), id = "c" + randToken();
  const w = await custWrite(user, org, jobId, (job) => {
    if (job.status === "active" && crewLoadedOf(job)) return "Your crew lead has you sign for it on their phone.";
    const f = custCrewOf(S, job);
    if (!f) return "There's no bigger crew to sign for now.";
    if (f.signed) return job;   // signed already
    if (f.id !== b.formId) return "Your crew changed. Check it and sign again.";
    const signed = mapOf(job.signed);
    signed[id] = { id, formId: f.id, title: f.title, name, sig, ts, by: "customer", ahead: true, n: f.n, rate: f.rate };
    job.signed = signed;
    addLog(job, ts, "Signed ahead in the customer app: " + f.title + " at " + usd(f.rate) + "/hr (" + name + ")");
    return job;
  });
  return w.ok ? { ok: true } : w;
}
async function custReviewedOf(user: J, org: string, jobId: string, b: J): Promise<J> {
  const c = await custJob(user, org, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  const ts = Date.now(), ev = b.how === "not now" ? "The customer app asked for a review (they said not now)" : "The customer app took them to the review page";
  const w = await custWrite(user, org, jobId, (job) => {
    if (job.cust && job.cust.reviewAt) return job;
    job.cust = { ...mapOf(job.cust), reviewAt: ts };
    addLog(job, ts, ev);
    return job;
  });
  return w.ok ? { ok: true } : w;
}
async function custProfile(user: J, b: J): Promise<J> {
  const name = String(b.name || "").trim().replace(/\s+/g, " ").slice(0, 120), phone = String(b.phone || "").trim().slice(0, 40);
  if (!name) return { ok: false, message: "Put in your name." };
  if (phone && last10(phone).length < 10) return { ok: false, message: "That phone number looks short." };
  let n = 0;
  for (const x of await custJobs(user.key)) {
    if (CUST_OPEN.indexOf(x.job.status) < 0) continue;
    const w = await custWrite(user, x.org, x.id, (job) => {
      const d = job.d || {}, ch: string[] = [];
      if (name !== d.name) { d.name = name; ch.push("name"); }
      if (phone && phone !== d.phone) { d.phone = phone; ch.push("phone"); }
      if (!ch.length) return job;
      job.d = d;
      addLog(job, Date.now(), "The customer changed their " + ch.join(" and ") + " in the customer app");
      return job;
    });
    if (w.ok && !w.same) n++;
  }
  return { ok: true, changed: n };
}
// where Stripe's page sends them back: the app they paid from (an https page), else the plain thank-you
export function custBack(raw: unknown, jobId: string): string {
  try {
    const u = new URL(String(raw || ""));
    if (u.protocol === "https:" && !/androidplatform\.net$/i.test(u.hostname)) return u.origin + u.pathname + "?paid=" + encodeURIComponent(jobId);
  } catch { /* not a web address */ }
  return base() + "/pay/done";
}
// what the customer can pay now: the deposit holding a booked date, or the bill once the move is done
function custDueC(job: J, owedC: number, paidC: number): J {
  const d = job.d || {};
  if (job.status === "storage") return { amt: owedC, kind: owedC > 0 ? "bill" : "" };   // a storage account: what's owed
  if (job.status === "booked") {
    if (d.moveDate && String(d.moveDate) < today()) return { amt: 0, kind: "" };
    return { amt: Math.max(0, Math.min(owedC, cents(job.quote && job.quote.deposit) - paidC)), kind: "deposit" };
  }
  if (job.status === "done") return { amt: ldNowC(job, owedC, paidC), kind: "bill" };
  return { amt: 0, kind: "" };
}
// The customer pays on a Stripe page: what's owed now (worked out here, never taken from the app) and their tip,
// each its own line. The page is a pay link of the customer's own (created_by CUST_BY), so the rest of the payment
// machinery closes it when it would take more than is owed (a cash payment meanwhile), and a newer page replaces it.
async function custPay(user: J, org: string, jobId: string, b: J): Promise<J> {
  const c = await custJob(user, org, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  const S = c.S, co = company(S);
  const sqa = await sqActive(org);
  if (!sqa && !stripeMode()) return { ok: false, message: "Card payments aren't set up yet. Call or text " + co + "." };
  const pa: J = sqa ? { on: true, acct: sqAcct(sqa.merchant_id) } : await payAccount(org);
  if (!pa.on) return { ok: false, message: co + " can't take cards in the app yet. Call or text them." };
  if (c.job.test && modeLive(pa.acct)) return { ok: false, message: "Test job: no real charges." };
  if ((c.job.status === "active" || c.job.status === "done") && pendingForms(S, c.job).length) return { ok: false, message: "The forms are signed with your crew first." };
  const tipOk = !optOff(S, "custTips") && (c.job.status === "done" || c.job.status === "paid") && ((c.job.assign && c.job.assign.crew) || []).length > 0;
  const tipC = Math.round(Number(b.tip) || 0);
  if (tipC < 0 || (tipC > 0 && !tipOk)) return { ok: false, message: "A tip goes on the bill after the move." };
  if (tipC > Math.max(50000, jobTotalCents(c.job))) return { ok: false, message: "That tip looks too big. Check the amount." };
  const acct = pa.acct, wh = await hookFor(acct);
  if (!wh.ok) return wh;
  const res = await withJobLock(org, jobId, async (): Promise<J> => {
    const meP = { uid: user.uid, staff: "", role: "customer" };
    const { reserved } = await settleJob(org, jobId, { me: meP });
    const job = (await getDoc(org, "jobs/" + jobId)) || c.job;
    if (emailKey(job.d && job.d.email) !== user.key) return { ok: false, message: "That move isn't on your account." };
    const led = await ledgerFor(org, jobId), paidC = paidWithLedger(job, led), owedC = Math.max(0, jobTotalCents(job) - paidC);
    const due = custDueC(job, owedC, paidC), amt = due.amt;
    // the screen was out of date: they see the new amount before paying it
    if (String(b.kind || "") !== due.kind || Math.round(Number(b.amount) || 0) !== amt) {
      return { ok: false, changed: true, message: amt > 0 ? "What's owed now is " + money(amt) + ". Check it and pay again." : "Nothing is owed on this move now." + (tipC > 0 ? " You can still tip your crew." : "") };
    }
    if (amt + tipC < MIN_CENTS) return { ok: false, message: amt + tipC > 0 ? "Card payments start at " + money(MIN_CENTS) + "." : "Nothing to pay." };
    if (amt > 0) { const bad = amountTrouble(amt, owedC, reserved); if (bad) return { ok: false, message: bad }; }
    const since = new Date(Date.now() - 3600e3).toISOString();
    const lately = (await rest("GET", "pay_links?select=token&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&created_by=eq." + q(CUST_BY) + "&created_at=gte." + q(since) + "&limit=" + (CUST_PAGES_PER_HOUR + 1))) || [];
    if (lately.length >= CUST_PAGES_PER_HOUR) return { ok: false, message: TOO_MANY };
    // pages that would take more than will be left close; this customer's own earlier page is replaced
    const t = await trimSessions(org, jobId, owedC - reserved - amt);
    if (t.busy) return { ok: false, message: PAYING };
    const open = (await rest("GET", "pay_links?select=*&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&status=eq.open&created_by=eq." + q(CUST_BY))) || [];
    for (const l of open) { const r = await retireLink(l); if (r === "open") return { ok: false, message: PAYING }; }
    if (t.paid || open.length) {
      const owed2 = await owedCents(org, jobId);
      if (amt > 0 && amt > owed2) return { ok: false, changed: true, message: "A payment just went through. Check what's owed and pay again." };
    }
    const token = "c" + randToken(), d = job.d || {};
    if (sqa) {
      const back = custBack(b.back, jobId), exp = new Date(Date.now() + 3600e3).toISOString();
      const pg = await sqMintLink({ row: sqa, org, jobId, job, S, token, amt, tipC, kind: due.kind, back });
      await rest("POST", "pay_links", {
        token, org_id: org, job_id: jobId, session_id: pg.id, url: pg.url, amount_cents: amt, cap_cents: amt, save_card: false, created_by: CUST_BY,
        status: "open", expires_at: exp, session_expires: exp, account: acct, meta: { order_id: pg.order_id, tip: tipC, cust: payKeyOf(job, jobId), kind: due.kind },
      });
      return { ok: true, url: pg.url, amount: amt / 100, tip: tipC / 100 };
    }
    const cus = (await jobCustomer(org, jobId, job, acct)).customer;
    const md = { ...payMeta(org, jobId, job, CUST_BY, "cust", user.uid), tally_link: token, tally_tip: String(tipC) };
    const nowS = Math.floor(Date.now() / 1000), exp = nowS + 3600, back = custBack(b.back, jobId);
    const lines: J[] = [];
    if (amt > 0) lines.push({ quantity: 1, price_data: { currency: "usd", unit_amount: amt, product_data: { name: (co + (due.kind === "deposit" ? ": deposit" : ": moving services")).slice(0, 120), description: gsm(d.name || "Moving job").slice(0, 200) } } });
    if (tipC > 0) lines.push({ quantity: 1, price_data: { currency: "usd", unit_amount: tipC, product_data: { name: "Tip for your crew", description: "Split evenly between the movers on your move" } } });
    const s = await stripe("POST", "checkout/sessions", {
      mode: "payment", customer: cus, client_reference_id: jobId, line_items: lines,
      payment_intent_data: { metadata: md, description: (payWhat(S, job) + (tipC > 0 ? " + tip" : "")).slice(0, 300), receipt_email: validEmail(d.email) || validEmail(user.email) || undefined },
      metadata: md, success_url: back, cancel_url: back.replace(/\?paid=.*$/, ""), expires_at: exp,
    }, undefined, acct);
    await rest("POST", "pay_links", {
      token, org_id: org, job_id: jobId, session_id: s.id, url: s.url, amount_cents: amt, cap_cents: amt, save_card: false, created_by: CUST_BY,
      status: "open", expires_at: new Date(exp * 1000).toISOString(), session_expires: new Date((Number(s.expires_at) || exp) * 1000).toISOString(), account: acct,
    });
    return { ok: true, url: s.url, amount: amt / 100, tip: tipC / 100 };
  });
  return res || { ok: false, message: BUSY };
}
// back from Stripe's page: the job brought up to date with Stripe now, in case Stripe's own message is slow
async function custCheck(user: J, org: string, jobId: string): Promise<J> {
  const c = await custJob(user, org, jobId);
  if (c.err) return { ok: false, message: c.err, status: c.status };
  if (!stripeMode() && !(await sqActive(org))) return { ok: true };
  await withJobLock(org, jobId, () => settleJob(org, jobId), 3000);
  return { ok: true };
}
// The office texts a customer the app (the job sheet's Text them the app), from the company line: where to open it,
// and the email they sign in with. url: the app's web address, from the office's phone (never the Android app's own).
export async function custInvite(org: string, me: J, jobId: string, url: unknown): Promise<J> {
  const line = await lineFor(org);
  if (!line) return { ok: false, message: "The company line is not set up yet." };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { ok: false, message: "That job is not available." };
  if (job.test) return { ok: false, message: "Test job: nothing is texted." };
  const d = job.d || {};
  if (!e164(d.phone)) return { ok: false, message: "This job has no customer phone number." };
  if (!emailKey(d.email)) return { ok: false, message: "Put the customer's email on the job first: it's how they sign in." };
  let site = "";
  try { const u = new URL(String(url || "")); if (u.protocol === "https:" && !/androidplatform\.net$/i.test(u.hostname)) site = u.origin + u.pathname; } catch { /* not a web address */ }
  if (!site) return { ok: false, message: "The app's web address didn't come through." };
  const since = new Date(Date.now() - 10 * 60e3).toISOString();
  const recent = await rest("GET", "comm_log?select=id&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&purpose=eq.custapp&created_at=gte." + q(since) + "&status=neq.failed&limit=1");
  if (recent && recent.length) return { ok: false, message: (d.name || "The customer") + " was texted the app a moment ago." };
  const r = await sendText({ org, line, jobId, purpose: "custapp", staff: me.staff, party: d.name || "Customer", to: d.phone,
    body: company(S) + ": " + gsm(etaGreeting(d.name)) + ", your move is in the MoveCrew app: " + site + " Sign in with " + String(d.email).trim() + " to see it, book, sign and pay." });
  if (r.status === "failed" || r.status === "no-number") return { ok: false, message: "The text did not go out. Check Calls and texts on the job." };
  return { ok: true, message: "Texted " + (d.name || "the customer") + " the app." };
}
/* ---------- Sales texts (Nov 14, batch 2: "text the quote, follow up by itself") ----------
   From the company line, like every customer text. The office or the call center texts a priced open quote (quote_text):
   the price, the day and the crew, and when the customer can sign in to the customer app, the link to see it and book.
   It counts on the job's sales record (j.sales: n, last {k:'qsent'}, qs {at, by, n}) and, with Options › Follow-up
   texts on, starts three follow-ups (fu {step, at, from}): about a day, three days and a week later, sent with the
   evening cron, each only while the quote is open, the customer hasn't texted back and nobody has logged a call since.
   A text back to the company line from an open lead or quote lands on its record (in {at, t}) and stops the
   follow-ups; the office answers it from the lead (sales_text; not cust_..., which is the customer side's own route). The wording is the company's own (Setup › Sales texts,
   S.salesTpl), with {first} {company} {total} {when} {movers} {hours} {phone} {book}. */
export const SALES_TPL: Record<string, string> = {
  quote: "{company}: Hi {first}, your moving quote is {total} for {when} ({movers} movers, about {hours} hours).{until}{book} Reply here with any questions.",
  f1: "{company}: Hi {first}, checking you got your moving quote: {total} for {when}. Want us to hold the day for you? Reply here or call {phone}.",
  f2: "{company}: Hi {first}, your move on {when} is still open with us. Reply YES and we'll call to set it up, or ask us anything.",
  f3: "{company}: Hi {first}, last check-in on your {total} moving quote.{until} If plans changed, no problem. Reply anytime to book.",
};
const FU_DAYS = [1, 3, 7];   // follow-ups this many days after the quote went out
const SALES_TEXTS_PER_HOUR = 40;
export function salesVars(S: J, job: J, site: string, phone: string): Record<string, string> {
  const d = job.d || {}, qt = job.quote || {}, first = String(d.name || "").trim().split(/\s+/)[0] || "there";
  const email = String(d.email || "").trim();
  return {
    first: /&|\b(and|family|inc|llc|law|co|company|corp|group)\b/i.test(String(d.name || "")) ? "there" : first,
    company: company(S),
    total: usd(Number(qt.total || 0)),
    when: d.moveDate ? fmtDay(d.moveDate) + (d.time ? " at " + fmtTime(d.time) : "") : "the day you pick",
    movers: String(Number(qt.crew) || 2),
    hours: String(Number(qt.hours) || 2),
    until: (() => { const u = quoteUntilOf(job); return u && u >= today() ? " The price is good until " + fmtDay(u) + "." : ""; })(),
    phone: phone,
    book: site && emailKey(email) && !optOff(S, "custBook") ? " See it and book online: " + site + " (sign in with " + email + ")." : "",
  };
}
export function salesBody(S: J, job: J, k: string, site: string, phone: string): string {
  const t0 = (S && S.salesTpl && typeof S.salesTpl[k] === "string" && S.salesTpl[k].trim()) || SALES_TPL[k] || "";
  const v = salesVars(S, job, site, phone);
  return gsm(t0.replace(/\{(\w+)\}/g, (m: string, key: string) => (key in v ? v[key] : m))).replace(/\s+/g, " ").trim().slice(0, 600);
}
function siteOf(url: unknown): string {
  try { const u = new URL(String(url || "")); if (u.protocol === "https:" && !/androidplatform\.net$/i.test(u.hostname)) return u.origin + u.pathname; } catch { /* not a web address */ }
  return "";
}
function fmtLine(p: string): string { const d = last10(p); return d.length === 10 ? "(" + d.slice(0, 3) + ") " + d.slice(3, 6) + "-" + d.slice(6) : p; }
// who may text a customer about a sale: the office, MoveCrew's call center, a company's own call center people
async function salesMay(org: string, me: J, S: J): Promise<boolean> {
  return me.role === "owner" || me.role === "dispatch" || me.role === "callcenter" || await ccHouse(org, me, S);
}
async function salesBy(org: string, me: J, S: J): Promise<string> {
  const n = String(me.staff || "");
  if (me.role === "callcenter" || await ccHouse(org, me, S)) return n ? n + " (call center)" : "the call center";
  return n || "the office";
}
// a staff member's change to a job, kept from colliding with another phone's save at the same moment
async function jobWrite(org: string, jobId: string, fn: (job: J) => J | string): Promise<J> {
  const path = "jobs/" + jobId;
  for (let i = 0; i < 4; i++) {
    const row = ((await rest("GET", "docs?select=data,updated_at&org_id=eq." + q(org) + "&path=eq." + q(path) + "&limit=1")) || [])[0];
    if (!row || !row.data) return { ok: false, message: "That job isn't here any more." };
    const before = JSON.stringify(row.data), next = fn(JSON.parse(before));
    if (typeof next === "string") return { ok: false, message: next };
    if (JSON.stringify(next) === before) return { ok: true, job: next, same: true };
    const done = await rest("PATCH", "docs?org_id=eq." + q(org) + "&path=eq." + q(path) + "&updated_at=eq." + q(row.updated_at), { data: next, updated_at: nowIso() }, "return=representation");
    if (done && done.length) return { ok: true, job: next };
  }
  return { ok: false, message: "Someone was saving this job at the same moment. Try again." };
}
async function salesSentLately(org: string, staff: string): Promise<boolean> {
  const since = new Date(Date.now() - 3600e3).toISOString();
  const rows = await rest("GET", "comm_log?select=id&org_id=eq." + q(org) + "&purpose=in.(quote,sales-text)&staff=eq." + q(staff) + "&created_at=gte." + q(since) + "&limit=" + (SALES_TEXTS_PER_HOUR + 1));
  return !!rows && rows.length >= SALES_TEXTS_PER_HOUR;
}
export async function quoteText(org: string, me: J, jobId: string, b: J): Promise<J> {
  const line = await lineFor(org);
  if (!line) return { ok: false, message: "The company line is not set up yet." };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!(await salesMay(org, me, S))) return { ok: false, message: "Only the office and the call center text quotes.", status: 403 };
  if (!job) return { ok: false, message: "That job is not available." };
  if (job.status !== "lead" && job.status !== "quoted") return { ok: false, message: "That quote was booked or closed." };
  if (job.test) return { ok: false, message: "Test job: nothing is texted." };
  const d = job.d || {};
  if (!e164(d.phone)) return { ok: false, message: "This job has no customer phone number." };
  if (!(Number((job.quote || {}).total) > 0)) return { ok: false, message: "Price it first: open the quote and add what's moving." };
  const since = new Date(Date.now() - 10 * 60e3).toISOString();
  const recent = await rest("GET", "comm_log?select=id&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&purpose=eq.quote&created_at=gte." + q(since) + "&status=neq.failed&limit=1");
  if (recent && recent.length) return { ok: false, message: (d.name || "The customer") + " was texted the quote a moment ago." };
  if (await salesSentLately(org, String(me.staff || ""))) return { ok: false, message: "That's a lot of texts this hour. Try again in a little while." };
  const body = salesBody(S, job, "quote", siteOf(b.url), fmtLine(line.phone_number));
  const r = await sendText({ org, line, jobId, purpose: "quote", staff: me.staff, party: d.name || "Customer", to: d.phone, body });
  if (r.status === "failed" || r.status === "no-number") return { ok: false, message: "The text did not go out. Check Calls and texts on the job." };
  const by = await salesBy(org, me, S), name = String(me.staff || ""), now = Date.now(), follow = optOn(S, "salesFollow");
  await jobWrite(org, jobId, (j) => {
    const s = { ...mapOf(j.sales) };
    s.n = (Number(s.n) || 0) + 1;
    if (!s.first) s.first = now;
    s.last = { k: "qsent", at: now, by: name };
    if (typeof s.owner !== "string" || !s.owner) { if (name) { s.owner = name; s.ownerAt = now; } }
    s.next = null;
    s.qs = { at: now, by: name, n: ((s.qs && Number(s.qs.n)) || 0) + 1 };
    s.fu = follow ? { step: 0, at: now + FU_DAYS[0] * 864e5, from: now } : null;
    j.sales = s;
    addLog(j, now, "Quote texted by " + by + (follow ? "; follow-up texts are on" : ""));
    return j;
  });
  return { ok: true, message: "Texted " + (d.name || "the customer") + " the quote." + (follow ? " Follow-ups go out in 1, 3 and 7 days unless they text back." : "") };
}
export async function salesText(org: string, me: J, jobId: string, b: J): Promise<J> {
  const line = await lineFor(org);
  if (!line) return { ok: false, message: "The company line is not set up yet." };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!(await salesMay(org, me, S))) return { ok: false, message: "Only the office and the call center text customers here.", status: 403 };
  if (!job) return { ok: false, message: "That job is not available." };
  if (["lead", "quoted", "booked"].indexOf(job.status) < 0) return { ok: false, message: "Text this customer from the job instead." };
  if (job.test) return { ok: false, message: "Test job: nothing is texted." };
  const d = job.d || {}, said = String(b.body || "").replace(/\s+/g, " ").trim();
  if (!e164(d.phone)) return { ok: false, message: "This job has no customer phone number." };
  if (!said) return { ok: false, message: "Write the text first." };
  if (said.length > 480) return { ok: false, message: "That's a long text. Keep it under 480 letters." };
  if (await salesSentLately(org, String(me.staff || ""))) return { ok: false, message: "That's a lot of texts this hour. Try again in a little while." };
  const body = gsm(company(S) + ": " + said).slice(0, 600);
  const r = await sendText({ org, line, jobId, purpose: "sales-text", staff: me.staff, party: d.name || "Customer", to: d.phone, body });
  if (r.status === "failed" || r.status === "no-number") return { ok: false, message: "The text did not go out. Check Calls and texts on the job." };
  const by = await salesBy(org, me, S), name = String(me.staff || ""), now = Date.now();
  await jobWrite(org, jobId, (j) => {
    const s = { ...mapOf(j.sales) };
    s.n = (Number(s.n) || 0) + 1;
    if (!s.first) s.first = now;
    s.last = { k: "texted", at: now, by: name };
    if ((typeof s.owner !== "string" || !s.owner) && name) { s.owner = name; s.ownerAt = now; }
    j.sales = s;
    addLog(j, now, "Texted by " + by + ": “" + said.slice(0, 80) + (said.length > 80 ? "…" : "") + "”");
    return j;
  });
  return { ok: true, message: "Texted " + (d.name || "the customer") + "." };
}
// a customer texting the company line back about an open lead or quote: on its record, and the follow-ups stop
async function salesTextIn(org: string, jobId: string, text: string): Promise<void> {
  const now = Date.now(), stop = /^\s*(stop|stopall|unsubscribe|cancel|end|quit)\s*$/i.test(text);
  await jobWrite(org, jobId, (j) => {
    if (j.status !== "lead" && j.status !== "quoted") return j;
    const s = { ...mapOf(j.sales) };
    if (stop) { if (!s.fu) return j; s.fu = null; j.sales = s; addLog(j, now, "Texted STOP: no more texts from the company line"); return j; }
    s.in = { at: now, t: text.slice(0, 160) };
    s.fu = null;
    j.sales = s;
    addLog(j, now, "Texted back: “" + text.slice(0, 80) + (text.length > 80 ? "…" : "") + "”");
    return j;
  });
}
// the evening cron: each quote's next follow-up text that's due
export async function runFollowUps(now = Date.now()): Promise<J> {
  const lines = await rest("GET", "comm_lines?select=*&enabled=is.true");
  const report: J[] = [];
  for (const line of lines || []) {
    const org = line.org_id;
    const S = await getDoc(org, "org/settings");
    if (!optOn(S, "salesFollow")) { report.push({ org, follow: "off" }); continue; }
    const rows = await rest("GET", "docs?select=doc_id,data&org_id=eq." + q(org) + "&collection=eq.jobs&data->>status=in.(lead,quoted)&" + q("data->sales->fu->>at") + "=lte." + q(String(now))) || [];
    let sent = 0;
    for (const r of rows) {
      const job = r.data || {}, s = job.sales || {}, fu = s.fu;
      if (!fu || job.test || !(Number(fu.at) <= now)) continue;
      const step = Number(fu.step) || 0;
      // stopped: a text back, someone logged a call or text since the quote went out, or all three went
      const quiet = !(s.in && Number(s.in.at) > Number(fu.from)) && !(s.last && Number(s.last.at) > Number(fu.from) && s.last.k !== "qsent");
      const d = job.d || {};
      let body = "";
      if (quiet && step < FU_DAYS.length && e164(d.phone)) {
        body = salesBody(S, job, "f" + (step + 1), "", fmtLine(line.phone_number));
        const t = await sendText({ org, line, jobId: r.doc_id, purpose: "follow-up", party: d.name || "Customer", to: d.phone, body });
        if (t.status !== "failed" && t.status !== "no-number") sent++;
      }
      const w = await jobWrite(org, r.doc_id, (j) => {
        const s2 = { ...mapOf(j.sales) };
        if (!s2.fu || Number(s2.fu.step) !== step) return j;   // someone changed it meanwhile
        const n = step + 1;
        s2.fu = body && n < FU_DAYS.length ? { ...s2.fu, step: n, at: Number(s2.fu.from) + FU_DAYS[n] * 864e5 } : null;
        if (body) s2.fus = (Number(s2.fus) || 0) + 1;
        j.sales = s2;
        addLog(j, now, body ? "Follow-up text " + n + " of " + FU_DAYS.length + " sent" : "Follow-up texts stopped");
        return j;
      });
      if (!w.ok) console.error("follow-up", org, r.doc_id, w.message);
    }
    report.push({ org, due: rows.length, sent });
  }
  return { ok: true, report };
}
async function handleCust(req: Request, b: J): Promise<Response> {
  const user = await custUser(req);
  if (!user) return json({ ok: false, message: "Sign in again." }, 401);
  try {
    if (b.action === "cust_list") return json(await custList(user));
    if (b.action === "cust_profile") return json(await custProfile(user, b));
    const fns: Record<string, (u: J, o: string, j: string, x: J) => Promise<J>> = {
      cust_book: (u, o, j) => custBook(u, o, j), cust_sign: custSign, cust_pay: custPay, cust_reviewed: custReviewedOf, cust_check: (u, o, j) => custCheck(u, o, j),
      cust_request: custRequest,
      cust_claim: custClaim,
      cust_near: custNear,
      cust_movers: custMovers,
    };
    const f = fns[String(b.action)];
    if (!f) return json({ ok: false, message: "Unknown action" }, 400);
    const out = await f(user, String(b.org || ""), String(b.jobId || ""), b);
    const st = out.status;
    delete out.status;
    return json(out, typeof st === "number" ? st : 200);
  } catch (e) {
    console.error(b.action, e);
    return json({ ok: false, message: b.action === "cust_pay" ? stripeTrouble(e) : "Something went wrong on the server." }, 500);
  }
}

/* ---------- Twilio webhooks ---------- */
/* ---------- Sales, batch 3 (Nov 14): leads that come in by themselves ----------
   A website's Get a quote form (POST /lead, no sign-in; the company's link is the MoveCrew website with
   ?quote=<company>) puts a new lead in Sales and texts the office (Options › New leads from your website). A call to
   the company line that nobody answers lands in Sales too: on the caller's open lead or quote (sales.missed), else as
   a new lead to call back. A company with MoveCrew's call center service has the team's phones ring with its own, and
   they hear the company's name first. */
const WEB_SIZES: Record<string, string> = { s1: "a studio or 1 bedroom", b2: "2 bedrooms", b3: "3 bedrooms", b4: "4 or more bedrooms", office: "an office", few: "a few items" };
const WEB_PER_HOUR = 30;   // website requests a company takes in an hour; more is someone flooding the form
// a new lead's job, as the app makes one (no price until the office builds the quote)
function leadJob(id: string, now: number, S: J, d0: J, sales: J): J {
  const d: J = { name: "", phone: "", email: "", source: "", moveDate: "", time: "", from: "", to: "", miles: "", milesOut: "", milesBack: "",
    flights: "", pack: false, crew: "", truckId: "", hoursOverride: "", discount: "", notes: "", custom: {}, items: {}, moveKind: "", ...d0 };
  return {
    id, status: "lead", createdAt: now, d: { ...d, items: [] }, quote: priceCalc(d, priceSettings(S)), items: [],
    assign: { truckId: "", crew: [] }, tally: {}, payments: {}, signed: {}, extras: {}, crewNotes: {}, photos: {}, materials: {}, costs: {},
    sales, log: {},
  };
}
export async function webLead(b: J): Promise<J> {
  const org = String(b.org || "");
  const gone = { ok: false, message: "This link isn't complete. Ask the moving company for it again." };
  if (!/^[0-9A-Fa-f-]{36}$/.test(org)) return gone;
  const S = await getDoc(org, "org/settings");
  if (!S) return gone;
  const co = company(S);
  // the form, and the company's privacy policy and texting terms pages (batch 14): its name, and its company line
  if (b.probe) { let ln = ""; try { const L = await lineFor(org); if (L && L.phone_number) ln = fmtLine(String(L.phone_number)); } catch (_e) { /* no line yet */ } return { ok: true, company: co, line: ln }; }
  // a bot: the hidden box filled in, or sent quicker than a person can type. It's told all went well, and nothing is made.
  if (String(b.hp || "").trim() || !(Number(b.ms) >= 2500)) return { ok: true, company: co };
  const line1 = (v: unknown, n: number) => String(v || "").trim().replace(/\s+/g, " ").slice(0, n);
  const name = line1(b.name, 80), phone = line1(b.phone, 40), email = validEmail(b.email), from = line1(b.from, 200), to = line1(b.to, 200);
  const note = String(b.note || "").trim().slice(0, 600), size = WEB_SIZES[String(b.size || "")] ? String(b.size) : "";
  const date = String(b.date || ""), t = today(), now = Date.now();
  // the box "Text me about my quote and move" (unticked to start): their yes, kept on the lead (batch 14)
  const sms = b.sms === true ? { ok: true, at: now, how: "web" } : null;
  if (!name) return { ok: false, message: "Put in your name." };
  if (last10(phone).length < 10) return { ok: false, message: "Put in a phone number we can call you at." };
  if (String(b.email || "").trim() && !email) return { ok: false, message: "That email doesn't look right. Fix it, or leave it empty." };
  if (!from) return { ok: false, message: "Put in where you're moving from." };
  if (date && (!isoDay(date) || date < t || dayGap(t, date) > 365)) return { ok: false, message: "Pick a move day between today and a year from now, or leave it empty." };
  // asked before and still open: it goes on that lead, not a second one
  const hit = await findJobByPhone(org, phone);
  if (hit && (hit.job.status === "lead" || hit.job.status === "quoted")) {
    await jobWrite(org, hit.id, (j) => {
      const s = { ...mapOf(j.sales) };
      s.web = { at: now };
      j.sales = s;
      if (sms) { j.d = { ...mapOf(j.d), sms }; addLog(j, now, "Said yes to texts, on the website"); }
      addLog(j, now, "Asked again on the website" + (note ? ": “" + note.slice(0, 80) + (note.length > 80 ? "…" : "") + "”" : ""));
      return j;
    });
    return { ok: true, company: co };
  }
  const lately = (await rest("GET", "docs?select=doc_id&org_id=eq." + q(org) + "&collection=eq.jobs&" + q("data->d->>source") + "=eq.Website&" + q("data->>createdAt") + "=gte." + q(String(now - 3600e3)) + "&limit=" + (WEB_PER_HOUR + 1))) || [];
  if (lately.length >= WEB_PER_HOUR) return { ok: false, message: "We're getting a lot of requests right now. Please call us instead." };
  const id = "w" + randToken() + randToken().slice(0, 4);
  const notes = [size ? "Home: " + WEB_SIZES[size] : "", note ? "From the website: " + note : ""].filter(Boolean).join("\n");
  const job = leadJob(id, now, S, { name, phone, email, source: "Website", moveDate: date, from, to, notes, ...(sms ? { sms } : {}) }, { web: { at: now } });
  addLog(job, now, "Asked for a quote on the website" + (sms ? ", and said yes to texts" : ""));
  await rest("POST", "docs", { org_id: org, path: "jobs/" + id, collection: "jobs", doc_id: id, data: job, updated_at: nowIso() });
  // the office hears it, when the company line is set up
  try {
    const line = await lineFor(org);
    if (line && alertOn(S, "webLead")) {
      const body = co + ": New lead from your website: " + gsm(name) + ", " + fmtLine(phone) + ", " + gsm(from) + (to ? " to " + gsm(to) : "") +
        (date ? ", " + fmtDay(date) : "") + ". It's in Sales. Call them soon.";
      for (const n of ringNames(S)) await sendText({ org, line, jobId: id, purpose: "web-lead", staff: n, to: contacts(S)[n], body });
    }
  } catch (e) { console.error("web lead text", e); }
  return { ok: true, company: co };
}
// a missed call to the company line: on the caller's open lead or quote, or a new lead to call back. Says where it went.
export async function missedToSales(org: string, S: J, row: J, now = Date.now()): Promise<string> {
  if (!row || row.staff || last10(String(row.from_number || "")).length < 10) return "";
  if (row.job_id) {
    const job = await getDoc(org, "jobs/" + row.job_id);
    if (!job || (job.status !== "lead" && job.status !== "quoted")) return "";
    const w = await jobWrite(org, String(row.job_id), (j) => {
      if (j.status !== "lead" && j.status !== "quoted") return j;
      const s = { ...mapOf(j.sales) };
      s.missed = { at: now };
      j.sales = s;
      addLog(j, now, "Missed their call on the company line");
      return j;
    });
    return w.ok ? "It's on their lead in Sales." : "";
  }
  const id = "m" + randToken() + randToken().slice(0, 4);
  const job = leadJob(id, now, S, { phone: fmtLine(String(row.from_number)), source: "Missed call" }, { missed: { at: now } });
  addLog(job, now, "Missed call on the company line: a new lead to call back");
  await rest("POST", "docs", { org_id: org, path: "jobs/" + id, collection: "jobs", doc_id: id, data: job, updated_at: nowIso() });
  try { await patchLog(row.id, { job_id: id }); } catch (e) { console.error("missed call log", e); }
  return "It's in Sales as a new lead.";
}
// MoveCrew's call center team's phones, for a company with the service on (none without it, or before its tables)
async function ccRingNumbers(org: string): Promise<string[]> {
  try {
    const on = await rest("GET", "cc_orgs?select=org_id&org_id=eq." + q(org) + "&limit=1");
    if (!on || !on[0]) return [];
    return (await ccTeam()).map((t: J) => e164(t.phone)).filter(Boolean);
  } catch {
    return [];
  }
}
async function findJobByPhone(org: string, phone: string): Promise<J> {
  const d = last10(phone);
  if (d.length < 7) return null;
  const pat = "*" + d.slice(-7).split("").join("*");
  const rows = await rest("GET", "docs?select=doc_id,data&org_id=eq." + q(org) + "&collection=eq.jobs&" +
    q("data->d->>phone") + "=ilike." + q(pat) + "&order=updated_at.desc&limit=25");
  const hits = (rows || []).filter((r: J) => r.data && r.data.d && last10(r.data.d.phone) === d);
  if (!hits.length) return null;
  const rank: J = { active: 0, booked: 1, done: 2, quoted: 3, lead: 4, paid: 5, lost: 6 };
  hits.sort((a: J, b: J) => (rank[a.data.status] ?? 9) - (rank[b.data.status] ?? 9));
  return { id: hits[0].doc_id, job: hits[0].data };
}

async function handleTwilio(sub: string, url: URL, p: Record<string, string>): Promise<Response> {
  const B = base();
  const logId = url.searchParams.get("log") || "";

  if (sub === "status") {
    if (!logId) return xml("");
    const row = await getLog(logId);
    if (!row) return xml("");
    if (p.MessageStatus) {
      await patchLog(logId, { status: p.MessageStatus, error: p.ErrorCode ? "Twilio error " + p.ErrorCode : row.error });
    } else if (p.CallStatus) {
      // Your phone never picked up (or was busy): record it, unless the customer leg already reported.
      if (["no-answer", "busy", "failed", "canceled"].indexOf(p.CallStatus) >= 0 && row.status === "calling-you") {
        await patchLog(logId, { status: "you-missed" });
      } else if (row.status === "calling-you") {
        await patchLog(logId, { status: "not-connected" });
      }
    }
    return xml("");
  }

  if (sub === "bridge") {
    const row = await getLog(logId);
    if (!row) return xml("<Hangup/>");
    return xml('<Gather numDigits="1" timeout="8" action="' + x(B + "/twilio/connect?log=" + logId) + '">' +
      "<Say>Move Crew. Press 1 to call " + x(row.party || "the customer") + " from the company line.</Say></Gather>" +
      "<Say>No key pressed. Goodbye.</Say>");
  }

  if (sub === "connect") {
    const row = await getLog(logId);
    if (!row || p.Digits !== "1") {
      if (row) await patchLog(logId, { status: "not-connected" });
      return xml("<Hangup/>");
    }
    await patchLog(logId, { status: "dialing" });
    return xml("<Say>Connecting.</Say>" +
      '<Dial callerId="' + x(row.from_number) + '" timeout="30" answerOnBridge="true" action="' + x(B + "/twilio/dialed?log=" + logId) + '">' +
      "<Number>" + x(row.to_number) + "</Number></Dial>");
  }

  if (sub === "dialed") {
    const st = p.DialCallStatus || "";
    await patchLog(logId, {
      status: st === "completed" ? "answered" : (st || "ended"),
      duration_sec: parseInt(p.DialCallDuration || "0", 10) || 0,
    });
    return xml("<Hangup/>");
  }

  // Everything below is the company number receiving a call or a text.
  const line = await lineByNumber(e164(p.To || p.Called || ""));
  if (sub === "whisper") {
    const row = logId ? await getLog(logId) : null;
    if (url.searchParams.get("cc") === "1" && row) {
      // MoveCrew's call center answers for many companies: which one this is, first
      const l = await lineByNumber(String(row.to_number || ""));
      const S0 = l ? await getDoc(l.org_id, "org/settings") : null;
      return xml("<Say>Call for " + x(company(S0)) + ", from " + x(row.party || "a customer") + ".</Say>");
    }
    return xml("<Say>Move Crew call from " + x((row && row.party) || "a customer") + ".</Say>");
  }
  if (!line) return xml(sub === "sms" ? "" : "<Say>This number is not in service.</Say><Hangup/>");
  const org = line.org_id;
  const S = await getDoc(org, "org/settings");
  const C = contacts(S);
  const from = e164(p.From || "");

  if (sub === "voice") {
    const hit = await findJobByPhone(org, from);
    const staff = hit ? "" : staffByPhone(S, from);
    const party = hit ? ((hit.job.d && hit.job.d.name) || "a customer") : (staff || "an unknown caller");
    const row = await logRow({
      org_id: org, job_id: hit ? hit.id : null, channel: "call", direction: "in", purpose: "callback",
      staff: staff || null, party, to_number: line.phone_number, from_number: from, status: "ringing", sid: p.CallSid || null,
    });
    const ring = ringNames(S), own = ring.map((n) => e164(C[n]));
    // a caller who works here isn't a sale, and doesn't ring the call center
    const cc = staff ? [] : (await ccRingNumbers(org)).filter((n) => own.indexOf(n) < 0).slice(0, Math.max(0, 10 - own.length));
    if (!ring.length && !cc.length) {
      await patchLog(row.id, { status: "missed", error: "No one is set to answer the company line" });
      try { await missedToSales(org, S, row); } catch (e) { console.error("missed call lead", e); }
      return xml("<Say>Thanks for calling " + x(company(S)) + ". No one can take your call right now. We will call you back.</Say><Hangup/>");
    }
    return xml('<Dial callerId="' + x(line.phone_number) + '" timeout="22" action="' + x(B + "/twilio/after?log=" + row.id) + '">' +
      ring.map((n) => '<Number url="' + x(B + "/twilio/whisper?log=" + row.id) + '">' + x(e164(C[n])) + "</Number>").join("") +
      cc.map((n) => '<Number url="' + x(B + "/twilio/whisper?log=" + row.id + "&cc=1") + '">' + x(n) + "</Number>").join("") +
      "</Dial>");
  }

  if (sub === "after") {
    const row = await getLog(logId);
    const st = p.DialCallStatus || "";
    if (st === "completed") {
      if (row) await patchLog(logId, { status: "answered", duration_sec: parseInt(p.DialCallDuration || "0", 10) || 0 });
      return xml("<Hangup/>");
    }
    if (row) {
      await patchLog(logId, { status: "missed" });
      let where = "";
      try { where = await missedToSales(org, S, row); } catch (e) { console.error("missed call lead", e); }
      const who = row.party || "someone";
      const body = company(S) + ": Missed call on the company line from " + gsm(who) + " " + (row.from_number || "") + ". " +
        (where ? where + " Call them back from MoveCrew." : "Call them back from MoveCrew.");
      for (const n of ringNames(S)) await sendText({ org, line, jobId: row.job_id || undefined, purpose: "missed-call", staff: n, to: C[n], body });
    }
    return xml("<Say>Sorry, no one could get to the phone. We got your number and will call you right back.</Say><Hangup/>");
  }

  if (sub === "sms") {
    const text = String(p.Body || "").slice(0, 1000);
    const staff = staffByPhone(S, from);
    const hit = staff ? null : await findJobByPhone(org, from);
    const party = staff || (hit ? (hit.job.d && hit.job.d.name) || "a customer" : from);
    await logRow({
      org_id: org, job_id: hit ? hit.id : null, channel: "sms", direction: "in", purpose: staff ? "reply" : "customer-text",
      staff: staff || null, party, to_number: line.phone_number, from_number: from, body: text, status: "received", sid: p.MessageSid || null,
    });
    if (hit && !staff && (hit.job.status === "lead" || hit.job.status === "quoted")) {
      try { await salesTextIn(org, hit.id, text); } catch (e) { console.error("sales text in", e); }
    }
    if (/^\s*(stop|stopall|unsubscribe|cancel|end|quit|start|unstop|help|info)\s*$/i.test(text)) return xml("");
    if (staff) {
      // A mover answering an alert: drop it into the app chat, as a message to dispatch.
      const disp = ((S && S.office) || []).find((o: J) => o.kind === "dispatch") || ((S && S.office) || [])[0];
      if (disp && disp.name !== staff) {
        const id = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
        const t = "dm:" + [disp.name, staff].sort().join("|");
        await rest("POST", "docs", {
          org_id: org, path: "chat/" + id, collection: "chat", doc_id: id, updated_at: new Date().toISOString(),
          data: { id, t, from: staff, text: text + "\n(sent by text message)", ts: Date.now(), k: "text" },
        });
      }
      return xml("");
    }
    const body = company(S) + ": Text to the company line from " + gsm(party) + ": " + gsm(text);
    for (const n of ringNames(S)) await sendText({ org, line, jobId: hit ? hit.id : undefined, purpose: "forward", staff: n, to: C[n], body: body.slice(0, 600) });
    return xml("");
  }

  return xml("");
}

/* ---------- entry ---------- */
/* ---------- walk-through video calls (Sales, batch 7, Nov 19) ----------
   Richie: "The walk through videos should be saved to the crew notes so they can veiw it and see what they are in for",
   then picked "MoveCrew runs the call" and "Delete 30 days after move".
   The office or the call center person starts the call from the lead (a video walk-through, batch 6); the customer opens
   the link in the walk-through text on their phone (walk.html on the website: no app and no sign-in). The link's code
   is <company>.<job>.<room>, the room being the job's survey.room, made by the app when the walk-through is set. The two
   connect straight to each other (WebRTC; Twilio's relay helps phones on cell data when Twilio's keys are in, else a
   public STUN server); the host's MoveCrew records the customer's camera and both voices and saves it in parts to the
   private walk-videos bucket, and each saved part goes on the job (walkVids), where the crew on the job and the office
   watch it in the job's notes. A video goes 30 days after the move is paid (or the lead was lost), and new ones stop
   before the storage reaches WALK_CAP_MB (800 to start: the free plan has 1 GB in all).
   The call's offer and answer wait in walk_rooms (one row per job; only this function reads or writes it).
   supabase-walk.sql makes the bucket, the table and walk_space(). */
const WALK_BUCKET = "walk-videos";
export const WALK_PART_MAX = 50 * 1024 * 1024;   // the free plan's largest file
export const WALK_KEEP_DAYS = 30;
const WALK_TYPES: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm" };
const WALK_MB_PER_MIN = 4.2;                      // what the host's recorder makes (500 kb/s video, 48 kb/s sound), and a bit
const WALK_OPEN = ["lead", "quoted", "booked"];
const WALK_ROOM_RE = /^[A-Za-z0-9_-]{12,40}$/;
const WALK_CALL_RE = /^[A-Za-z0-9_-]{6,40}$/;
export function walkCap(): number {
  const mb = Number(env("WALK_CAP_MB"));
  return Math.round((mb > 0 ? mb : 800) * 1048576);
}
// the link's code: <company>.<job>.<room>
export function walkParse(code: unknown): { org: string; jobId: string; room: string } | null {
  const m = /^([A-Za-z0-9-]{1,40})\.([A-Za-z0-9_-]{1,40})\.([A-Za-z0-9_-]{12,40})$/.exec(String(code == null ? "" : code).trim());
  return m ? { org: m[1], jobId: m[2], room: m[3] } : null;
}
function walkFresh(at: unknown, ms = 9000): boolean {
  const t = Date.parse(String(at || ""));
  return t > 0 && Date.now() - t < ms;
}
function walkSdp(d: J, type: string): J {
  const sdp = d && typeof d.sdp === "string" ? d.sdp : "";
  return sdp && sdp.length < 24000 && /^v=0/.test(sdp) ? { type, sdp } : null;
}
// which moves' videos are due to go: paid 30 days ago (the latest payment's day), lost 30 days ago, or the job is gone
function walkPaidAt(job: J): number {
  let d = "";
  Object.values(mapOf(job.payments)).forEach((p: J) => {
    if (!p || typeof p !== "object") return;
    const counts = p.stripe ? p.live !== false : Number(p.amt) > 0;
    if (counts && typeof p.date === "string" && p.date > d) d = p.date;
  });
  if (d) return Date.parse(d + "T12:00:00Z") || 0;
  return Number(job.finishedAt) || 0;
}
function walkLostAt(job: J): number {
  const l = job.sales && job.sales.lost;
  if (l && Number(l.at) > 0) return Number(l.at);
  let t = 0;
  Object.values(mapOf(job.log)).forEach((e: J) => { if (e && /^(Status: Lost|Marked lost)/.test(String(e.ev)) && Number(e.ts) > t) t = Number(e.ts); });
  return t || Number(job.createdAt) || 0;
}
export function walkDue(job: J, now = Date.now()): string {
  if (!job) return "gone";
  const keep = WALK_KEEP_DAYS * 864e5;
  if (job.status === "paid") { const t = walkPaidAt(job); return t > 0 && now - t >= keep ? "paid" : ""; }
  if (job.status === "lost") { const t = walkLostAt(job); return t > 0 && now - t >= keep ? "lost" : ""; }
  return "";
}
export function walkVidsOf(job: J): J[] {
  return Object.values(mapOf(job && job.walkVids)).filter((v: J) => v && typeof v === "object" && typeof v.path === "string");
}
function walkMins(secs: unknown): string {
  const m = Math.max(1, Math.round((Number(secs) || 0) / 60));
  return m + " min";
}

/* storage, as the service role */
function storageUrl(p: string): string { return env("SUPABASE_URL").replace(/\/+$/, "") + "/storage/v1/" + p; }
async function storage(method: string, p: string, body?: J): Promise<J> {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const headers: Record<string, string> = { apikey: key, Authorization: "Bearer " + key };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(storageUrl(p), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error("storage " + r.status + ": " + t.slice(0, 200));
  return t ? JSON.parse(t) : null;
}
const walkEnc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
// an address the host's MoveCrew puts one part to, good for 2 hours (Storage's own limit)
async function walkUploadUrl(path: string): Promise<string> {
  const out = await storage("POST", "object/upload/sign/" + WALK_BUCKET + "/" + walkEnc(path), {});
  const rel = String((out && out.url) || "");
  if (!/[?&]token=/.test(rel)) throw new Error("storage gave no upload token");
  return storageUrl(rel.replace(/^\//, ""));
}
async function walkWatchUrl(path: string, secs: number): Promise<string> {
  const out = await storage("POST", "object/sign/" + WALK_BUCKET + "/" + walkEnc(path), { expiresIn: secs });
  const rel = String((out && (out.signedURL || out.signedUrl)) || "");
  if (!rel) throw new Error("storage gave no link");
  return encodeURI(storageUrl(rel.replace(/^\//, "")));
}
async function walkList(prefix: string): Promise<J[]> {
  const out: J[] = [];
  for (let off = 0; off < 10000; off += 1000) {
    const page = await storage("POST", "object/list/" + WALK_BUCKET, { prefix, limit: 1000, offset: off, sortBy: { column: "name", order: "asc" } });
    if (!Array.isArray(page)) break;
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}
async function walkRemoveFiles(paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += 100) await storage("DELETE", "object/" + WALK_BUCKET, { prefixes: paths.slice(i, i + 100) });
}
// how much is stored: {walk, all} in bytes (walk_space() in supabase-walk.sql)
export async function walkSpace(): Promise<{ walk: number; all: number }> {
  const r = await rest("POST", "rpc/walk_space", {});
  return { walk: Number(r && r.walk) || 0, all: Number(r && r.all) || 0 };
}
function walkMinsLeft(all: number): number {
  return Math.max(0, Math.floor((walkCap() - all) / 1048576 / WALK_MB_PER_MIN));
}

/* the relay for phones on cell data: Twilio's (Network Traversal Service) when its keys are in, else STUN only */
let walkIceCache: { at: number; list: J[] } | null = null;
export async function walkIce(): Promise<J[]> {
  const stun = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  const sid = env("TWILIO_ACCOUNT_SID"), tok = env("TWILIO_AUTH_TOKEN");
  if (!sid || !tok) return stun;
  if (walkIceCache && Date.now() - walkIceCache.at < 30 * 60e3) return walkIceCache.list;
  try {
    const r = await fetch("https://api.twilio.com/2010-04-01/Accounts/" + encodeURIComponent(sid) + "/Tokens.json", {
      method: "POST",
      headers: { Authorization: "Basic " + btoa(sid + ":" + tok), "Content-Type": "application/x-www-form-urlencoded" },
      body: "Ttl=7200",
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) { console.error("twilio ice", r.status); return stun; }
    const out = await r.json();
    const list = (Array.isArray(out && out.ice_servers) ? out.ice_servers : []).map((s: J) => {
      const o: J = { urls: s.urls || s.url };
      if (s.username) o.username = s.username;
      if (s.credential) o.credential = s.credential;
      return o;
    }).filter((s: J) => typeof s.urls === "string" || Array.isArray(s.urls));
    if (!list.length) return stun;
    walkIceCache = { at: Date.now(), list };
    return list;
  } catch (e) {
    console.error("twilio ice", e);
    return stun;
  }
}

/* the room: one row per job (walk_rooms) */
async function walkRoom(org: string, jobId: string): Promise<J> {
  const rows = await rest("GET", "walk_rooms?select=*&org_id=eq." + q(org) + "&job_id=eq." + q(jobId) + "&limit=1");
  return rows && rows[0] ? rows[0] : null;
}
async function walkRoomPut(org: string, jobId: string, row: J): Promise<void> {
  await rest("POST", "walk_rooms?on_conflict=org_id,job_id", { org_id: org, job_id: jobId, ...row, updated_at: nowIso() }, "resolution=merge-duplicates");
}
async function walkRoomPatch(org: string, jobId: string, patch: J): Promise<void> {
  await rest("PATCH", "walk_rooms?org_id=eq." + q(org) + "&job_id=eq." + q(jobId), { ...patch, updated_at: nowIso() });
}

/* the videos that are due to go, in one company or all of them: their files, then their place on the job. The files
   no job has (a part saved but never put on its job, or a job deleted since) go after a day. */
export async function walkSweep(org?: string, now = Date.now()): Promise<number> {
  let removed = 0;
  const rows: J[] = (await rest("GET", "docs?select=org_id,doc_id,data&collection=eq.jobs&data->walkVids=not.is.null" + (org ? "&org_id=eq." + q(org) : ""))) || [];
  const known: Record<string, Record<string, boolean>> = {};
  for (const r of rows) {
    const job = r.data, vids = walkVidsOf(job);
    const why = walkDue(job, now);
    const k = r.org_id + "/" + r.doc_id;
    known[k] = {};
    vids.forEach((v: J) => { known[k][v.path] = true; });
    if (!why || !vids.length) continue;
    const paths = vids.map((v: J) => String(v.path)).filter((p: string) => p.indexOf(r.org_id + "/" + r.doc_id + "/") === 0);
    if (paths.length) await walkRemoveFiles(paths);
    const w = await jobWrite(r.org_id, r.doc_id, (j) => {
      const left = { ...mapOf(j.walkVids) };
      vids.forEach((v: J) => { delete left[v.id]; });
      if (Object.keys(left).length) j.walkVids = left; else delete j.walkVids;
      addLog(j, now, "Walk-through video removed: " + WALK_KEEP_DAYS + " days after the " + (why === "lost" ? "lead was lost" : "move was paid"));
      return j;
    });
    if (w.ok) { removed += vids.length; known[k] = {}; }
  }
  // the files no job has
  const orgs = org ? [org] : (await walkList("")).filter((e: J) => !e.id && e.name).map((e: J) => String(e.name));
  for (const o of orgs) {
    const jobs = (await walkList(o + "/")).filter((e: J) => !e.id && e.name).map((e: J) => String(e.name));
    for (const jid of jobs) {
      const k = o + "/" + jid, files = (await walkList(k + "/")).filter((e: J) => e.id && e.name);
      let have = known[k];
      if (!have) {
        // not among the jobs with videos: gone, or a job that never got its part
        have = {};
        const doc = await getDoc(o, "jobs/" + jid);
        walkVidsOf(doc).forEach((v: J) => { have[v.path] = true; });
      }
      const stray = files.filter((f: J) => !have[k + "/" + f.name] && now - (Date.parse(String(f.created_at || f.updated_at || "")) || now) > 864e5)
        .map((f: J) => k + "/" + f.name);
      if (stray.length) { await walkRemoveFiles(stray); removed += stray.length; }
    }
  }
  return removed;
}

/* the host's side (the app's /app actions walk_…) */
export async function walkApp(org: string, me: J, jobId: string, b: J): Promise<J> {
  const act = String(b.action || "");
  const office = me.role === "owner" || me.role === "dispatch";
  if (act === "walk_sweep") {
    if (!office) return { ok: false, message: "Only the owner and dispatch clear out videos.", status: 403 };
    return { ok: true, removed: await walkSweep(org) };
  }
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(jobId)) return { ok: false, message: "Missing job", status: 400 };
  const [S, job] = await Promise.all([getDoc(org, "org/settings"), getDoc(org, "jobs/" + jobId)]);
  if (!job) return { ok: false, message: "That job isn't here any more." };
  const sales = await salesMay(org, me, S);
  const name = String(me.staff || "") || (me.cc ? "the call center" : "the office");
  if (act === "walk_watch" || act === "walk_remove") {
    const v = mapOf(job.walkVids)[String(b.id || "")];
    if (!v || typeof v.path !== "string") return { ok: false, message: "That video isn't here any more." };
    if (act === "walk_remove") {
      if (!office) return { ok: false, message: "Only the owner and dispatch delete walk-through videos.", status: 403 };
      await walkRemoveFiles([v.path]);
      const now = Date.now();
      const w = await jobWrite(org, jobId, (j) => {
        const left = { ...mapOf(j.walkVids) };
        delete left[v.id];
        if (Object.keys(left).length) j.walkVids = left; else delete j.walkVids;
        addLog(j, now, "Walk-through video" + (Number(v.part) > 1 ? ", part " + v.part + "," : "") + " deleted by " + name);
        return j;
      });
      return w.ok ? { ok: true } : w;
    }
    const onJob = ((job.assign && job.assign.crew) || []).indexOf(me.staff) >= 0;
    const cc = sales && ["lead", "quoted", "booked", "active"].indexOf(job.status) >= 0;
    if (!office && !onJob && !cc) return { ok: false, message: "You can watch the walk-through videos of your own jobs.", status: 403 };
    return { ok: true, url: await walkWatchUrl(v.path, 3 * 3600), until: Date.now() + 3 * 3600e3 };
  }
  if (!sales) return { ok: false, message: "Only the office and the call center run walk-throughs.", status: 403 };
  if (WALK_OPEN.indexOf(job.status) < 0 && act !== "walk_part" && act !== "walk_saved") return { ok: false, message: "Walk-throughs are for open quotes and booked moves." };
  const room = String(b.room || "");
  if (!WALK_ROOM_RE.test(room)) return { ok: false, message: "This walk-through has no room yet. Set it again.", status: 400 };
  const h = await sha(room);
  if (act === "walk_open") {
    let row: J;
    try { row = await walkRoom(org, jobId); } catch (e) { console.error("walk_rooms", e); return { ok: false, message: "Video calls aren't set up on the server yet (supabase-walk.sql)." }; }
    const same0 = !!row && row.room === h;
    // the same walk-through: the customer may be waiting already; a new one starts clean
    await walkRoomPut(org, jobId, {
      room: h, host_uid: me.uid || null, host_name: name, host_at: nowIso(), offer: null, offer_seq: same0 ? Number(row.offer_seq) || 0 : 0,
      answer: null, answer_seq: same0 ? Number(row.answer_seq) || 0 : 0, ended_at: null,
      ...(same0 ? {} : { cust_at: null, created_at: nowIso() }),
    });
    let space: J = { ok: false, mins: 0, why: "setup" };
    try {
      try { await walkSweep(org); } catch (e) { console.error("walk sweep", e); }
      const sp = await walkSpace();
      const mins = walkMinsLeft(sp.all);
      space = { ok: mins >= 2, mins, why: mins >= 2 ? "" : "full" };
    } catch (e) { console.error("walk space", e); }
    return { ok: true, ice: await walkIce(), space, here: same0 && walkFresh(row.cust_at), seq: same0 ? Number(row.offer_seq) || 0 : 0 };
  }
  if (act === "walk_poll" || act === "walk_offer" || act === "walk_end") {
    const row = await walkRoom(org, jobId);
    if (!row || row.room !== h) return { ok: false, gone: true, message: "This walk-through was set again, so this call stopped." };
    if (row.host_uid && me.uid && row.host_uid !== me.uid) return { ok: false, gone: true, message: (row.host_name || "Someone else") + " started this call on another device." };
    if (act === "walk_poll") {
      await walkRoomPatch(org, jobId, { host_at: nowIso() });
      const seq = Number(row.offer_seq) || 0, aseq = Number(row.answer_seq) || 0;
      return { ok: true, here: walkFresh(row.cust_at), seq, answer: row.answer && aseq === seq && seq > 0 ? { seq, type: "answer", sdp: row.answer.sdp } : null };
    }
    if (act === "walk_offer") {
      const sdp = walkSdp(b, "offer"), seq = Math.floor(Number(b.seq));
      if (!sdp) return { ok: false, message: "That call offer didn't come through.", status: 400 };
      if (!(seq > (Number(row.offer_seq) || 0)) || seq > 1e6) return { ok: false, seq: Number(row.offer_seq) || 0, message: "That call offer is out of date." };
      await walkRoomPatch(org, jobId, { offer: { sdp: sdp.sdp }, offer_seq: seq, answer: null, host_at: nowIso() });
      return { ok: true, seq };
    }
    // walk_end: the call is over; when it happened ({done, secs}), the walk-through is done
    await walkRoomPatch(org, jobId, { ended_at: nowIso(), offer: null, answer: null });
    if (b.done) {
      const now = Date.now(), secs = Math.max(0, Math.min(6 * 3600, Number(b.secs) || 0));
      await jobWrite(org, jobId, (j) => {
        const s = j.survey && typeof j.survey === "object" ? j.survey : null;
        if (!s || s.room !== room || s.done) return j;
        j.survey = { ...s, done: now };
        addLog(j, now, "Walk-through done (video call, " + walkMins(secs) + "), by " + name);
        return j;
      });
    }
    return { ok: true };
  }
  if (act === "walk_part" || act === "walk_saved") {
    const call = String(b.call || ""), part = Math.floor(Number(b.part)), ext = WALK_TYPES[String(b.type || "").split(";")[0]];
    if (!WALK_CALL_RE.test(call) || !(part >= 1 && part <= 40) || !ext) return { ok: false, message: "That video part isn't right.", status: 400 };
    const path = org + "/" + jobId + "/" + call + "-" + part + "." + ext, id = call + "-" + part;
    if (act === "walk_part") {
      const bytes = Number(b.bytes) || 0;
      if (!(bytes > 0)) return { ok: false, message: "That video part is empty.", status: 400 };
      if (bytes > WALK_PART_MAX) return { ok: false, message: "That video part is too big to save (50 MB at most)." };
      let sp: { walk: number; all: number };
      try { sp = await walkSpace(); } catch (e) { console.error("walk space", e); return { ok: false, message: "Video saving isn't set up on the server yet (supabase-walk.sql)." }; }
      if (sp.all + bytes > walkCap()) {
        try { await walkSweep(); } catch (e) { console.error("walk sweep", e); }
        sp = await walkSpace();
        if (sp.all + bytes > walkCap()) return { ok: false, full: true, message: "Video storage is full, so this part wasn't saved. Delete old walk-through videos, or move MoveCrew's Supabase to a plan with more room." };
      }
      return { ok: true, path, url: await walkUploadUrl(path) };
    }
    // walk_saved: the part is in storage; it goes on the job
    const name0 = path.split("/").pop() || "";
    const f = (await walkList(org + "/" + jobId + "/")).find((e: J) => e && e.name === name0 && e.id);
    if (!f) return { ok: false, message: "That video part isn't in storage. Save it again." };
    const at = Math.min(Date.now(), Math.max(0, Number(b.at) || Date.now())), secs = Math.max(1, Math.min(3600, Math.round(Number(b.secs) || 0)));
    const v = { id, call, part, path, at, secs, bytes: Number(f.metadata && f.metadata.size) || 0, type: String(b.type).split(";")[0], by: name };
    const now = Date.now();
    const w = await jobWrite(org, jobId, (j) => {
      const all = { ...mapOf(j.walkVids) };
      if (all[id] && all[id].path === path) return j;   // saved already (a retry)
      all[id] = v;
      j.walkVids = all;
      addLog(j, now, "Walk-through video" + (part > 1 ? ", part " + part + "," : "") + " saved (" + walkMins(secs) + "), by " + name);
      return j;
    });
    return w.ok ? { ok: true, video: v } : w;
  }
  return { ok: false, message: "Unknown action", status: 400 };
}

/* the customer's side: POST /walk {action:'join'|'poll'|'answer'|'bye', w:<the link's code>}. No sign-in: the code is
   the key, and it works only while the job's walk-through has that room and the job is open. */
const walkTries: Record<string, { n: number; at: number }> = {};
function walkLimited(code: string): boolean {
  const now = Date.now(), t = walkTries[code];
  if (!t || now - t.at > 60e3) {
    if (Object.keys(walkTries).length > 500) Object.keys(walkTries).forEach((k) => { if (now - walkTries[k].at > 60e3) delete walkTries[k]; });
    walkTries[code] = { n: 1, at: now };
    return false;
  }
  t.n++;
  return t.n > 150;
}
export async function handleWalk(req: Request): Promise<Response> {
  let b: J = {};
  try { b = await req.json(); } catch { return json({ ok: false, message: "Bad request" }, 400); }
  const nope = { ok: false, message: "This walk-through link isn't working any more. Call or text your mover for a new one." };
  const c = walkParse(b && b.w);
  if (!c) return json(nope);
  if (walkLimited(String(b.w))) return json({ ok: false, message: "Too many tries. Wait a minute, then try again." }, 429);
  try {
    const h = await sha(c.room);
    const [job, row] = await Promise.all([getDoc(c.org, "jobs/" + c.jobId).catch(() => null), walkRoom(c.org, c.jobId).catch(() => null)]);
    const s = job && job.survey && typeof job.survey === "object" ? job.survey : null;
    const mine = !!s && typeof s.room === "string" && same(s.room, c.room), inRow = !!row && row.room === h;
    if (!job || !(mine || inRow) || WALK_OPEN.indexOf(job.status) < 0) return json(nope);
    const act = String(b.action || "");
    const over = (mine && !!s.done) || (inRow && !!row.ended_at);
    if (act === "join") {
      const S = await getDoc(c.org, "org/settings");
      if (inRow) await walkRoomPatch(c.org, c.jobId, { cust_at: nowIso() });
      else await walkRoomPut(c.org, c.jobId, { room: h, cust_at: nowIso() });
      const first = String((job.d && job.d.name) || "").trim().split(/\s+/)[0] || "";
      const host = String((inRow && row.host_name) || (s && s.who) || "").trim();
      return json({
        ok: true, company: company(S), first: /&|\b(and|family|inc|llc|law|co|company|corp|group)\b/i.test(String((job.d && job.d.name) || "")) ? "" : first,
        host: host.split(/\s+/)[0] || "", at: s && Number(s.at) > 0 ? Number(s.at) : 0, over, ice: await walkIce(),
        live: inRow && walkFresh(row.host_at, 15000), seq: inRow ? Number(row.offer_seq) || 0 : 0,
      });
    }
    if (act === "poll") {
      if (!inRow) { await walkRoomPut(c.org, c.jobId, { room: h, cust_at: nowIso() }); return json({ ok: true, offer: null, over, live: false }); }
      await walkRoomPatch(c.org, c.jobId, { cust_at: nowIso() });
      const seq = Number(row.offer_seq) || 0, seen = Number(b.seen) || 0;
      const offer = row.offer && seq > seen && !row.ended_at ? { seq, type: "offer", sdp: row.offer.sdp } : null;
      return json({ ok: true, offer, over, ended: !!row.ended_at, live: walkFresh(row.host_at, 15000) });
    }
    if (act === "answer") {
      const sdp = walkSdp(b, "answer"), seq = Math.floor(Number(b.seq));
      if (!sdp || !inRow) return json({ ok: false, message: "That didn't come through. Try again." }, 400);
      if (seq !== (Number(row.offer_seq) || 0)) return json({ ok: false, stale: true, message: "The call was started again. Hang on." });
      await walkRoomPatch(c.org, c.jobId, { answer: { sdp: sdp.sdp }, answer_seq: seq, cust_at: nowIso() });
      return json({ ok: true });
    }
    if (act === "bye") {
      if (inRow) await walkRoomPatch(c.org, c.jobId, { cust_at: null });
      return json({ ok: true });
    }
    return json({ ok: false, message: "Unknown action" }, 400);
  } catch (e) {
    console.error("walk", e);
    return json({ ok: false, message: "Something went wrong on the server. Try again in a minute." }, 500);
  }
}

export async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const at = url.pathname.indexOf("/" + FN);
  const sub = at >= 0 ? url.pathname.slice(at + FN.length + 1) : url.pathname;
  if (req.method === "GET") {
    const pl = /^\/p\/([A-Za-z0-9]{8,16})\/?$/.exec(sub);
    try {
      if (pl) return await payRedirect(pl[1]);
    } catch (e) { console.error(e); return text("Something went wrong. Try the link again in a minute.", 500); }
    if (/^\/pay\/done\/?$/.test(sub)) return text("Payment received. Thank you!\n\nYou can close this page.");
    // where Stripe's sign-up for a company's own account sends the owner back to
    if (/^\/connect\/done\/?$/.test(sub)) return text("Thanks, that's all Stripe needed for now.\n\nGo back to MoveCrew: Setup › Payments shows when Stripe has finished checking your details and card payments are on.");
    if (/^\/connect\/again\/?$/.test(sub)) return text("This Stripe sign-up link has expired or was already used.\n\nGo back to MoveCrew and press Continue with Stripe in Setup › Payments for a fresh one.");
    // where Stripe's membership checkout and billing pages send the owner back to
    if (/^\/member\/done\/?$/.test(sub)) return text("Thanks! Your MoveCrew membership is set up.\n\nGo back to MoveCrew: Setup › Membership shows it.");
    if (/^\/member\/back\/?$/.test(sub)) return text("Go back to MoveCrew: Setup › Membership shows where your membership stands.");
    // where Square's sign-in sends the owner back to (Connect with Square)
    if (/^\/square\/oauth\/?$/.test(sub)) {
      try { return await sqBack(url); } catch (e) { console.error("square sign-in", e); return text("Something went wrong connecting Square. Go back to MoveCrew and try again.", 500); }
    }
  }
  if (req.method !== "POST") return json({ ok: false, message: "POST only" }, 405);
  if (sub === "/app" || sub === "/app/") return handleApp(req);
  if (sub === "/lead" || sub === "/lead/") {
    let b: J = {};
    try { b = await req.json(); } catch { /* not JSON: answered below */ }
    try { return json(await webLead(b && typeof b === "object" ? b : {})); } catch (e) { console.error("web lead", e); return json({ ok: false, message: "Something went wrong. Please call us instead." }, 500); }
  }
  if (sub === "/walk" || sub === "/walk/") return handleWalk(req);
  if (sub === "/stripe" || sub === "/stripe/") return handleStripe(req);
  if (sub === "/stripe/connect" || sub === "/stripe/connect/") return handleStripe(req, "connect");
  if (sub === "/square" || sub === "/square/") return handleSquare(req);
  if (/^\/cron\/tomorrow\/?$/.test(sub)) {
    const secret = env("TALLY_CRON_SECRET");
    if (!secret || !same(secret, req.headers.get("x-tally-cron") || "")) return json({ ok: false, message: "Forbidden" }, 403);
    // the walk-through videos that are due to go: on their own, so the texts going wrong doesn't keep them
    let wv: J = null;
    try { wv = { removed: await walkSweep() }; } catch (e) { console.error("walk sweep", e); wv = { ok: false }; }
    try {
      const t = await runTomorrow();
      let f: J = null;
      try { f = await runFollowUps(); } catch (e) { console.error("follow-ups", e); f = { ok: false }; }
      return json({ ...t, follow: f, walk: wv });
    } catch (e) { console.error(e); return json({ ok: false, message: "Something went wrong on the server.", walk: wv }, 500); }
  }
  const m = /^\/twilio\/([a-z]+)\/?$/.exec(sub);
  if (!m) return json({ ok: false, message: "Not found" }, 404);
  const form = new URLSearchParams(await req.text());
  const p: Record<string, string> = {};
  form.forEach((v, k) => { p[k] = v; });
  const expected = await twilioSignature(base() + "/twilio/" + m[1] + url.search, p, env("TWILIO_AUTH_TOKEN"));
  if (!env("TWILIO_AUTH_TOKEN") || !same(expected, req.headers.get("x-twilio-signature") || "")) {
    return new Response("Forbidden", { status: 403 });
  }
  try {
    return await handleTwilio(m[1], url, p);
  } catch (e) {
    console.error(e);
    return xml(m[1] === "voice" ? "<Say>Sorry, something went wrong. Please call again.</Say><Hangup/>" : "");
  }
}

// deno-lint-ignore no-explicit-any
if (typeof (globalThis as any).Deno !== "undefined" && !(globalThis as any).__TALLY_TEST) (globalThis as any).Deno.serve(handle);
