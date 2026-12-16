/* Mi vida: conexión con Supabase.
   Expone window.claude.use('db') y use('assets') con la misma forma que usaba el artifact,
   así el resto de la app queda igual. También maneja login, modo offline y avisos push. */
(() => {
  const CFG = window.MV_CONFIG;
  if (!window.supabase) { addEventListener('DOMContentLoaded', () => { const s = document.getElementById('status'); if (s) s.textContent = 'No se pudo conectar. Toca aquí para reintentar.' }); window.claude = { use: async () => null }; return }
  const sb = supabase.createClient(CFG.url, CFG.anon, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  const LS = 'mv-cache-v1';
  const cache = new Map();           // "col/id" -> data
  const listeners = new Set();
  let uid = null, fromCache = true;

  const key = (c, i) => c + '/' + i;
  const stable = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, k2) => (o[k2] = x[k2], o), {}) : x);
  const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  function loadLocal() {
    try { const j = JSON.parse(localStorage.getItem(LS) || 'null'); if (j && j.uid === uid) { for (const [k, v] of j.rows) cache.set(k, v); return true } } catch (e) {}
    return false;
  }
  let saveT;
  function saveLocal() { clearTimeout(saveT); saveT = setTimeout(() => { try { localStorage.setItem(LS, JSON.stringify({ uid, rows: [...cache] })) } catch (e) {} }, 400) }
  function notify(col) { for (const l of listeners) if (!col || l.col === col) l.run() }

  const cmp = (a, op, b) => op === '>=' ? a >= b : op === '<=' ? a <= b : op === '>' ? a > b : op === '<' ? a < b : op === '==' ? a === b : true;
  const docSnap = (c, i) => { const d = cache.get(key(c, i)); return { id: i, exists: d !== undefined, data: () => clone(d), metadata: { fromCache } } };

  /* Bandeja de salida: cada cambio se guarda primero en el dispositivo y luego se sube.
     Si no hay internet, se queda guardado y se sube solo cuando vuelva. Nunca se pierde. */
  const OB = 'mv-outbox-v1';
  let outbox = {};
  try { outbox = JSON.parse(localStorage.getItem(OB) || '{}') || {} } catch (e) {}
  const saveOutbox = () => { try { localStorage.setItem(OB, JSON.stringify(outbox)) } catch (e) {} };
  let flushing = null;
  function onStatus(t) { const el = document.getElementById('status'); if (el) el.textContent = t }
  async function flushOutbox() {
    if (flushing || !uid) return flushing;
    flushing = (async () => {
      for (const k of Object.keys(outbox)) {
        const o = outbox[k]; if (o.uid !== uid) continue;
        const r = o.del ? await sb.from('docs').delete().match({ owner: uid, col: o.col, id: o.id })
                        : await sb.from('docs').upsert({ owner: uid, col: o.col, id: o.id, data: o.data, updated_at: new Date(o.t).toISOString() });
        if (r.error) { onStatus('Guardado en tu dispositivo · se sube cuando haya internet'); return false }
        if (outbox[k] === o) { delete outbox[k]; saveOutbox() }
      }
      return true;
    })().finally(() => { flushing = null });
    return flushing;
  }
  function queue(col, id, data, del) {
    outbox[key(col, id)] = { uid, col, id, data, del: !!del, t: Date.now() }; saveOutbox();
    try { localStorage.setItem(LS, JSON.stringify({ uid, rows: [...cache] })) } catch (e) {}
    flushOutbox().then(ok => { if (ok) onStatus('Guardado') }).catch(() => onStatus('Guardado en tu dispositivo · se sube cuando haya internet'));
  }
  async function write(col, id, data) {
    data = clone(data); cache.set(key(col, id), data); notify(col); queue(col, id, data, false);
  }
  async function remove(col, id) {
    cache.delete(key(col, id)); notify(col); queue(col, id, null, true);
  }
  // lo que todavía no se subió gana sobre lo que viene del servidor
  function applyOutbox() { for (const o of Object.values(outbox)) if (o.uid === uid) { if (o.del) cache.delete(key(o.col, o.id)); else cache.set(key(o.col, o.id), o.data) } }
  setInterval(() => { if (Object.keys(outbox).length) flushOutbox() }, 20000);
  addEventListener('online', () => flushOutbox());
  function docRef(col, id) {
    return {
      id,
      get: async () => docSnap(col, id),
      set: data => write(col, id, data),
      delete: () => remove(col, id),
      onSnapshot(next) { const l = { col, run: () => next(docSnap(col, id)) }; listeners.add(l); queueMicrotask(l.run); return () => listeners.delete(l) }
    };
  }
  function query(col, opts = {}) {
    return {
      orderBy: (f, dir = 'asc') => query(col, { ...opts, order: [f, dir] }),
      where: (f, op, v) => query(col, { ...opts, where: [f, op, v] }),
      doc: id => docRef(col, id),
      async add(data) { const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20); await write(col, id, data); return docRef(col, id) },
      onSnapshot(next) {
        const run = () => {
          const p = col + '/';
          let rows = [];
          for (const [k, v] of cache) if (k.startsWith(p)) rows.push({ id: k.slice(p.length), v });
          if (opts.where) { const [f, op, val] = opts.where; rows = rows.filter(r => cmp(r.v[f], op, val)) }
          if (opts.order) { const [f, dir] = opts.order; rows.sort((a, b) => { const x = a.v[f] ?? 0, y = b.v[f] ?? 0; const r = x < y ? -1 : x > y ? 1 : 0; return dir === 'desc' ? -r : r }) }
          next({ docs: rows.map(r => ({ id: r.id, exists: true, data: () => clone(r.v) })), size: rows.length, empty: !rows.length, metadata: { fromCache } });
        };
        const l = { col, run }; listeners.add(l); queueMicrotask(run); return () => listeners.delete(l);
      }
    };
  }
  const db = { collection: c => query(c), doc: path => { const i = path.indexOf('/'); return docRef(path.slice(0, i), path.slice(i + 1)) } };

  async function pullAll() {
    const fresh = new Map();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('docs').select('col,id,data').eq('owner', uid).range(from, from + 999);
      if (error) throw error;
      for (const r of data) fresh.set(key(r.col, r.id), r.data);
      if (data.length < 1000) break;
    }
    // solo avisa a las secciones que cambiaron
    const changed = new Set();
    for (const [k, v] of fresh) { const o = cache.get(k); if (o === undefined || stable(o) !== stable(v)) changed.add(k.split('/')[0]) }
    for (const k of cache.keys()) if (!fresh.has(k)) changed.add(k.split('/')[0]);
    cache.clear(); for (const [k, v] of fresh) cache.set(k, v);
    applyOutbox();
    const wasCache = fromCache; fromCache = false; saveLocal();
    if (wasCache) notify(); else for (const c of changed) notify(c);
  }
  function live() {
    sb.channel('docs-' + uid).on('postgres_changes', { event: '*', schema: 'public', table: 'docs', filter: 'owner=eq.' + uid }, p => {
      if (p.eventType === 'DELETE') { if (p.old && p.old.col) { cache.delete(key(p.old.col, p.old.id)); notify(p.old.col) } else pullAll().catch(() => {}) }
      else { const r = p.new, k = key(r.col, r.id); if (outbox[k]) return; if (stable(cache.get(k)) === stable(r.data)) return; cache.set(k, r.data); notify(r.col) }
      saveLocal();
    }).subscribe();
    let lastPull = Date.now();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - lastPull > 15000) { lastPull = Date.now(); pullAll().catch(() => {}) } });
    addEventListener('online', () => pullAll().catch(() => {}));
  }

  /* archivos (fotos de inspo, syllabus, guías) */
  const BUCKET = 'archivos';
  const assets = {
    async upload(file) {
      const ext = (file.name.match(/\.[a-z0-9]{1,6}$/i) || [''])[0].toLowerCase();
      const id = crypto.randomUUID() + ext;
      const { error } = await sb.storage.from(BUCKET).upload(uid + '/' + id, file, { contentType: file.type || undefined, upsert: false });
      if (error) throw new Error('No se pudo subir el archivo.');
      return { id };
    }
  };
  const blobUrl = id => CFG.url + '/storage/v1/object/public/' + BUCKET + '/' + encodeURIComponent(uid || '') + '/' + encodeURIComponent(id);

  /* avisos push */
  const b64 = s => { const p = '='.repeat((4 - s.length % 4) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, c => c.charCodeAt(0)) };
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  async function pushState() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return isIOS && !standalone ? 'instalar' : 'nosoporta';
    if (Notification.permission === 'denied') return 'denegado';
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    return sub && Notification.permission === 'granted' ? 'activo' : 'apagado';
  }
  async function enablePush() {
    const st = await pushState(); if (st === 'instalar' || st === 'nosoporta' || st === 'denegado') return st;
    const perm = await Notification.requestPermission(); if (perm !== 'granted') return 'denegado';
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(CFG.vapid) });
    const j = sub.toJSON();
    const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(j.endpoint)))).slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
    const dev = isIOS ? (/iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && !/iPhone/.test(navigator.userAgent) ? 'iPad' : 'iPhone') : /Mac/.test(navigator.userAgent) ? 'Mac' : 'Otro';
    await write('push', h, { endpoint: j.endpoint, keys: j.keys, device: dev, creado: Date.now() });
    return 'activo';
  }
  async function testPush() { const { error } = await sb.functions.invoke('recordatorios', { body: { prueba: true } }); return !error }

  /* login */
  let resolveReady; const ready = new Promise(r => resolveReady = r);
  function loginScreen(msg) {
    if (!document.body) return addEventListener('DOMContentLoaded', () => loginScreen(msg), { once: true });
    let el = document.getElementById('mvLogin');
    if (!el) {
      el = document.createElement('div'); el.id = 'mvLogin';
      el.innerHTML = `<form class="card" id="mvForm" style="width:min(92vw,400px);display:grid;gap:12px">
        <div class="brand" style="padding:0">mi vida</div><h2>Hola 💜</h2>
        <p class="muted" style="margin:0" id="mvMsg">Entra con tu correo y contraseña. La primera vez, toca "Crear cuenta".</p>
        <label>Correo<input id="mvEmail" type="email" autocomplete="email" required></label>
        <label>Contraseña<input id="mvPass" type="password" autocomplete="current-password" minlength="6" required></label>
        <button class="pri" id="mvIn">Entrar</button><button type="button" class="ghost" id="mvUp">Crear cuenta</button></form>`;
      el.style.cssText = 'position:fixed;inset:0;z-index:20;display:grid;place-items:center;background:linear-gradient(180deg,#ffd9e6 0,#ffe9f0 35%,#fffaf7 75%,#fffdfb 100%)';
      document.body.appendChild(el);
      const go = async up => {
        const email = el.querySelector('#mvEmail').value.trim(), password = el.querySelector('#mvPass').value;
        if (!email || password.length < 6) return say('Escribe tu correo y una contraseña de al menos 6 letras.');
        say(up ? 'Creando tu cuenta…' : 'Entrando…');
        const { data, error } = up ? await sb.auth.signUp({ email, password }) : await sb.auth.signInWithPassword({ email, password });
        if (error) return say(/Invalid login/.test(error.message) ? 'Correo o contraseña incorrectos.' : /registered/.test(error.message) ? 'Ese correo ya tiene cuenta: toca Entrar.' : 'No se pudo: ' + error.message);
        if (up && !data.session) return say('Listo. Revisa tu correo, confirma tu cuenta y luego toca Entrar.');
      };
      el.querySelector('#mvForm').addEventListener('submit', e => { e.preventDefault(); go(false) });
      el.querySelector('#mvUp').addEventListener('click', () => go(true));
    }
    function say(t) { el.querySelector('#mvMsg').textContent = t }
    if (msg) say(msg);
  }
  async function start(session) {
    if (uid === session.user.id) return;
    uid = session.user.id; window.MV.email = session.user.email;
    document.getElementById('mvLogin')?.remove();
    const had = loadLocal();
    if (had) {
      // abre al instante con lo guardado en el dispositivo y se actualiza por detrás
      live(); resolveReady();
      flushOutbox().finally(() => pullAll().catch(() => {}));
      return;
    }
    try { await flushOutbox(); await pullAll() } catch (e) { uid = null; setTimeout(() => start2(session), 4000); return }
    live(); resolveReady();
  }
  const start2 = s => start(s);
  sb.auth.onAuthStateChange((ev, session) => {
    if (session) start(session);
    else if (ev === 'SIGNED_OUT') { try { localStorage.removeItem(LS) } catch (e) {} location.reload() }
  });
  sb.auth.getSession().then(({ data }) => { if (data.session) start(data.session); else loginScreen() }).catch(() => loginScreen('No se pudo conectar. Revisa tu internet.'));

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  function exportAll() {
    const o = {}; for (const [k, v] of cache) { const [c, ...i] = k.split('/'); if (c === 'avisos' || c === 'push') continue; (o[c] = o[c] || {})[i.join('/')] = v }
    const b = new Blob([JSON.stringify({ app: 'Mi vida', fecha: new Date().toISOString(), datos: o }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'mi-vida-copia-' + new Date().toISOString().slice(0, 10) + '.json'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove() }, 2000);
  }
  window.MV = { sb, blobUrl, exportAll, pendientes: () => Object.keys(outbox).length, pushState, enablePush, testPush, isIOS, standalone, signOut: () => sb.auth.signOut() };
  window.claude = { use: async name => { await ready; return name === 'db' ? db : name === 'assets' ? assets : null } };
})();
