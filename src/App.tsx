import { useCallback, useEffect, useState } from 'react';
import { DRAWING_CONSTRAINT_KIND_SET } from './drawing/geometry';
import { useProjectStore } from './store/projectStore';
import { AssemblyView } from './ui/AssemblyView';
import { CutEditorView } from './ui/CutEditorView';
import { CutListView } from './ui/CutListView';
import { DrawingView } from './ui/DrawingView';
import { GalleryModal } from './ui/GalleryModal';
import { TopBar } from './ui/TopBar';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (target.closest('[contenteditable="true"]')) return true;
  if (target.closest('.cm-editor') || target.closest('.cm-content')) return true;
  return false;
}

function hasOpenModal(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector(
      '[aria-modal="true"], [role="dialog"], [role="alertdialog"]',
    ),
  );
}

const BROWSER_AUTOSAVE_DEBOUNCE_MS = 400;
const DISK_AUTOSAVE_DEBOUNCE_MS = 1500;

export function App() {
  const mode = useProjectStore((s) => s.mode);
  const name = useProjectStore((s) => s.name);
  const isDirty = useProjectStore((s) => s.isDirty);
  const fileHandle = useProjectStore((s) => s.fileHandle);
  const hasPersistedSession = useProjectStore((s) => s.hasPersistedSession);
  const editRevision = useProjectStore((s) => s.editRevision);
  const lastStorageError = useProjectStore((s) => s.lastStorageError);
  const clearStorageError = useProjectStore((s) => s.clearStorageError);

  const [galleryOpen, setGalleryOpen] = useState(false);
  const openGallery = useCallback(() => setGalleryOpen(true), []);
  const closeGallery = useCallback(() => setGalleryOpen(false), []);

  // Idempotent startup hydration (restores localStorage snapshot + checks IndexedDB handle)
  useEffect(() => {
    void useProjectStore.getState().hydrateFromAutosave();
  }, []);

  // Debounced browser storage autosave (~400ms) after edits
  useEffect(() => {
    if (!hasPersistedSession || editRevision === 0) return;
    const timer = window.setTimeout(() => {
      useProjectStore.getState().flushBrowserAutosave();
    }, BROWSER_AUTOSAVE_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [hasPersistedSession, editRevision]);

  // Debounced direct-to-disk autosave (~1500ms) when a FileSystemFileHandle is active
  useEffect(() => {
    if (!fileHandle || !isDirty) return;
    const timer = window.setTimeout(() => {
      void useProjectStore.getState().flushDiskAutosave();
    }, DISK_AUTOSAVE_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [fileHandle, isDirty, editRevision]);

  // Sync browser document title with project name and dirty status
  useEffect(() => {
    document.title = `Knifeline — ${name}${isDirty ? ' •' : ''}`;
  }, [name, isDirty]);

  // Global Save / Save As / Open and Mode-switching (W / E / A / L) keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (mod) {
        if (key === 's') {
          event.preventDefault();
          void useProjectStore.getState().saveProject(event.shiftKey);
        } else if (key === 'o' && !event.shiftKey) {
          event.preventDefault();
          void useProjectStore.getState().openProject();
        }
        return;
      }

      if (
        event.altKey ||
        event.defaultPrevented ||
        hasOpenModal() ||
        isEditableTarget(event.target) ||
        isEditableTarget(document.activeElement)
      ) {
        return;
      }

      const st = useProjectStore.getState();
      if (
        st.mode === 'drawing' &&
        (st.drawingConstraintSubmode ||
          DRAWING_CONSTRAINT_KIND_SET.has(st.drawingTool))
      ) {
        return;
      }
      if (
        st.mode === 'assembly' &&
        (st.assemblyConstraintSubmode || st.assemblyToolIsPermanent)
      ) {
        return;
      }

      if (key === 'w') {
        event.preventDefault();
        useProjectStore.getState().setMode('drawing');
      } else if (key === 'e') {
        event.preventDefault();
        useProjectStore.getState().setMode('cut-editor');
      } else if (key === 'a') {
        event.preventDefault();
        useProjectStore.getState().setMode('assembly');
      } else if (key === 'l') {
        event.preventDefault();
        useProjectStore.getState().setMode('cut-list');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Synchronously flush browser autosave on reload/tab close;
  // only warn if browser storage fails while unsaved changes exist.
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const state = useProjectStore.getState();
      if (!state.hasPersistedSession && !state.isDirty) return;
      const savedToBrowser = state.flushBrowserAutosave();
      if (!savedToBrowser && state.isDirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    const handlePageHide = () => {
      const state = useProjectStore.getState();
      if (state.hasPersistedSession || state.isDirty) {
        state.flushBrowserAutosave();
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, []);

  return (
    <div className="flex h-screen w-screen flex-col bg-[#181B20] text-[#E6E8EC]">
      <TopBar onOpenGallery={openGallery} />

      <main className="relative flex-1 overflow-hidden">
        {mode === 'drawing' && <DrawingView />}
        {mode === 'cut-editor' && <CutEditorView />}
        {mode === 'assembly' && <AssemblyView />}
        {mode === 'cut-list' && <CutListView />}

        {lastStorageError && (
          <div
            role="alert"
            data-testid="storage-error-toast"
            className="fixed right-4 bottom-4 z-50 flex max-w-md items-center gap-3 rounded-lg border border-rose-500/40 bg-[#262B34] px-4 py-2.5 text-xs text-rose-200 shadow-2xl"
          >
            <span className="leading-relaxed">{lastStorageError}</span>
            <button
              type="button"
              onClick={clearStorageError}
              aria-label="Dismiss error"
              className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[#9AA2B1] transition-colors hover:bg-[#181B20] hover:text-white"
            >
              ✕
            </button>
          </div>
        )}
      </main>

      <GalleryModal open={galleryOpen} onClose={closeGallery} />
    </div>
  );
}

export default App;
