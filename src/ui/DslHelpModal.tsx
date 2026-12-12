import { useEffect, useRef } from 'react';
import { NOMINAL_LUMBER_TABLE } from '../dsl/lumber';

export interface DslHelpModalProps {
  open: boolean;
  onClose: () => void;
}

const LUMBER_COLUMNS: ReadonlyArray<{
  heading: string;
  keys: ReadonlyArray<string>;
}> = [
  {
    heading: '1x Boards',
    keys: ['1x2', '1x3', '1x4', '1x6', '1x8', '1x10', '1x12'],
  },
  {
    heading: '2x Framing',
    keys: ['2x2', '2x3', '2x4', '2x6', '2x8', '2x10', '2x12'],
  },
  {
    heading: '4x / 6x Posts',
    keys: ['4x4', '4x6', '6x6'],
  },
];

export function DslHelpModal({ open, onClose }: DslHelpModalProps) {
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
      data-testid="dsl-help-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Cut DSL Syntax Reference"
        data-testid="dsl-help-modal"
        tabIndex={-1}
        className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#2E3440] bg-[#181B20] text-[#E6E8EC] shadow-2xl focus:outline-none"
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
                Cut DSL Syntax Reference
              </h2>
              <p className="text-[11px] text-[#9AA2B1]">
                Line-oriented woodworking cut language · Imperial inches &amp; degrees
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close syntax reference"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#2E3440] bg-[#181B20] text-base leading-none text-[#9AA2B1] transition-colors hover:border-[#E08E45] hover:text-[#E6E8EC]"
          >
            ×
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 text-xs leading-relaxed">
          {/* 1. Commands */}
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
              <span>Commands</span>
              <span className="h-px flex-1 bg-[#2E3440]" />
            </h3>
            <div className="divide-y divide-[#2E3440]/80 overflow-hidden rounded-lg border border-[#2E3440] bg-[#20242B]/75">
              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">stock</span>{' '}
                  <span className="text-[#7DD3FC]">&lt;nominal | TxW&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#F2C97D]">&lt;length&gt;</span>]
                  </span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">as</span> &lt;name&gt;]
                  </span>
                </code>
                <code className="mt-1 block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">stock</span>{' '}
                  <span className="text-[#7DD3FC]">plywood</span>{' '}
                  <span className="text-[#F2C97D]">&lt;thickness&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#7DD3FC]">&lt;W&gt;x&lt;L&gt;</span>]
                  </span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">as</span> &lt;name&gt;]
                  </span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Creates a rectangular board (grain along{' '}
                  <code className="font-mono text-[#E6E8EC]">+X</code>; defaults to{' '}
                  <code className="font-mono text-[#F2C97D]">8&apos;</code> /{' '}
                  <code className="font-mono text-[#F2C97D]">96&quot;</code> when{' '}
                  <code className="font-mono text-[#F2C97D]">&lt;length&gt;</code> is omitted) or
                  an exact-thickness plywood sheet (defaults to{' '}
                  <code className="font-mono text-[#7DD3FC]">4&apos;x8&apos;</code>, e.g.{' '}
                  <code className="rounded bg-[#181B20] px-1 py-0.5 font-mono text-[#E6E8EC]">
                    stock plywood 3/4&quot;
                  </code>{' '}
                  or{' '}
                  <code className="rounded bg-[#181B20] px-1 py-0.5 font-mono text-[#E6E8EC]">
                    stock plywood 1/4&quot; 2&apos;x4&apos;
                  </code>
                  ) and sets it as the active piece. Multiple{' '}
                  <code className="font-mono text-[#E08E45]">stock</code> lines lay out
                  side-by-side along <code className="font-mono text-[#E6E8EC]">+Z</code>.
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">select</span>{' '}
                  <span>&lt;name&gt;</span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Sets an existing live named piece (including{' '}
                  <code className="font-mono text-[#9AA2B1]">_prefix</code> intermediates) as the
                  active piece for subsequent cuts. Cannot select{' '}
                  <code className="font-mono text-[#9AA2B1]">_</code> or already-consumed pieces.
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">roll</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#F2C97D]">&lt;deg&gt;</span>]
                  </span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Rolls the active piece around its grain axis (
                  <code className="font-mono text-[#E6E8EC]">+X</code>) by an integer multiple of{' '}
                  <code className="font-mono text-[#F2C97D]">90°</code> (defaults to{' '}
                  <code className="font-mono text-[#F2C97D]">90°</code>; accepts e.g.{' '}
                  <code className="font-mono text-[#F2C97D]">-90</code>,{' '}
                  <code className="font-mono text-[#F2C97D]">180</code>,{' '}
                  <code className="font-mono text-[#F2C97D]">270</code>) while{' '}
                  <strong className="font-medium text-[#E6E8EC]">
                    preserving the active piece
                  </strong>
                  . Keeps the board flat in the Cut Editor preview by rotating subsequent saw
                  planes around <code className="font-mono text-[#E6E8EC]">X</code> — ideal for
                  4-sided pyramid post caps, on-edge miters, and resawing thickness with{' '}
                  <code className="font-mono text-[#E08E45]">rip</code>. Emits explicit{' '}
                  <code className="font-mono text-[#E6E8EC]">Roll 90°</code> /{' '}
                  <code className="font-mono text-[#E6E8EC]">Roll -90°</code> /{' '}
                  <code className="font-mono text-[#E6E8EC]">Roll 180°</code> checklist steps in
                  PDF plans.
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">trim</span>{' '}
                  <span className="text-[#D9B07E]">&lt;left|right&gt;</span>{' '}
                  <span className="text-[#F2C97D]">&lt;dist&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">miter</span> &lt;deg&gt;] [
                    <span className="text-[#D9B07E]">bevel</span> &lt;deg&gt;]
                  </span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Cuts <code className="font-mono text-[#F2C97D]">&lt;dist&gt;</code> inward from
                  the <code className="font-mono text-[#D9B07E]">left</code> or{' '}
                  <code className="font-mono text-[#D9B07E]">right</code> end by{' '}
                  <strong className="font-medium text-[#E6E8EC]">long-point</strong> extent,
                  discarding the waste sliver (with kerf) and{' '}
                  <strong className="font-medium text-[#E6E8EC]">
                    preserving the active piece
                  </strong>
                  . Use <code className="font-mono text-[#F2C97D]">0&quot;</code> to angle an end
                  without shortening it, or a{' '}
                  <strong className="font-medium text-[#E6E8EC]">negative</strong>{' '}
                  <code className="font-mono text-[#F2C97D]">&lt;dist&gt;</code> with{' '}
                  <code className="font-mono text-[#D9B07E]">miter</code>/
                  <code className="font-mono text-[#D9B07E]">bevel</code> to cut corner chamfers /
                  dog-ears / partial end bevels (e.g.,{' '}
                  <code className="rounded bg-[#181B20] px-1 py-0.5 font-mono text-[#E6E8EC]">
                    trim left -2.5&quot; miter 45
                  </code>{' '}
                  on a <code className="font-mono text-[#7DD3FC]">2x4</code> clips a{' '}
                  <code className="font-mono text-[#F2C97D]">1&quot;</code> dog-ear).
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">crosscut</span>{' '}
                  <span className="text-[#F2C97D]">&lt;dist&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">from left|right</span>] [
                    <span className="text-[#D9B07E]">miter</span> &lt;deg&gt;] [
                    <span className="text-[#D9B07E]">bevel</span> &lt;deg&gt;] [
                    <span className="text-[#D9B07E]">as</span> &lt;name&gt;[, &lt;remainder&gt;]]
                  </span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Splits across the grain from{' '}
                  <code className="font-mono text-[#D9B07E]">left</code> (default: cut piece =
                  left, remainder = right) or{' '}
                  <code className="font-mono text-[#D9B07E]">right</code> (cut piece = right,
                  remainder = left). The cut piece has exact{' '}
                  <strong className="font-medium text-[#E6E8EC]">long-point</strong> length{' '}
                  <code className="font-mono text-[#F2C97D]">&lt;dist&gt;</code>;{' '}
                  <strong className="font-medium text-[#E6E8EC]">stop-block kerf</strong> deducts
                  full saw kerf strictly from the remainder. The{' '}
                  <strong className="font-medium text-[#E6E8EC]">
                    remainder always stays active
                  </strong>
                  : omit <code className="font-mono text-[#D9B07E]">as</code> to discard the cut
                  piece as scrap, use{' '}
                  <code className="font-mono text-[#E6E8EC]">
                    <span className="text-[#D9B07E]">as</span> &lt;name&gt;
                  </code>{' '}
                  to name the cut piece, or{' '}
                  <code className="font-mono text-[#E6E8EC]">
                    <span className="text-[#D9B07E]">as</span> &lt;name&gt;, &lt;remainder&gt;
                  </code>{' '}
                  to name both. <code className="font-mono text-[#D9B07E]">miter</code> tilts
                  across width; <code className="font-mono text-[#D9B07E]">bevel</code> tilts
                  through thickness.
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">rip</span>{' '}
                  <span className="text-[#F2C97D]">&lt;width&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">from front|back</span>] [
                    <span className="text-[#D9B07E]">bevel</span> &lt;deg&gt;] [
                    <span className="text-[#D9B07E]">as</span> &lt;name&gt;[, &lt;remainder&gt;]]
                  </span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Splits lengthwise along the grain from{' '}
                  <code className="font-mono text-[#D9B07E]">front</code> (default: cut piece =
                  front, remainder = back) or{' '}
                  <code className="font-mono text-[#D9B07E]">back</code> (cut piece = back,
                  remainder = front). The cut piece gets exact long-point width{' '}
                  <code className="font-mono text-[#F2C97D]">&lt;width&gt;</code>; full kerf is
                  deducted from the remainder. The{' '}
                  <strong className="font-medium text-[#E6E8EC]">
                    remainder always stays active
                  </strong>
                  , supporting the same optional{' '}
                  <code className="font-mono text-[#E6E8EC]">
                    <span className="text-[#D9B07E]">as</span> &lt;name&gt;[, &lt;remainder&gt;]
                  </code>{' '}
                  clause as <code className="font-mono text-[#E08E45]">crosscut</code>.
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">dado</span>{' '}
                  <span className="text-[#F2C97D]">&lt;pos&gt;</span>{' '}
                  <span className="text-[#D9B07E]">width</span>{' '}
                  <span className="text-[#F2C97D]">&lt;w&gt;</span>{' '}
                  <span className="text-[#D9B07E]">depth</span>{' '}
                  <span className="text-[#F2C97D]">&lt;d&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">from left|right</span>] [
                    <span className="text-[#D9B07E]">miter</span> &lt;deg&gt;]
                  </span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Cuts a full-width cross-grain channel into the active top face (respects{' '}
                  <code className="font-mono text-[#E08E45]">roll</code>) starting{' '}
                  <code className="font-mono text-[#F2C97D]">&lt;pos&gt;</code> inward from{' '}
                  <code className="font-mono text-[#D9B07E]">left</code> (default) or{' '}
                  <code className="font-mono text-[#D9B07E]">right</code> and{' '}
                  <strong className="font-medium text-[#E6E8EC]">keeps the piece active</strong>.
                  Use <code className="font-mono text-[#F2C97D]">0&quot;</code> for an end rabbet
                  or half-lap shoulder, or add{' '}
                  <code className="font-mono text-[#D9B07E]">miter &lt;deg&gt;</code> for an angled
                  cross half-lap (exact perpendicular channel width{' '}
                  <code className="font-mono text-[#F2C97D]">&lt;w&gt;</code>).
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">groove</span>{' '}
                  <span className="text-[#F2C97D]">&lt;pos&gt;</span>{' '}
                  <span className="text-[#D9B07E]">width</span>{' '}
                  <span className="text-[#F2C97D]">&lt;w&gt;</span>{' '}
                  <span className="text-[#D9B07E]">depth</span>{' '}
                  <span className="text-[#F2C97D]">&lt;d&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">from back|front</span>]
                  </span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Cuts a full-length channel running with the grain into the active top face
                  starting <code className="font-mono text-[#F2C97D]">&lt;pos&gt;</code> from the{' '}
                  <code className="font-mono text-[#D9B07E]">back</code> (default) or{' '}
                  <code className="font-mono text-[#D9B07E]">front</code> edge,{' '}
                  <strong className="font-medium text-[#E6E8EC]">keeping the piece active</strong>.
                  Use <code className="font-mono text-[#F2C97D]">0&quot;</code> for an edge rabbet
                  (such as a cabinet back panel rabbet).
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">cutout</span>{' '}
                  <span className="text-[#D9B07E]">x</span>{' '}
                  <span className="text-[#F2C97D]">&lt;x&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">from left|right</span>]
                  </span>{' '}
                  <span className="text-[#D9B07E]">z</span>{' '}
                  <span className="text-[#F2C97D]">&lt;z&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">from back|front</span>]
                  </span>{' '}
                  <span className="text-[#D9B07E]">size</span>{' '}
                  <span className="text-[#F2C97D]">&lt;dx&gt; &lt;dz&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">depth</span> &lt;d&gt;]
                  </span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Removes a rectangular notch, mortise, bridle slot, or corner cutout from the
                  active top face while{' '}
                  <strong className="font-medium text-[#E6E8EC]">keeping the piece active</strong>.
                  Omit <code className="font-mono text-[#D9B07E]">depth</code> for a{' '}
                  <strong className="font-medium text-[#E6E8EC]">through</strong> cutout through
                  full thickness, or specify{' '}
                  <code className="font-mono text-[#D9B07E]">depth &lt;d&gt;</code> for a stopped
                  pocket. Combine with <code className="font-mono text-[#E08E45]">roll 90</code> to
                  cut bridle-joint fork slots on the board edge.
                </p>
              </div>
            </div>
          </section>

          {/* 2. Result Naming, Active Piece, Discard (_), & Comments (#) */}
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
              <span>Result Naming, Active Piece &amp; Discard (_)</span>
              <span className="h-px flex-1 bg-[#2E3440]" />
            </h3>
            <div className="space-y-2 rounded-lg border border-[#2E3440] bg-[#20242B]/75 px-3.5 py-3 text-[#B0B7C5]">
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Remainder always stays active:
                </strong>{' '}
                After every <code className="font-mono text-[#E08E45]">crosscut</code> and{' '}
                <code className="font-mono text-[#E08E45]">rip</code>, the remaining board
                automatically stays active for the next cut — no extra sigils or temporary
                variables needed. <code className="font-mono text-[#E08E45]">trim</code>,{' '}
                <code className="font-mono text-[#E08E45]">roll</code>,{' '}
                <code className="font-mono text-[#E08E45]">dado</code>,{' '}
                <code className="font-mono text-[#E08E45]">groove</code>, and{' '}
                <code className="font-mono text-[#E08E45]">cutout</code> also update the active
                piece in place and leave it active.
              </p>
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Optional <code className="font-mono text-[#D9B07E]">as</code> output clause:
                </strong>{' '}
                Omit <code className="font-mono text-[#D9B07E]">as</code> (e.g.,{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  <span className="text-[#E08E45]">crosscut</span>{' '}
                  <span className="text-[#F2C97D]">6&quot;</span>
                </code>
                ) to discard the cut piece as scrap while keeping the remainder active. Use{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  <span className="text-[#D9B07E]">as</span> leg
                </code>{' '}
                to name the cut piece (and keep the remainder active). Use{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  <span className="text-[#D9B07E]">as</span> leg, rest
                </code>{' '}
                to name <strong className="font-medium text-[#E6E8EC]">both</strong> pieces (and
                keep <code className="font-mono text-[#E6E8EC]">rest</code> active) so you can{' '}
                <code className="font-mono text-[#E08E45]">select</code> either one to work on
                next.
              </p>
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Switching pieces (<code className="font-mono text-[#E08E45]">select</code>):
                </strong>{' '}
                Call{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  <span className="text-[#E08E45]">select</span> leg
                </code>{' '}
                to work on a previously cut piece (for example, to miter its opposite end with{' '}
                <code className="font-mono text-[#E08E45]">trim</code> or cut a ripped strip).
                Calling <code className="font-mono text-[#E08E45]">roll</code>,{' '}
                <code className="font-mono text-[#E08E45]">trim</code>,{' '}
                <code className="font-mono text-[#E08E45]">crosscut</code>, or{' '}
                <code className="font-mono text-[#E08E45]">rip</code> before declaring a{' '}
                <code className="font-mono text-[#E08E45]">stock</code> is a static error.
              </p>
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Discards (<code className="font-mono text-[#9AA2B1]">_</code> &amp;{' '}
                  <code className="font-mono text-[#9AA2B1]">_prefix</code>):
                </strong>{' '}
                Bare <code className="font-mono text-[#9AA2B1]">_</code> (reusable without
                duplicate-name errors),{' '}
                <code className="font-mono text-[#9AA2B1]">_prefix</code> names (such as{' '}
                <code className="font-mono text-[#9AA2B1]">_strip</code> or{' '}
                <code className="font-mono text-[#9AA2B1]">_offcut</code>), and unnamed stock
                remainders stay muted in the Cut Editor preview and are excluded from the Parts
                Library &amp; Cut List — while{' '}
                <code className="font-mono text-[#9AA2B1]">_prefix</code> names can still be{' '}
                <code className="font-mono text-[#E08E45]">select</code>ed for intermediate strips!
                Surviving non-<code className="font-mono text-[#9AA2B1]">_</code> part names must
                be unique.
              </p>
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Comments (<code className="font-mono text-[#6A7485]">#</code>) &amp; Warnings:
                </strong>{' '}
                Everything from <code className="font-mono text-[#6A7485]">#</code> to the end of
                the line is ignored, as are blank lines. The Cut Editor also runs live safety,
                tool-capacity, and joinery checks (amber/blue markers and collapsible warning bar).
                Append{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  # knifeline-ignore
                </code>{' '}
                to mute all warnings on a line, or{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  # knifeline-ignore &lt;rule-code&gt;
                </code>{' '}
                to mute a specific check (you can also mute a rule project-wide from any tooltip or
                warning row).
              </p>
            </div>
          </section>

          {/* 3. Measurements & Angles */}
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
              <span>Measurements &amp; Angles</span>
              <span className="h-px flex-1 bg-[#2E3440]" />
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-[#2E3440] bg-[#20242B]/75 px-3.5 py-2.5">
                <div className="mb-1.5 text-[11px] font-semibold text-[#E6E8EC]">
                  Lengths (Imperial Inches)
                </div>
                <dl className="space-y-1 font-mono text-[11.5px]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#9AA2B1]">Feet</dt>
                    <dd className="text-[#F2C97D]">8&apos;, 8.5&apos;</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#9AA2B1]">Inches / Decimals</dt>
                    <dd className="text-[#F2C97D]">32&quot;, 3.5&quot;, 32, 12in</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#9AA2B1]">Fractions / Mixed</dt>
                    <dd className="text-[#F2C97D]">1/8&quot;, 3 1/2&quot;, 3-1/2&quot;</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#9AA2B1]">Feet + Inches</dt>
                    <dd className="text-[#F2C97D]">8&apos; 4 1/2&quot;, 8&apos;-4 1/2&quot;</dd>
                  </div>
                </dl>
              </div>

              <div className="rounded-lg border border-[#2E3440] bg-[#20242B]/75 px-3.5 py-2.5">
                <div className="mb-1.5 text-[11px] font-semibold text-[#E6E8EC]">
                  Angles (Degrees)
                </div>
                <dl className="space-y-1 font-mono text-[11.5px]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#9AA2B1]">Formats</dt>
                    <dd className="text-[#F2C97D]">15, -15°, 15deg, 15 deg</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#9AA2B1]">Valid Range</dt>
                    <dd className="text-[#E6E8EC]">(-85°, +85°)</dd>
                  </div>
                </dl>
                <p className="mt-2 text-[11px] text-[#9AA2B1]">
                  Angles at or beyond ±85° are rejected to prevent degenerate cuts.
                </p>
              </div>
            </div>
          </section>

          {/* 4. Variables & Arithmetic */}
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
              <span>Variables &amp; Arithmetic</span>
              <span className="h-px flex-1 bg-[#2E3440]" />
            </h3>
            <div className="space-y-2.5 rounded-lg border border-[#2E3440] bg-[#20242B]/75 px-3.5 py-3 text-[#B0B7C5]">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <code className="font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-medium text-[#93C5FD]">&lt;name&gt;</span>{' '}
                  <span className="font-semibold text-[#D9B07E]">=</span>{' '}
                  <span className="text-[#F2C97D]">&lt;expr&gt;</span>
                </code>
                <span className="font-mono text-[11px] text-[#9AA2B1]">
                  Operators:{' '}
                  <span className="font-semibold text-[#D9B07E]">+ - * /</span> · Grouping:{' '}
                  <span className="text-[#E6E8EC]">( )</span>
                </span>
              </div>
              <p>
                Define reusable numeric variables top-to-bottom and use arithmetic expressions in
                any length or angle argument (<code className="font-mono text-[#E08E45]">stock</code>
                , <code className="font-mono text-[#E08E45]">trim</code>,{' '}
                <code className="font-mono text-[#E08E45]">crosscut</code>,{' '}
                <code className="font-mono text-[#E08E45]">rip</code>,{' '}
                <code className="font-mono text-[#E08E45]">roll</code>,{' '}
                <code className="font-mono text-[#E08E45]">dado</code>,{' '}
                <code className="font-mono text-[#E08E45]">groove</code>,{' '}
                <code className="font-mono text-[#E08E45]">cutout</code>). Mix imperial lengths,
                fractions, unitless multipliers, and variables freely; standard precedence applies (
                <code className="font-mono text-[#D9B07E]">* /</code> before{' '}
                <code className="font-mono text-[#D9B07E]">+ -</code>, unary{' '}
                <code className="font-mono text-[#D9B07E]">-</code>, and parentheses). Re-assigning
                a variable updates its value for subsequent lines.
              </p>
              <p className="text-[11px] text-[#9AA2B1]">
                <strong className="font-medium text-[#E6E8EC]">Spacing tip:</strong> Write spaces
                around <code className="font-mono text-[#D9B07E]">-</code> for subtraction (
                <code className="font-mono text-[#F2C97D]">8&apos; - 6&quot;</code> ={' '}
                <code className="font-mono text-[#E6E8EC]">90&quot;</code>,{' '}
                <code className="font-mono text-[#F2C97D]">3 - 1/2&quot;</code> ={' '}
                <code className="font-mono text-[#E6E8EC]">2 1/2&quot;</code>); tight hyphens stay
                compound literals (
                <code className="font-mono text-[#F2C97D]">8&apos;-6&quot;</code> ={' '}
                <code className="font-mono text-[#E6E8EC]">102&quot;</code>,{' '}
                <code className="font-mono text-[#F2C97D]">3-1/2&quot;</code> ={' '}
                <code className="font-mono text-[#E6E8EC]">3 1/2&quot;</code>).
              </p>
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Linked Drawing Variables:
                </strong>{' '}
                Named measurable constraints and measurements from the 2D{' '}
                <strong className="font-medium text-[#E6E8EC]">Drawing (W)</strong>{' '}
                workspace (such as auto-exported{' '}
                <code className="font-mono text-[#93C5FD]">L1</code> /{' '}
                <code className="font-mono text-[#93C5FD]">A1</code> or custom names
                like <code className="font-mono text-[#93C5FD]">brace_len</code>) are
                live-linked into the Cut Editor and shown in the{' '}
                <strong className="font-medium text-[#E6E8EC]">Drawing Variables</strong>{' '}
                bar above the script (click any pill to insert at the cursor). Editing
                the Drawing immediately updates the Cut Editor and 3D Assembly.
              </p>
              <p className="text-[11px] text-[#9AA2B1]">
                <strong className="font-medium text-[#E6E8EC]">
                  Unit safety &amp; collisions:
                </strong>{' '}
                Drawing length variables (
                <code className="font-mono text-[#93C5FD]">length</code>,{' '}
                <code className="font-mono text-[#93C5FD]">distance</code>,{' '}
                <code className="font-mono text-[#93C5FD]">radius</code>,{' '}
                <code className="font-mono text-[#93C5FD]">diameter</code>) only evaluate
                in length contexts and angle variables only in angle contexts (mixing
                lengths and angles is rejected). Declaring a local script variable with
                the same name as a Drawing variable produces a collision error — rename
                either the Drawing variable or the script variable.
              </p>
              <pre className="overflow-x-auto rounded-md border border-[#2E3440] bg-[#14171C] px-3 py-2 font-mono text-[11.5px] leading-5 text-[#E6E8EC]">
                <code>
                  <span className="font-medium text-[#93C5FD]">table_w</span>{' '}
                  <span className="font-semibold text-[#D9B07E]">=</span>{' '}
                  <span className="text-[#F2C97D]">48&quot;</span>
                  {'\n'}
                  <span className="font-medium text-[#93C5FD]">apron</span>{' '}
                  <span className="font-semibold text-[#D9B07E]">=</span> table_w{' '}
                  <span className="font-semibold text-[#D9B07E]">-</span>{' '}
                  <span className="text-[#F2C97D]">2</span>{' '}
                  <span className="font-semibold text-[#D9B07E]">*</span>{' '}
                  <span className="text-[#F2C97D]">3 1/2&quot;</span>
                  {'\n'}
                  <span className="font-medium text-[#93C5FD]">ang</span>{' '}
                  <span className="font-semibold text-[#D9B07E]">=</span>{' '}
                  <span className="text-[#F2C97D]">30</span>{' '}
                  <span className="font-semibold text-[#D9B07E]">/</span>{' '}
                  <span className="text-[#F2C97D]">2</span>
                  {'\n'}
                  <span className="font-semibold text-[#E08E45]">stock</span>{' '}
                  <span className="text-[#7DD3FC]">2x4</span>{' '}
                  <span className="text-[#F2C97D]">8&apos;</span>
                  {'\n'}
                  <span className="font-semibold text-[#E08E45]">crosscut</span> apron{' '}
                  <span className="text-[#D9B07E]">miter</span> ang{' '}
                  <span className="text-[#D9B07E]">as</span> apron
                </code>
              </pre>
            </div>
          </section>

          {/* 5. Dimensional Lumber & Custom Stock */}
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
              <span>Dimensional Lumber (US S4S) &amp; Custom Stock</span>
              <span className="h-px flex-1 bg-[#2E3440]" />
            </h3>
            <div className="rounded-lg border border-[#2E3440] bg-[#20242B]/75 p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {LUMBER_COLUMNS.map((col) => (
                  <div key={col.heading}>
                    <div className="mb-1.5 border-b border-[#2E3440] pb-1 text-[11px] font-semibold text-[#9AA2B1]">
                      {col.heading}{' '}
                      <span className="font-normal text-[#6A7485]">(T × W)</span>
                    </div>
                    <table className="w-full font-mono text-[11.5px]">
                      <tbody>
                        {col.keys.map((key) => {
                          const dims = NOMINAL_LUMBER_TABLE[key];
                          if (!dims) return null;
                          return (
                            <tr key={key} className="leading-5">
                              <td className="pr-2 font-medium text-[#7DD3FC]">
                                {key}
                              </td>
                              <td className="text-right text-[#E6E8EC]">
                                {dims.thickness}&quot; × {dims.width}&quot;
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
              <div className="mt-3 border-t border-[#2E3440] pt-2 text-[11.5px] text-[#B0B7C5]">
                <strong className="font-semibold text-[#E6E8EC]">
                  Custom Stock (<code className="font-mono text-[#7DD3FC]">TxW</code>):
                </strong>{' '}
                Specify exact thickness × width directly, e.g.{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#7DD3FC]">
                  stock 1.25&quot;x4.5&quot; 8&apos;
                </code>{' '}
                or{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#7DD3FC]">
                  stock 3/4&quot;x5-1/2&quot; 6&apos;
                </code>
                .
              </div>
              <div className="mt-2 border-t border-[#2E3440] pt-2 text-[11.5px] text-[#B0B7C5]">
                <strong className="font-semibold text-[#E6E8EC]">
                  Plywood Sheet Goods (<code className="font-mono text-[#7DD3FC]">stock plywood</code>):
                </strong>{' '}
                Exact thickness (no nominal shrinkage), defaults to{' '}
                <code className="font-mono text-[#7DD3FC]">4&apos;x8&apos;</code> (face grain along{' '}
                <code className="font-mono text-[#E6E8EC]">+X</code>) and packs onto 2D guillotine
                sheet diagrams in Cut List &amp; PDF. Examples:{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  stock plywood 3/4&quot;
                </code>
                ,{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  stock plywood 23/32&quot;
                </code>
                ,{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  stock plywood 1/4&quot; 2&apos;x4&apos;
                </code>
                ,{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  stock plywood 1/2&quot; 5&apos;x5&apos;
                </code>
                .
              </div>
            </div>
          </section>

          {/* 5. Quick Example */}
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
              <span>Quick Example</span>
              <span className="h-px flex-1 bg-[#2E3440]" />
            </h3>
            <pre className="overflow-x-auto rounded-lg border border-[#2E3440] bg-[#14171C] p-3.5 font-mono text-[12px] leading-6 text-[#E6E8EC]">
              <code>
                <span className="italic text-[#6A7485]">
                  # Cut an angled leg and a rail from one 8&apos; 2x4 (remainder stays active)
                </span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">stock</span>{' '}
                <span className="text-[#7DD3FC]">2x4</span>{' '}
                <span className="text-[#F2C97D]">8&apos;</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">trim</span>{' '}
                <span className="text-[#D9B07E]">left</span>{' '}
                <span className="text-[#F2C97D]">1/4&quot;</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">crosscut</span>{' '}
                <span className="text-[#F2C97D]">32&quot;</span>{' '}
                <span className="text-[#D9B07E]">miter</span>{' '}
                <span className="text-[#F2C97D]">15</span>{' '}
                <span className="text-[#D9B07E]">as</span> leg
                {'\n'}
                <span className="font-semibold text-[#E08E45]">crosscut</span>{' '}
                <span className="text-[#F2C97D]">36&quot;</span>{' '}
                <span className="text-[#D9B07E]">as</span> rail
                {'\n\n'}
                <span className="italic text-[#6A7485]">
                  # Re-select leg and miter its opposite end in place
                </span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">select</span> leg
                {'\n'}
                <span className="font-semibold text-[#E08E45]">trim</span>{' '}
                <span className="text-[#D9B07E]">left</span>{' '}
                <span className="text-[#F2C97D]">0&quot;</span>{' '}
                <span className="text-[#D9B07E]">miter</span>{' '}
                <span className="text-[#F2C97D]">15</span>
                {'\n\n'}
                <span className="italic text-[#6A7485]">
                  # Rip an intermediate strip (_prefix) and name the remainder
                </span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">stock</span>{' '}
                <span className="text-[#7DD3FC]">1x6</span>{' '}
                <span className="text-[#F2C97D]">4&apos;</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">rip</span>{' '}
                <span className="text-[#F2C97D]">2 1/2&quot;</span>{' '}
                <span className="text-[#D9B07E]">as</span>{' '}
                <span className="text-[#7B8494]">_strip</span>, wide_rem
                {'\n'}
                <span className="font-semibold text-[#E08E45]">select</span>{' '}
                <span className="text-[#7B8494]">_strip</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">crosscut</span>{' '}
                <span className="text-[#F2C97D]">10&quot;</span>{' '}
                <span className="text-[#D9B07E]">miter</span>{' '}
                <span className="text-[#F2C97D]">45</span>{' '}
                <span className="text-[#D9B07E]">as</span> gusset
                {'\n'}
                <span className="font-semibold text-[#E08E45]">select</span> gusset
                {'\n'}
                <span className="font-semibold text-[#E08E45]">trim</span>{' '}
                <span className="text-[#D9B07E]">left</span>{' '}
                <span className="text-[#F2C97D]">0&quot;</span>{' '}
                <span className="text-[#D9B07E]">miter</span>{' '}
                <span className="text-[#F2C97D]">-45</span>
                {'\n\n'}
                <span className="italic text-[#6A7485]">
                  # 4-sided pyramid cap on a 4x4 post using roll (90° increments)
                </span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">stock</span>{' '}
                <span className="text-[#7DD3FC]">4x4</span>{' '}
                <span className="text-[#F2C97D]">4&apos;</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">crosscut</span>{' '}
                <span className="text-[#F2C97D]">12&quot;</span>{' '}
                <span className="text-[#D9B07E]">as</span> post
                {'\n'}
                <span className="font-semibold text-[#E08E45]">select</span> post
                {'\n'}
                <span className="font-semibold text-[#E08E45]">trim</span>{' '}
                <span className="text-[#D9B07E]">left</span>{' '}
                <span className="text-[#F2C97D]">-1 3/4&quot;</span>{' '}
                <span className="text-[#D9B07E]">miter</span>{' '}
                <span className="text-[#F2C97D]">45</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">roll</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">trim</span>{' '}
                <span className="text-[#D9B07E]">left</span>{' '}
                <span className="text-[#F2C97D]">-1 3/4&quot;</span>{' '}
                <span className="text-[#D9B07E]">miter</span>{' '}
                <span className="text-[#F2C97D]">45</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">roll</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">trim</span>{' '}
                <span className="text-[#D9B07E]">left</span>{' '}
                <span className="text-[#F2C97D]">-1 3/4&quot;</span>{' '}
                <span className="text-[#D9B07E]">miter</span>{' '}
                <span className="text-[#F2C97D]">45</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">roll</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">trim</span>{' '}
                <span className="text-[#D9B07E]">left</span>{' '}
                <span className="text-[#F2C97D]">-1 3/4&quot;</span>{' '}
                <span className="text-[#D9B07E]">miter</span>{' '}
                <span className="text-[#F2C97D]">45</span>
                {'\n\n'}
                <span className="italic text-[#6A7485]">
                  # Joinery: dado shelf, back-panel groove, and through corner notch
                </span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">stock</span>{' '}
                <span className="text-[#7DD3FC]">1x12</span>{' '}
                <span className="text-[#F2C97D]">4&apos;</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">crosscut</span>{' '}
                <span className="text-[#F2C97D]">36&quot;</span>{' '}
                <span className="text-[#D9B07E]">as</span> side_panel
                {'\n'}
                <span className="font-semibold text-[#E08E45]">select</span> side_panel
                {'\n'}
                <span className="font-semibold text-[#E08E45]">dado</span>{' '}
                <span className="text-[#F2C97D]">12&quot;</span>{' '}
                <span className="text-[#D9B07E]">width</span>{' '}
                <span className="text-[#F2C97D]">3/4&quot;</span>{' '}
                <span className="text-[#D9B07E]">depth</span>{' '}
                <span className="text-[#F2C97D]">3/8&quot;</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">groove</span>{' '}
                <span className="text-[#F2C97D]">1/4&quot;</span>{' '}
                <span className="text-[#D9B07E]">width</span>{' '}
                <span className="text-[#F2C97D]">1/4&quot;</span>{' '}
                <span className="text-[#D9B07E]">depth</span>{' '}
                <span className="text-[#F2C97D]">3/8&quot;</span>{' '}
                <span className="text-[#D9B07E]">from</span>{' '}
                <span className="text-[#D9B07E]">back</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">cutout</span> x{' '}
                <span className="text-[#F2C97D]">0&quot;</span> z{' '}
                <span className="text-[#F2C97D]">0&quot;</span>{' '}
                <span className="text-[#D9B07E]">size</span>{' '}
                <span className="text-[#F2C97D]">3 1/2&quot;</span>{' '}
                <span className="text-[#F2C97D]">1 1/2&quot;</span>
              </code>
            </pre>
          </section>

          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#2E3440] bg-[#20242B]/75 px-3.5 py-2 text-[11px] text-[#9AA2B1]">
            <strong className="font-semibold text-[#E6E8EC]">Editor Tip:</strong>
            <span>
              Press{' '}
              <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 font-mono text-[10px] text-[#E6E8EC]">
                Esc
              </kbd>{' '}
              in the Cut Script editor to defocus it for global shortcuts (
              <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1 py-0.5 font-mono text-[10px] text-[#E6E8EC]">
                W
              </kbd>{' '}
              Drawing,{' '}
              <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1 py-0.5 font-mono text-[10px] text-[#E6E8EC]">
                A
              </kbd>{' '}
              Assembly,{' '}
              <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1 py-0.5 font-mono text-[10px] text-[#E6E8EC]">
                L
              </kbd>{' '}
              Cut List,{' '}
              <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1 py-0.5 font-mono text-[10px] text-[#E6E8EC]">
                0
              </kbd>
              –
              <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1 py-0.5 font-mono text-[10px] text-[#E6E8EC]">
                3
              </kbd>{' '}
              views,{' '}
              <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1 py-0.5 font-mono text-[10px] text-[#E6E8EC]">
                ?
              </kbd>{' '}
              help).
            </span>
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
