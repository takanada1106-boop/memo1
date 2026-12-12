// IndexedDB の小さなラッパー（外部ライブラリなし）
// stores:
//   photos : 写真のメタデータ（レア度・表示回数・評価など）  keyPath: id
//   images : 画像本体（元の画質、または長辺2000px の Blob）  key: 写真id
//   thumbs : 管理画面のぼかし表示用の小さな画像   key: 写真id
//   kv     : 設定・状態・進行中セッションなどのキー/値

const DB_NAME = 'memo-db';
const DB_VERSION = 1;

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images');
      if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs');
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => {
      const db = req.result;
      // 別タブで新しい版が開かれたら閉じる
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('データベースが他の画面で使用中です'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

export function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function doneP(t) {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('transaction aborted'));
  });
}

/**
 * トランザクションを実行する。fn は同期的に（または IDB リクエストだけを await して）処理すること。
 * fn の戻り値を、トランザクション完了後に返す。
 */
export async function tx(storeNames, mode, fn) {
  const db = await openDB();
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  const t = db.transaction(names, mode);
  const stores = {};
  for (const n of names) stores[n] = t.objectStore(n);
  const done = doneP(t);
  let result;
  try {
    result = await fn(stores, t);
  } catch (err) {
    try { t.abort(); } catch { /* already finished */ }
    await done.catch(() => {});
    throw err;
  }
  await done;
  return result;
}

export const get = (store, key) => tx(store, 'readonly', (s) => reqP(s[store].get(key)));
export const getAll = (store) => tx(store, 'readonly', (s) => reqP(s[store].getAll()));
export const put = (store, value, key) =>
  tx(store, 'readwrite', (s) => reqP(key === undefined ? s[store].put(value) : s[store].put(value, key)));
export const del = (store, key) => tx(store, 'readwrite', (s) => reqP(s[store].delete(key)));
