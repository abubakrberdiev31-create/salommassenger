// Мессенджер: только стандартные модули Node.js, без npm install.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const MEDIA = path.join(DATA, 'media');
const DB = path.join(DATA, 'db.json');
const DAY = 86400000;
const MAX_FILE = 25 * 1024 * 1024;
const MAX_USER_BYTES = 300 * 1024 * 1024;
fs.mkdirSync(MEDIA, { recursive: true });

let db = { users: {}, sessions: {}, messages: [], statuses: [], media: {} };
if (fs.existsSync(DB)) db = JSON.parse(fs.readFileSync(DB, 'utf8'));

let timer = null;
const remote = process.env.SUPABASE_URL && process.env.SUPABASE_KEY
  ? require('./storage')(process.env.SUPABASE_URL, process.env.SUPABASE_KEY) : null;
let uploading = null, dirty = false;
// Отправляет базу в постоянное хранилище; по одной отправке за раз, с повтором при ошибке.
function sync() {
  if (!remote) return Promise.resolve();
  dirty = true;
  return uploading ||= (async () => {
    while (dirty) {
      dirty = false;
      try { await remote.put('db.json', JSON.stringify(db)); }
      catch (e) { console.error(e.message); dirty = true; await new Promise(r => setTimeout(r, 5000)); }
    }
    uploading = null;
  })();
}
function flush() {
  clearTimeout(timer); timer = null;
  fs.writeFileSync(DB + '.tmp', JSON.stringify(db));
  fs.renameSync(DB + '.tmp', DB);
  return sync();
}
db.calls ||= [];
const save = () => { if (!timer) timer = setTimeout(flush, 300); };
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => {
  // перед остановкой успеваем сохранить последнее
  await Promise.race([flush(), new Promise(r => setTimeout(r, 8000))]);
  process.exit(0);
});

const id = () => crypto.randomBytes(16).toString('hex');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const scrypt = (pw, salt) => new Promise((ok, no) =>
  crypto.scrypt(pw, salt, 64, (e, k) => e ? no(e) : ok(k.toString('hex'))));
const normPhone = p => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 7 && d.length <= 15 ? '+' + d : null; };
const clean = (s, n) => String(s || '').trim().slice(0, n);

class Fail extends Error { constructor(code, msg) { super(msg); this.code = code; } }

const ringing = new Map(); // номер -> { callId, until, signals }
const streams = new Map(); // phone -> Set<{res, client}>
function push(phone, event, data, exceptClient) {
  for (const c of streams.get(phone) || [])
    if (c.client !== exceptClient) c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
setInterval(() => { for (const set of streams.values()) for (const c of set) c.res.write(': ping\n\n'); }, 25000).unref();

const attempts = new Map();
function limit(key, max, ms) {
  const now = Date.now(); let a = attempts.get(key);
  if (!a || now > a.until) attempts.set(key, a = { n: 0, until: now + ms });
  if (++a.n > max) throw new Fail(429, 'Слишком много попыток. Подождите немного.');
}

function cookie(req) { const m = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || ''); return m ? m[1] : null; }
function auth(req) {
  const t = cookie(req); const phone = t && db.sessions[sha(t)];
  if (!phone) throw new Fail(401, 'Нужен вход');
  return db.users[phone];
}
function body(req, max) {
  return new Promise((ok, no) => {
    const parts = []; let size = 0;
    req.on('data', d => { size += d.length; if (size > max) { no(new Fail(413, 'Файл слишком большой')); req.destroy(); } else parts.push(d); });
    req.on('end', () => ok(Buffer.concat(parts)));
    req.on('error', no);
  });
}
async function json(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new Fail(415, 'Нужен JSON');
  try { return JSON.parse(await body(req, 200000)) || {}; } catch (e) { throw e instanceof Fail ? e : new Fail(400, 'Неверный запрос'); }
}
function session(req, res, phone) {
  const t = crypto.randomBytes(32).toString('hex');
  db.sessions[sha(t)] = phone; save();
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}`);
}
const pub = u => ({ phone: u.phone, name: u.name });

// Статус видят только автор и те, кого автор сам добавил в контакты.
const liveStatus = s => Date.now() - s.time < DAY;
const canSeeStatus = (me, s) => liveStatus(s) && (s.from === me || Object.hasOwn(db.users[s.from].contacts, me));

function ownMedia(u, mid, kinds) {
  const m = Object.hasOwn(db.media, mid) && db.media[mid];
  if (!m || m.owner !== u.phone || !kinds.includes(m.mime.split('/')[0])) throw new Fail(400, 'Нет такого файла');
  return mid;
}

// Только участник переписки может что-то делать с сообщением.
function myMessage(me, mid) {
  const m = db.messages.find(x => x.id === mid && (x.from === me.phone || x.to === me.phone) && !x.hidden?.includes(me.phone));
  if (!m) throw new Fail(404, 'Сообщение не найдено');
  return m;
}
function changed(m) {
  const { hidden, ...data } = m;
  for (const p of [m.from, m.to]) if (!hidden?.includes(p)) push(p, 'update', data);
}

// «В сети»: открытое приложение отмечается каждые 10 секунд.
const active = new Map(); // phone -> Map(client, time)
const isOnline = phone => [...(active.get(phone)?.values() || [])].some(t => Date.now() - t < 25000);

// ---------- код подтверждения при регистрации ----------
// Канал появляется, только если на сервере заданы его ключи (см. README).
// Пока не задан ни один, регистрация работает без кода.
const env = process.env;
async function post(url, key, body) {
  const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false || j.success === false) throw new Error(`HTTP ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
}
const channels = {};
if (env.TELEGRAM_GATEWAY_TOKEN) channels.telegram = (phone, code) =>
  post('https://gatewayapi.telegram.org/sendVerificationMessage', env.TELEGRAM_GATEWAY_TOKEN, { phone_number: phone, code, ttl: 300 });
if (env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID && env.WHATSAPP_TEMPLATE) channels.whatsapp = (phone, code) =>
  post(`https://graph.facebook.com/v23.0/${env.WHATSAPP_PHONE_ID}/messages`, env.WHATSAPP_TOKEN, {
    messaging_product: 'whatsapp', to: phone.slice(1), type: 'template',
    template: { name: env.WHATSAPP_TEMPLATE, language: { code: env.WHATSAPP_LANG || 'ru' }, components: [
      { type: 'body', parameters: [{ type: 'text', text: code }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] }] } });
if (env.SMSTO_API_KEY) channels.sms = (phone, code) =>
  post('https://api.sms.to/sms/send', env.SMSTO_API_KEY, { to: phone, message: `SalomMassenger: ваш код ${code}`, sender_id: env.SMS_SENDER || 'Salom' });

const codes = new Map(); // phone -> { code, expires, sent, tries }
function checkCode(phone, code) {
  if (!Object.keys(channels).length) return;
  const c = codes.get(phone);
  if (!c || Date.now() > c.expires) throw new Fail(400, 'Сначала получите новый код');
  if (++c.tries > 5) { c.expires = 0; throw new Fail(429, 'Слишком много попыток. Получите новый код.'); }
  if (String(code || '').trim() !== c.code) throw new Fail(400, 'Неверный код');
}

const api = {
  async 'GET /api/code/channels'() { return { channels: Object.keys(channels) }; },
  async 'POST /api/code/send'(req) {
    const b = await json(req); const phone = normPhone(b.phone);
    if (!phone) throw new Fail(400, 'Введите номер с кодом страны');
    if (!Object.hasOwn(channels, b.channel)) throw new Fail(400, 'Этот способ не настроен');
    if (db.users[phone]) throw new Fail(409, 'Этот номер уже зарегистрирован. Нажмите «Войти».');
    const old = codes.get(phone);
    const wait = old ? Math.ceil((old.sent + 50000 - Date.now()) / 1000) : 0;
    if (wait > 0) throw new Fail(429, `Подождите ${wait} сек`);
    // каждый код стоит денег: ограничения на номер, на адрес и общее в сутки
    limit('code:' + phone, 5, 3600000);
    limit('code-ip:' + String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0], 10, 3600000);
    limit('code-all', Number(env.CODE_DAILY_LIMIT) || 100, DAY);
    const c = { code: String(crypto.randomInt(100000, 1000000)), expires: Date.now() + 300000, sent: Date.now(), tries: 0 };
    codes.set(phone, c);
    try { await channels[b.channel](phone, c.code); }
    catch (e) { console.error('Код не отправлен:', b.channel, e.message); codes.delete(phone); throw new Fail(502, 'Не удалось отправить код. Попробуйте другой способ.'); }
    return { wait: 50 };
  },
  async 'POST /api/presence'(req) {
    const me = auth(req); const b = await json(req);
    const mine = active.get(me.phone) || new Map(); active.set(me.phone, mine);
    const key = String(b.client).slice(0, 40);
    if (b.visible) { if (mine.size < 20) mine.set(key, Date.now()); me.lastSeen = Date.now(); save(); }
    else if (mine.delete(key)) { me.lastSeen = Date.now(); save(); }
    // время видят только те, кому человек сам писал или кого добавил в контакты
    const other = db.users[normPhone(b.watch)];
    if (!other || !(Object.hasOwn(other.contacts, me.phone) || db.messages.some(m => m.from === other.phone && m.to === me.phone))) return {};
    return { phone: other.phone, online: isOnline(other.phone), lastSeen: other.lastSeen };
  },
  async 'POST /api/register'(req, res) {
    limit('reg:' + req.socket.remoteAddress, 30, 3600000);
    const b = await json(req); const phone = normPhone(b.phone); const name = clean(b.name, 40);
    const pw = String(b.password || '');
    if (!phone) throw new Fail(400, 'Введите номер с кодом страны, например +992 90 123 4567');
    if (!name) throw new Fail(400, 'Введите имя');
    if (pw.length < 6) throw new Fail(400, 'Пароль минимум 6 символов');
    if (db.users[phone]) throw new Fail(409, 'Этот номер уже зарегистрирован. Нажмите «Войти».');
    checkCode(phone, b.code);
    const salt = id(); const hash = await scrypt(pw, salt);
    if (db.users[phone]) throw new Fail(409, 'Этот номер уже зарегистрирован. Нажмите «Войти».');
    db.users[phone] = { phone, name, salt, hash, contacts: {} };
    codes.delete(phone);
    session(req, res, phone);
    return pub(db.users[phone]);
  },
  async 'POST /api/login'(req, res) {
    const b = await json(req); const phone = normPhone(b.phone);
    limit('login:' + phone, 10, 600000);
    const u = phone && db.users[phone];
    const hash = await scrypt(String(b.password || ''), u ? u.salt : 'x');
    if (!u || !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(u.hash))) throw new Fail(403, 'Неверный номер или пароль');
    session(req, res, phone);
    return pub(u);
  },
  async 'POST /api/logout'(req, res) {
    const t = cookie(req); const phone = t && db.sessions[sha(t)];
    if (t) delete db.sessions[sha(t)]; save();
    for (const c of streams.get(phone) || []) c.res.end(); // остальные переподключатся сами
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
    return {};
  },
  async 'GET /api/state'(req) {
    const me = auth(req);
    const messages = db.messages.filter(m => (m.from === me.phone || m.to === me.phone) && !m.hidden?.includes(me.phone));
    const contacts = Object.entries(me.contacts).map(([phone, name]) => ({ phone, name, registered: !!db.users[phone] }));
    const names = {};
    for (const m of messages) { const p = m.from === me.phone ? m.to : m.from; names[p] = db.users[p].name; }
    const statuses = db.statuses.filter(s => canSeeStatus(me.phone, s)).map(s => ({ ...s, name: db.users[s.from].name }));
    const calls = db.calls.filter(c => c.from === me.phone || c.to === me.phone).slice(-100);
    for (const c of calls) { const p = c.from === me.phone ? c.to : c.from; names[p] ||= db.users[p].name; }
    const favorites = me.favorites || [];
    const avatars = {};
    for (const p of [me.phone, ...Object.keys(me.contacts), ...Object.keys(names), ...statuses.map(s => s.from)])
      if (db.users[p]?.avatar) avatars[p] = db.users[p].avatar;
    return { me: pub(me), contacts, messages, statuses, names, avatars, calls, favorites };
  },
  async 'POST /api/avatar'(req) {
    const me = auth(req); const b = await json(req); const old = me.avatar;
    if (b.media) me.avatar = ownMedia(me, b.media, ['image']); else delete me.avatar;
    if (old && old !== me.avatar && !db.statuses.some(s => s.media === old)) {
      delete db.media[old]; fs.rmSync(path.join(MEDIA, old), { force: true });
      remote?.remove(old).catch(e => console.error(e.message));
    }
    save();
    // обновить экран у всех, кто сейчас в сети и знает меня
    for (const phone of streams.keys())
      if (phone === me.phone || Object.hasOwn(db.users[phone].contacts, me.phone)
        || db.messages.some(m => (m.from === me.phone && m.to === phone) || (m.to === me.phone && m.from === phone)))
        push(phone, 'refresh', {});
    return {};
  },
  async 'POST /api/contacts'(req) {
    const me = auth(req); const b = await json(req); const phone = normPhone(b.phone);
    if (!phone) throw new Fail(400, 'Введите номер с кодом страны');
    if (phone === me.phone) throw new Fail(400, 'Это ваш номер');
    limit('contact:' + me.phone, 100, 3600000);
    me.contacts[phone] = clean(b.name, 40) || db.users[phone]?.name || phone; save();
    return { phone, name: me.contacts[phone], registered: !!db.users[phone] };
  },
  async 'POST /api/contacts/delete'(req) {
    const me = auth(req); delete me.contacts[normPhone((await json(req)).phone)]; save(); return {};
  },
  async 'POST /api/favorite'(req) {
    const me = auth(req); const b = await json(req); const phone = normPhone(b.phone);
    const list = new Set(me.favorites || []);
    if (b.on && Object.hasOwn(me.contacts, phone)) list.add(phone); else list.delete(phone);
    me.favorites = [...list]; save(); return {};
  },
  async 'POST /api/upload'(req) {
    const me = auth(req);
    const mime = (req.headers['content-type'] || '').split(';')[0];
    if (!/^(audio\/(webm|mp4|ogg|mpeg)|video\/(webm|mp4|quicktime)|image\/(jpeg|png|webp|gif)|application\/octet-stream)$/.test(mime))
      throw new Fail(415, 'Этот формат не поддерживается');
    const data = await body(req, MAX_FILE);
    const used = Object.values(db.media).reduce((n, m) => n + (m.owner === me.phone ? m.size : 0), 0);
    if (!data.length || used + data.length > MAX_USER_BYTES) throw new Fail(413, 'Пустой файл или закончилось место');
    const mid = id();
    fs.writeFileSync(path.join(MEDIA, mid), data);
    let name = '';
    try { name = decodeURIComponent(req.headers['x-file-name'] || ''); } catch {}
    name = name.replace(/[\x00-\x1f\x7f\/\\"]/g, '').trim().slice(-120);
    if (remote) await remote.put(mid, data).catch(e => { console.error(e.message); throw new Fail(502, 'Не удалось сохранить файл, попробуйте ещё раз'); });
    db.media[mid] = { owner: me.phone, mime, size: data.length, name }; save();
    return { id: mid };
  },
  async 'POST /api/send'(req) {
    const me = auth(req); const b = await json(req); const to = normPhone(b.to);
    if (!to || !db.users[to]) throw new Fail(404, 'Этот номер ещё не зарегистрирован в приложении');
    if (to === me.phone) throw new Fail(400, 'Нельзя писать себе');
    limit('send:' + me.phone, 60, 60000);
    const m = { id: id(), from: me.phone, to, type: b.type, time: Date.now() };
    if (b.type === 'text') { m.text = clean(b.text, 4000); if (!m.text) throw new Fail(400, 'Пустое сообщение'); }
    else if (b.type === 'voice') m.media = ownMedia(me, b.media, ['audio']);
    else if (b.type === 'circle') m.media = ownMedia(me, b.media, ['video']);
    else if (b.type === 'image' || b.type === 'video') m.media = ownMedia(me, b.media, [b.type]);
    else if (b.type === 'file') {
      m.media = ownMedia(me, b.media, ['application']);
      m.fileName = db.media[m.media].name || 'файл'; m.size = db.media[m.media].size;
    }
    else throw new Fail(400, 'Неизвестный тип');
    if (b.replyTo) {
      const q = myMessage(me, b.replyTo);
      if (q.from !== to && q.to !== to) throw new Fail(400, 'Это сообщение из другого чата');
      m.replyTo = q.id;
    }
    db.messages.push(m); save();
    push(to, 'message', { ...m, name: me.name });
    push(me.phone, 'message', { ...m, name: db.users[to].name });
    return m;
  },
  async 'POST /api/typing'(req) {
    const me = auth(req); const b = await json(req); const to = normPhone(b.to);
    limit('typing:' + me.phone, 60, 60000);
    if (to && to !== me.phone && db.users[to]) push(to, 'typing', { from: me.phone, stop: !!b.stop });
    return {};
  },
  async 'POST /api/react'(req) {
    const me = auth(req); const b = await json(req); const m = myMessage(me, b.id);
    const emoji = String(b.emoji || '');
    if (emoji.length > 8 || (emoji && !/^[\p{Extended_Pictographic}\u{FE0F}\u{200D}]+$/u.test(emoji))) throw new Fail(400, 'Неверная реакция');
    m.reactions ||= {};
    if (!emoji || m.reactions[me.phone] === emoji) delete m.reactions[me.phone]; else m.reactions[me.phone] = emoji;
    save(); changed(m); return {};
  },
  async 'POST /api/edit'(req) {
    const me = auth(req); const b = await json(req); const m = myMessage(me, b.id);
    const text = clean(b.text, 4000);
    if (m.from !== me.phone || m.type !== 'text' || !text) throw new Fail(400, 'Это сообщение нельзя изменить');
    m.text = text; m.edited = true; save(); changed(m); return {};
  },
  // Своё сообщение удаляется у обоих, чужое только у меня.
  async 'POST /api/delete'(req) {
    const me = auth(req); const m = myMessage(me, (await json(req)).id);
    if (m.from === me.phone) {
      db.messages = db.messages.filter(x => x !== m);
      push(m.to, 'removed', { id: m.id });
    } else (m.hidden ||= []).push(me.phone);
    push(me.phone, 'removed', { id: m.id }); save(); return {};
  },
  async 'POST /api/forward'(req) {
    const me = auth(req); const b = await json(req); const src = myMessage(me, b.id); const to = normPhone(b.to);
    if (!to || !db.users[to] || to === me.phone) throw new Fail(404, 'Этому номеру переслать нельзя');
    limit('send:' + me.phone, 60, 60000);
    const m = { id: id(), from: me.phone, to, type: src.type, time: Date.now(), forwarded: true };
    if (src.type === 'text') m.text = src.text; else m.media = src.media;
    if (src.type === 'file') { m.fileName = src.fileName; m.size = src.size; }
    db.messages.push(m); save();
    push(to, 'message', { ...m, name: me.name });
    push(me.phone, 'message', { ...m, name: db.users[to].name });
    return m;
  },
  // Получатель открыл чат — отправитель увидит две галочки.
  async 'POST /api/read'(req) {
    const me = auth(req); const from = normPhone((await json(req)).from);
    const ids = [];
    for (const m of db.messages) if (m.to === me.phone && m.from === from && !m.read) { m.read = true; ids.push(m.id); }
    if (ids.length) { save(); push(from, 'read', { ids }); push(me.phone, 'read', { ids }); }
    return {};
  },
  async 'POST /api/status'(req) {
    const me = auth(req); const b = await json(req);
    const s = { id: id(), from: me.phone, text: clean(b.text, 700), time: Date.now() };
    if (b.media) { s.media = ownMedia(me, b.media, ['image', 'video']); s.kind = db.media[s.media].mime.split('/')[0]; }
    if (!s.text && !s.media) throw new Fail(400, 'Пустой статус');
    db.statuses = db.statuses.filter(liveStatus); db.statuses.push(s); save();
    for (const p of [me.phone, ...Object.keys(me.contacts)]) push(p, 'refresh', {});
    return s;
  },
  async 'POST /api/status/delete'(req) {
    const me = auth(req); const b = await json(req);
    db.statuses = db.statuses.filter(s => !(s.id === b.id && s.from === me.phone)); save();
    for (const p of [me.phone, ...Object.keys(me.contacts)]) push(p, 'refresh', {});
    return {};
  },
  // Сигналы WebRTC для звонков. Сам звук и видео идут напрямую между телефонами.
  async 'POST /api/signal'(req) {
    const me = auth(req); const b = await json(req); const to = normPhone(b.to);
    if (to && !db.users[to]) throw new Fail(404, 'Этот номер ещё не зарегистрирован в приложении');
    if (!['offer', 'answer', 'ice', 'end', 'busy'].includes(b.type) || !to || to === me.phone)
      throw new Fail(400, 'Неверный сигнал');
    if (b.type === 'offer') limit('call:' + me.phone, 20, 60000);
    const online = !!streams.get(to)?.size;
    const signal = { from: me.phone, name: me.name, type: b.type, callId: b.callId, video: !!b.video, data: b.data };
    push(to, 'signal', signal);
    if (b.type === 'offer') ringing.set(to, { callId: b.callId, until: Date.now() + 40000, signals: [signal] });
    else if (b.type === 'ice' && ringing.get(to)?.callId === b.callId && ringing.get(to).signals.length < 60) ringing.get(to).signals.push(signal);
    else if (b.type === 'end' && ringing.get(to)?.callId === b.callId) ringing.delete(to);
    if (['answer', 'end', 'busy'].includes(b.type) && ringing.get(me.phone)?.callId === b.callId) ringing.delete(me.phone);
    // история звонков
    const callId = String(b.callId).slice(0, 80);
    if (b.type === 'offer') {
      db.calls.push({ id: callId, from: me.phone, to, video: !!b.video, time: Date.now(), answered: false });
      if (db.calls.length > 5000) db.calls.shift();
    }
    if (b.type === 'answer') {
      const c = db.calls.find(x => x.id === callId && x.from === to && x.to === me.phone);
      if (c) c.answered = true;
    }
    if (['offer', 'answer', 'end'].includes(b.type)) { save(); push(me.phone, 'refresh', {}); push(to, 'refresh', {}); }
    // остальные мои устройства перестают звонить
    if (b.type === 'answer' || b.type === 'end') push(me.phone, 'taken', { callId: b.callId }, b.client);
    return { online };
  }
};

function events(req, res, url) {
  const me = auth(req);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.write(': ok\n\n');
  const c = { res, client: url.searchParams.get('client') };
  if (!streams.has(me.phone)) streams.set(me.phone, new Set());
  streams.get(me.phone).add(c);
  const call = ringing.get(me.phone);
  if (call && call.until > Date.now() && c.client !== 'android-notify')
    for (const s of call.signals) res.write(`event: signal\ndata: ${JSON.stringify(s)}\n\n`);
  req.on('close', () => streams.get(me.phone).delete(c));
}

async function media(req, res, mid) {
  const me = auth(req);
  const m = Object.hasOwn(db.media, mid) && db.media[mid];
  const allowed = m && (m.owner === me.phone
    || Object.values(db.users).some(u => u.avatar === mid)
    || db.messages.some(x => x.media === mid && (x.to === me.phone || x.from === me.phone))
    || db.statuses.some(s => s.media === mid && canSeeStatus(me.phone, s)));
  if (!allowed) throw new Fail(404, 'Не найдено');
  const file = path.join(MEDIA, mid);
  if (remote && !fs.existsSync(file)) {
    // после перезапуска диск пустой: берём файл из постоянного хранилища
    const data = await remote.get(mid);
    if (!data) throw new Fail(404, 'Не найдено');
    const tmp = `${file}.${id()}`;
    fs.writeFileSync(tmp, data); fs.renameSync(tmp, file);
  }
  const size = fs.statSync(file).size;
  const h = { 'Content-Type': m.mime, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600' };
  // присланные файлы только скачиваются и никогда не открываются как страница сайта
  if (m.mime === 'application/octet-stream') h['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(m.name || 'file').replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
  // Range нужен, чтобы звук и видео играли на iPhone
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0, end = size - 1, code = 200;
  if (r && (r[1] || r[2])) {
    if (r[1]) { start = +r[1]; if (r[2]) end = Math.min(+r[2], end); } else start = Math.max(size - +r[2], 0);
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    code = 206; h['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  h['Content-Length'] = end - start + 1;
  res.writeHead(code, h);
  fs.createReadStream(file, { start, end }).pipe(res);
}

const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/manifest.json': 'manifest.json', '/sw.js': 'sw.js', '/salom.wav': 'salom.wav', '/icon-192.png': 'icon-192.png', '/icon-512.png': 'icon-512.png' };
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', png: 'image/png', wav: 'audio/wav' };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const route = api[`${req.method} ${url.pathname}`];
    if (route) {
      const out = await route(req, res);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(out));
    }
    if (url.pathname === '/api/events') return events(req, res, url);
    if (url.pathname.startsWith('/media/')) return await media(req, res, url.pathname.slice(7));
    const f = STATIC[url.pathname];
    if (!f) throw new Fail(404, 'Не найдено');
    res.writeHead(200, { 'Content-Type': TYPES[f.split('.').pop()] + (/\.(png|wav)$/.test(f) ? '' : '; charset=utf-8'), 'Cache-Control': 'no-cache' });
    res.end(fs.readFileSync(path.join(__dirname, 'public', f)));
  } catch (e) {
    if (!e.code || typeof e.code !== 'number') console.error(e);
    if (res.headersSent || res.destroyed) return res.end();
    res.writeHead(typeof e.code === 'number' ? e.code : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: typeof e.code === 'number' ? e.message : 'Ошибка сервера' }));
  }
});

async function boot() {
  if (remote) {
    await remote.prepare();
    const saved = await remote.get('db.json');
    if (saved) db = JSON.parse(saved.toString('utf8'));
    db.calls ||= [];
  }
  server.listen(PORT, () => console.log(`Мессенджер запущен: http://localhost:${PORT} (${remote ? 'данные в Supabase' : 'данные только на диске'})`));
}
// если хранилище недоступно, лучше не запускаться, чем начать с пустой базы и затереть старую
boot().catch(e => { console.error(e.message); process.exit(1); });
