/** A durable upload queue. Resolve writes only after IndexedDB commits them. */
export function uploadStorage(databaseName: string) {
  let database: Promise<IDBDatabase> | undefined;
  function open() {
    return database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('uploads', { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        database = undefined;
        reject(request.error);
      };
    });
  }
  return async function access<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>) {
    const instance = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = instance.transaction('uploads', mode);
      const operation = request(tx.objectStore('uploads'));
      tx.oncomplete = () => resolve(operation.result);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  };
}
