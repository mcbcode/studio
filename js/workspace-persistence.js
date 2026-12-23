// Browser-local persistence for the active Explorer workspace.
// localStorage keeps the small workspace pointer; IndexedDB stores archives and standalone media.
(() => {
  'use strict';

  const ACTIVE_KEY = 'mcbcode-studio.explorer-workspace.v1';
  const DATABASE_NAME = 'mcbcode-studio-workspaces';
  const DATABASE_VERSION = 2;
  const STORE_NAME = 'archives';
  const LOCAL_FILES_STORE_NAME = 'local-files';
  const ACTIVE_ARCHIVE_ID = 'active-local-archive';
  let databasePromise = null;

  function getActive() {
    try {
      const state = JSON.parse(localStorage.getItem(ACTIVE_KEY) || 'null');
      return state && typeof state === 'object' ? state : null;
    } catch (error) {
      console.warn('Could not read the saved Explorer workspace:', error);
      return null;
    }
  }

  function setActive(state) {
    try {
      if (state) localStorage.setItem(ACTIVE_KEY, JSON.stringify(state));
      else localStorage.removeItem(ACTIVE_KEY);
      return true;
    } catch (error) {
      console.warn('Could not save the active Explorer workspace:', error);
      return false;
    }
  }

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('This browser does not support IndexedDB.'));
        return;
      }
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains(LOCAL_FILES_STORE_NAME)) {
          database.createObjectStore(LOCAL_FILES_STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error || new Error('Could not open local workspace storage.'));
      request.onblocked = () => reject(new Error('Local workspace storage is blocked by another Studio tab.'));
    }).catch(error => {
      databasePromise = null;
      throw error;
    });
    return databasePromise;
  }

  async function saveLocalArchive(record) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).put({
        id: ACTIVE_ARCHIVE_ID,
        filename: String(record.filename || 'workspace.mcpack'),
        extension: String(record.extension || 'mcpack'),
        name: String(record.name || 'workspace'),
        savedAt: Date.now(),
        blob: record.blob
      });
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => reject(transaction.error || new Error('Could not save the local workspace.'));
      transaction.onabort = () => reject(transaction.error || new Error('Saving the local workspace was interrupted.'));
    });
  }

  async function loadLocalArchive() {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).get(ACTIVE_ARCHIVE_ID);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('Could not read the saved local workspace.'));
    });
  }

  async function deleteLocalArchive() {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).delete(ACTIVE_ARCHIVE_ID);
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => reject(transaction.error || new Error('Could not remove the saved local workspace.'));
      transaction.onabort = () => reject(transaction.error || new Error('Removing the saved local workspace was interrupted.'));
    });
  }

  async function saveLocalExplorerFile(record) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(LOCAL_FILES_STORE_NAME, 'readwrite');
      transaction.objectStore(LOCAL_FILES_STORE_NAME).put({
        id: String(record.id),
        name: String(record.name || 'untitled'),
        mediaKind: String(record.mediaKind || ''),
        blob: record.blob,
        savedAt: Date.now()
      });
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => reject(transaction.error || new Error('Could not save the local file.'));
      transaction.onabort = () => reject(transaction.error || new Error('Saving the local file was interrupted.'));
    });
  }

  async function loadLocalExplorerFiles() {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(LOCAL_FILES_STORE_NAME, 'readonly');
      const request = transaction.objectStore(LOCAL_FILES_STORE_NAME).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error('Could not read local files.'));
    });
  }

  async function deleteLocalExplorerFile(id) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(LOCAL_FILES_STORE_NAME, 'readwrite');
      transaction.objectStore(LOCAL_FILES_STORE_NAME).delete(String(id));
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => reject(transaction.error || new Error('Could not remove the local file.'));
      transaction.onabort = () => reject(transaction.error || new Error('Removing the local file was interrupted.'));
    });
  }

  async function clearActive({ deleteArchive = false } = {}) {
    setActive(null);
    if (deleteArchive) {
      try { await deleteLocalArchive(); }
      catch (error) { console.warn('Could not remove the saved Explorer workspace:', error); }
    }
  }

  window.studioWorkspacePersistence = Object.freeze({
    getActive,
    setActive,
    saveLocalArchive,
    loadLocalArchive,
    saveLocalExplorerFile,
    loadLocalExplorerFiles,
    deleteLocalExplorerFile,
    clearActive
  });

  async function restoreActiveWorkspace() {
    const state = getActive();
    if (!state) return;
    if (state.type === 'localArchive') {
      const archive = await loadLocalArchive();
      if (!archive || typeof window.studioRestoreLocalArchiveWorkspace !== 'function') {
        console.warn('The saved local workspace is unavailable; reopen its pack file to restore it.');
        return;
      }
      await window.studioRestoreLocalArchiveWorkspace(archive);
      return;
    }
    if (state.type === 'cloud' && state.code && typeof window.studioRestoreCloudProject === 'function') {
      await window.studioRestoreCloudProject(state.code, state.name || 'Cloud project');
    }
  }

  window.studioWorkspaceReady = new Promise(resolve => {
    const restore = () => {
      Promise.resolve().then(restoreActiveWorkspace)
        .catch(error => console.warn('Could not restore the Explorer workspace:', error))
        .finally(resolve);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', restore, { once: true });
    else queueMicrotask(restore);
  });
})();
