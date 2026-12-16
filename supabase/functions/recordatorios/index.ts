// Mi vida: manda los avisos (pastillas, clases, actividades, deberes).
// Lo llama pg_cron cada 5 minutos con el header x-cron. Con la sesión de la usuaria y {prueba:true} manda un aviso de prueba.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CRON = Deno.env.get("CRON_SECRET")!;
webpush.setVapidDetails("mailto:avisos@mivida.app", Deno.env.get("VAPID_PUBLIC")!, Deno.env.get("VAPID_PRIVATE")!);
const sb = createClient(URL_, SERVICE, { auth: { persistSession: false } });

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
type Row = { owner: string; col: string; id: string; data: any };

const toMin = (t: string) => { const [h, m] = String(t || "0:0").split(":").map(Number); return h * 60 + (m || 0) };
function localNow(tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { date, wd, min: (+p.hour) * 60 + (+p.minute) };
}
const addDays = (s: string, n: number) => { const d = new Date(s + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) };
const enMin = (m: number) => m <= 0 ? "empieza ahora" : m >= 1440 ? "es mañana" : m % 60 === 0 ? `en ${m / 60} h` : m > 60 ? `en ${Math.floor(m / 60)} h ${m % 60} min` : `en ${m} min`;

async function send(subs: Row[], msg: { title: string; body: string; tag: string; url?: string }) {
  let ok = 0;
  for (const s of subs) {
    try { await webpush.sendNotification({ endpoint: s.data.endpoint, keys: s.data.keys }, JSON.stringify(msg), { TTL: 3600 }); ok++ }
    catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await sb.from("docs").delete().match({ owner: s.owner, col: "push", id: s.id }) }
  }
  return ok;
}

async function runOwner(owner: string, rows: Row[]) {
  const by = (c: string) => rows.filter(r => r.col === c);
  const subs = by("push"); if (!subs.length) return 0;
  const cfg = { horaAm: "08:00", horaPm: "21:00", avisoClases: 30, avisoEventos: 30, deberesAntes: "19:00", deberesHoy: "07:00", avPastillas: true, avDeberes: true, am: [], pm: [], tz: "America/Guayaquil", ...(by("ajustes").find(r => r.id === "general")?.data || {}) };
  const now = localNow(cfg.tz);
  const tom = addDays(now.date, 1);
  const sent = new Set(by("avisos").map(r => r.id));
  const dayDoc = by("dias").find(r => r.id === now.date)?.data || {};
  const mats = Object.fromEntries(by("materias").map(r => [r.id, r.data]));
  const due: { key: string; at: number; win: number; msg: { title: string; body: string; tag: string; url?: string } }[] = [];

  // Pastillas
  if (cfg.avPastillas) for (const k of ["am", "pm"] as const) {
    if (dayDoc[k]) continue;
    const names = (cfg[k] || []).join(", ");
    due.push({ key: `${now.date}-pill-${k}`, at: toMin(k === "am" ? cfg.horaAm : cfg.horaPm), win: 180, msg: { title: `💊 Pastillas ${k.toUpperCase()}`, body: names ? `Hora de tomar: ${names}. Márcalas en la app.` : "Hora de tus pastillas. Márcalas en la app.", tag: "pill-" + k, url: "./#hoy" } });
  }
  // Clases y actividades (hoy y mañana, por si el aviso es de 1 día antes)
  for (const [D, off, wd] of [[now.date, 0, now.wd], [tom, 1440, (now.wd + 1) % 7]] as [string, number, number][]) {
    for (const c of by("clases")) {
      if (+c.data.dia !== wd) continue;
      const av = c.data.aviso === "" || c.data.aviso == null ? +cfg.avisoClases : +c.data.aviso; if (av < 0) continue;
      const m = mats[c.data.materia]?.nombre || "Clase";
      due.push({ key: `${D}-cls-${c.id}`, at: toMin(c.data.inicio) + off - av, win: 20, msg: { title: `📚 ${m} ${enMin(av)}`, body: `${c.data.tipo || "Clase"} · ${c.data.inicio}–${c.data.fin}${c.data.aula ? " · " + c.data.aula : ""}`, tag: "cls-" + c.id, url: "./#uees" } });
    }
    for (const e of by("eventos")) {
      const d = e.data;
      const on = d.semanal ? +d.dia === wd && (!d.desde || d.desde <= D) : d.fecha === D; if (!on) continue;
      const av = d.aviso === "" || d.aviso == null ? +cfg.avisoEventos : +d.aviso; if (av < 0) continue;
      due.push({ key: `${D}-ev-${e.id}`, at: toMin(d.inicio) + off - av, win: 20, msg: { title: `⏰ ${d.titulo} ${enMin(av)}`, body: `${d.cat || ""} · ${d.inicio}${d.fin ? "–" + d.fin : ""}${d.semanal ? " · cada " + DIAS[+d.dia] : ""}`, tag: "ev-" + e.id, url: "./#hoy" } });
    }
  }
  // Deberes
  if (cfg.avDeberes) {
    const pend = by("deberes").filter(r => !r.data.hecho);
    const list = (f: string) => pend.filter(r => r.data.fecha === f).map(r => `${r.data.titulo}${mats[r.data.materia] ? " (" + mats[r.data.materia].nombre + ")" : ""}`);
    const t = list(now.date), m = list(tom);
    if (t.length) due.push({ key: `${now.date}-deb-hoy`, at: toMin(cfg.deberesHoy), win: 240, msg: { title: `📝 Hoy entregas ${t.length === 1 ? "1 deber" : t.length + " deberes"}`, body: t.join(" · "), tag: "deb-hoy", url: "./#uees" } });
    if (m.length) due.push({ key: `${now.date}-deb-man`, at: toMin(cfg.deberesAntes), win: 240, msg: { title: `📝 Mañana entregas ${m.length === 1 ? "1 deber" : m.length + " deberes"}`, body: m.join(" · "), tag: "deb-man", url: "./#uees" } });
  }

  let n = 0;
  for (const d of due) {
    if (sent.has(d.key) || now.min < d.at || now.min >= d.at + d.win) continue;
    // marca primero para no repetir aunque se crucen dos ejecuciones
    const { error } = await sb.from("docs").insert({ owner, col: "avisos", id: d.key, data: { t: Date.now() } });
    if (error) continue;
    n += await send(subs, d.msg);
  }
  // limpia marcas viejas
  const old = by("avisos").filter(r => r.id.slice(0, 10) < addDays(now.date, -3)).map(r => r.id);
  if (old.length) await sb.from("docs").delete().eq("owner", owner).eq("col", "avisos").in("id", old);
  return n;
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
  try {
    if (req.headers.get("x-cron") === CRON) {
      const rows: Row[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await sb.from("docs").select("owner,col,id,data").in("col", ["push", "ajustes", "materias", "clases", "eventos", "deberes", "avisos", "dias"]).range(from, from + 999);
        if (error) throw error;
        rows.push(...(data as Row[]).filter(r => r.col !== "dias" || r.id >= new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10)));
        if (data.length < 1000) break;
      }
      const owners = [...new Set(rows.filter(r => r.col === "push").map(r => r.owner))];
      let n = 0; for (const o of owners) n += await runOwner(o, rows.filter(r => r.owner === o));
      return json({ ok: true, enviados: n });
    }
    // aviso de prueba desde la app
    const token = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
    const { data: u } = await sb.auth.getUser(token);
    if (!u?.user) return json({ error: "no autorizado" }, 401);
    const { data: subs } = await sb.from("docs").select("owner,col,id,data").eq("owner", u.user.id).eq("col", "push");
    const n = await send((subs || []) as Row[], { title: "Mi vida 💜", body: "¡Así se verán tus avisos! Todo funciona.", tag: "prueba" });
    return json({ ok: n > 0, enviados: n }, n > 0 ? 200 : 400);
  } catch (e) { return json({ error: String(e) }, 500) }
});
