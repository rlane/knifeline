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
                <p className="mt-1 text-[#B0B7C5]">
                  Creates a rectangular board (grain along{' '}
                  <code className="font-mono text-[#E6E8EC]">+X</code>; defaults to{' '}
                  <code className="font-mono text-[#F2C97D]">8&apos;</code> /{' '}
                  <code className="font-mono text-[#F2C97D]">96&quot;</code> when{' '}
                  <code className="font-mono text-[#F2C97D]">&lt;length&gt;</code> is omitted) and
                  sets it as the active piece (anonymous if{' '}
                  <code className="font-mono text-[#D9B07E]">as &lt;name&gt;</code> is omitted).
                  Multiple <code className="font-mono text-[#E08E45]">stock</code> lines lay out
                  side-by-side along <code className="font-mono text-[#E6E8EC]">+Z</code>.
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">select</span>{' '}
                  <span>&lt;name&gt;</span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Sets an existing live named piece as the active piece for subsequent cuts.
                  Cannot select <code className="font-mono text-[#38BDF8]">@</code>,{' '}
                  <code className="font-mono text-[#9AA2B1]">_</code>, or already-consumed pieces.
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
                    <span className="text-[#D9B07E]">bevel</span> &lt;deg&gt;]
                  </span>{' '}
                  <span className="font-semibold text-[#E08E45]">-&gt;</span>{' '}
                  <span>&lt;outA&gt;, &lt;outB&gt;</span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Splits across the grain from{' '}
                  <code className="font-mono text-[#D9B07E]">left</code> (default:{' '}
                  <code className="font-mono text-[#E6E8EC]">outA</code> = left,{' '}
                  <code className="font-mono text-[#E6E8EC]">outB</code> = right) or{' '}
                  <code className="font-mono text-[#D9B07E]">right</code> (
                  <code className="font-mono text-[#E6E8EC]">outA</code> = right,{' '}
                  <code className="font-mono text-[#E6E8EC]">outB</code> = left).{' '}
                  <code className="font-mono text-[#E6E8EC]">outA</code> has exact{' '}
                  <strong className="font-medium text-[#E6E8EC]">long-point</strong> length{' '}
                  <code className="font-mono text-[#F2C97D]">&lt;dist&gt;</code>;{' '}
                  <strong className="font-medium text-[#E6E8EC]">stop-block kerf</strong> deducts
                  full saw kerf strictly from{' '}
                  <code className="font-mono text-[#E6E8EC]">outB</code>.{' '}
                  <code className="font-mono text-[#D9B07E]">miter</code> tilts across width;{' '}
                  <code className="font-mono text-[#D9B07E]">bevel</code> tilts through thickness.
                  Each output accepts <code className="font-mono text-[#E6E8EC]">&lt;name&gt;</code>
                  , <code className="font-mono text-[#38BDF8]">@</code> (anonymous active),{' '}
                  <code className="font-mono text-[#38BDF8]">@&lt;name&gt;</code> (named active), or{' '}
                  <code className="font-mono text-[#9AA2B1]">_</code> /{' '}
                  <code className="font-mono text-[#9AA2B1]">_&lt;name&gt;</code> (discard).
                </p>
              </div>

              <div className="px-3.5 py-2.5">
                <code className="block font-mono text-[12px] text-[#E6E8EC]">
                  <span className="font-semibold text-[#E08E45]">rip</span>{' '}
                  <span className="text-[#F2C97D]">&lt;width&gt;</span>{' '}
                  <span className="text-[#9AA2B1]">
                    [<span className="text-[#D9B07E]">from front|back</span>] [
                    <span className="text-[#D9B07E]">bevel</span> &lt;deg&gt;]
                  </span>{' '}
                  <span className="font-semibold text-[#E08E45]">-&gt;</span>{' '}
                  <span>&lt;outA&gt;, &lt;outB&gt;</span>
                </code>
                <p className="mt-1 text-[#B0B7C5]">
                  Splits lengthwise along the grain from{' '}
                  <code className="font-mono text-[#D9B07E]">front</code> (default:{' '}
                  <code className="font-mono text-[#E6E8EC]">outA</code> = front,{' '}
                  <code className="font-mono text-[#E6E8EC]">outB</code> = back) or{' '}
                  <code className="font-mono text-[#D9B07E]">back</code> (
                  <code className="font-mono text-[#E6E8EC]">outA</code> = back,{' '}
                  <code className="font-mono text-[#E6E8EC]">outB</code> = front).{' '}
                  <code className="font-mono text-[#E6E8EC]">outA</code> gets exact long-point
                  width <code className="font-mono text-[#F2C97D]">&lt;width&gt;</code>; full kerf
                  is deducted from <code className="font-mono text-[#E6E8EC]">outB</code>. Supports
                  the same <code className="font-mono text-[#E6E8EC]">&lt;name&gt;</code>,{' '}
                  <code className="font-mono text-[#38BDF8]">@</code>,{' '}
                  <code className="font-mono text-[#38BDF8]">@&lt;name&gt;</code>, and{' '}
                  <code className="font-mono text-[#9AA2B1]">_</code> output targets as{' '}
                  <code className="font-mono text-[#E08E45]">crosscut</code>.
                </p>
              </div>
            </div>
          </section>

          {/* 2. Active Piece (@ / @name), Discard (_), & Comments (#) */}
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
              <span>Active Piece (@ / @name), Discard (_) &amp; Comments</span>
              <span className="h-px flex-1 bg-[#2E3440]" />
            </h3>
            <div className="space-y-2 rounded-lg border border-[#2E3440] bg-[#20242B]/75 px-3.5 py-3 text-[#B0B7C5]">
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Explicit handoff (<code className="font-mono text-[#38BDF8]">@</code> &amp;{' '}
                  <code className="font-mono text-[#38BDF8]">@name</code>):
                </strong>{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  -&gt; leg, <span className="font-bold text-[#38BDF8]">@</span>
                </code>{' '}
                names <code className="font-mono text-[#E6E8EC]">outA</code> as{' '}
                <code className="font-mono text-[#E6E8EC]">leg</code> and makes{' '}
                <code className="font-mono text-[#E6E8EC]">outB</code> the anonymous active piece;{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  -&gt; <span className="font-bold text-[#38BDF8]">@</span>, x
                </code>{' '}
                keeps <code className="font-mono text-[#E6E8EC]">outA</code> active and names{' '}
                <code className="font-mono text-[#E6E8EC]">outB</code> as{' '}
                <code className="font-mono text-[#E6E8EC]">x</code>. Prefixing a name with{' '}
                <code className="font-mono text-[#38BDF8]">@</code> (e.g.,{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  -&gt; <span className="font-bold text-[#38BDF8]">@gusset</span>,{' '}
                  <span className="text-[#7B8494]">_</span>
                </code>{' '}
                or{' '}
                <code className="rounded bg-[#181B20] px-1.5 py-0.5 font-mono text-[#E6E8EC]">
                  -&gt; leg, <span className="font-bold text-[#38BDF8]">@rest</span>
                </code>
                ) <strong className="font-medium text-[#E6E8EC]">both</strong> binds the piece to
                that name and selects it as the active piece — shorthand for naming +{' '}
                <code className="font-mono text-[#E08E45]">select &lt;name&gt;</code>. At most one
                output per split may be active (<code className="font-mono text-[#E6E8EC]">-&gt; @, @</code>
                , <code className="font-mono text-[#E6E8EC]">-&gt; @a, @b</code>, or{' '}
                <code className="font-mono text-[#E6E8EC]">-&gt; @a, @</code> is a static error).
              </p>
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Missing active piece:
                </strong>{' '}
                Omitting <code className="font-mono text-[#38BDF8]">@</code> /{' '}
                <code className="font-mono text-[#38BDF8]">@name</code> (e.g.,{' '}
                <code className="font-mono text-[#E6E8EC]">-&gt; brace, _</code>) clears the active
                piece. Calling <code className="font-mono text-[#E08E45]">roll</code>,{' '}
                <code className="font-mono text-[#E08E45]">trim</code>,{' '}
                <code className="font-mono text-[#E08E45]">crosscut</code>, or{' '}
                <code className="font-mono text-[#E08E45]">rip</code> without an active piece is a
                static error — declare a new{' '}
                <code className="font-mono text-[#E08E45]">stock</code> or{' '}
                <code className="font-mono text-[#E08E45]">select</code> a piece first.
              </p>
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  In-place <code className="font-mono text-[#E08E45]">trim</code> &amp;{' '}
                  <code className="font-mono text-[#E08E45]">roll</code>:
                </strong>{' '}
                Both <code className="font-mono text-[#E08E45]">trim</code> and{' '}
                <code className="font-mono text-[#E08E45]">roll</code> operate on the active piece
                in place and leave it active (whether anonymous{' '}
                <code className="font-mono text-[#38BDF8]">@</code>, bound via{' '}
                <code className="font-mono text-[#38BDF8]">@name</code>, or selected via{' '}
                <code className="font-mono text-[#E08E45]">select</code>).
              </p>
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Discards (<code className="font-mono text-[#9AA2B1]">_</code> /{' '}
                  <code className="font-mono text-[#9AA2B1]">_prefix</code> /{' '}
                  <code className="font-mono text-[#38BDF8]">@_prefix</code>):
                </strong>{' '}
                Bare <code className="font-mono text-[#9AA2B1]">_</code> (reusable without
                duplicate-name errors),{' '}
                <code className="font-mono text-[#9AA2B1]">_offcut</code> /{' '}
                <code className="font-mono text-[#38BDF8]">@_temp</code> names, and unnamed{' '}
                <code className="font-mono text-[#38BDF8]">@</code>/stock remainders stay muted in
                the Cut Editor preview and are excluded from the Assembly Parts Library (bare{' '}
                <code className="font-mono text-[#E6E8EC]">@_</code> is rejected — use{' '}
                <code className="font-mono text-[#38BDF8]">@</code> instead). Surviving non-
                <code className="font-mono text-[#9AA2B1]">_</code> part names must be unique.
              </p>
              <p>
                <strong className="font-semibold text-[#E6E8EC]">
                  Comments (<code className="font-mono text-[#6A7485]">#</code>):
                </strong>{' '}
                Everything from <code className="font-mono text-[#6A7485]">#</code> to the end of
                the line is ignored, as are blank lines.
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

          {/* 4. Dimensional Lumber & Custom Stock */}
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
                  # Cut angled legs and a rail from one 8&apos; 2x4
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
                <span className="font-semibold text-[#E08E45]">-&gt;</span> leg,{' '}
                <span className="font-bold text-[#38BDF8]">@</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">crosscut</span>{' '}
                <span className="text-[#F2C97D]">36&quot;</span>{' '}
                <span className="font-semibold text-[#E08E45]">-&gt;</span> rail,{' '}
                <span className="text-[#7B8494]">_</span>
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
                  # Name and keep a gusset active in one step with @name
                </span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">stock</span>{' '}
                <span className="text-[#7DD3FC]">1x6</span>{' '}
                <span className="text-[#F2C97D]">4&apos;</span>
                {'\n'}
                <span className="font-semibold text-[#E08E45]">crosscut</span>{' '}
                <span className="text-[#F2C97D]">10&quot;</span>{' '}
                <span className="text-[#D9B07E]">miter</span>{' '}
                <span className="text-[#F2C97D]">45</span>{' '}
                <span className="font-semibold text-[#E08E45]">-&gt;</span>{' '}
                <span className="font-bold text-[#38BDF8]">@gusset</span>,{' '}
                <span className="text-[#7B8494]">_</span>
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
                <span className="font-semibold text-[#E08E45]">-&gt;</span>{' '}
                <span className="font-bold text-[#38BDF8]">@post</span>,{' '}
                <span className="text-[#7B8494]">_</span>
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
