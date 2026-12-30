// Постоянное хранилище в Supabase Storage (бесплатный тариф).
// Включается переменными SUPABASE_URL и SUPABASE_KEY (секретный ключ).
const BUCKET = 'salom';

module.exports = function storage(url, key) {
  const base = url.trim().replace(/\/(rest\/v1\/?)?$/, '') + '/storage/v1';
  const auth = { apikey: key.trim(), Authorization: 'Bearer ' + key.trim() };
  const call = (path, options = {}) => fetch(base + path, { ...options, headers: { ...auth, ...options.headers }, signal: AbortSignal.timeout(60000) });
  const fail = async (what, r) => { throw new Error(`Supabase: ${what}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`); };

  return {
    // создаёт закрытую папку для данных, если её ещё нет
    async prepare() {
      let r = await call('/bucket/' + BUCKET);
      if (r.ok) {
        if ((await r.json()).public) throw new Error(`Supabase: папка «${BUCKET}» открыта для всех, сделайте её закрытой`);
        return;
      }
      r = await call('/bucket', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }) });
      if (!r.ok) await fail('не удалось создать папку', r);
    },
    // null, если такого файла нет; любая другая ошибка — исключение, чтобы не затереть данные
    async get(name) {
      const r = await call(`/object/${BUCKET}/${name}`);
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      const text = await r.text();
      if (r.status === 404 || /not.?found/i.test(text)) return null;
      throw new Error(`Supabase: не удалось прочитать ${name}: HTTP ${r.status} ${text.slice(0, 200)}`);
    },
    async put(name, data) {
      const r = await call(`/object/${BUCKET}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-upsert': 'true' }, body: data });
      if (!r.ok) await fail('не удалось сохранить ' + name, r);
    },
    async remove(name) {
      const r = await call(`/object/${BUCKET}/${name}`, { method: 'DELETE' });
      if (!r.ok) await fail('не удалось удалить ' + name, r);
    }
  };
};
