import { useState } from 'react';
import type { AppMode } from './types';

interface ModeTab {
  id: AppMode;
  label: string;
}

const MODE_TABS: ModeTab[] = [
  { id: 'cut-editor', label: 'Cut Editor' },
  { id: 'assembly', label: 'Assembly' },
  { id: 'cut-list', label: 'Cut List & PDF' },
];

export function App() {
  const [mode, setMode] = useState<AppMode>('cut-editor');

  return (
    <div className="flex h-screen w-screen flex-col bg-[#181B20] text-[#E6E8EC]">
      {/* Persistent Top Bar Shell */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[#2E3440] bg-[#20242B] px-4">
        {/* Left: Brand + File indicator */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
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
          <span className="h-4 w-px bg-[#2E3440]" />
          <span className="rounded bg-[#181B20] px-2.5 py-1 text-xs font-medium text-[#9AA2B1] ring-1 ring-[#2E3440]">
            untitled.knifeline.json
          </span>
        </div>

        {/* Center: Mode Switcher */}
        <nav
          aria-label="Workspace mode"
          className="flex items-center gap-1 rounded-lg bg-[#181B20] p-1 ring-1 ring-[#2E3440]"
        >
          {MODE_TABS.map((tab) => {
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={`cursor-pointer rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#E08E45] text-[#181B20] shadow-sm'
                    : 'text-[#9AA2B1] hover:bg-[#262B34] hover:text-[#E6E8EC]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Right: Units & Kerf indicator */}
        <div className="flex items-center gap-2">
          <div className="rounded-md bg-[#181B20] px-3 py-1 text-xs text-[#9AA2B1] ring-1 ring-[#2E3440]">
            Imperial (in) · Kerf 1/8&quot;
          </div>
        </div>
      </header>

      {/* Main Workspace Area */}
      <main className="relative flex-1 overflow-hidden">
        {mode === 'cut-editor' && (
          <section
            aria-label="Cut Editor"
            className="flex h-full w-full items-center justify-center p-6"
          >
            <div className="max-w-md rounded-lg border border-[#2E3440] bg-[#20242B] p-6 text-center">
              <h1 className="text-sm font-semibold text-[#E08E45]">Cut Editor</h1>
              <p className="mt-2 text-xs text-[#9AA2B1]">
                Textual Cut DSL editor and 3D exploded stock preview will mount here.
              </p>
            </div>
          </section>
        )}

        {mode === 'assembly' && (
          <section
            aria-label="Assembly"
            className="flex h-full w-full items-center justify-center p-6"
          >
            <div className="max-w-md rounded-lg border border-[#2E3440] bg-[#20242B] p-6 text-center">
              <h1 className="text-sm font-semibold text-[#E08E45]">3D Assembly</h1>
              <p className="mt-2 text-xs text-[#9AA2B1]">
                Parts Library, interactive 3D viewport, and Inspector will mount here.
              </p>
            </div>
          </section>
        )}

        {mode === 'cut-list' && (
          <section
            aria-label="Cut List & PDF"
            className="flex h-full w-full items-center justify-center p-6"
          >
            <div className="max-w-md rounded-lg border border-[#2E3440] bg-[#20242B] p-6 text-center">
              <h1 className="text-sm font-semibold text-[#E08E45]">Cut List &amp; PDF</h1>
              <p className="mt-2 text-xs text-[#9AA2B1]">
                1D board cutting diagrams, shopping list BOM, and live PDF preview will mount here.
              </p>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

export default App;
