import type { ProjectFile } from '../types';
import {
  readProjectFromHandle,
  validateProjectFile,
  writeProjectToHandle,
} from './fileSystem';

export { readProjectFromHandle, writeProjectToHandle };

export const AUTOSAVE_STORAGE_KEY = 'knifeline:autosave:v1';
export const AUTOSAVE_DB_NAME = 'knifeline-storage';
export const AUTOSAVE_HANDLE_STORE = 'handles';
export const AUTOSAVE_LAST_HANDLE_KEY = 'last-file-handle';

const AUTOSAVE_DB_VERSION = 1;

export interface AutosaveSnapshot {
  project: ProjectFile;
  fileName: string | null;
  savedAt: number;
  hasUnsavedDiskChanges: boolean;
}

export type FileHandlePermissionMode = 'read' | 'readwrite';
export type FileHandlePermissionState = 'granted' | 'denied' | 'prompt';

interface PermissionCapableFileHandle extends FileSystemFileHandle {
  queryPermission?: (descriptor?: {
    mode?: FileHandlePermissionMode;
  }) => Promise<FileHandlePermissionState>;
  requestPermission?: (descriptor?: {
    mode?: FileHandlePermissionMode;
  }) => Promise<FileHandlePermissionState>;
}

function getLocalStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) {
      return null;
    }
    if (
      typeof localStorage.getItem !== 'function' ||
      typeof localStorage.setItem !== 'function' ||
      typeof localStorage.removeItem !== 'function'
    ) {
      return null;
    }
    return localStorage;
  } catch {
    return null;
  }
}

function getIndexedDB(): IDBFactory | null {
  try {
    if (typeof indexedDB === 'undefined' || indexedDB === null) {
      return null;
    }
    if (typeof indexedDB.open !== 'function') {
      return null;
    }
    return indexedDB;
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPermissionState(value: unknown): value is FileHandlePermissionState {
  return value === 'granted' || value === 'denied' || value === 'prompt';
}

function isFileHandleLike(value: unknown): value is FileSystemFileHandle {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { getFile?: unknown }).getFile === 'function'
  );
}

/**
 * Persists a validated autosave snapshot into browser `localStorage`.
 * Returns `false` cleanly if `localStorage` is unavailable, quota-exceeded, or data is invalid.
 */
export function saveAutosaveSnapshot(snapshot: AutosaveSnapshot): boolean {
  const storage = getLocalStorage();
  if (!storage) return false;

  try {
    const validatedProject = validateProjectFile(snapshot.project);
    const normalizedFileName =
      typeof snapshot.fileName === 'string' && snapshot.fileName.trim().length > 0
        ? snapshot.fileName
        : null;
    const payload: AutosaveSnapshot = {
      project: validatedProject,
      fileName: normalizedFileName,
      savedAt: Number.isFinite(snapshot.savedAt) ? snapshot.savedAt : Date.now(),
      hasUnsavedDiskChanges: Boolean(snapshot.hasUnsavedDiskChanges),
    };
    storage.setItem(AUTOSAVE_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/**
 * Synchronously loads and validates the last autosave snapshot from browser `localStorage`.
 * Returns `null` if unavailable, absent, malformed, or schema-invalid.
 */
export function loadAutosaveSnapshot(): AutosaveSnapshot | null {
  const storage = getLocalStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(AUTOSAVE_STORAGE_KEY);
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;

    const project = validateProjectFile(parsed.project);
    const fileName =
      typeof parsed.fileName === 'string' && parsed.fileName.trim().length > 0
        ? parsed.fileName
        : null;
    const savedAt =
      typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)
        ? parsed.savedAt
        : 0;
    const hasUnsavedDiskChanges =
      typeof parsed.hasUnsavedDiskChanges === 'boolean'
        ? parsed.hasUnsavedDiskChanges
        : true;

    return {
      project,
      fileName,
      savedAt,
      hasUnsavedDiskChanges,
    };
  } catch {
    return null;
  }
}

/**
 * Removes the autosave snapshot from browser `localStorage`.
 */
export function clearAutosaveSnapshot(): void {
  const storage = getLocalStorage();
  if (!storage) return;

  try {
    storage.removeItem(AUTOSAVE_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors (e.g., restricted environments)
  }
}

function openHandleDatabase(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = idb.open(AUTOSAVE_DB_NAME, AUTOSAVE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(AUTOSAVE_HANDLE_STORE)) {
        db.createObjectStore(AUTOSAVE_HANDLE_STORE);
      }
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('Failed to open IndexedDB handle store.'));
    };
  });
}

function closeDbSafely(db: IDBDatabase | null): void {
  if (!db) return;
  try {
    if (typeof db.close === 'function') {
      db.close();
    }
  } catch {
    // Ignore close errors
  }
}

/**
 * Stores the last active `FileSystemFileHandle` in IndexedDB (`knifeline-storage` / `handles` / `last-file-handle`).
 * Gracefully no-ops and returns `false` when IndexedDB is unavailable or rejects structured cloning.
 */
export async function saveLastFileHandle(
  handle: FileSystemFileHandle,
): Promise<boolean> {
  const idb = getIndexedDB();
  if (!idb) return false;

  let db: IDBDatabase | null = null;
  try {
    db = await openHandleDatabase(idb);
    const activeDb = db;
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      try {
        const tx = activeDb.transaction(AUTOSAVE_HANDLE_STORE, 'readwrite');
        const store = tx.objectStore(AUTOSAVE_HANDLE_STORE);
        const req = store.put(handle, AUTOSAVE_LAST_HANDLE_KEY);

        tx.oncomplete = () => finish(true);
        tx.onerror = () => finish(false);
        tx.onabort = () => finish(false);
        req.onerror = () => finish(false);
      } catch {
        finish(false);
      }
    });
  } catch {
    return false;
  } finally {
    closeDbSafely(db);
  }
}

/**
 * Loads the last stored `FileSystemFileHandle` from IndexedDB, or `null` if unavailable/absent.
 */
export async function loadLastFileHandle(): Promise<FileSystemFileHandle | null> {
  const idb = getIndexedDB();
  if (!idb) return null;

  let db: IDBDatabase | null = null;
  try {
    db = await openHandleDatabase(idb);
    const activeDb = db;
    return await new Promise<FileSystemFileHandle | null>((resolve) => {
      let settled = false;
      const finish = (value: FileSystemFileHandle | null) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      try {
        const tx = activeDb.transaction(AUTOSAVE_HANDLE_STORE, 'readonly');
        const store = tx.objectStore(AUTOSAVE_HANDLE_STORE);
        const req = store.get(AUTOSAVE_LAST_HANDLE_KEY);

        req.onsuccess = () => {
          const candidate: unknown = req.result;
          finish(isFileHandleLike(candidate) ? candidate : null);
        };
        req.onerror = () => finish(null);
        tx.onerror = () => finish(null);
        tx.onabort = () => finish(null);
      } catch {
        finish(null);
      }
    });
  } catch {
    return null;
  } finally {
    closeDbSafely(db);
  }
}

/**
 * Clears the stored `FileSystemFileHandle` from IndexedDB.
 */
export async function clearLastFileHandle(): Promise<boolean> {
  const idb = getIndexedDB();
  if (!idb) return false;

  let db: IDBDatabase | null = null;
  try {
    db = await openHandleDatabase(idb);
    const activeDb = db;
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      try {
        const tx = activeDb.transaction(AUTOSAVE_HANDLE_STORE, 'readwrite');
        const store = tx.objectStore(AUTOSAVE_HANDLE_STORE);
        const req = store.delete(AUTOSAVE_LAST_HANDLE_KEY);

        tx.oncomplete = () => finish(true);
        tx.onerror = () => finish(false);
        tx.onabort = () => finish(false);
        req.onerror = () => finish(false);
      } catch {
        finish(false);
      }
    });
  } catch {
    return false;
  } finally {
    closeDbSafely(db);
  }
}

/**
 * Queries File System Access permission state for `handle`.
 * Falls back to `'granted'` if `queryPermission` is absent on simplified handles,
 * and returns `'denied'` if the query throws.
 */
export async function queryHandlePermission(
  handle: FileSystemFileHandle,
  mode: FileHandlePermissionMode = 'read',
): Promise<FileHandlePermissionState> {
  const capable = handle as PermissionCapableFileHandle;
  if (typeof capable.queryPermission !== 'function') {
    return 'granted';
  }
  try {
    const state = await capable.queryPermission({ mode });
    return isPermissionState(state) ? state : 'denied';
  } catch {
    return 'denied';
  }
}

/**
 * Requests File System Access permission for `handle` (requires user activation in Chrome).
 * Returns `'denied'` if the call fails or throws.
 */
export async function requestHandlePermission(
  handle: FileSystemFileHandle,
  mode: FileHandlePermissionMode = 'readwrite',
): Promise<FileHandlePermissionState> {
  const capable = handle as PermissionCapableFileHandle;
  if (typeof capable.requestPermission !== 'function') {
    return queryHandlePermission(handle, mode);
  }
  try {
    const state = await capable.requestPermission({ mode });
    return isPermissionState(state) ? state : 'denied';
  } catch {
    return 'denied';
  }
}
