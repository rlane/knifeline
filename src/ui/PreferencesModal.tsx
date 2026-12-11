import { useEffect, useRef, useState } from 'react';
import { DEFAULT_SHOP_PREFERENCES } from '../dsl/cutLint';
import {
  formatInches,
  isExactFractionInch,
  tryParseLength,
} from '../dsl/units';
import { useProjectStore } from '../store/projectStore';
import type { ShopPreferences } from '../types';

export interface PreferencesModalProps {
  open: boolean;
  onClose: () => void;
}

const KERF_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
  { label: '1/8"', value: 0.125 },
  { label: '3/32"', value: 0.09375 },
  { label: '1/16"', value: 0.0625 },
];

function formatPrefLength(inches: number): string {
  if (!Number.isFinite(inches)) return '0"';
  if (Math.abs(inches) < 1e-9) return '0"';
  if (isExactFractionInch(inches, 32)) {
    return formatInches(inches, 32);
  }
  const rounded = Number(inches.toFixed(4));
  return `${rounded}"`;
}

function formatPrefDegrees(deg: number): string {
  if (!Number.isFinite(deg)) return '45';
  const rounded = Number(deg.toFixed(2));
  return String(rounded);
}

function parseDegreeInput(
  raw: string,
  min: number,
  max: number,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: `Enter an angle between ${min}° and ${max}°.` };
  }
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(?:°|deg)?$/i.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'Enter a numeric degree value (e.g. 45 or 60).' };
  }
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < min || value > max) {
    return {
      ok: false,
      error: `Must be between ${min}° and ${max}°.`,
    };
  }
  return { ok: true, value };
}

function parseLengthBounds(
  raw: string,
  min: number,
  max: number,
  strictPositive: boolean,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: `Enter a length between ${formatPrefLength(min)} and ${formatPrefLength(max)}.`,
    };
  }
  const parsed = tryParseLength(trimmed);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  const val = parsed.value;
  if (
    !Number.isFinite(val) ||
    (strictPositive ? val < min : val < min) ||
    val > max ||
    (strictPositive && val <= 0)
  ) {
    return {
      ok: false,
      error: `Must be between ${formatPrefLength(min)} and ${formatPrefLength(max)}.`,
    };
  }
  return { ok: true, value: val };
}

interface LengthPrefInputProps {
  id: string;
  label: string;
  description?: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  strictPositive?: boolean;
  presets?: ReadonlyArray<{ label: string; value: number }>;
  testId: string;
  resetNonce: number;
  onCommit: (value: number) => void;
}

function LengthPrefInput({
  id,
  label,
  description,
  value,
  defaultValue,
  min,
  max,
  strictPositive = true,
  presets,
  testId,
  resetNonce,
  onCommit,
}: LengthPrefInputProps) {
  const [draft, setDraft] = useState(() => formatPrefLength(value));
  const [focused, setFocused] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!focused) {
      setDraft(formatPrefLength(value));
      setError(null);
    }
  }, [value, focused]);

  useEffect(() => {
    setDraft(formatPrefLength(value));
    setError(null);
  }, [resetNonce]);

  const validateAndCommit = (raw: string, formatOnValid: boolean) => {
    const res = parseLengthBounds(raw, min, max, strictPositive);
    if (!res.ok) {
      setError(res.error);
      return false;
    }
    setError(null);
    if (Math.abs(res.value - value) > 1e-9) {
      onCommit(res.value);
    }
    if (formatOnValid) {
      setDraft(formatPrefLength(res.value));
    }
    return true;
  };

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-[#2E3440] bg-[#20242B]/75 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-[#E6E8EC]">
          {label}
        </label>
        <span className="font-mono text-[10.5px] text-[#7B8494]">
          default {formatPrefLength(defaultValue)}
        </span>
      </div>
      {description && (
        <p className="text-[11px] leading-snug text-[#9AA2B1]">{description}</p>
      )}
      {presets && presets.length > 0 && (
        <div className="grid grid-cols-3 gap-1.5">
          {presets.map((preset) => {
            const selected = Math.abs(value - preset.value) < 1e-5;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  onCommit(preset.value);
                  setDraft(formatPrefLength(preset.value));
                  setError(null);
                }}
                className={`cursor-pointer rounded px-2 py-1 font-mono text-xs font-medium transition-colors ${
                  selected
                    ? 'bg-[#E08E45] text-[#181B20] shadow-sm'
                    : 'bg-[#181B20] text-[#E6E8EC] ring-1 ring-[#2E3440] hover:ring-[#E08E45]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      )}
      <input
        id={id}
        type="text"
        data-testid={testId}
        value={draft}
        onFocus={() => setFocused(true)}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          validateAndCommit(next, false);
        }}
        onBlur={() => {
          setFocused(false);
          validateAndCommit(draft, true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (validateAndCommit(draft, true)) {
              e.currentTarget.blur();
            }
          } else if (e.key === 'Escape') {
            setDraft(formatPrefLength(value));
            setError(null);
          }
        }}
        className={`w-full rounded bg-[#181B20] px-2.5 py-1.5 font-mono text-xs text-[#E6E8EC] ring-1 transition-colors focus:outline-none ${
          error ? 'ring-rose-500' : 'ring-[#2E3440] focus:ring-[#E08E45]'
        }`}
      />
      {error && (
        <p className="text-[11px] leading-tight text-rose-400">{error}</p>
      )}
    </div>
  );
}

interface DegreePrefInputProps {
  id: string;
  label: string;
  description?: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  testId: string;
  resetNonce: number;
  onCommit: (value: number) => void;
}

function DegreePrefInput({
  id,
  label,
  description,
  value,
  defaultValue,
  min,
  max,
  testId,
  resetNonce,
  onCommit,
}: DegreePrefInputProps) {
  const [draft, setDraft] = useState(() => formatPrefDegrees(value));
  const [focused, setFocused] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!focused) {
      setDraft(formatPrefDegrees(value));
      setError(null);
    }
  }, [value, focused]);

  useEffect(() => {
    setDraft(formatPrefDegrees(value));
    setError(null);
  }, [resetNonce]);

  const validateAndCommit = (raw: string, formatOnValid: boolean) => {
    const res = parseDegreeInput(raw, min, max);
    if (!res.ok) {
      setError(res.error);
      return false;
    }
    setError(null);
    if (Math.abs(res.value - value) > 1e-9) {
      onCommit(res.value);
    }
    if (formatOnValid) {
      setDraft(formatPrefDegrees(res.value));
    }
    return true;
  };

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-[#2E3440] bg-[#20242B]/75 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-[#E6E8EC]">
          {label}
        </label>
        <span className="font-mono text-[10.5px] text-[#7B8494]">
          default {defaultValue}°
        </span>
      </div>
      {description && (
        <p className="text-[11px] leading-snug text-[#9AA2B1]">{description}</p>
      )}
      <div className="relative">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          data-testid={testId}
          value={draft}
          onFocus={() => setFocused(true)}
          onChange={(e) => {
            const next = e.target.value;
            setDraft(next);
            validateAndCommit(next, false);
          }}
          onBlur={() => {
            setFocused(false);
            validateAndCommit(draft, true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (validateAndCommit(draft, true)) {
                e.currentTarget.blur();
              }
            } else if (e.key === 'Escape') {
              setDraft(formatPrefDegrees(value));
              setError(null);
            }
          }}
          className={`w-full rounded bg-[#181B20] py-1.5 pr-7 pl-2.5 font-mono text-xs text-[#E6E8EC] ring-1 transition-colors focus:outline-none ${
            error ? 'ring-rose-500' : 'ring-[#2E3440] focus:ring-[#E08E45]'
          }`}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 font-mono text-xs text-[#7B8494]"
        >
          °
        </span>
      </div>
      {error && (
        <p className="text-[11px] leading-tight text-rose-400">{error}</p>
      )}
    </div>
  );
}

export function PreferencesModal({ open, onClose }: PreferencesModalProps) {
  const kerf = useProjectStore((s) => s.settings.kerf);
  const shopPreferences = useProjectStore((s) => s.shopPreferences);
  const setKerf = useProjectStore((s) => s.setKerf);
  const updateShopPreferences = useProjectStore((s) => s.updateShopPreferences);
  const resetShopPreferences = useProjectStore((s) => s.resetShopPreferences);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [resetNonce, setResetNonce] = useState(0);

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

  const commitPref = <K extends keyof ShopPreferences>(
    key: K,
    value: ShopPreferences[K],
  ) => {
    updateShopPreferences({ [key]: value } as Partial<ShopPreferences>);
  };

  const handleResetDefaults = () => {
    resetShopPreferences();
    setResetNonce((n) => n + 1);
  };

  return (
    <div
      data-testid="preferences-backdrop"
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
        aria-label="Preferences"
        data-testid="preferences-modal"
        tabIndex={-1}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#2E3440] bg-[#181B20] text-[#E6E8EC] shadow-2xl focus:outline-none"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#2E3440] bg-[#20242B] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[#E08E45]/40 bg-[#E08E45]/15 text-[#E08E45]"
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none">
                <path
                  d="M10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
                <path
                  d="M16.2 10c0-.4-.03-.8-.1-1.18l1.6-1.24-1.5-2.6-1.9.76a6.4 6.4 0 0 0-2.04-1.18L11.96 2.5h-3.9l-.3 2.06a6.4 6.4 0 0 0-2.04 1.18l-1.9-.76-1.5 2.6 1.6 1.24c-.07.38-.1.78-.1 1.18s.03.8.1 1.18l-1.6 1.24 1.5 2.6 1.9-.76c.6.5 1.3.9 2.04 1.18l.3 2.06h3.9l.3-2.06c.74-.28 1.44-.68 2.04-1.18l1.9.76 1.5-2.6-1.6-1.24c.07-.38.1-.78.1-1.18Z"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#E6E8EC]">
                Preferences
              </h2>
              <p className="text-[11px] text-[#9AA2B1]">
                Imperial inches · Project blade kerf &amp; shop tool limits
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close preferences"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#2E3440] bg-[#181B20] text-base leading-none text-[#9AA2B1] transition-colors hover:border-[#E08E45] hover:text-[#E6E8EC]"
          >
            ×
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Section 1: Project Settings */}
          <section>
            <div className="mb-2.5 flex items-baseline justify-between gap-2">
              <h3 className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
                <span>Project Settings</span>
              </h3>
              <span className="text-[11px] text-[#7B8494]">
                Saved with this project
              </span>
            </div>

            <LengthPrefInput
              id="pref-kerf-input"
              label="Saw Blade Kerf"
              description="Material removed per cut in this project (deducted from remainder in Cut Editor and Cut List)."
              value={kerf}
              defaultValue={DEFAULT_SHOP_PREFERENCES.defaultKerf}
              min={0.01}
              max={1.0}
              presets={KERF_PRESETS}
              testId="pref-kerf-input"
              resetNonce={0}
              onCommit={(val) => setKerf(val)}
            />
          </section>

          {/* Section 2: Shop Tool Limits */}
          <section>
            <div className="mb-2.5 flex items-baseline justify-between gap-2">
              <h3 className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[#E08E45] uppercase">
                <span>Shop Tool Limits</span>
              </h3>
              <span className="text-[11px] text-[#7B8494]">
                Saved in this browser for all projects
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <LengthPrefInput
                  id="pref-default-kerf"
                  label="Default Kerf (New Projects)"
                  description="Starting saw blade kerf applied when creating a new blank project."
                  value={shopPreferences.defaultKerf}
                  defaultValue={DEFAULT_SHOP_PREFERENCES.defaultKerf}
                  min={0.01}
                  max={1.0}
                  presets={KERF_PRESETS}
                  testId="pref-default-kerf"
                  resetNonce={resetNonce}
                  onCommit={(val) => commitPref('defaultKerf', val)}
                />
              </div>

              <DegreePrefInput
                id="pref-miter-max"
                label="Max Miter Angle"
                description="Miter saw stop limit before warning."
                value={shopPreferences.miterStopMaxDeg}
                defaultValue={DEFAULT_SHOP_PREFERENCES.miterStopMaxDeg}
                min={1}
                max={89}
                testId="pref-miter-max"
                resetNonce={resetNonce}
                onCommit={(val) => commitPref('miterStopMaxDeg', val)}
              />

              <DegreePrefInput
                id="pref-bevel-max"
                label="Max Bevel Angle"
                description="Saw blade tilt limit before warning."
                value={shopPreferences.bevelStopMaxDeg}
                defaultValue={DEFAULT_SHOP_PREFERENCES.bevelStopMaxDeg}
                min={1}
                max={89}
                testId="pref-bevel-max"
                resetNonce={resetNonce}
                onCommit={(val) => commitPref('bevelStopMaxDeg', val)}
              />

              <LengthPrefInput
                id="pref-miter-saw-width"
                label="Max Miter Saw Crosscut Width"
                description="Widest angled crosscut span before warning."
                value={shopPreferences.miterSawWidthCap}
                defaultValue={DEFAULT_SHOP_PREFERENCES.miterSawWidthCap}
                min={1}
                max={48}
                testId="pref-miter-saw-width"
                resetNonce={resetNonce}
                onCommit={(val) => commitPref('miterSawWidthCap', val)}
              />

              <LengthPrefInput
                id="pref-router-depth"
                label="Max Router Cut Depth"
                description="Deepest stopped dado/groove/pocket before warning."
                value={shopPreferences.routerDepthCap}
                defaultValue={DEFAULT_SHOP_PREFERENCES.routerDepthCap}
                min={0.125}
                max={12}
                testId="pref-router-depth"
                resetNonce={resetNonce}
                onCommit={(val) => commitPref('routerDepthCap', val)}
              />

              <LengthPrefInput
                id="pref-blade-depth-square"
                label="Max Blade Depth (Square)"
                description="Single-pass 90° vertical cut capacity."
                value={shopPreferences.bladeDepthSquareCap}
                defaultValue={DEFAULT_SHOP_PREFERENCES.bladeDepthSquareCap}
                min={0.25}
                max={24}
                testId="pref-blade-depth-square"
                resetNonce={resetNonce}
                onCommit={(val) => commitPref('bladeDepthSquareCap', val)}
              />

              <LengthPrefInput
                id="pref-blade-depth-bevel"
                label="Max Blade Depth (Bevel)"
                description="Single-pass tilted-blade vertical cut capacity."
                value={shopPreferences.bladeDepthBevelCap}
                defaultValue={DEFAULT_SHOP_PREFERENCES.bladeDepthBevelCap}
                min={0.25}
                max={24}
                testId="pref-blade-depth-bevel"
                resetNonce={resetNonce}
                onCommit={(val) => commitPref('bladeDepthBevelCap', val)}
              />

              <LengthPrefInput
                id="pref-tiny-crosscut-square"
                label="Min Safe Crosscut Length (Square)"
                description="Shortest square crosscut before tiny-piece warning."
                value={shopPreferences.tinyCrosscutSquareMin}
                defaultValue={DEFAULT_SHOP_PREFERENCES.tinyCrosscutSquareMin}
                min={0}
                max={24}
                strictPositive={false}
                testId="pref-tiny-crosscut-square"
                resetNonce={resetNonce}
                onCommit={(val) => commitPref('tinyCrosscutSquareMin', val)}
              />

              <LengthPrefInput
                id="pref-tiny-crosscut-angled"
                label="Min Safe Crosscut Length (Angled)"
                description="Shortest miter/bevel crosscut before warning."
                value={shopPreferences.tinyCrosscutAngledMin}
                defaultValue={DEFAULT_SHOP_PREFERENCES.tinyCrosscutAngledMin}
                min={0}
                max={24}
                strictPositive={false}
                testId="pref-tiny-crosscut-angled"
                resetNonce={resetNonce}
                onCommit={(val) => commitPref('tinyCrosscutAngledMin', val)}
              />

              <div className="sm:col-span-2">
                <LengthPrefInput
                  id="pref-thin-rip-sliver"
                  label="Min Safe Rip Width"
                  description="Narrowest rip strip width before thin-sliver warning."
                  value={shopPreferences.thinRipSliverMin}
                  defaultValue={DEFAULT_SHOP_PREFERENCES.thinRipSliverMin}
                  min={0}
                  max={12}
                  strictPositive={false}
                  testId="pref-thin-rip-sliver"
                  resetNonce={resetNonce}
                  onCommit={(val) => commitPref('thinRipSliverMin', val)}
                />
              </div>
            </div>

            <div className="mt-3 flex justify-end">
              <button
                type="button"
                data-testid="pref-reset-defaults"
                onClick={handleResetDefaults}
                className="cursor-pointer rounded-md border border-[#2E3440] bg-[#262B34] px-3 py-1.5 text-xs font-medium text-[#E6E8EC] transition-colors hover:border-[#E08E45] hover:bg-[#2F3642] hover:text-[#F8DFC2]"
              >
                Reset Shop Limits to Defaults
              </button>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-[#2E3440] bg-[#20242B] px-5 py-2.5">
          <span className="text-[11px] text-[#7B8494]">
            Changes apply immediately · Press{' '}
            <kbd className="rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 font-mono text-[10px] text-[#9AA2B1]">
              Esc
            </kbd>{' '}
            to close
          </span>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-md bg-[#E08E45] px-3.5 py-1.5 text-xs font-semibold text-[#181B20] shadow-sm transition-colors hover:bg-[#EA9E59]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
