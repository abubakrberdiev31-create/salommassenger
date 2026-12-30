const $app = document.getElementById('app'), $layer = document.getElementById('layer'), $call = document.getElementById('call');
const LOGO = '/icon-192.png';

// ---------- светлая и тёмная тема ----------
// Пока человек сам не выбрал, берём тему телефона.
let theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
try { theme = localStorage.getItem('salom-theme') || theme; } catch {}
document.documentElement.dataset.theme = theme;
function toggleTheme() {
  theme = theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('salom-theme', theme); } catch {}
  home();
}
const wide = () => matchMedia('(min-width: 800px)').matches;
const client = Math.random().toString(36).slice(2);
let compose = null, S = null, tab = 'chats', chat = null, es = null, unread = {}, rec = null, call = null;

// Все тексты вставляются только как текст (не HTML) — защита от XSS.
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in e ? e[k] = v : e.setAttribute(k, v);
  e.append(...kids.flat().filter(k => k !== null && k !== false && k !== undefined));
  return e;
}
const btn = (label, onclick, cls = '', title = '') => h('button', { type: 'button', className: cls, onclick, title: title || label, 'aria-label': title || label }, label);
let toastT;
function toast(t) { const e = document.getElementById('toast'); e.textContent = t; e.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => e.style.display = 'none', 3500); }
// ---------- сеть ----------
const setNet = ok => document.body.classList.toggle('offline', !ok);
async function request(url, options) {
  let r;
  try { r = await fetch(url, options); } catch { setNet(false); throw new Error('Нет сети'); }
  setNet(r.status < 502);
  return r;
}
window.addEventListener('offline', () => setNet(false));
// копия чатов на телефоне, чтобы их было видно без интернета
const STORE = 'salom-state';
function remember() { try { localStorage.setItem(STORE, JSON.stringify(S)); } catch {} }
function remembered() { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; } }
function forget() { try { localStorage.removeItem(STORE); } catch {} }
function countUnread() {
  unread = {};
  for (const m of S.messages) if (m.to === S.me.phone && !m.read && m.from !== chat) unread[m.from] = (unread[m.from] || 0) + 1;
}

async function api(url, data) {
  const r = await request('/api/' + url, data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Ошибка сети'), { status: r.status });
  return j;
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };
async function upload(blob, type = blob.type.split(';')[0]) {
  const headers = { 'Content-Type': type };
  if (blob.name) headers['X-File-Name'] = encodeURIComponent(blob.name);
  const r = await request('/api/upload', { method: 'POST', headers, body: blob });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Не удалось загрузить');
  return j.id;
}
const nameOf = p => S.contacts.find(c => c.phone === p)?.name || S.names[p] || p;
const ava = (phone, name, ring) => h('div', { className: 'ava' + (ring ? ' ring' : '') },
  S.avatars[phone] ? h('img', { src: '/media/' + S.avatars[phone], alt: '', onerror: e => e.target.replaceWith([...name][0].toUpperCase()) }) : [...name][0].toUpperCase());

// ---------- профиль и аватарка ----------
// Обрезаем фото по центру в квадрат и уменьшаем, чтобы быстро грузилось.
async function squarePhoto(file) {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw new Error('Не получилось открыть это фото'); });
  const side = Math.min(img.width, img.height), c = h('canvas', { width: 320, height: 320 });
  c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 320, 320);
  return new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.85));
}
function profile() {
  const close = () => $layer.replaceChildren();
  const set = async media => { await api('avatar', { media }); await refresh(); profile(); };
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
  file.onchange = guard(async () => {
    if (!file.files[0]) return;
    toast('Загружаем фото…');
    await set(await upload(await squarePhoto(file.files[0])));
    toast('Фото сохранено');
  });
  const pic = ava(S.me.phone, S.me.name); pic.classList.add('big');
  $layer.replaceChildren(h('div', { className: 'screen' },
    h('header', {}, btn('‹', close, '', 'Назад'), h('h1', {}, 'Мой профиль')),
    h('main', {}, h('div', { className: 'pad profile' }, pic, h('h2', {}, S.me.name), h('p', {}, S.me.phone), file,
      btn(S.avatars[S.me.phone] ? 'Изменить фото' : 'Поставить фото', () => file.click(), 'btn'),
      S.avatars[S.me.phone] && btn('Удалить фото', guard(() => set(null)), 'btn alt')))));
}
const hm = t => new Date(t).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });

// ---------- вход ----------
// В приложении для Android пароль помним сами (в браузере это делает сам браузер).
const inApp = navigator.userAgent.includes('SalomApp');
const SAVED = 'salom-login';
function savePassword(data) { if (inApp) try { localStorage.setItem(SAVED, JSON.stringify(data)); } catch {} }
function savedPassword() { try { return inApp && JSON.parse(localStorage.getItem(SAVED)); } catch { return null; } }
function authScreen() {
  const name = h('input', { placeholder: 'Ваше имя (для регистрации)', autocomplete: 'name' });
  const phone = h('input', { placeholder: 'Номер: +992 90 123 4567', type: 'tel', autocomplete: 'tel' });
  const pw = h('input', { placeholder: 'Пароль (минимум 6 символов)', type: 'password' });
  const go = url => guard(async () => { const data = { name: name.value, phone: phone.value, password: pw.value };
    const me = await api(url, data);
    savePassword({ ...data, name: me.name }); await start();
  });
  $app.replaceChildren(h('main', {}, h('div', { className: 'pad auth' },
    h('img', { src: LOGO, alt: '', className: 'logo' }), h('h2', {}, 'SalomMassenger'), phone, pw, name,
    btn('Войти', go('login'), 'btn'), btn('Зарегистрироваться', guard(async () => {
      const { channels } = await api('code/channels');
      if (!channels.length) return go('register')();
      if (phone.value.replace(/\D/g, '').length < 7) return toast('Введите номер с кодом страны');
      if (!name.value.trim()) return toast('Введите имя');
      if (pw.value.length < 6) return toast('Пароль минимум 6 символов');
      codeScreen(channels, { name: name.value, phone: phone.value, password: pw.value });
    }), 'btn alt'))));
  const saved = savedPassword();
  if (saved) ask('Использовать сохранённый пароль?', 'Использовать').then(yes => {
    if (yes) { phone.value = saved.phone; pw.value = saved.password; name.value = saved.name; }
  });
}

// Код подтверждения: выбор способа и повторная отправка через 50 секунд.
function codeScreen(channels, form) {
  const labels = { sms: '✉️ SMS', whatsapp: '🟢 WhatsApp', telegram: '✈️ Telegram' };
  const code = h('input', { placeholder: '6 цифр из сообщения', inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 6, className: 'dial' });
  const info = h('p', { className: 'empty' }, 'Куда отправить код на номер ' + form.phone + '?');
  let timer;
  const buttons = channels.map(c => btn(labels[c], guard(async () => {
    buttons.forEach(x => x.disabled = true);
    try {
      const { wait } = await api('code/send', { phone: form.phone, channel: c });
      const until = Date.now() + wait * 1000;
      const tick = () => {
        const left = Math.ceil((until - Date.now()) / 1000);
        if (left > 0) return info.textContent = `Код отправлен. Отправить снова можно через ${left} сек`;
        clearInterval(timer); info.textContent = 'Не пришёл код? Отправьте ещё раз.'; buttons.forEach(x => x.disabled = false);
      };
      clearInterval(timer); timer = setInterval(tick, 500); tick(); code.focus();
    } catch (e) { buttons.forEach(x => x.disabled = false); throw e; }
  }), 'btn alt'));
  $app.replaceChildren(h('main', {}, h('div', { className: 'pad auth' }, h('h2', {}, 'Код'), info, buttons, code,
    btn('Подтвердить', guard(async () => { await api('register', { ...form, code: code.value }); savePassword(form); clearInterval(timer); await start(); }), 'btn'),
    btn('‹ Назад', () => { clearInterval(timer); authScreen(); }, 'btn alt', 'Назад'))));
}

// ---------- меню, настройки и свои окна подтверждения ----------
function popup(cls, content, onClose) {
  const close = () => { back.remove(); onClose?.(); };
  const back = h('div', { className: cls, onclick: e => { if (e.target === back) close(); } }, content);
  document.body.append(back);
  return () => back.remove();
}
const ask = (question, yes) => new Promise(done => {
  const answer = ok => () => { close(); done(ok); };
  const close = popup('ask', h('div', { className: 'box', role: 'dialog' }, h('p', {}, question),
    h('div', {}, btn('Отмена', answer(false)), btn(yes, answer(true), yes === 'Использовать' ? '' : 'danger'))), () => done(false));
});
function headerMenu() {
  const close = popup('menu', h('div', { className: 'box' }, btn('⚙️ Настройки', () => { close(); settings(); }, '', 'Настройки')));
}
function settings() {
  screen('Настройки', [
    h('button', { className: 'row', onclick: profile }, ava(S.me.phone, S.me.name), h('div', { className: 'grow' }, h('b', {}, S.me.name), h('small', {}, S.me.phone))),
    h('button', { className: 'row logout', onclick: guard(logout) }, '🚪 Выйти')]);
}
// заставка с иконкой при входе
function hideSplash() {
  setTimeout(() => document.getElementById('splash')?.remove(), Math.max(0, 1000 - performance.now()));
}

// ---------- главный экран ----------
function home() {
  const titles = { chats: 'Чаты', status: 'Статусы', contacts: 'Контакты' };
  const main = h('main');
  if (tab === 'chats') renderChats(main);
  if (tab === 'status') renderStatuses(main);
  if (tab === 'contacts') renderContacts(main);
  const total = Object.values(unread).reduce((a, b) => a + b, 0);
  const nav = h('nav', {}, [['chats', '💬'], ['status', '⭕'], ['contacts', '👥']].map(([k, i]) =>
    h('button', { className: tab === k ? 'on' : '', onclick: () => { tab = k; home(); } },
      h('span', {}, i), titles[k] + (k === 'chats' && total ? ` (${total})` : ''))));
  // не стирать набранное в контактах или статусе при входящих событиях
  const typed = [...$app.querySelectorAll('main input, main textarea')].map(i => i.value);
  const same = $app.dataset.tab === tab; $app.dataset.tab = tab;
  const fab = (icon, label, onclick, cls = '') => btn(icon, onclick, 'fab ' + cls, label);
  const fabs = tab === 'status' ? [fab('✏️', 'Текстовый статус', () => composeStatus(), 'small'), fab('📷', 'Фото или видео', () => main.querySelector('input[type=file]').click())]
    : tab === 'contacts' ? [fab('📞', 'Новый звонок', pickCall)] : [];
  $app.replaceChildren(h('header', {}, h('img', { src: LOGO, alt: '', className: 'mini' }), h('h1', {}, tab === 'chats' ? 'SalomMassenger' : titles[tab]), btn('⋮', headerMenu, 'dots', 'Меню')), main, h('div', { className: 'fabs' }, fabs), nav);
  $app.querySelector('header h1').after(
    btn(theme === 'dark' ? '☀️' : '🌙', toggleTheme, 'theme', theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'),
    btn(ava(S.me.phone, S.me.name), profile, 'me-ava', 'Мой профиль'));
  if (same) main.querySelectorAll('input, textarea').forEach((i, n) => { if (i.type !== 'file') i.value = typed[n] || ''; });
}
async function logout() {
  if (!await ask('Выйти из аккаунта?', 'Выйти')) return;
  if (call) hangup(); await api('logout', {}); forget(); es.close(); location.reload();
}
function renderChats(main) {
  const last = {};
  for (const m of S.messages) last[m.from === S.me.phone ? m.to : m.from] = m;
  const list = Object.entries(last).sort((a, b) => b[1].time - a[1].time);
  if (!list.length) main.append(h('p', { className: 'empty' }, 'Пока нет чатов. Откройте «Контакты», добавьте номер и напишите.'));
  for (const [p, m] of list) main.append(h('button', { className: 'row', onclick: () => openChat(p) },
    ava(p, nameOf(p)),
    h('div', { className: 'grow' }, h('b', {}, nameOf(p)), h('small', {}, preview(m))),
    unread[p] ? h('span', { className: 'badge' }, String(unread[p])) : h('small', {}, hm(m.time))));
}
// ---------- общие элементы ----------
function screen(title, ...body) {
  unselect(); stopRecord(false); chat = null;
  $layer.replaceChildren(h('div', { className: 'screen' },
    h('header', {}, btn('‹', closeScreen, '', 'Назад'), h('h1', {}, title)), h('main', {}, ...body)));
}
const closeScreen = () => { $layer.replaceChildren(); home(); };
const circle = (icon, label, onclick, on) => h('button', { type: 'button', className: 'act' + (on ? ' on' : ''), onclick }, h('span', {}, icon), label);
const day = t => new Date(t).toLocaleDateString('ru', { day: 'numeric', month: 'long' }) + ', ' + hm(t);

// ---------- контакты и звонки ----------
let onlyFav = false;
function renderContacts(main) {
  main.append(h('div', { className: 'actions' },
    circle('📞', 'Позвонить', pickCall),
    circle('👤', 'Добавить', () => addContact()),
    circle('⌨️', 'Клавиатура', keypad),
    circle(onlyFav ? '❤️' : '🤍', 'Избранное', () => { onlyFav = !onlyFav; home(); }, onlyFav)));

  if (!onlyFav && S.calls.length) {
    main.append(h('h3', {}, 'Недавние'));
    const groups = [];
    for (const c of [...S.calls].reverse()) {
      const peer = c.from === S.me.phone ? c.to : c.from, out = c.from === S.me.phone;
      const missed = !out && !c.answered, last = groups.at(-1);
      if (last && last.peer === peer && last.out === out && last.missed === missed) last.count++;
      else groups.push({ peer, out, missed, count: 1, time: c.time, video: c.video });
    }
    for (const g of groups.slice(0, 15)) main.append(h('div', { className: 'row plain' + (g.missed ? ' missed' : '') },
      ava(g.peer, nameOf(g.peer)),
      h('button', { className: 'grow', onclick: () => openChat(g.peer) },
        h('b', {}, nameOf(g.peer) + (g.count > 1 ? ` (${g.count})` : '')),
        h('small', {}, `${g.out ? '↗' : '↙'} ${day(g.time)}`)),
      btn(g.video ? '📹' : '📞', () => startCall(g.peer, g.video), 'call-btn', g.video ? 'Видеозвонок' : 'Аудиозвонок')));
  }

  main.append(h('h3', {}, onlyFav ? 'Избранное' : 'Контакты'));
  const list = S.contacts.filter(c => !onlyFav || S.favorites.includes(c.phone)).sort((a, b) => a.name.localeCompare(b.name));
  if (!list.length) main.append(h('p', { className: 'empty' }, onlyFav ? 'Нажмите 🤍 у контакта, чтобы добавить его сюда.' : 'Нажмите «Добавить» и впишите номер друга.'));
  for (const c of list) {
    const fav = S.favorites.includes(c.phone);
    main.append(h('div', { className: 'row plain' }, ava(c.phone, c.name),
      h('button', { className: 'grow', onclick: () => c.registered ? openChat(c.phone) : toast('Этот человек ещё не зарегистрирован') },
        h('b', {}, c.name), h('small', {}, c.phone + (c.registered ? '' : ' · не в приложении'))),
      btn(fav ? '❤️' : '🤍', guard(async () => { await api('favorite', { phone: c.phone, on: !fav }); await refresh(); }), '', 'В избранное'),
      c.registered ? btn('📞', () => startCall(c.phone, false), 'call-btn', 'Позвонить ' + c.name) : btn('Пригласить', guard(async () => {
        await navigator.clipboard.writeText(location.origin); toast('Ссылка скопирована — отправьте другу');
      })),
      btn('✕', guard(async () => { if (await ask(`Удалить контакт «${c.name}»?`, 'Удалить')) { await api('contacts/delete', { phone: c.phone }); await refresh(); } }), '', 'Удалить')));
  }
  main.append(h('p', { className: 'empty' }, 'Ваш номер: ' + S.me.phone));
}
function addContact(number = '') {
  const name = h('input', { placeholder: 'Имя' }), phone = h('input', { placeholder: 'Номер: +992…', type: 'tel', value: number });
  screen('Новый контакт', h('div', { className: 'pad' }, name, phone, btn('Добавить контакт', guard(async () => {
    const c = await api('contacts', { name: name.value, phone: phone.value });
    toast(c.registered ? 'Контакт добавлен' : 'Добавлен. Этот человек ещё не зарегистрирован.');
    await refresh(); closeScreen();
  }), 'btn')));
}
function pickCall() {
  const list = S.contacts.filter(c => c.registered);
  screen('Кому позвонить?', list.length ? list.map(c => h('div', { className: 'row plain' }, ava(c.phone, c.name),
    h('div', { className: 'grow' }, h('b', {}, c.name)),
    btn('📞', () => { closeScreen(); startCall(c.phone, false); }, 'call-btn', 'Аудиозвонок'),
    btn('📹', () => { closeScreen(); startCall(c.phone, true); }, 'call-btn', 'Видеозвонок')))
    : h('p', { className: 'empty' }, 'Сначала добавьте контакт, который уже зарегистрирован.'));
}
function keypad() {
  const input = h('input', { type: 'tel', placeholder: '+992…', className: 'dial' });
  const number = () => { const d = input.value.replace(/\D/g, ''); if (d.length < 7) { toast('Введите номер с кодом страны'); return null; } return '+' + d; };
  const call = video => { const p = number(); if (p) { closeScreen(); startCall(p, video); } };
  screen('Клавиатура', h('div', { className: 'pad' }, input,
    h('div', { className: 'keys' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '+', '0', '⌫'].map(k =>
      btn(k, () => { input.value = k === '⌫' ? input.value.slice(0, -1) : input.value + k; }))),
    btn('📞 Позвонить', () => call(false), 'btn'), btn('📹 Видеозвонок', () => call(true), 'btn alt'),
    btn('Сохранить в контакты', () => addContact(input.value), 'btn alt')));
}

// ---------- статусы ----------
function composeStatus(file) {
  const url = file && URL.createObjectURL(file);
  const view = file && (file.type.startsWith('video') ? h('video', { src: url, controls: true, playsInline: true, className: 'draft' }) : h('img', { src: url, alt: '', className: 'draft' }));
  const text = h('textarea', { placeholder: file ? 'Подпись' : 'Что нового?', rows: file ? 2 : 6, maxLength: 700 });
  const publish = btn('Опубликовать на 24 часа', guard(async () => {
    publish.disabled = true;
    try {
      const media = file ? await upload(file) : null;
      await api('status', { text: text.value, media });
      toast('Статус опубликован'); await refresh(); closeScreen();
    } finally { publish.disabled = false; }
  }), 'btn');
  screen('Новый статус', h('div', { className: 'pad' }, view, text, publish, h('small', {}, 'Ваши статусы видят только люди из ваших контактов.')));
}
function renderStatuses(main) {
  const file = h('input', { type: 'file', accept: 'image/*,video/*', hidden: true });
  file.onchange = () => { if (file.files[0]) composeStatus(file.files[0]); file.value = ''; };
  const by = {};
  for (const s of S.statuses) (by[s.from] ||= []).push(s);
  const mine = by[S.me.phone]; delete by[S.me.phone];

  const pic = h('button', { className: 'plus-ava', onclick: () => file.click(), 'aria-label': 'Новое фото или видео' },
    ava(S.me.phone, S.me.name, !!mine), h('i', {}, '+'));
  main.append(h('h3', { className: 'big' }, 'Статус'), file,
    h('div', { className: 'row plain' }, pic,
      h('button', { className: 'grow', onclick: () => mine ? viewStatus(mine, 0) : file.click() },
        h('b', {}, mine ? 'Мой статус' : 'Добавить статус'),
        h('small', {}, mine ? `${mine.length} · ${hm(mine.at(-1).time)}` : 'Поделиться фото или видео'))));

  const others = Object.entries(by);
  if (others.length) main.append(h('h3', {}, 'Недавние обновления'));
  for (const [p, list] of others)
    main.append(h('button', { className: 'row plain', onclick: () => viewStatus(list, 0) },
      ava(p, nameOf(p), true),
      h('div', { className: 'grow' }, h('b', {}, nameOf(p)), h('small', {}, day(list.at(-1).time)))));
}
function viewStatus(list, i) {
  stopRecord(false); chat = null;
  const s = list[i];
  if (!s) return $layer.replaceChildren();
  const media = s.media && (s.kind === 'image' ? h('img', { src: '/media/' + s.media, alt: 'Статус' })
    : h('video', { src: '/media/' + s.media, autoplay: true, controls: true, playsInline: true }));
  $layer.replaceChildren(h('div', { className: 'screen viewer' },
    h('div', { className: 'top' }, h('b', {}, `${s.from === S.me.phone ? 'Мой статус' : nameOf(s.from)} · ${hm(s.time)}`),
      h('span', {}, s.from === S.me.phone && btn('🗑', guard(async () => { await api('status/delete', { id: s.id }); $layer.replaceChildren(); await refresh(); }), '', 'Удалить'),
        btn('✕', () => $layer.replaceChildren(), '', 'Закрыть'))),
    media, s.text && h('p', {}, s.text),
    btn(i + 1 < list.length ? 'Дальше ›' : '✕', () => viewStatus(list, i + 1), '', i + 1 < list.length ? 'Дальше' : 'Закрыть')));
}

// ---------- чат ----------
function openChat(p) {
  unselect(); stopRecord(false); chat = p; delete unread[p];
  if (wide()) home(); // слева список, справа чат
  const msgs = h('div', { className: 'msgs' });
  const input = h('textarea', { placeholder: 'Сообщение', rows: 1, maxLength: 4000 });
  const bar = h('div', { className: 'bar' });
  const sendText = guard(async () => {
    const text = input.value.trim(); if (!text) return;
    const r = reply, ed = editing; reset(); input.value = '';
    try {
      if (ed) await api('edit', { id: ed.id, text });
      else await api('send', { to: p, type: 'text', text, replyTo: r?.id });
    } catch (e) { input.value = text; throw e; }
  });
  const strip = h('div', { className: 'strip' });
  let reply = null, editing = null;
  const reset = () => { if (editing) input.value = ''; reply = editing = null; strip.replaceChildren(); };
  const showStrip = (title, m) => {
    strip.replaceChildren(h('div', {}, h('b', {}, title), h('small', {}, preview(m))), btn('✕', reset, '', 'Отменить'));
    input.focus();
  };
  compose = {
    reply: m => { reset(); reply = m; showStrip('Ответ', m); },
    edit: m => { reset(); editing = m; input.value = m.text; showStrip('Изменение', m); }
  };
  let typedAt = 0;
  input.oninput = () => {
    const stop = !input.value.trim();
    if (!stop && Date.now() - typedAt < 2000) return;
    typedAt = stop ? 0 : Date.now();
    api('typing', { to: p, stop }).catch(() => {});
  };
  input.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendText(); } };
  const idle = () => bar.replaceChildren(input,
    btn('📎', () => attach(p), '', 'Прикрепить'),
    btn('🎤', () => record(p, 'voice', bar, idle), '', 'Голосовое'),
    btn('⭕', () => record(p, 'circle', bar, idle), '', 'Кружок до 20 секунд'),
    btn('➤', sendText, 'send', 'Отправить'));
  idle();
  $layer.replaceChildren(h('div', { className: 'screen', id: 'chat' },
    h('header', {}, btn('‹', closeChat, '', 'Назад'), ava(p, nameOf(p)), h('div', { className: 'title' }, h('h1', {}, nameOf(p)), h('small', { className: 'seen' })),
      btn('📞', () => startCall(p, false), '', 'Аудиозвонок'), btn('📹', () => startCall(p, true), '', 'Видеозвонок')),
    msgs, strip, bar));
  msgs.onscroll = msgs.onclick = () => unselect();
  for (const m of S.messages) if (m.from === p || m.to === p) msgs.append(bubble(m));
  msgs.scrollTop = msgs.scrollHeight;
  markRead();
  presence();
}
function closeChat() { unselect(); stopRecord(false); chat = null; $layer.replaceChildren(); home(); }
function bubble(m) {
  let content;
  if (m.type === 'text') content = m.text;
  else if (m.type === 'image') content = h('img', { src: '/media/' + m.media, alt: 'Фото', className: 'att', onclick: () => showPhoto(m.media) });
  else if (m.type === 'video') content = h('video', { src: '/media/' + m.media + '#t=0.1', controls: true, playsInline: true, preload: 'metadata', className: 'att' });
  else if (m.type === 'file') content = h('a', { href: '/media/' + m.media, download: m.fileName, className: 'file' },
    h('span', {}, '📄'), h('div', {}, h('b', {}, m.fileName), h('small', {}, sizeText(m.size) + ' · скачать')));
  else if (m.type === 'voice') content = h('audio', { src: '/media/' + m.media, controls: true, preload: 'metadata' });
  else {
    const v = h('video', { src: '/media/' + m.media + '#t=0.1', playsInline: true, preload: 'metadata' });
    v.onclick = () => v.paused ? v.play() : v.pause();
    content = v;
  }
  const mine = m.from === S.me.phone;
  const quoted = m.replyTo && S.messages.find(x => x.id === m.replyTo);
  const reactions = Object.values(m.reactions || {});
  const el = h('div', { className: `msg ${mine ? 'me' : ''} ${m.type}` },
    m.forwarded && h('small', { className: 'fwd' }, '↪ Переслано'),
    m.replyTo && h('div', { className: 'quote' }, quoted ? preview(quoted) : 'Сообщение удалено'),
    content,
    h('time', {}, m.edited && 'изменено ', hm(m.time), mine && ticks(m)),
    reactions.length > 0 && h('div', { className: 'reacts' }, [...new Set(reactions)].join('') + (reactions.length > 1 ? ' ' + reactions.length : '')));
  el.dataset.id = m.id;
  longPress(el, () => select(m.id));
  return el;
}
const preview = m => ({ text: m.text, voice: '🎤 Голосовое', circle: '⭕ Кружок', image: '📷 Фото', video: '🎬 Видео', file: '📄 ' + m.fileName })[m.type];
const sizeText = n => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' КБ' : (n / 1048576).toFixed(1) + ' МБ';

// ---------- фото, видео и файлы ----------
const PHOTO = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], VIDEO = ['video/mp4', 'video/webm', 'video/quicktime'];
async function sendFile(to, file, asFile) {
  if (file.size > 25 * 1048576) throw new Error('Файл больше 25 МБ, такой отправить нельзя');
  const type = !asFile && PHOTO.includes(file.type) ? 'image' : !asFile && VIDEO.includes(file.type) ? 'video' : 'file';
  toast('Отправляем…');
  const media = await upload(file, type === 'file' ? 'application/octet-stream' : file.type);
  await api('send', { to, type, media });
  toast('Отправлено');
}
function attach(to) {
  const pick = (accept, asFile) => {
    const input = h('input', { type: 'file', hidden: true });
    if (accept) input.accept = accept;
    input.onchange = guard(async () => { input.remove(); if (input.files[0]) await sendFile(to, input.files[0], asFile); });
    document.body.append(input); input.click();
  };
  const close = popup('menu attach', h('div', { className: 'box' },
    btn('🖼️ Фото или видео', () => { close(); pick('image/*,video/*'); }, '', 'Фото или видео'),
    btn('📄 Файл', () => { close(); pick('', true); }, '', 'Файл')));
}
function showPhoto(mid) {
  const close = popup('photo viewer', [h('img', { src: '/media/' + mid, alt: 'Фото' }), btn('✕', () => close(), '', 'Закрыть фото')]);
}

// ---------- меню по долгому нажатию ----------
function longPress(el, action) {
  let timer, x, y, fired = false;
  const cancel = () => clearTimeout(timer);
  el.addEventListener('pointerdown', e => {
    fired = false; x = e.clientX; y = e.clientY; cancel();
    if (e.button === 0) timer = setTimeout(() => { fired = true; navigator.vibrate?.(40); action(); }, 500);
  });
  el.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 12) cancel(); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, cancel);
  // правая кнопка мыши на компьютере открывает меню сразу
  el.addEventListener('contextmenu', e => { e.preventDefault(); if (e.pointerType === 'mouse' || e.button === 2) { cancel(); action(); } });
  // отпускание после долгого нажатия не должно запускать кружок или закрывать меню
  el.addEventListener('click', e => { if (fired) { e.stopImmediatePropagation(); e.preventDefault(); fired = false; } }, true);
  el.addEventListener('click', e => { unselect(); e.stopPropagation(); });
}
let selected = null;
function unselect() {
  if (!selected) return;
  selected.nodes.forEach(n => n.remove()); selected.header.hidden = false;
  document.querySelector('.msg.selected')?.classList.remove('selected');
  selected = null;
}
function select(mid) {
  unselect();
  const m = S.messages.find(x => x.id === mid), box = document.getElementById('chat'), el = box?.querySelector(`.msg[data-id="${mid}"]`);
  if (!m || !el) return;
  const mine = m.from === S.me.phone;
  const act = fn => guard(async () => { unselect(); await fn(); });
  const header = box.querySelector('header');
  const top = h('header', {}, btn('‹', unselect, '', 'Назад'), h('h1', {}, '1'),
    btn('↩', act(() => compose.reply(m)), '', 'Ответить'),
    mine && m.type === 'text' ? btn('✏️', act(() => compose.edit(m)), '', 'Изменить') : null,
    btn('🗑', act(async () => {
      if (await ask(mine ? 'Удалить сообщение у всех?' : 'Удалить сообщение у себя?', 'Удалить')) await api('delete', { id: mid });
    }), '', 'Удалить'),
    btn('↪', act(() => forward(mid)), '', 'Переслать'));
  const react = e => btn(e, act(() => api('react', { id: mid, emoji: e })), '', 'Реакция ' + e);
  const bar = h('div', { className: 'emojis' }, ['👍', '❤️', '😂', '😮', '😢', '🙏', '🎉'].map(react));
  bar.append(btn('+', () => {
    bar.lastChild.remove(); bar.classList.add('more');
    bar.append(...['🔥', '👏', '😍', '😁', '🤔', '😡', '👎', '💯', '🤝', '😘', '🥰', '😎', '💔', '✅'].map(react));
  }, '', 'Ещё'));
  header.hidden = true; header.after(top); box.append(bar);
  el.classList.add('selected');
  const r = el.getBoundingClientRect(), min = header.offsetHeight || top.offsetHeight;
  bar.style.top = (r.top - 56 >= min + 6 ? r.top - 56 : r.bottom + 8) + 'px';
  selected = { id: mid, nodes: [top, bar], header };
}
function forward(mid) {
  const people = new Map(S.contacts.filter(c => c.registered).map(c => [c.phone, c.name]));
  for (const p of Object.keys(S.names)) people.set(p, nameOf(p));
  const sheet = h('div', { className: 'screen sheet' });
  sheet.append(h('header', {}, btn('✕', () => sheet.remove(), '', 'Закрыть'), h('h1', {}, 'Переслать кому?')),
    h('main', {}, people.size ? [...people].map(([p, name]) => h('button', { className: 'row', onclick: guard(async () => {
      sheet.remove(); await api('forward', { id: mid, to: p }); toast('Переслано: ' + name);
    }) }, ava(p, name), h('b', {}, name))) : h('p', { className: 'empty' }, 'Сначала добавьте контакт.')));
  $layer.append(sheet);
}
// сообщение изменили, удалили или поставили реакцию
function redraw(mid) {
  if (!chat) return home();
  const box = document.querySelector('#chat .msgs'); if (!box) return;
  for (const m of S.messages.filter(x => x.id === mid || x.replyTo === mid)) box.querySelector(`.msg[data-id="${m.id}"]`)?.replaceWith(bubble(m));
  if (!S.messages.some(x => x.id === mid)) box.querySelector(`.msg[data-id="${mid}"]`)?.remove();
  if (selected?.id === mid) unselect();
  if (wide()) home();
}

// ✓ отправлено, ✓✓ прочитано
function ticks(m) {
  const t = h('span', { className: 'ticks' + (m.read ? ' read' : ''), title: m.read ? 'Прочитано' : 'Отправлено' }, m.read ? '✓✓' : '✓');
  t.dataset.id = m.id; return t;
}
function markRead() {
  if (!chat || document.hidden || !S.messages.some(m => m.from === chat && !m.read)) return;
  api('read', { from: chat }).catch(() => {});
}
document.addEventListener('visibilitychange', markRead);

// ---------- голосовые и кружки ----------
async function record(to, type, bar, idle) {
  if (rec) return;
  const circle = type === 'circle';
  rec = { pending: true };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: circle && { facingMode: 'user', width: 480, height: 480 } });
  } catch { rec = null; return toast('Нет доступа к микрофону или камере. Нужен HTTPS и разрешение.'); }
  if (!rec || chat !== to) { stream.getTracks().forEach(t => t.stop()); rec = null; return; }
  const want = circle ? ['video/mp4', 'video/webm'] : ['audio/mp4', 'audio/webm'];
  const mimeType = want.find(t => MediaRecorder.isTypeSupported(t));
  const mr = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 800000, audioBitsPerSecond: 64000 });
  const chunks = [], max = circle ? 20 : 300, began = Date.now();
  const label = h('span', { className: 'rec' });
  const preview = circle && h('video', { className: 'preview', muted: true, autoplay: true, playsInline: true, srcObject: stream });
  const tick = () => {
    const sec = Math.floor((Date.now() - began) / 1000);
    label.textContent = `● ${sec} / ${max} сек`;
    if (sec >= max) stopRecord(true); // кружок сам отправляется на 20-й секунде
  };
  rec = { mr, send: false, timer: setInterval(tick, 200) };
  const me = rec;
  mr.ondataavailable = e => chunks.push(e.data);
  mr.onstop = guard(async () => {
    clearInterval(me.timer); stream.getTracks().forEach(t => t.stop());
    preview && preview.remove(); rec = null; idle();
    if (!me.send) return;
    const media = await upload(new Blob(chunks, { type: mimeType.split(';')[0] }));
    await api('send', { to, type, media });
  });
  bar.replaceChildren(btn('🗑', () => stopRecord(false), '', 'Отменить'), label, btn('➤', () => stopRecord(true), 'send', 'Отправить'));
  preview && document.getElementById('chat').append(preview);
  mr.start(); tick();
}
function stopRecord(send) {
  if (!rec) return;
  if (rec.pending) { rec = null; return; }
  rec.send = send;
  if (rec.mr.state !== 'inactive') rec.mr.stop();
}

// ---------- звонки (WebRTC) ----------
// Для звонков через мобильные сети добавьте сюда свой TURN-сервер (см. README).
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
const signal = (c, type, data) => api('signal', { to: c.peer, type, data, callId: c.id, video: c.video, client });
let ringer;
function ring(on) {
  clearInterval(ringer);
  if (!on) return;
  const beep = () => { try { const a = ring.ctx ||= new AudioContext(), o = a.createOscillator(), g = a.createGain(); g.gain.value = .08; o.frequency.value = 520; o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + .6); } catch {} navigator.vibrate?.(500); };
  beep(); ringer = setInterval(beep, 1800);
}
async function setupPeer(c) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: c.video && { facingMode: 'user' } });
  if (call !== c) { stream.getTracks().forEach(t => t.stop()); throw new Error('Звонок завершён'); }
  c.stream = stream;
  c.pc = new RTCPeerConnection(ICE);
  stream.getTracks().forEach(t => c.pc.addTrack(t, stream));
  c.remote = new MediaStream();
  c.pc.ontrack = e => { c.remote.addTrack(e.track); callScreen(); };
  c.pc.onicecandidate = e => e.candidate && signal(c, 'ice', e.candidate).catch(() => {});
  c.pc.onconnectionstatechange = () => {
    if (call !== c) return;
    if (c.pc.connectionState === 'connected') { c.state = 'talk'; clearTimeout(c.timeout); callScreen(); }
    if (c.pc.connectionState === 'failed') { toast('Связь не установилась (возможно, нужен TURN-сервер)'); hangup(); }
  };
}
async function addIce(c) { while (c.pc?.remoteDescription && c.ice.length) await c.pc.addIceCandidate(c.ice.shift()).catch(() => {}); }
async function startCall(peer, video) {
  if (call) return;
  stopRecord(false);
  const c = call = { id: client + Date.now(), peer, video, state: 'out', ice: [], name: nameOf(peer) };
  callScreen();
  try {
    await setupPeer(c);
    await c.pc.setLocalDescription(await c.pc.createOffer());
    const r = await signal(c, 'offer', c.pc.localDescription);
    if (!r.online) { toast('Пользователь сейчас не в сети'); return endCall(); }
    c.timeout = setTimeout(() => { if (call === c) { toast('Нет ответа'); hangup(); } }, 40000);
    callScreen();
  } catch (e) { if (call === c) { toast(e.name === 'NotAllowedError' ? 'Разрешите доступ к микрофону и камере' : e.message); hangup(); } }
}
async function accept() {
  const c = call; c.state = 'connecting'; ring(false); clearTimeout(c.timeout); callScreen();
  try {
    await setupPeer(c);
    await c.pc.setRemoteDescription(c.offer);
    await c.pc.setLocalDescription(await c.pc.createAnswer());
    await signal(c, 'answer', c.pc.localDescription);
    await addIce(c);
    callScreen();
  } catch (e) { if (call === c) { toast('Не удалось ответить: проверьте доступ к микрофону и камере'); hangup(); } }
}
function hangup() { if (call) signal(call, 'end').catch(() => {}); endCall(); }
function endCall() {
  if (!call) return;
  clearTimeout(call.timeout); ring(false);
  call.stream?.getTracks().forEach(t => t.stop()); call.pc?.close();
  call = null; $call.replaceChildren();
}
function toggle(kind) { const t = call.stream?.getTracks().find(t => t.kind === kind); if (t) t.enabled = !t.enabled; callScreen(); }
function callScreen() {
  const c = call; if (!c) return;
  const on = k => c.stream?.getTracks().find(t => t.kind === k)?.enabled !== false;
  const text = { out: 'Звоним…', in: c.video ? 'Входящий видеозвонок' : 'Входящий аудиозвонок', connecting: 'Соединяем…', talk: 'Разговор' }[c.state];
  const vid = (cls, src, muted) => h('video', { className: cls, autoplay: true, playsInline: true, muted, srcObject: src });
  $call.replaceChildren(
    ...[c.remote && vid('remote', c.remote, false), c.video && c.stream && vid('local', c.stream, true)].filter(Boolean),
    h('div', { className: 'info' }, h('h2', {}, c.name), h('p', {}, text)),
    h('div', { className: 'ctl' }, c.state === 'in'
      ? [btn('✕', hangup, 'no', 'Отклонить'), btn('📞', accept, 'yes', 'Ответить')]
      : [btn(on('audio') ? '🎤' : '🔇', () => toggle('audio'), '', 'Микрофон'),
         c.video && btn(on('video') ? '📹' : '🚫', () => toggle('video'), '', 'Камера'),
         btn('✕', hangup, 'no', 'Завершить')].filter(Boolean)));
}
async function onSignal(s) {
  if (s.type === 'offer') {
    if (call?.id === s.callId) return; // тот же звонок пришёл повторно
    if (call) return void api('signal', { to: s.from, type: 'busy', callId: s.callId, client }).catch(() => {});
    stopRecord(false);
    call = { id: s.callId, peer: s.from, video: s.video, state: 'in', offer: s.data, ice: [], name: nameOf(s.from) === s.from ? `${s.name} (${s.from})` : nameOf(s.from) };
    const c = call; c.timeout = setTimeout(() => { if (call === c) endCall(); }, 42000);
    ring(true); return callScreen();
  }
  const c = call;
  if (!c || c.id !== s.callId || c.peer !== s.from) return;
  if (s.type === 'answer') { c.state = 'connecting'; clearTimeout(c.timeout); await c.pc.setRemoteDescription(s.data); await addIce(c); callScreen(); }
  if (s.type === 'ice') { c.ice.push(s.data); await addIce(c); }
  if (s.type === 'busy') { toast('Абонент занят'); endCall(); }
  if (s.type === 'end') { toast('Звонок завершён'); endCall(); }
}

// ---------- «печатает…» ----------
let typingTimer;
function showTyping(on) {
  clearTimeout(typingTimer);
  const box = document.querySelector('#chat .msgs'); if (!box) return;
  let dots = box.querySelector('.typing');
  if (!on) return dots?.remove();
  if (!dots) {
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    dots = h('div', { className: 'typing', role: 'status', 'aria-label': 'Печатает' }, h('i'), h('i'), h('i'));
    box.append(dots);
    if (atEnd) box.scrollTop = box.scrollHeight;
  }
  typingTimer = setTimeout(() => dots.remove(), 4000);
}

// ---------- в сети / был(-а) ----------
function seenText(p) {
  if (p.online) return 'в сети';
  if (!p.lastSeen) return '';
  const d = new Date(p.lastSeen), today = new Date(), yesterday = new Date(Date.now() - 86400000);
  const date = d.toDateString() === today.toDateString() ? 'сегодня'
    : d.toDateString() === yesterday.toDateString() ? 'вчера' : d.toLocaleDateString('ru', { day: 'numeric', month: 'long' });
  return `был(-а) ${date} в ${hm(p.lastSeen)}`;
}
async function presence() {
  if (!S) return;
  const watch = chat;
  try {
    const p = await api('presence', { client, visible: !document.hidden, watch });
    const line = document.querySelector('#chat .seen');
    if (line && chat === watch) line.textContent = seenText(p);
  } catch {} // нет связи — попробуем в следующий раз
}
setInterval(() => { if (!document.hidden) presence(); }, 10000);
document.addEventListener('visibilitychange', presence);

// ---------- запуск и события ----------
async function refresh() {
  S = await api('state'); countUnread(); remember();
  if (!chat || wide()) home();
}
function connect() {
  es?.close();
  es = new EventSource('/api/events?client=' + client);
  es.onopen = guard(async () => { await refresh(); if (chat && !rec) openChat(chat); });
  es.addEventListener('refresh', guard(refresh));
  for (const k of ['message', 'update', 'removed', 'read']) es.addEventListener(k, () => setTimeout(remember, 0));
  es.addEventListener('open', () => setNet(true));
  const source = es;
  es.addEventListener('error', () => {
    setNet(false);
    // после ответа с ошибкой браузер сам не переподключается
    if (source.readyState === 2) setTimeout(async () => {
      if (es !== source) return;
      try { await api('state'); } catch (e) { if (e.status === 401) { forget(); return location.reload(); } }
      connect();
    }, 3000);
  });
  es.addEventListener('signal', e => onSignal(JSON.parse(e.data)).catch(err => toast(err.message)));
  es.addEventListener('taken', e => { if (call?.state === 'in' && call.id === JSON.parse(e.data).callId) endCall(); });
  es.addEventListener('update', e => {
    const m = JSON.parse(e.data), i = S.messages.findIndex(x => x.id === m.id);
    if (i >= 0) { S.messages[i] = m; redraw(m.id); }
  });
  es.addEventListener('removed', e => {
    const { id } = JSON.parse(e.data);
    S.messages = S.messages.filter(x => x.id !== id);
    unread = {};
    for (const m of S.messages) if (m.to === S.me.phone && !m.read && m.from !== chat) unread[m.from] = (unread[m.from] || 0) + 1;
    redraw(id);
  });
  es.addEventListener('typing', e => {
    const t = JSON.parse(e.data);
    if (chat === t.from) showTyping(!t.stop);
  });
  es.addEventListener('read', e => {
    const ids = new Set(JSON.parse(e.data).ids);
    for (const m of S.messages) if (ids.has(m.id)) {
      m.read = true;
      document.querySelector(`.ticks[data-id="${m.id}"]`)?.replaceWith(ticks(m));
    }
    if (!chat || wide()) home();
  });
  es.addEventListener('message', e => {
    if (!e.data) return;
    const m = JSON.parse(e.data), peer = m.from === S.me.phone ? m.to : m.from;
    if (S.messages.some(x => x.id === m.id)) return;
    S.messages.push(m); S.names[peer] = m.name;
    if (m.from !== S.me.phone && !document.hidden) new Audio('/salom.wav').play().catch(() => {});
    const box = chat === peer && document.querySelector('#chat .msgs');
    if (box) { if (m.from === peer) showTyping(false);
      box.insertBefore(bubble(m), box.querySelector('.typing')); box.scrollTop = box.scrollHeight; markRead(); if (wide()) home(); }
    else { if (m.from !== S.me.phone) { unread[peer] = (unread[peer] || 0) + 1; toast('Новое сообщение: ' + nameOf(peer)); } if (!chat) home(); }
  });
}
async function start() {
  setTimeout(hideSplash, 6000); // заставка не должна зависнуть
  navigator.serviceWorker?.register('/sw.js').catch(() => {});
  try { S = await api('state'); remember(); }
  catch (e) {
    if (e.status === 401) { forget(); return authScreen(); }
    setNet(false);
    S = remembered();
    if (!S) {
      $app.replaceChildren(h('p', { className: 'empty waiting' }, 'Ожидание сети…'));
      return void setTimeout(start, 3000);
    }
    countUnread();
  }
  home(); connect(); presence();
}
start().finally(hideSplash);

// меню браузера при долгом нажатии не нужно (кроме полей ввода)
document.addEventListener('contextmenu', e => { if (!e.target.closest('input, textarea')) e.preventDefault(); });
