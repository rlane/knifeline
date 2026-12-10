import { useEffect, useRef, useState } from 'react';
import { formatInches, tryParseLength } from '../dsl/units';
import { useProjectStore } from '../store/projectStore';
import type { AppMode } from '../types';

interface ModeTab {
  id: AppMode;
  label: string;
  shortcut: string;
}

const MODE_TABS: ModeTab[] = [
  { id: 'drawing', label: 'Drawing', shortcut: 'W' },
  { id: 'cut-editor', label: 'Cut Editor', shortcut: 'E' },
  { id: 'assembly', label: 'Assembly', shortcut: 'A' },
  { id: 'cut-list', label: 'Cut List & PDF', shortcut: 'L' },
];

const KERF_PRESETS: Array<{ label: string; value: number }> = [
  { label: '1/8"', value: 0.125 },
  { label: '3/32"', value: 0.09375 },
  { label: '1/16"', value: 0.0625 },
];

export interface TopBarProps {
  onOpenGallery?: () => void;
}

export function TopBar({ onOpenGallery }: TopBarProps = {}) {
  const name = useProjectStore((s) => s.name);
  const fileName = useProjectStore((s) => s.fileName);
  const isDirty = useProjectStore((s) => s.isDirty);
  const autosaveStatus = useProjectStore((s) => s.autosaveStatus);
  const pendingReconnect = useProjectStore((s) => s.pendingReconnect);
  const mode = useProjectStore((s) => s.mode);
  const kerf = useProjectStore((s) => s.settings.kerf);

  const setProjectName = useProjectStore((s) => s.setProjectName);
  const setMode = useProjectStore((s) => s.setMode);
  const setKerf = useProjectStore((s) => s.setKerf);
  const openProject = useProjectStore((s) => s.openProject);
  const saveProject = useProjectStore((s) => s.saveProject);
  const newProject = useProjectStore((s) => s.newProject);
  const reconnectLastFile = useProjectStore((s) => s.reconnectLastFile);
  const dismissPendingReconnect = useProjectStore(
    (s) => s.dismissPendingReconnect,
  );

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(name);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const [confirmNewOpen, setConfirmNewOpen] = useState(false);

  const [kerfOpen, setKerfOpen] = useState(false);
  const [customKerfInput, setCustomKerfInput] = useState('');
  const [customKerfError, setCustomKerfError] = useState<string | null>(null);
  const kerfPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setTitleDraft(name);
  }, [name]);

  useEffect(() => {
    if (editingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [editingTitle]);

  useEffect(() => {
    if (!kerfOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        kerfPopoverRef.current &&
        !kerfPopoverRef.current.contains(event.target as Node)
      ) {
        setKerfOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setKerfOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [kerfOpen]);

  useEffect(() => {
    if (!confirmNewOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setConfirmNewOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [confirmNewOpen]);

  const handleRequestNewProject = () => {
    if (isDirty) {
      setConfirmNewOpen(true);
    } else {
      newProject();
    }
  };

  const handleConfirmNewProject = () => {
    setConfirmNewOpen(false);
    newProject();
  };

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (trimmed.length > 0 && trimmed !== name) {
      setProjectName(trimmed);
    } else {
      setTitleDraft(name);
    }
    setEditingTitle(false);
  };

  const handleOpenKerfPopover = () => {
    setCustomKerfInput(formatInches(kerf, 32));
    setCustomKerfError(null);
    setKerfOpen((prev) => !prev);
  };

  const handleSelectKerfPreset = (value: number) => {
    setKerf(value);
    setCustomKerfInput(formatInches(value, 32));
    setCustomKerfError(null);
    setKerfOpen(false);
  };

  const handleApplyCustomKerf = () => {
    const parsed = tryParseLength(customKerfInput);
    if (!parsed.ok) {
      setCustomKerfError(parsed.error);
      return;
    }
    if (!Number.isFinite(parsed.value) || parsed.value <= 0 || parsed.value >= 1) {
      setCustomKerfError('Kerf must be between 0" and 1".');
      return;
    }
    setKerf(parsed.value);
    setCustomKerfError(null);
    setKerfOpen(false);
  };

  return (
    <header className="relative z-30 flex h-12 shrink-0 items-center justify-between border-b border-[#2E3440] bg-[#20242B] px-4 select-none">
      {/* Left: Brand, editable title / file indicator, Open / Save / Save As */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex shrink-0 items-center gap-2">
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="h-6 w-6 text-[#E08E45]"
            fill="currentColor"
          >
            <path d="M12 2l1.8 3.2 3.6-.8-.6 3.6 3.2 1.8-2.6 2.6 1.6 3.3-3.6.6-.8 3.6-3.2-1.8-2.6 2.6-.8-3.6-3.6-.6 1.6-3.3L3 9.8l3.2-1.8-.6-3.6 3.6.8L12 2zm0 6.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z" />
          </svg>
          <span className="text-base font-semibold tracking-tight text-[#E6E8EC]">
            Knifeline
          </span>
        </div>

        <span className="h-4 w-px shrink-0 bg-[#2E3440]" />

        {/* Inline-editable project title + file badge */}
        <div className="flex min-w-0 items-center gap-1.5">
          {editingTitle ? (
            <input
              ref={titleInputRef}
              type="text"
              aria-label="Project title"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  commitTitle();
                } else if (e.key === 'Escape') {
                  setTitleDraft(name);
                  setEditingTitle(false);
                }
              }}
              className="w-36 rounded bg-[#181B20] px-2 py-0.5 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#E08E45] focus:outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => setEditingTitle(true)}
              title="Click to rename project"
              className={`flex cursor-pointer items-center gap-1.5 truncate rounded bg-[#181B20] px-2.5 py-1 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:ring-[#454E5E] ${
                pendingReconnect ? 'max-w-[160px]' : 'max-w-[220px]'
              }`}
            >
              <span className="truncate">{name}</span>
              {fileName && (
                <span className="hidden truncate text-[#9AA2B1] xl:inline">
                  ({fileName})
                </span>
              )}
              {isDirty && (
                <span
                  data-testid="dirty-indicator"
                  title="Unsaved changes"
                  className="inline-block h-2 w-2 shrink-0 rounded-full bg-[#E08E45]"
                />
              )}
            </button>
          )}

          {autosaveStatus === 'saving' && (
            <span
              data-testid="autosave-status"
              className="shrink-0 text-[11px] font-medium text-[#E08E45]"
            >
              Saving…
            </span>
          )}
          {autosaveStatus === 'saved' && !isDirty && (
            <span
              data-testid="autosave-status"
              className="shrink-0 text-[11px] font-medium text-emerald-400/80"
            >
              Saved
            </span>
          )}
          {autosaveStatus === 'error' && (
            <span
              data-testid="autosave-status"
              className="shrink-0 text-[11px] font-medium text-rose-400"
            >
              Autosave failed
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="new-project-button"
            onClick={handleRequestNewProject}
            title="New blank project"
            className="cursor-pointer rounded bg-[#262B34] px-2.5 py-1 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642]"
          >
            New
          </button>
          <button
            type="button"
            onClick={() => void openProject()}
            title="Open project (Ctrl+O)"
            className="cursor-pointer rounded bg-[#262B34] px-2.5 py-1 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642]"
          >
            Open
          </button>
          <button
            type="button"
            onClick={() => void saveProject(false)}
            title="Save project (Ctrl+S)"
            className="cursor-pointer rounded bg-[#262B34] px-2.5 py-1 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642]"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => void saveProject(true)}
            title="Save As (Ctrl+Shift+S)"
            className="hidden cursor-pointer rounded bg-[#262B34] px-2 py-1 text-xs font-medium text-[#9AA2B1] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642] hover:text-[#E6E8EC] sm:inline-block"
          >
            Save As
          </button>
          <button
            type="button"
            data-testid="topbar-gallery-button"
            onClick={() => onOpenGallery?.()}
            title="Open Example Projects Gallery"
            className="flex cursor-pointer items-center gap-1.5 rounded bg-[#262B34] px-2.5 py-1 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642] hover:ring-[#E08E45]/60"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="h-3.5 w-3.5 text-[#E08E45]"
              fill="none"
            >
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
            <span>Gallery</span>
          </button>
        </div>

        {pendingReconnect && (
          <div className="flex max-w-[185px] shrink-0 items-center overflow-hidden rounded border border-[#E08E45]/60 bg-[#E08E45]/10 text-[11px] font-medium text-[#F2B272]">
            <button
              type="button"
              data-testid="reconnect-file-button"
              onClick={() => void reconnectLastFile()}
              title={`Reconnect direct disk autosave to ${pendingReconnect.fileName}`}
              className="flex min-w-0 cursor-pointer items-center gap-1 truncate px-2 py-1 transition-colors hover:bg-[#E08E45]/20 hover:text-[#FFE0BD]"
            >
              <span className="truncate">
                Reconnect {pendingReconnect.fileName}
              </span>
            </button>
            <button
              type="button"
              data-testid="dismiss-reconnect-button"
              onClick={dismissPendingReconnect}
              aria-label="Dismiss reconnect file prompt"
              title="Dismiss"
              className="shrink-0 cursor-pointer border-l border-[#E08E45]/35 px-1.5 py-1 text-[#E08E45] transition-colors hover:bg-[#E08E45]/20 hover:text-[#FFE0BD]"
            >
              ×
            </button>
          </div>
        )}
      </div>

      {/* Center: 4-mode Segmented Switcher */}
      <nav
        aria-label="Workspace mode"
        className="flex shrink-0 items-center gap-1 rounded-lg bg-[#181B20] p-1 ring-1 ring-[#2E3440]"
      >
        {MODE_TABS.map((tab) => {
          const active = mode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`mode-tab-${tab.id}`}
              title={`${tab.label} (${tab.shortcut})`}
              onClick={() => setMode(tab.id)}
              aria-current={active ? 'page' : undefined}
              className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                active
                  ? 'bg-[#E08E45] text-[#181B20] shadow-sm'
                  : 'text-[#9AA2B1] hover:bg-[#262B34] hover:text-[#E6E8EC]'
              }`}
            >
              <span>{tab.label}</span>
              <kbd
                aria-hidden="true"
                className={`inline-flex translate-y-[1px] items-center justify-center rounded px-1 py-[2px] font-mono text-[10px] leading-none font-semibold ${
                  active
                    ? 'bg-[#181B20]/15 text-[#181B20]'
                    : 'bg-[#262B34] text-[#7B8494]'
                }`}
              >
                {tab.shortcut}
              </kbd>
            </button>
          );
        })}
      </nav>

      {/* Right: Units & Kerf settings pill + popover */}
      <div className="relative flex shrink-0 items-center gap-2" ref={kerfPopoverRef}>
        <button
          type="button"
          onClick={handleOpenKerfPopover}
          aria-expanded={kerfOpen}
          aria-haspopup="dialog"
          className="cursor-pointer rounded-md bg-[#181B20] px-3 py-1 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:ring-[#E08E45]"
        >
          Imperial (in) · Kerf {formatInches(kerf, 32)}
        </button>

        {kerfOpen && (
          <div
            role="dialog"
            aria-label="Project Kerf Settings"
            className="absolute top-10 right-0 z-50 w-64 rounded-lg border border-[#2E3440] bg-[#20242B] p-3 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#E6E8EC]">
                Saw Blade Kerf
              </span>
              <span className="font-mono text-[11px] text-[#9AA2B1]">
                {kerf.toFixed(4)}&quot;
              </span>
            </div>

            <div className="mt-2 grid grid-cols-3 gap-1.5">
              {KERF_PRESETS.map((preset) => {
                const selected = Math.abs(kerf - preset.value) < 1e-5;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => handleSelectKerfPreset(preset.value)}
                    className={`cursor-pointer rounded px-2 py-1 font-mono text-xs font-medium transition-colors ${
                      selected
                        ? 'bg-[#E08E45] text-[#181B20]'
                        : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:ring-[#E08E45]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="mt-3">
              <label
                htmlFor="custom-kerf-input"
                className="block text-[11px] text-[#9AA2B1]"
              >
                Custom kerf (fraction or decimal)
              </label>
              <div className="mt-1 flex gap-1.5">
                <input
                  id="custom-kerf-input"
                  type="text"
                  value={customKerfInput}
                  onChange={(e) => {
                    setCustomKerfInput(e.target.value);
                    setCustomKerfError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      handleApplyCustomKerf();
                    }
                  }}
                  placeholder='e.g. 3/32" or 0.125'
                  className="w-full rounded bg-[#181B20] px-2 py-1 font-mono text-xs text-[#E6E8EC] ring-1 ring-[#2E3440] focus:ring-[#E08E45] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleApplyCustomKerf}
                  className="cursor-pointer rounded bg-[#E08E45] px-2.5 py-1 text-xs font-medium text-[#181B20] hover:bg-[#EA9E59]"
                >
                  Apply
                </button>
              </div>
              {customKerfError && (
                <p className="mt-1 text-[11px] text-rose-400">
                  {customKerfError}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {confirmNewOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setConfirmNewOpen(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="New Project Confirmation"
            data-testid="new-project-confirm-dialog"
            className="w-full max-w-sm rounded-xl border border-[#2E3440] bg-[#20242B] p-5 shadow-2xl"
          >
            <h2 className="text-sm font-semibold text-[#E6E8EC]">
              Create New Project?
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[#9AA2B1]">
              Unsaved changes will be lost. Create a new blank project?
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmNewOpen(false)}
                className="cursor-pointer rounded-md bg-[#262B34] px-3 py-1.5 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmNewProject}
                className="cursor-pointer rounded-md bg-[#E08E45] px-3 py-1.5 text-xs font-semibold text-[#181B20] shadow-sm transition-colors hover:bg-[#EA9E59]"
              >
                New Project
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
