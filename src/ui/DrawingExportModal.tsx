import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  isValidPartName,
  suggestUniquePartName,
  type DrawingExportError,
  type DrawingExportSuccess,
} from '../drawing/exportToCutDsl';
import { formatAngle, formatLengthWithDecimal } from '../dsl/units';

export interface DrawingExportModalProps {
  analysis: DrawingExportSuccess | null;
  existingCutScript: string;
  onClose: () => void;
  onExport: (partName: string) => void;
}

export function DrawingExportModal({
  analysis,
  existingCutScript,
  onClose,
  onExport,
}: DrawingExportModalProps) {
  if (!analysis) return null;
  return (
    <DrawingExportModalContent
      analysis={analysis}
      existingCutScript={existingCutScript}
      onClose={onClose}
      onExport={onExport}
    />
  );
}

function DrawingExportModalContent({
  analysis,
  existingCutScript,
  onClose,
  onExport,
}: {
  analysis: DrawingExportSuccess;
  existingCutScript: string;
  onClose: () => void;
  onExport: (partName: string) => void;
}) {
  const suggestedName = useMemo(
    () => suggestUniquePartName(existingCutScript),
    [existingCutScript],
  );
  const [partName, setPartName] = useState(suggestedName);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPartName(suggestedName);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [analysis, suggestedName]);

  const validation = useMemo(
    () => isValidPartName(partName, existingCutScript),
    [partName, existingCutScript],
  );

  const dslPreview = useMemo(() => {
    const trimmed = partName.trim();
    return analysis.buildDsl(trimmed.length > 0 ? trimmed : suggestedName);
  }, [analysis, partName, suggestedName]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (
        event.key === 'Enter' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        const target = event.target;
        if (target instanceof HTMLButtonElement) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (validation.valid) {
          onExport(partName.trim());
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [analysis, onClose, onExport, partName, validation.valid]);

  const lengthFmt = formatLengthWithDecimal(analysis.partLength, 16, 3);
  const widthFmt = formatLengthWithDecimal(analysis.partWidth, 16, 3);
  const thicknessFmt = formatLengthWithDecimal(analysis.partThickness, 16, 3);
  const dimensionsLabel = `${lengthFmt.combined} × ${widthFmt.combined} × ${thicknessFmt.combined}`;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!validation.valid) return;
    onExport(partName.trim());
  };

  return (
    <div
      data-testid="drawing-export-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 py-6 backdrop-blur-[1.5px]"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Export to Cut Editor"
        data-testid="drawing-export-modal"
        className="flex max-h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[#2E3440] bg-[#181B20] text-[#E6E8EC] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#2E3440] bg-[#20242B] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[#E08E45]/40 bg-[#E08E45]/15 text-[#E08E45]"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M3 12.5H13M8 2.5V9.5M8 2.5L5.2 5.3M8 2.5L10.8 5.3"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#E6E8EC]">
                Export to Cut Editor
              </h2>
              <p className="text-[11px] text-[#9AA2B1]">
                Synthesized dimensional lumber Cut DSL from closed 2D shape
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#2E3440] bg-[#181B20] text-base leading-none text-[#9AA2B1] transition-colors hover:border-[#E08E45] hover:text-[#E6E8EC]"
          >
            ×
          </button>
        </div>

        {/* Body */}
        <form
          onSubmit={handleSubmit}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {/* Summary metadata strip */}
            <div
              data-testid="drawing-export-summary"
              className="flex flex-wrap items-center gap-2 rounded-lg border border-[#2E3440] bg-[#20242B]/80 px-3.5 py-2.5 text-xs"
            >
              <span className="inline-flex items-center rounded-md border border-[#E08E45]/45 bg-[#E08E45]/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#F2C97D]">
                {analysis.stockLabel} · {analysis.stockLengthLabel}
              </span>

              <span className="font-mono text-[11.5px] font-medium text-[#E6E8EC]">
                {dimensionsLabel}
              </span>

              {analysis.maxMiterDeg > 0.05 && (
                <span
                  data-testid="drawing-export-miter-badge"
                  className="inline-flex items-center rounded-md border border-[#38BDF8]/40 bg-[#38BDF8]/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[#7DD3FC]"
                >
                  Max miter {formatAngle(analysis.maxMiterDeg)}
                </span>
              )}

              {analysis.needsRip && (
                <span
                  data-testid="drawing-export-rip-badge"
                  className="inline-flex items-center rounded-md border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-amber-200"
                >
                  Rip required
                </span>
              )}
            </div>

            {/* Part Name Input */}
            <div>
              <label
                htmlFor="drawing-export-part-name"
                className="block text-xs font-medium text-[#CBD5E1]"
              >
                Part Name
              </label>
              <input
                ref={inputRef}
                id="drawing-export-part-name"
                type="text"
                data-testid="drawing-export-part-name-input"
                aria-label="Part Name"
                aria-invalid={!validation.valid}
                value={partName}
                onChange={(e) => setPartName(e.target.value)}
                spellCheck={false}
                autoComplete="off"
                placeholder="e.g. diag_brace"
                className={`mt-1.5 w-full rounded-md border bg-[#14171C] px-3 py-1.5 font-mono text-xs text-[#E6E8EC] transition-colors focus:outline-none ${
                  validation.valid
                    ? 'border-[#2E3440] focus:border-[#E08E45]'
                    : 'border-[#EF4444] focus:border-[#EF4444]'
                }`}
              />
              {!validation.valid && validation.error && (
                <p
                  role="alert"
                  data-testid="drawing-export-name-error"
                  className="mt-1.5 text-[11px] font-medium text-rose-400"
                >
                  {validation.error}
                </p>
              )}
            </div>

            {/* Live-Linked Drawing Variables Created */}
            {analysis.createdVariables.length > 0 && (
              <div data-testid="export-created-vars">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[#CBD5E1]">
                    Drawing Variables Created
                  </span>
                  <span className="font-mono text-[10.5px] text-[#7DD3FC]">
                    Live-linked to Drawing
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5 rounded-lg border border-[#38BDF8]/30 bg-[#0F2533]/55 px-3 py-2">
                  {analysis.createdVariables.map((v) => {
                    const valueLabel =
                      v.unit === 'angle'
                        ? formatAngle(v.value)
                        : formatLengthWithDecimal(v.value, 16, 3).combined;
                    return (
                      <span
                        key={v.name}
                        data-testid={`export-created-var-${v.name}`}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#93C5FD]/35 bg-[#181B20]/90 px-2 py-0.5 text-[11px]"
                      >
                        <span className="font-mono font-semibold text-[#93C5FD]">
                          {v.name}
                        </span>
                        <span className="font-mono text-[#7B8494]">=</span>
                        <span className="font-mono font-medium text-[#F2C97D]">
                          {valueLabel}
                        </span>
                        <span className="text-[10px] text-[#9AA2B1]">
                          · {v.description}
                        </span>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Live Generated Cut DSL Preview */}
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#CBD5E1]">
                  Generated Cut DSL Preview
                </span>
                <span className="font-mono text-[10.5px] text-[#7B8494]">
                  Appended to Cut Editor
                </span>
              </div>
              <pre
                data-testid="drawing-export-dsl-preview"
                className="mt-1.5 max-h-56 overflow-auto rounded-lg border border-[#2E3440] bg-[#14171C] px-3.5 py-2.5 font-mono text-[12px] leading-relaxed text-[#E6E8EC] select-text"
              >
                <code>{dslPreview}</code>
              </pre>
            </div>
          </div>

          {/* Footer */}
          <div className="flex shrink-0 items-center justify-between border-t border-[#2E3440] bg-[#20242B] px-5 py-3">
            <span className="text-[11px] text-[#7B8494]">
              Press{' '}
              <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 font-mono text-[10px] text-[#9AA2B1]">
                Enter
              </kbd>{' '}
              to export ·{' '}
              <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 font-mono text-[10px] text-[#9AA2B1]">
                Esc
              </kbd>{' '}
              to cancel
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="drawing-export-cancel"
                onClick={onClose}
                className="cursor-pointer rounded-md border border-[#2E3440] bg-[#262B34] px-3 py-1.5 text-xs font-medium text-[#E6E8EC] transition-colors hover:border-[#454E5E] hover:bg-[#2F3642]"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="drawing-export-submit"
                disabled={!validation.valid}
                className="cursor-pointer rounded-md bg-[#E08E45] px-3.5 py-1.5 text-xs font-semibold text-[#181B20] shadow-xs transition-colors hover:bg-[#EA9E59] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Export to Cut Editor
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

export interface DrawingExportErrorDialogProps {
  error: DrawingExportError | null;
  onClose: () => void;
}

export function DrawingExportErrorDialog({
  error,
  onClose,
}: DrawingExportErrorDialogProps) {
  const okButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!error) return;

    const frame = requestAnimationFrame(() => {
      okButtonRef.current?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [error, onClose]);

  if (!error) return null;

  return (
    <div
      data-testid="drawing-export-error-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 py-6 backdrop-blur-[1.5px]"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={error.errorTitle}
        data-testid="drawing-export-error-dialog"
        className="flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-[#EF4444]/45 bg-[#181B20] text-[#E6E8EC] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#2E3440] bg-[#20242B] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#EF4444]/50 bg-[#EF4444]/15 text-[#F87171]"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M8 2.2L14.2 13.2H1.8L8 2.2Z"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
                <path
                  d="M8 6.2V9.4"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <circle cx="8" cy="11.3" r="0.85" fill="currentColor" />
              </svg>
            </span>
            <h2 className="text-sm font-semibold tracking-tight text-[#FECACA]">
              {error.errorTitle}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close error dialog"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#2E3440] bg-[#181B20] text-base leading-none text-[#9AA2B1] transition-colors hover:border-[#EF4444] hover:text-[#E6E8EC]"
          >
            ×
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4">
          <p className="text-xs text-[#9AA2B1]">
            This shape cannot be exported to the Cut Editor yet:
          </p>
          <ul
            data-testid="drawing-export-error-reasons"
            className="mt-2.5 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-[#E6E8EC]"
          >
            {error.reasons.map((reason, idx) => (
              <li key={idx}>{reason}</li>
            ))}
          </ul>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-[#2E3440] bg-[#20242B] px-5 py-3">
          <button
            ref={okButtonRef}
            type="button"
            data-testid="drawing-export-error-ok"
            onClick={onClose}
            className="cursor-pointer rounded-md border border-[#2E3440] bg-[#262B34] px-4 py-1.5 text-xs font-semibold text-[#E6E8EC] transition-colors hover:border-[#E08E45] hover:bg-[#2F3642] focus:border-[#E08E45] focus:ring-2 focus:ring-[#E08E45]/40 focus:outline-none"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}
