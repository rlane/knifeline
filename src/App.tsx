import { useEffect } from 'react';
import { useProjectStore } from './store/projectStore';
import { AssemblyView } from './ui/AssemblyView';
import { CutEditorView } from './ui/CutEditorView';
import { CutListView } from './ui/CutListView';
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
  return Boolean(document.querySelector('[aria-modal="true"]'));
}

export function App() {
  const mode = useProjectStore((s) => s.mode);
  const name = useProjectStore((s) => s.name);
  const isDirty = useProjectStore((s) => s.isDirty);
  const lastStorageError = useProjectStore((s) => s.lastStorageError);
  const clearStorageError = useProjectStore((s) => s.clearStorageError);

  // Sync browser document title with project name and dirty status
  useEffect(() => {
    document.title = `Knifeline — ${name}${isDirty ? ' •' : ''}`;
  }, [name, isDirty]);

  // Global Save / Save As / Open and Mode-switching (E / A / L) keyboard shortcuts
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

      if (key === 'e') {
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

  // Warn before closing/reloading tab with unsaved changes
  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isDirty]);

  return (
    <div className="flex h-screen w-screen flex-col bg-[#181B20] text-[#E6E8EC]">
      <TopBar />

      <main className="relative flex-1 overflow-hidden">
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
    </div>
  );
}

export default App;
