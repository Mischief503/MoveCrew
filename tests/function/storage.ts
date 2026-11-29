// Which storage units are free for a move into storage (batch 13f, action "sto_open"): at Finish job the crew lead
// checks the units the move went into and can tap on another, and a crew phone reads only its own jobs, so it asks
// the server. Free: in Setup › Storage, not in an open storage account, not held for a move booked before this one.
// Run: deno run -A tests/function/storage.ts
// deno-lint-ignore-file no-explicit-any
(globalThis as any).__TALLY_TEST = true;
Deno.env.set("SUPABASE_URL", "https://proj.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
const fn = await import("../../supabase/functions/tally-twilio/index.ts");
const BASE = "https://proj.supabase.co/functions/v1/tally-twilio";

let failures = 0, passes = 0;
function ok(c: unknown, m: string) { if (c) { passes++; console.log("PASS", m); } else { failures++; console.log("FAIL", m); } }
const clone = (o: any) => o === undefined ? undefined : JSON.parse(JSON.stringify(o));

/* ---------- an in-memory database: auth, members, and the docs with PostgREST's JSON filters and selects ---------- */
const DB: Record<string, any[]> = { docs: [], members: [] };
const asked: string[] = [];
const USERS: Record<string, string> = { "t-owner": "u-owner", "t-marcus": "u-marcus", "t-tanya": "u-tanya", "t-other": "u-other" };
// "data->d->>jobType" on a row: the value at that path (->> as text)
function at(row: any, path: string): any {
  const parts = path.split(/->>?/), text = /->>[^>]*$/.test(path);
  let v = row[parts[0]];
  for (const k of parts.slice(1)) v = v == null ? undefined : v[k];
  return text ? (v == null ? null : typeof v === "object" ? JSON.stringify(v) : String(v)) : v;
}
(globalThis as any).fetch = async (input: any, init: any = {}) => {
  const u = new URL(String(input)), method = (init.method || "GET").toUpperCase();
  const reply = (status: number, body: any) => new Response(body == null ? "" : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (u.pathname === "/auth/v1/user") {
    const t = String((init.headers || {}).Authorization || "").replace("Bearer ", "");
    return USERS[t] ? reply(200, { id: USERS[t] }) : reply(401, { message: "bad jwt" });
  }
  if (u.pathname.startsWith("/rest/v1/") && method === "GET") {
    const table = u.pathname.split("/").pop()!, rows = DB[table] || [];
    const f: [string, string][] = [];
    let sel = "";
    u.searchParams.forEach((v, k) => { if (k === "select") sel = v; else if (k !== "limit") f.push([k, v]); });
    if (table === "docs" && /data->/.test(decodeURIComponent(u.search))) asked.push(decodeURIComponent(u.search));
    const keep = rows.filter((r) => f.every(([k, v]) => {
      const x = at(r, k);
      if (v.startsWith("eq.")) return String(x) === v.slice(3);
      if (v.startsWith("in.(")) return v.slice(4, -1).split(",").indexOf(String(x)) >= 0;
      throw new Error("unexpected filter " + k + "=" + v);
    }));
    return reply(200, keep.map((r) => {
      if (!sel || sel === "*") return clone(r);
      const o: any = {};
      sel.split(",").forEach((c) => { const m = /^(?:(\w+):)?(.+)$/.exec(c)!; const name = m[1] || m[2].split(/->>?/).pop()!; o[name] = clone(at(r, m[2])); });
      return o;
    }));
  }
  throw new Error("unexpected fetch " + method + " " + input);
};
const call = async (tok: string, body: any) => {
  const r = await fn.handle(new Request(BASE + "/app", { method: "POST", headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ org: ORG }, body)) }));
  return { status: r.status, body: await r.json() };
};

/* ---------- a company with twelve units, its storage accounts and moves into storage ---------- */
const ORG = "11111111-1111-1111-1111-111111111111", ORG2 = "22222222-2222-2222-2222-222222222222";
DB.members.push(
  { org_id: ORG, user_id: "u-owner", role: "owner", staff: "" }, { org_id: ORG, user_id: "u-marcus", role: "lead", staff: "Marcus" },
  { org_id: ORG, user_id: "u-tanya", role: "lead", staff: "Tanya" }, { org_id: ORG2, user_id: "u-other", role: "owner", staff: "" },
);
const put = (org: string, path: string, data: any) => { const [collection, doc_id] = path.split("/"); DB.docs.push({ org_id: org, path, collection, doc_id, data }); };
const units = Array.from({ length: 12 }, (_, i) => ({ id: "v" + (i + 1), name: "Unit #" + (i + 1), size: "5×7×8 ft", rate: 150 }));
put(ORG, "org/settings", { company: "Ace Moving", sto: { addr: "900 Industrial Way", units } });
put(ORG2, "org/settings", { company: "Other Movers", sto: { units } });
const T = Date.parse("2026-11-20T12:00:00Z");
const move = (id: string, status: string, created: number, plan: string[], extra: any = {}) =>
  put(ORG, "jobs/" + id, { id, status, createdAt: created, assign: { truckId: "", crew: ["Marcus", "Dee"] }, d: Object.assign({ name: id, toSto: true, stoPlan: { units: plan, prices: {}, hand: true } }, extra) });
// in storage: Lena's account has Unit #1 and Unit #2; a closed account had Unit #3 (free again)
put(ORG, "jobs/siA", { id: "siA", status: "storage", createdAt: T - 30 * 864e5, d: { name: "Lena Wu", jobType: "storage", sto: { vaults: ["v1", "v2"], start: "2026-10-01" } } });
put(ORG, "jobs/siB", { id: "siB", status: "done", createdAt: T - 60 * 864e5, d: { name: "Old Account", jobType: "storage", sto: { vaults: ["v3"], out: "2026-11-01" } } });
// moves holding units: one booked before ours (Unit #4), ours (Unit #6, Unit #7), one booked after ours (Unit #8)
move("early", "booked", T - 5 * 864e5, ["v4"]);
move("rosa", "active", T - 2 * 864e5, ["v6", "v7"]);
move("late", "booked", T - 864e5, ["v8"]);
// and ones that don't hold: in storage already (its account has its units), lost, a labor job, another company's
move("inAlready", "done", T - 9 * 864e5, ["v9"], { stoIn: { id: "siX", words: "Unit #9" } });
move("lostOne", "lost", T - 9 * 864e5, ["v10"]);
move("labor", "booked", T - 9 * 864e5, ["v11"], { jobType: "labor" });
DB.docs.push({ org_id: ORG2, path: "jobs/x1", collection: "jobs", doc_id: "x1", data: { id: "x1", status: "storage", createdAt: T, d: { jobType: "storage", sto: { vaults: ["v5", "v12"] } } } });
put(ORG, "jobs/plain", { id: "plain", status: "booked", createdAt: T, assign: { crew: ["Tanya"] }, d: { name: "Plain move" } });

/* ---------- the lead on the move ---------- */
let r = await call("t-marcus", { action: "sto_open", jobId: "rosa" });
ok(r.status === 200 && r.body.ok && r.body.open.join() === "v3,v5,v6,v7,v8,v9,v10,v11,v12",
  "the lead on the move: its own units, the closed account's and the free ones; not Lena's account's (#1, #2) or the earlier move's (#4): " + JSON.stringify(r.body));
if (asked.length !== 2) console.log(asked);
ok(asked.length === 2 && asked.every((s) => /collection=eq\.jobs/.test(s) && /org_id=eq\.11111111/.test(s)) && asked.some((s) => /data->d->>jobType=eq\.storage/.test(s) && /data->>status=eq\.storage/.test(s))
  && asked.some((s) => /data->d->>toSto=eq\.true/.test(s) && /data->>status=in\.\(booked,active,done,paid\)/.test(s)), "two asks of the company's jobs: its open accounts, and its moves into storage that hold units");
ok(asked.length === 2 && asked.every((s) => /select=doc_id,created:data->createdAt,sto:data->d->sto,plan:data->d->stoPlan,stoIn:data->d->stoIn,jobType:data->d->>jobType/.test(s)), "only the parts it needs: no names, phones or addresses");

// the move booked later doesn't hold units from the earlier one, but the earlier one holds them from it
r = await call("t-marcus", { action: "sto_open", jobId: "late" });
ok(r.body.ok && r.body.open.indexOf("v6") < 0 && r.body.open.indexOf("v7") < 0 && r.body.open.indexOf("v4") < 0 && r.body.open.indexOf("v8") >= 0, "the later move: the earlier moves' units (#4, #6, #7) aren't free for it; its own (#8) is");
// a move that holds nothing (not booked yet) gives way to every move that holds
DB.docs.find((x) => x.path === "jobs/late")!.data.status = "quote";
r = await call("t-marcus", { action: "sto_open", jobId: "late" });
ok(r.body.ok && ["v4", "v6", "v7"].every((id) => r.body.open.indexOf(id) < 0) && r.body.open.indexOf("v8") >= 0, "a quote, holding nothing: every booked move's units are kept from it (#4, #6, #7); its own pick (#8) is free");
DB.docs.find((x) => x.path === "jobs/late")!.data.status = "booked";

// a unit taken out of Setup isn't offered
DB.docs.find((x) => x.path === "org/settings" && x.org_id === ORG)!.data.sto.units = units.filter((u) => u.id !== "v12");
r = await call("t-marcus", { action: "sto_open", jobId: "rosa" });
ok(r.body.ok && r.body.open.indexOf("v12") < 0 && r.body.open.indexOf("v11") >= 0, "a unit taken out of Setup › Storage isn't offered");

/* ---------- who may ask ---------- */
r = await call("t-tanya", { action: "sto_open", jobId: "rosa" });
ok(r.status === 403 && !r.body.ok && /Only the crew on this job/.test(r.body.message), "a lead not on the move: refused (" + r.body.message + ")");
r = await call("t-owner", { action: "sto_open", jobId: "rosa" });
ok(r.status === 200 && r.body.ok && r.body.open.indexOf("v6") >= 0, "the owner: answered");
r = await call("t-marcus", { action: "sto_open", jobId: "nope" });
ok(r.status === 404 && !r.body.ok, "no such job: " + r.body.message);
r = await call("t-other", { action: "sto_open", jobId: "rosa" });
ok(r.status === 401 && !r.body.ok, "another company's owner, asking about this company: not a member (" + r.body.message + ")");
r = await call("t-other", { action: "sto_open", jobId: "rosa", org: ORG2 });
ok(r.status === 404 && !r.body.ok, "and in their own company: no such job");
r = await call("t-marcus", { action: "sto_open", jobId: "../x" });
ok(r.status === 400, "a job id that isn't one: refused");
r = await call("t-nobody", { action: "sto_open", jobId: "rosa" });
ok(r.status === 401, "not signed in: refused");
// a company with no units in Setup: nothing free
DB.docs.find((x) => x.path === "org/settings" && x.org_id === ORG)!.data.sto = {};
r = await call("t-marcus", { action: "sto_open", jobId: "rosa" });
ok(r.body.ok && r.body.open.length === 0, "no units in Setup: none free");

console.log("\nstorage: " + passes + " passed, " + failures + " failed");
Deno.exit(failures ? 1 : 0);
