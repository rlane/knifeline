import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectFile } from '../types';
import {
  AUTOSAVE_DB_NAME,
  AUTOSAVE_HANDLE_STORE,
  AUTOSAVE_LAST_HANDLE_KEY,
  AUTOSAVE_STORAGE_KEY,
  clearAutosaveSnapshot,
  clearLastFileHandle,
  loadAutosaveSnapshot,
  loadLastFileHandle,
  queryHandlePermission,
  readProjectFromHandle,
  requestHandlePermission,
  saveAutosaveSnapshot,
  saveLastFileHandle,
  writeProjectToHandle,
  type FileHandlePermissionMode,
  type FileHandlePermissionState,
} from './autosave';
import { serializeProject } from './fileSystem';

function makeProject(name = 'Shop Bench'): ProjectFile {
  return {
    schemaVersion: 1,
    name,
    settings: {
      units: 'imperial',
      kerf: 0.125,
      gridSnap: { enabled: true, step: 0.125 },
      angleSnap: { enabled: true, stepDeg: 15 },
    },
    cutScript: "stock 2x4 8'\ncrosscut 36\" -> rail, _\n",
    assembly: {
      instances: [
        {
          id: 'inst-1',
          label: 'rail #1',
          partId: 'rail',
          position: [0, 0.75, 0],
          quaternion: [0, 0, 0, 1],
        },
      ],
    },
  };
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function createMockIndexedDB(options?: { rejectClone?: boolean }) {
  const stores = new Map<string, Map<string, unknown>>();
  const openCalls: Array<{ name: string; version?: number }> = [];

  const mockIdb = {
    open(name: string, version?: number) {
      openCalls.push({ name, version });
      const request: {
        result: unknown;
        error: unknown;
        onupgradeneeded: null | (() => void);
        onsuccess: null | (() => void);
        onerror: null | (() => void);
      } = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };

      const db = {
        objectStoreNames: {
          contains: (storeName: string) => stores.has(storeName),
        },
        createObjectStore: (storeName: string) => {
          if (!stores.has(storeName)) {
            stores.set(storeName, new Map());
          }
          return {};
        },
        transaction: (storeName: string) => {
          const map = stores.get(storeName) ?? new Map<string, unknown>();
          const tx: {
            oncomplete: null | (() => void);
            onerror: null | (() => void);
            onabort: null | (() => void);
            objectStore: () => {
              put: (val: unknown, key: string) => { onerror: null | (() => void) };
              get: (key: string) => {
                result: unknown;
                onsuccess: null | (() => void);
                onerror: null | (() => void);
              };
              delete: (key: string) => { onerror: null | (() => void) };
            };
          } = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              put: (val: unknown, key: string) => {
                const req = { onerror: null as null | (() => void) };
                if (options?.rejectClone) {
                  const err = new Error('Could not be cloned.');
                  err.name = 'DataCloneError';
                  throw err;
                }
                map.set(key, val);
                queueMicrotask(() => {
                  tx.oncomplete?.();
                });
                return req;
              },
              get: (key: string) => {
                const req = {
                  result: map.get(key),
                  onsuccess: null as null | (() => void),
                  onerror: null as null | (() => void),
                };
                queueMicrotask(() => {
                  req.onsuccess?.();
                });
                return req;
              },
              delete: (key: string) => {
                const req = { onerror: null as null | (() => void) };
                map.delete(key);
                queueMicrotask(() => {
                  tx.oncomplete?.();
                });
                return req;
              },
            }),
          };
          return tx;
        },
        close: vi.fn(),
      };

      queueMicrotask(() => {
        request.result = db;
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });

      return request;
    },
  } as unknown as IDBFactory;

  return { mockIdb, stores, openCalls };
}

describe('autosave storage (localStorage, IndexedDB, permissions, serialized disk writes)', () => {
  const originalLocalStorage = globalThis.localStorage;
  const originalIndexedDB = globalThis.indexedDB;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (originalLocalStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalLocalStorage,
        configurable: true,
        writable: true,
      });
    }

    if (originalIndexedDB === undefined) {
      delete (globalThis as Record<string, unknown>).indexedDB;
    } else {
      Object.defineProperty(globalThis, 'indexedDB', {
        value: originalIndexedDB,
        configurable: true,
        writable: true,
      });
    }
  });

  function setLocalStorage(storage: Storage | undefined) {
    if (storage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        value: storage,
        configurable: true,
        writable: true,
      });
    }
  }

  function setIndexedDB(idb: IDBFactory | undefined) {
    if (idb === undefined) {
      delete (globalThis as Record<string, unknown>).indexedDB;
    } else {
      Object.defineProperty(globalThis, 'indexedDB', {
        value: idb,
        configurable: true,
        writable: true,
      });
    }
  }

  it('round-trips AutosaveSnapshot through localStorage and clears cleanly', () => {
    const storage = createMemoryStorage();
    setLocalStorage(storage);

    const project = makeProject('Workbench');
    const saved = saveAutosaveSnapshot({
      project,
      fileName: 'workbench.knifeline.json',
      savedAt: 1700000000000,
      hasUnsavedDiskChanges: true,
    });
    expect(saved).toBe(true);
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBeTruthy();

    const loaded = loadAutosaveSnapshot();
    expect(loaded).toEqual({
      project,
      fileName: 'workbench.knifeline.json',
      savedAt: 1700000000000,
      hasUnsavedDiskChanges: true,
    });

    clearAutosaveSnapshot();
    expect(loadAutosaveSnapshot()).toBeNull();
  });

  it('handles missing, corrupt, schema-invalid, and quota-exceeded localStorage gracefully', () => {
    // Missing localStorage
    setLocalStorage(undefined);
    expect(
      saveAutosaveSnapshot({
        project: makeProject(),
        fileName: null,
        savedAt: Date.now(),
        hasUnsavedDiskChanges: false,
      }),
    ).toBe(false);
    expect(loadAutosaveSnapshot()).toBeNull();
    expect(() => clearAutosaveSnapshot()).not.toThrow();

    // Corrupt JSON
    const storage = createMemoryStorage();
    setLocalStorage(storage);
    storage.setItem(AUTOSAVE_STORAGE_KEY, '{not valid json');
    expect(loadAutosaveSnapshot()).toBeNull();

    // Schema-invalid project (bad schemaVersion)
    storage.setItem(
      AUTOSAVE_STORAGE_KEY,
      JSON.stringify({
        project: { ...makeProject(), schemaVersion: 99 },
        fileName: 'bad.knifeline.json',
        savedAt: 123,
        hasUnsavedDiskChanges: false,
      }),
    );
    expect(loadAutosaveSnapshot()).toBeNull();

    // Invalid project rejected on save (NaN coordinate)
    const badProject = makeProject();
    badProject.assembly.instances[0].position = [Number.NaN, 0, 0];
    expect(
      saveAutosaveSnapshot({
        project: badProject,
        fileName: null,
        savedAt: 123,
        hasUnsavedDiskChanges: true,
      }),
    ).toBe(false);

    // QuotaExceededError on setItem
    const throwingStorage = {
      ...createMemoryStorage(),
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    } as unknown as Storage;
    setLocalStorage(throwingStorage);
    expect(
      saveAutosaveSnapshot({
        project: makeProject(),
        fileName: null,
        savedAt: 123,
        hasUnsavedDiskChanges: true,
      }),
    ).toBe(false);
  });

  it('gracefully no-ops IndexedDB handle operations when indexedDB is unavailable', async () => {
    setIndexedDB(undefined);
    const fakeHandle = {
      kind: 'file',
      name: 'bench.knifeline.json',
      getFile: vi.fn(),
    } as unknown as FileSystemFileHandle;

    await expect(saveLastFileHandle(fakeHandle)).resolves.toBe(false);
    await expect(loadLastFileHandle()).resolves.toBeNull();
    await expect(clearLastFileHandle()).resolves.toBe(false);
  });

  it('persists, loads, and clears the last FileSystemFileHandle in IndexedDB', async () => {
    const { mockIdb, stores, openCalls } = createMockIndexedDB();
    setIndexedDB(mockIdb);

    const fakeHandle = {
      kind: 'file',
      name: 'bench.knifeline.json',
      getFile: vi.fn(),
      createWritable: vi.fn(),
    } as unknown as FileSystemFileHandle;

    await expect(saveLastFileHandle(fakeHandle)).resolves.toBe(true);
    expect(openCalls[0]).toEqual({ name: AUTOSAVE_DB_NAME, version: 1 });
    expect(
      stores.get(AUTOSAVE_HANDLE_STORE)?.get(AUTOSAVE_LAST_HANDLE_KEY),
    ).toBe(fakeHandle);

    await expect(loadLastFileHandle()).resolves.toBe(fakeHandle);

    await expect(clearLastFileHandle()).resolves.toBe(true);
    await expect(loadLastFileHandle()).resolves.toBeNull();
  });

  it('returns false without throwing when IndexedDB rejects non-cloneable handles', async () => {
    const { mockIdb } = createMockIndexedDB({ rejectClone: true });
    setIndexedDB(mockIdb);

    const fakeHandle = {
      kind: 'file',
      name: 'mock.knifeline.json',
      getFile: vi.fn(),
    } as unknown as FileSystemFileHandle;

    await expect(saveLastFileHandle(fakeHandle)).resolves.toBe(false);
  });

  it('queries and requests handle permissions across granted, prompt, denied, and error states', async () => {
    const makePermHandle = (
      queryResult: FileHandlePermissionState | 'throw',
      requestResult: FileHandlePermissionState | 'throw',
    ) => {
      const queryPermission = vi.fn(
        async (_desc?: { mode?: FileHandlePermissionMode }) => {
          if (queryResult === 'throw') throw new Error('SecurityError');
          return queryResult;
        },
      );
      const requestPermission = vi.fn(
        async (_desc?: { mode?: FileHandlePermissionMode }) => {
          if (requestResult === 'throw') throw new Error('NotAllowedError');
          return requestResult;
        },
      );
      return {
        handle: {
          kind: 'file',
          name: 'proj.knifeline.json',
          getFile: vi.fn(),
          queryPermission,
          requestPermission,
        } as unknown as FileSystemFileHandle,
        queryPermission,
        requestPermission,
      };
    };

    const granted = makePermHandle('granted', 'granted');
    await expect(queryHandlePermission(granted.handle, 'read')).resolves.toBe(
      'granted',
    );
    expect(granted.queryPermission).toHaveBeenCalledWith({ mode: 'read' });

    const promptThenGranted = makePermHandle('prompt', 'granted');
    await expect(
      queryHandlePermission(promptThenGranted.handle, 'readwrite'),
    ).resolves.toBe('prompt');
    await expect(
      requestHandlePermission(promptThenGranted.handle, 'readwrite'),
    ).resolves.toBe('granted');
    expect(promptThenGranted.requestPermission).toHaveBeenCalledWith({
      mode: 'readwrite',
    });

    const denied = makePermHandle('denied', 'denied');
    await expect(queryHandlePermission(denied.handle, 'read')).resolves.toBe(
      'denied',
    );
    await expect(
      requestHandlePermission(denied.handle, 'readwrite'),
    ).resolves.toBe('denied');

    const throwing = makePermHandle('throw', 'throw');
    await expect(queryHandlePermission(throwing.handle, 'read')).resolves.toBe(
      'denied',
    );
    await expect(
      requestHandlePermission(throwing.handle, 'readwrite'),
    ).resolves.toBe('denied');
  });

  it('serializes concurrent writeProjectToHandle calls so createWritable never overlaps and reads back cleanly', async () => {
    let activeWriters = 0;
    let maxConcurrentWriters = 0;
    const writeLog: string[] = [];
    let currentContent = '';

    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let callCount = 0;

    const handle = {
      kind: 'file',
      name: 'bench.knifeline.json',
      async getFile() {
        return {
          name: 'bench.knifeline.json',
          async text() {
            return currentContent;
          },
        };
      },
      async createWritable() {
        callCount += 1;
        const myCall = callCount;
        activeWriters += 1;
        maxConcurrentWriters = Math.max(maxConcurrentWriters, activeWriters);
        let staged = '';
        return {
          async write(data: string) {
            if (myCall === 1) {
              await firstWriteGate;
            }
            staged = data;
          },
          async close() {
            currentContent = staged;
            writeLog.push(JSON.parse(staged).name);
            activeWriters -= 1;
          },
          async abort() {
            activeWriters -= 1;
          },
        };
      },
    } as unknown as FileSystemFileHandle;

    const p1 = makeProject('Revision 1');
    const p2 = makeProject('Revision 2');

    // Launch two concurrent writes on the exact same handle
    const w1 = writeProjectToHandle(handle, p1);
    const w2 = writeProjectToHandle(handle, p2);

    // Yield microtasks so w1 enters write() and w2 queues behind w1
    await Promise.resolve();
    await Promise.resolve();
    expect(activeWriters).toBe(1);

    // Release w1 and await both
    releaseFirstWrite();
    await Promise.all([w1, w2]);

    expect(maxConcurrentWriters).toBe(1);
    expect(activeWriters).toBe(0);
    expect(writeLog).toEqual(['Revision 1', 'Revision 2']);
    expect(currentContent).toBe(serializeProject(p2));

    const loaded = await readProjectFromHandle(handle);
    expect(loaded.fileName).toBe('bench.knifeline.json');
    expect(loaded.project).toEqual(p2);
  });

  it('releases the per-handle write lock after a failed write so subsequent writes succeed', async () => {
    let shouldFail = true;
    let savedText = '';
    const handle = {
      kind: 'file',
      name: 'recover.knifeline.json',
      async getFile() {
        return {
          name: 'recover.knifeline.json',
          async text() {
            return savedText;
          },
        };
      },
      async createWritable() {
        let buf = '';
        return {
          async write(data: string) {
            if (shouldFail) {
              shouldFail = false;
              throw new Error('Transient I/O error');
            }
            buf = data;
          },
          async close() {
            savedText = buf;
          },
          async abort() {},
        };
      },
    } as unknown as FileSystemFileHandle;

    const p1 = makeProject('Failed Write');
    const p2 = makeProject('Recovered Write');

    const first = writeProjectToHandle(handle, p1);
    const second = writeProjectToHandle(handle, p2);

    await expect(first).rejects.toThrowError('Transient I/O error');
    await expect(second).resolves.toEqual({ fileName: 'recover.knifeline.json' });
    expect(JSON.parse(savedText).name).toBe('Recovered Write');
  });
});
