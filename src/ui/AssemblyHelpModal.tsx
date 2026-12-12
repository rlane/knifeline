import { useEffect, useRef } from 'react';

export interface AssemblyHelpModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  label: string;
  detail?: string;
}

interface ShortcutSection {
  title: string;
  rows: ShortcutRow[];
}

const SHORTCUT_SECTIONS: ReadonlyArray<ShortcutSection> = [
  {
    title: 'Tools & Alignment',
    rows: [
      {
        keys: ['G'],
        label: 'Move',
        detail: 'Drag XZ · Shift+Drag Vertical Y · Ctrl+Drag Screen Plane',
      },
      {
        keys: ['R'],
        label: 'Rotate',
        detail: '3-axis world-space orbit gizmo (obeys Angle Snap)',
      },
      {
        keys: ['P'],
        label: 'Parallel (single-shot)',
        detail: 'Pick 2 faces to align parallel once (with 180° flip toast; does not add a permanent constraint)',
      },
      {
        keys: ['M'],
        label: 'Mate (single-shot)',
        detail: 'Click 2 faces (face-to-face) or Shift+Click 2 edges (zero-rotation coincident) once',
      },
      {
        keys: ['F'],
        label: 'Flush (single-shot)',
        detail: 'Pick 2 faces to align coplanar on the same side once',
      },
      {
        keys: ['K'],
        label: 'Permanent Constraint Submode',
        detail: 'Press K then P (Parallel), M (Mate / Shift+Edge Mate), F (Flush), or I (Fix) to record a live parametric constraint (Esc / Space to cancel). Hover rows in the Constraints sidebar to highlight faces/edges/parts in 3D, or reorder, swap direction, and delete.',
      },
      {
        keys: ['K → I'],
        label: 'Fix Part Anchor',
        detail: 'Anchor a part so constraint replay never moves it (still movable manually; also toggleable in the Inspector)',
      },
      {
        keys: ['Right-Click', 'Shift+Right-Click'],
        label: 'Face / Edge Picking Menu',
        detail: 'Open floating menu of overlapping & occluded faces (or Shift for edges) with x-ray 3D normal arrow preview; right-click menu to dismiss',
      },
      {
        keys: ['D'],
        label: 'Measure',
        detail: 'Pick 2 faces for exact distance & angle (press D again to restart)',
      },
      {
        keys: ['C'],
        label: 'Paint / Stain Faces',
        detail: 'Paint or stain individual faces with solid-to-bare translucency, project color reuse & Bare Wood clear — Enter / Esc / Space to finish',
      },
      {
        keys: ['Esc', 'Space'],
        label: 'Cancel command',
        detail: 'Esc while idle deselects the active part',
      },
    ],
  },
  {
    title: 'Camera & View',
    rows: [
      { keys: ['0'], label: 'Home', detail: '3/4 framed perspective / ortho view' },
      { keys: ['1'], label: 'Top', detail: 'Look straight down (+Y)' },
      { keys: ['2'], label: 'Front', detail: 'Look at front elevation (+Z)' },
      { keys: ['3'], label: 'Right', detail: 'Look at right elevation (+X)' },
      {
        keys: ['N'],
        label: 'Look Normal to Face',
        detail: 'Click any face to align camera straight at it, keeping distance',
      },
      {
        keys: ['X'],
        label: 'Explode toggle',
        detail: 'Separate parts visually to pick hidden faces & edges',
      },
      {
        keys: ['Y'],
        label: 'Hide hovered part temporarily',
        detail: 'Fade the part under the mouse pointer to a 10% opacity click-through ghost (tap repeatedly to peel overlapping boards; works in active tools & K submode)',
      },
      {
        keys: ['Shift+Y'],
        label: 'Unhide last hidden part',
        detail: 'Restore temporarily hidden parts in reverse order (or click Hidden N pill to show all)',
      },
      {
        keys: ['B'],
        label: 'Toggle Overall Dimensions overlay',
        detail: 'Show or hide live 3D L × W × H bounding-box annotations',
      },
      {
        keys: ['H'],
        label: 'Toggle Assembly Health diagnostics',
        detail: 'Inspect live interference, stability, geometry & joinery health checks',
      },
      {
        keys: ['Mouse'],
        label: 'Orbit · Pan · Zoom',
        detail: 'Right-Drag / Alt+Left-Drag / Empty Left-Drag Orbit · Middle-Drag Pan · Scroll Zoom',
      },
    ],
  },
  {
    title: 'Editing & History',
    rows: [
      { keys: ['Ctrl+D'], label: 'Duplicate', detail: 'Clone selected part instance' },
      {
        keys: ['Del', 'Backspace'],
        label: 'Delete',
        detail: 'Remove selected part instance',
      },
      {
        keys: ['Ctrl+Z', 'Ctrl+Shift+Z'],
        label: 'Undo / Redo',
        detail: 'Scoped Assembly history (Ctrl+Y also redoes)',
      },
    ],
  },
  {
    title: 'Workspace & Files',
    rows: [
      { keys: ['W'], label: 'Drawing', detail: 'Switch to 2D Parametric Drawing workspace' },
      { keys: ['E'], label: 'Cut Editor', detail: 'Switch to textual Cut DSL editor' },
      { keys: ['A'], label: 'Assembly', detail: 'Switch to 3D Assembly workspace' },
      { keys: ['L'], label: 'Cut List & PDF', detail: 'Switch to 1D board optimizer & PDF preview' },
      { keys: ['Ctrl+O'], label: 'Open', detail: 'Open a .knifeline.json project file' },
      { keys: ['Ctrl+S'], label: 'Save', detail: 'Save project in place' },
      { keys: ['Ctrl+Shift+S'], label: 'Save As', detail: 'Save project to a new file' },
      {
        keys: ['?'],
        label: 'Keyboard Shortcuts Help',
        detail: 'Toggle this shortcuts reference',
      },
    ],
  },
];

function KeyBadge({ text }: { text: string }) {
  return (
    <kbd className="inline-flex min-w-[22px] items-center justify-center rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#F2C97D] shadow-xs">
      {text}
    </kbd>
  );
}

export function AssemblyHelpModal({ open, onClose }: AssemblyHelpModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    dialogRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (
        event.key === '?' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      data-testid="assembly-help-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4 pt-16 pb-4 backdrop-blur-[1.5px]"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Assembly Keyboard Shortcuts"
        data-testid="assembly-help-modal"
        tabIndex={-1}
        className="flex max-h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#2E3440] bg-[#181B20] text-[#E6E8EC] shadow-2xl focus:outline-none"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#2E3440] bg-[#20242B] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-6 w-6 items-center justify-center rounded-md border border-[#E08E45]/40 bg-[#E08E45]/15 font-mono text-xs font-bold text-[#E08E45]"
            >
              ?
            </span>
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#E6E8EC]">
                Assembly Keyboard Shortcuts
              </h2>
              <p className="text-[11px] text-[#9AA2B1]">
                Command-first 3D assembly tools, camera presets &amp; workspace navigation
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#2E3440] bg-[#181B20] text-base leading-none text-[#9AA2B1] transition-colors hover:border-[#E08E45] hover:text-[#E6E8EC]"
          >
            ×
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-xs leading-snug">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {SHORTCUT_SECTIONS.map((section) => (
              <section key={section.title} className="flex flex-col">
                <h3 className="mb-1.5 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
                  <span>{section.title}</span>
                  <span className="h-px flex-1 bg-[#2E3440]" />
                </h3>
                <div className="divide-y divide-[#2E3440]/80 overflow-hidden rounded-lg border border-[#2E3440] bg-[#20242B]/75">
                  {section.rows.map((row) => (
                    <div
                      key={`${section.title}-${row.label}`}
                      className="flex items-start justify-between gap-3 px-3 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="text-[11.5px] font-medium text-[#E6E8EC]">
                          {row.label}
                        </div>
                        {row.detail && (
                          <div className="mt-0.5 text-[10.5px] leading-tight text-[#9AA2B1]">
                            {row.detail}
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 pt-0.5">
                        {row.keys.map((k, idx) => (
                          <span key={k} className="inline-flex items-center gap-1">
                            {idx > 0 && (
                              <span className="text-[10px] text-[#6A7485]">/</span>
                            )}
                            <KeyBadge text={k} />
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-[#2E3440] bg-[#20242B] px-5 py-2.5">
          <span className="text-[11px] text-[#7B8494]">
            Press{' '}
            <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 font-mono text-[10px] text-[#9AA2B1]">
              Esc
            </kbd>
            ,{' '}
            <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 font-mono text-[10px] text-[#9AA2B1]">
              ?
            </kbd>
            , or click outside to close
          </span>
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
