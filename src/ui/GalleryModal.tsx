import { useEffect, useRef } from 'react';
import {
  GALLERY_PROJECTS,
  type GalleryProjectEntry,
} from '../defaults/gallery';
import { clearLastFileHandle } from '../storage/autosave';
import { useProjectStore } from '../store/projectStore';
import type { AppMode } from '../types';

export interface GalleryModalProps {
  open: boolean;
  onClose: () => void;
}

const MODE_LABELS: Record<AppMode, string> = {
  drawing: '2D Drawing',
  'cut-editor': 'Cut Editor',
  assembly: '3D Assembly',
  'cut-list': 'Cut List',
};

export function GalleryModal({ open, onClose }: GalleryModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const isDirty = useProjectStore((s) => s.isDirty);
  const loadProjectFile = useProjectStore((s) => s.loadProjectFile);
  const setMode = useProjectStore((s) => s.setMode);
  const flushBrowserAutosave = useProjectStore((s) => s.flushBrowserAutosave);

  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const handleSelectProject = (entry: GalleryProjectEntry) => {
    loadProjectFile(entry.project, `${entry.id}.knifeline.json`, null);
    flushBrowserAutosave();
    void clearLastFileHandle();
    setMode(entry.initialMode);
    onClose();
  };

  return (
    <div
      data-testid="gallery-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 pt-16 pb-4 backdrop-blur-[2px]"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Project Gallery"
        data-testid="gallery-modal"
        tabIndex={-1}
        className="flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#2E3440] bg-[#181B20] text-[#E6E8EC] shadow-2xl focus:outline-none"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#2E3440] bg-[#20242B] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[#E08E45]/40 bg-[#E08E45]/15 text-[#E08E45]"
            >
              <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none">
                <rect
                  x="2"
                  y="2"
                  width="5"
                  height="5"
                  rx="1"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
                <rect
                  x="9"
                  y="2"
                  width="5"
                  height="5"
                  rx="1"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
                <rect
                  x="2"
                  y="9"
                  width="5"
                  height="5"
                  rx="1"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
                <rect
                  x="9"
                  y="9"
                  width="5"
                  height="5"
                  rx="1"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
              </svg>
            </span>
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#E6E8EC]">
                Project Gallery
              </h2>
              <p className="text-[11px] text-[#9AA2B1]">
                Load a complete parametric woodworking project across 2D Drawing, Cut Editor, 3D Assembly &amp; Cut List
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close project gallery"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#2E3440] bg-[#181B20] text-base leading-none text-[#9AA2B1] transition-colors hover:border-[#E08E45] hover:text-[#E6E8EC]"
          >
            ×
          </button>
        </div>

        {/* Scrollable 2-Column Grid of Gallery Project Cards */}
        <div className="min-h-0 flex-1 overflow-y-auto scroll-smooth px-5 py-4">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {GALLERY_PROJECTS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                data-testid={`gallery-card-${entry.id}`}
                onClick={() => handleSelectProject(entry)}
                className="group flex cursor-pointer flex-col justify-between rounded-xl border border-[#2E3440] bg-[#20242B]/85 p-4 text-left transition-all hover:border-[#E08E45]/75 hover:bg-[#262B34] hover:shadow-lg focus:border-[#E08E45] focus:outline-none"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-[#E6E8EC] transition-colors group-hover:text-[#FDE6C4]">
                        {entry.title}
                      </h3>
                      <p className="mt-0.5 text-[11.5px] font-medium text-[#E08E45]">
                        {entry.subtitle}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full border border-[#2E3440] bg-[#181B20] px-2 py-0.5 font-mono text-[10px] font-medium text-[#9AA2B1]">
                      {MODE_LABELS[entry.initialMode]}
                    </span>
                  </div>

                  <p className="mt-2.5 text-xs leading-relaxed text-[#9AA2B1]">
                    {entry.description}
                  </p>
                </div>

                <div className="mt-4 flex items-end justify-between gap-2 border-t border-[#2E3440]/80 pt-3">
                  <div className="flex flex-wrap gap-1.5">
                    {entry.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 text-[10px] font-medium text-[#CBD5E1]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  <span className="shrink-0 text-xs font-semibold text-[#E08E45] transition-transform group-hover:translate-x-0.5">
                    Load Project →
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#2E3440] bg-[#20242B] px-5 py-2.5">
          {isDirty ? (
            <span
              data-testid="gallery-dirty-warning"
              className="flex items-center gap-1.5 text-[11px] text-[#F2C97D]"
            >
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#E08E45]" />
              Loading a gallery project replaces the current workspace
            </span>
          ) : (
            <span className="text-[11px] text-[#7B8494]">
              Press{' '}
              <kbd className="inline-flex translate-y-[1px] items-center justify-center rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-[2px] font-mono text-[10px] leading-none text-[#9AA2B1]">
                Esc
              </kbd>{' '}
              or click outside to close
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-md border border-[#2E3440] bg-[#262B34] px-3 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:border-[#E08E45] hover:bg-[#2F3642]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
