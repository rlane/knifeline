import { useEffect, useRef } from 'react';

export interface DrawingHelpModalProps {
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
    title: 'Draw Tools',
    rows: [
      {
        keys: ['V'],
        label: 'Select & Drag',
        detail: 'Select points, lines, circles, or text · Drag geometry live with solver · Shift+Click multi-select',
      },
      {
        keys: ['P'],
        label: 'Point',
        detail: 'Click to place a standalone point (auto-snaps to lines with On Line constraint, or grid)',
      },
      {
        keys: ['S'],
        label: 'Line (Polyline)',
        detail: 'Click points to chain segments · Auto-snaps to points & lines · Enter or double-click ends chain (stays in Line) · Esc exits to Select',
      },
      {
        keys: ['C'],
        label: 'Circle',
        detail: 'Click center point, then click perimeter point to set radius',
      },
      {
        keys: ['R'],
        label: 'Rectangle',
        detail: 'Click 2 opposite corners for a 4-line parametric rectangle with auto H/V constraints',
      },
      {
        keys: ['T'],
        label: 'Text Annotation',
        detail: 'Click canvas to place & type inline · Double-click existing text in Select mode to edit',
      },
      {
        keys: ['Q'],
        label: 'Construction Toggle',
        detail: 'Toggle dashed construction style on selected lines/circles or for new geometry',
      },
      {
        keys: ['D'],
        label: 'Smart Dimension (Driving)',
        detail: 'Click line, circle (defaults to Ø), or 2 entities (pts/lines), then click empty space or press Enter to place & type value inline · Tab toggles Angle ↔ Distance on 2 lines · R toggles Ø ↔ R on circle',
      },
      {
        keys: ['M'],
        label: 'Measure Tool (Driven)',
        detail: 'Same click-to-place live preview as Dimension, creating non-driving cyan readouts · Tab toggles Angle ↔ Distance · R toggles Ø ↔ R · Enter places at default',
      },
      {
        keys: ['K'],
        label: 'Constraint Submode (Geometric)',
        detail: 'Clears selection & opens the 9 pure geometric constraints below — press a single key (or click) to pick entities, Esc / Space to cancel',
      },
      {
        keys: ['U'],
        label: 'Pocket Depth',
        detail: 'Tag partial or through cut depth on closed regions (optionally bound to a named Drawing variable) for dado, groove, and cutout export',
      },
      {
        keys: ['X'],
        label: 'Export Shape to Cut Editor',
        detail: 'Click inside a closed shape to synthesize parametric 1x/2x Cut DSL (Flat or On Edge side profile) with dados, grooves, cutouts, and live L1/A1 variables',
      },
    ],
  },
  {
    title: 'Constraint Submode (K → Geometric Key)',
    rows: [
      {
        keys: ['P', 'T', 'I'],
        label: 'Parallel / Perp / Collinear',
        detail: 'P: Parallel 2 lines · T: Perpendicular 2 lines · I: Collinear 2 lines on one shared line',
      },
      {
        keys: ['H', 'V', 'C'],
        label: 'Horiz / Vert / Coincident',
        detail: 'H: Horizontal line or 2 pts · V: Vertical line or 2 pts · C: Unified Coincident (2 pts, pt+line, or pt+circle)',
      },
      {
        keys: ['O', 'E', 'F'],
        label: 'Midpoint / Equal / Fix',
        detail: 'O: Midpoint (point on line midpoint) · E: Equal 2 lines or 2 circles · F: Lock (Fix) point coordinates',
      },
      {
        keys: ['Tab', 'R'],
        label: 'Smart Dimension / Measure Toggles',
        detail: 'While placing D or M: Tab toggles Angle ↔ Distance on 2 lines · R toggles Diameter (Ø) ↔ Radius (R) on a circle · Enter places at default offset',
      },
      {
        keys: ['Esc', 'Space'],
        label: 'Exit Constraint Submode',
        detail: 'Cancel pending picks and return to normal Select mode without activating Space-pan',
      },
    ],
  },
  {
    title: 'Badges, Editing & Navigation',
    rows: [
      {
        keys: ['Drag Badge'],
        label: 'Reposition Dimension & Icon Badges',
        detail: 'In Select mode, drag any constraint or measurement badge to offset cleanly (witness lines & dashed leaders update live; 1-step Ctrl+Z undo)',
      },
      {
        keys: ['Dbl-Click'],
        label: 'Edit Dimension Inline',
        detail: 'Double-click any dimensional canvas badge (or click its sidebar value) — accepts Imperial fractions (31 3/4", 2\' 6") & angles (15°)',
      },
      {
        keys: ['Click Badge'],
        label: 'Select & Name Variable',
        detail: 'Click a canvas badge or sidebar row to select & assign a Cut Editor variable name (e.g. brace_len); badges stay non-pickable while drawing/picking',
      },
      {
        keys: ['Hover'],
        label: 'Bidirectional Highlight',
        detail: 'Hover a sidebar constraint row or canvas badge to highlight both and glow all referenced geometry',
      },
      {
        keys: ['0'],
        label: 'Home / Fit View',
        detail: 'Frame all drawing geometry cleanly or reset default origin view',
      },
      {
        keys: ['Mouse'],
        label: 'Zoom & Pan',
        detail: 'Scroll Wheel zooms around cursor · Middle-Drag, Right-Drag, Space+Drag, or empty Left-Drag (Select) pans',
      },
      {
        keys: ['Del', 'Backspace'],
        label: 'Delete Selected',
        detail: 'Remove selected geometry with cascading constraint cleanup',
      },
      {
        keys: ['Ctrl+Z', 'Ctrl+Shift+Z'],
        label: 'Undo / Redo',
        detail: 'Scoped 2D Drawing history (Ctrl+Y also redoes; 1 snapshot per drag gesture)',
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

export function DrawingHelpModal({ open, onClose }: DrawingHelpModalProps) {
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
      data-testid="drawing-help-backdrop"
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
        aria-label="Drawing Keyboard Shortcuts"
        data-testid="drawing-help-modal"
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
                Drawing Keyboard Shortcuts
              </h2>
              <p className="text-[11px] text-[#9AA2B1]">
                2D parametric sketching, constraints, live measurements &amp; canvas navigation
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
