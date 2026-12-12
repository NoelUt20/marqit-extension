// Pictures you add to your notes (a diagram, a table), kept on this phone
// in IndexedDB: too big for the rest of the notes' storage.
const DB = "marqit-images", STORE = "pics";
let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode), q = fn(t.objectStore(STORE));
    t.oncomplete = () => res(q && q.result);
    t.onerror = () => rej(t.error);
  });
}
export const putImage = (id, blob) => tx("readwrite", (s) => s.put(blob, id));
export const getImage = (id) => tx("readonly", (s) => s.get(id));
export const dropImage = (id) => tx("readwrite", (s) => s.delete(id));

// The picture as a JPEG, at most 1600 px: re-drawing it also leaves out
// everything a phone photo carries besides the picture (place, time, camera).
export async function toJpeg(canvas, max = 1600) {
  const k = Math.min(1, max / Math.max(canvas.width, canvas.height));
  const c = document.createElement("canvas");
  c.width = Math.round(canvas.width * k); c.height = Math.round(canvas.height * k);
  c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.85));
}
