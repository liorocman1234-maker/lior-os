// Lior OS ingest gate. Every tool writes here with its own token (never the browser).
// POST JSON. Header: Authorization: Bearer <writer token>
// action "log" (default): {tool, dept?, status?, summary?, link?, waiting?, waiting_due?, kpi?, kpi_delta?, kpi_note?}
// action "mirror" (scope read): returns today's open "waiting" list as plain Hebrew text for the mirror doc
// action "export" (scope backup): returns a full JSON export for the daily backup
const URL_ = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function rest(path: string, init: RequestInit = {}) {
  const r = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
}
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
const clip = (s: unknown, n: number) => (typeof s === "string" ? s.slice(0, n) : null);
const KPIS = ["center_dates", "hitech", "calls_held", "closes"];

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (token.length < 24) return json({ error: "no token" }, 401);
  const hash = await sha256(token);
  const w = await rest(`writers?token_hash=eq.${hash}&active=eq.true&select=id,scope`);
  if (!w?.length) return json({ error: "bad token" }, 401);
  const writer = w[0];
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty */ }
  const action = (body.action as string) || "log";

  try {
    if (action === "mirror") {
      if (!["read", "admin"].includes(writer.scope)) return json({ error: "scope" }, 403);
      const today = new Date().toISOString().slice(0, 10);
      const rows = await rest(`waiting?status=eq.open&or=(snoozed_until.is.null,snoozed_until.lte.${today})&select=title,dept,kpi,due&order=due.asc.nullslast,id.asc&limit=30`);
      const k = await rest(`kpis?select=id,label,current,target&order=sort`);
      const days = Math.ceil((Date.parse("2027-01-01T00:00:00+02:00") - Date.now()) / 86400000);
      const lines = [`נשארו ${days} ימים ל-1.1`, ...k.map((x: any) => `${x.label}: ${x.current} מתוך ${x.target}`), "", "מה מחכה לך:",
        ...rows.map((r: any, i: number) => `${i + 1}. ${r.title}${r.due ? ` (עד ${r.due.split("-").reverse().slice(0, 2).join(".")})` : ""}`)];
      return json({ text: lines.join("\n"), count: rows.length });
    }
    if (action === "export") {
      if (!["backup", "admin"].includes(writer.scope)) return json({ error: "scope" }, 403);
      const r = await fetch(`${URL_}/rest/v1/rpc/export_all`, { method: "POST", headers: H, body: "{}" });
      return new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json" } });
    }
    // ---- log ----
    if (!["log", "admin"].includes(writer.scope)) return json({ error: "scope" }, 403);
    const tool = clip(body.tool, 80);
    if (!tool) return json({ error: "tool required" }, 400);
    const status = body.status === "fail" ? "fail" : "ok";
    const t = await rest(`tools?id=eq.${encodeURIComponent(tool)}&select=id,dept`);
    const dept = Number(body.dept) || t?.[0]?.dept || null;
    const summary = clip(body.summary, 300), link = clip(body.link, 500);
    await rest("runs", { method: "POST", body: JSON.stringify({ tool_id: tool, dept, status, summary, link }) });
    if (t?.length) {
      await rest(`tools?id=eq.${encodeURIComponent(tool)}`, { method: "PATCH",
        body: JSON.stringify({ last_run_at: new Date().toISOString(), last_status: status, last_summary: summary, last_link: link }) });
    }
    const waiting = clip(body.waiting, 200);
    if (waiting) {
      await rest("waiting", { method: "POST", body: JSON.stringify({ title: waiting, dept, kpi: KPIS.includes(body.kpi as string) ? body.kpi : null,
        due: clip(body.waiting_due, 10), link, source: tool }) });
    }
    const kpi = body.kpi as string, delta = Number(body.kpi_delta || 0);
    if (KPIS.includes(kpi) && delta) {
      await rest("kpi_events", { method: "POST", body: JSON.stringify({ kpi, delta, note: clip(body.kpi_note, 200), source: tool }) });
      const cur = await rest(`kpis?id=eq.${kpi}&select=current`);
      await rest(`kpis?id=eq.${kpi}`, { method: "PATCH", body: JSON.stringify({ current: Math.max(0, (cur?.[0]?.current || 0) + delta), updated_at: new Date().toISOString() }) });
    }
    return json({ ok: true, registered: !!t?.length });
  } catch (e) {
    return json({ error: String(e).slice(0, 300) }, 500);
  }
});
