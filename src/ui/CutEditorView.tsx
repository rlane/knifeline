import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  lintGutter,
  setDiagnostics,
  type Diagnostic as CmDiagnostic,
} from '@codemirror/lint';
import { EditorState, Prec } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import {
  formatAngle,
  formatInches,
  formatLengthWithDecimal,
} from '../dsl/units';
import { useProjectStore } from '../store/projectStore';
import type {
  ConvexPart,
  CutMeta,
  CutPlaneMeta,
  Diagnostic,
  DiagnosticCategory,
} from '../types';
import {
  CutPreviewScene,
  type SelectedPartInfo,
} from '../viewport/CutPreviewScene';
import { DslHelpModal } from './DslHelpModal';

const PRIMARY_KEYWORDS = new Set([
  'stock',
  'select',
  'roll',
  'trim',
  'crosscut',
  'rip',
  'dado',
  'groove',
  'cutout',
]);
const MODIFIER_KEYWORDS = new Set([
  'from',
  'left',
  'right',
  'front',
  'back',
  'miter',
  'bevel',
  'as',
  'width',
  'depth',
  'size',
]);

const cutDslLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;

    // Comment
    if (stream.peek() === '#') {
      stream.skipToEnd();
      return 'comment';
    }

    // Separator and grouping punctuation
    if (stream.match(/^[,()]/)) return 'punctuation';

    // Lumber stock profiles: 2x4, 1x6, 1.25"x4.5"
    if (
      stream.match(
        /^\d+(?:\.\d+)?(?:"|in)?x\d+(?:\.\d+)?(?:"|in)?(?=\s|$|#)/i,
      )
    ) {
      return 'typeName';
    }

    // Feet-inches with hyphen (no spaces around `-`): 8'-6", 8'-4 1/2"
    if (
      stream.match(
        /^\d+(?:\.\d*)?'-\d+(?:-\d+\/\d+|\/\d+|\.\d*)?(?:"|in\b)?(?=$|[\s,()#+\-*/])/i,
      )
    ) {
      return 'number';
    }

    // Measurements, mixed hyphenated numbers, fractions, feet/inches, and angles
    if (
      stream.match(
        /^(?:\d+(?:-\d+\/\d+|\/\d+|\.\d*)?|\.\d+)(?:['"°]|[ \t]*deg\b|in\b)?(?=$|[\s,()#+\-*/])/i,
      )
    ) {
      return 'number';
    }

    // Assignment and arithmetic operators
    if (stream.match(/^[=+\-*/]/)) return 'operator';

    // Variable assignment target (`name = ...`)
    if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*(?=\s*=)/)) {
      const word = stream.current();
      const lower = word.toLowerCase();
      if (PRIMARY_KEYWORDS.has(lower)) return 'keyword';
      if (MODIFIER_KEYWORDS.has(lower)) return 'propertyName';
      return 'def';
    }

    // Keywords, modifiers, discarded names (`_`, `_offcut`), and part/variable identifiers
    if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*/)) {
      const word = stream.current();
      const lower = word.toLowerCase();
      if (PRIMARY_KEYWORDS.has(lower)) return 'keyword';
      if (MODIFIER_KEYWORDS.has(lower)) return 'propertyName';
      if (word === '_' || word.startsWith('_')) return 'meta';
      return 'variableName';
    }

    stream.next();
    return null;
  },
});

const cutDslHighlightStyle = HighlightStyle.define([
  { tag: tags.comment, color: '#6A7485', fontStyle: 'italic' },
  { tag: tags.keyword, color: '#E08E45', fontWeight: '600' },
  { tag: tags.propertyName, color: '#D9B07E' },
  { tag: tags.typeName, color: '#7DD3FC', fontWeight: '500' },
  { tag: tags.number, color: '#F2C97D' },
  { tag: tags.meta, color: '#7B8494' },
  { tag: tags.definition(tags.variableName), color: '#93C5FD', fontWeight: '500' },
  { tag: tags.variableName, color: '#E6E8EC' },
  { tag: tags.operator, color: '#D9B07E', fontWeight: '600' },
  { tag: tags.punctuation, color: '#9AA2B1' },
]);

const cutEditorTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: '#181B20',
      color: '#E6E8EC',
      fontSize: '13px',
      fontFamily:
        'ui-monospace, "SFMono-Regular", "JetBrains Mono", Menlo, Monaco, Consolas, monospace',
    },
    '.cm-scroller': {
      overflow: 'auto',
      lineHeight: '1.65',
      paddingTop: '10px',
      paddingBottom: '12px',
    },
    '.cm-content': {
      caretColor: '#E08E45',
      padding: '0 12px 0 4px',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#E08E45',
      borderLeftWidth: '2px',
    },
    '.cm-gutters': {
      backgroundColor: '#181B20',
      color: '#586274',
      borderRight: '1px solid #242933',
      paddingRight: '4px',
      userSelect: 'none',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 8px 0 12px',
      minWidth: '36px',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(224, 142, 69, 0.10)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(224, 142, 69, 0.14)',
      color: '#E08E45',
      boxShadow: 'inset 2px 0 0 #E08E45',
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
      {
        backgroundColor: 'rgba(224, 142, 69, 0.25)',
      },
    '&.cm-focused': {
      outline: 'none',
    },
    '.cm-lintRange-error': {
      backgroundImage: 'none',
      textDecoration: 'underline wavy #F43F5E',
      textUnderlineOffset: '3px',
    },
    '.cm-lintRange-warning': {
      backgroundImage: 'none',
      textDecoration: 'underline wavy #EAB308',
      textUnderlineOffset: '3px',
    },
    '.cm-lintRange-info': {
      backgroundImage: 'none',
      textDecoration: 'underline dotted #38BDF8',
      textUnderlineOffset: '3px',
    },
    '.cm-gutter-lint': {
      width: '14px',
    },
    '.cm-gutter-lint .cm-gutterElement': {
      padding: '0 2px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    },
    '.cm-tooltip.cm-tooltip-lint': {
      backgroundColor: '#20242B',
      border: '1px solid #2E3440',
      borderRadius: '6px',
      color: '#E6E8EC',
      boxShadow: '0 10px 24px rgba(0, 0, 0, 0.45)',
      maxWidth: '380px',
    },
    '.cm-diagnostic-error': {
      borderLeft: '3px solid #F43F5E',
      padding: '6px 10px',
      fontSize: '12px',
    },
    '.cm-diagnostic-warning': {
      borderLeft: '3px solid #EAB308',
      padding: '6px 10px',
      fontSize: '12px',
    },
    '.cm-diagnostic-info': {
      borderLeft: '3px solid #38BDF8',
      padding: '6px 10px',
      fontSize: '12px',
    },
    '.cm-diagnosticAction': {
      backgroundColor: '#262B34',
      color: '#D9B07E',
      border: '1px solid #3A4252',
      borderRadius: '4px',
      padding: '2px 7px',
      fontSize: '11px',
      marginLeft: '0',
      marginTop: '6px',
      cursor: 'pointer',
    },
    '.cm-diagnosticAction:hover': {
      borderColor: '#E08E45',
      color: '#F8DFC2',
    },
  },
  { dark: true },
);

function formatSingleAngleCut(meta: CutMeta): string | null {
  const parts: string[] = [];
  if (Math.abs(meta.miterDeg) > 1e-6) {
    parts.push(`${formatAngle(meta.miterDeg)} miter`);
  }
  if (Math.abs(meta.bevelDeg) > 1e-6) {
    parts.push(`${formatAngle(meta.bevelDeg)} bevel`);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Concisely summarizes non-square end cuts on a part for Resulting Parts tray chips.
 * Examples: "15° miter", "45° / -45° miter", "30° bevel", or null if all cuts are square.
 */
function summarizePartEndCuts(part: ConvexPart): string | null {
  let leftCut: CutMeta | null = null;
  let rightCut: CutMeta | null = null;
  let bestLeftX = -0.1;
  let bestRightX = 0.1;

  for (const face of part.faces) {
    if (face.origin !== 'cut' || !face.cutMeta) continue;
    if (
      face.cutMeta.kind === 'dado' ||
      face.cutMeta.kind === 'groove' ||
      face.cutMeta.kind === 'cutout'
    ) {
      continue;
    }
    if (face.normal.x < bestLeftX) {
      bestLeftX = face.normal.x;
      leftCut = face.cutMeta;
    } else if (face.normal.x > bestRightX) {
      bestRightX = face.normal.x;
      rightCut = face.cutMeta;
    }
  }

  const endLabels: string[] = [];
  const leftLabel = leftCut ? formatSingleAngleCut(leftCut) : null;
  const rightLabel = rightCut ? formatSingleAngleCut(rightCut) : null;

  if (leftLabel) endLabels.push(leftLabel);
  if (rightLabel && rightLabel !== leftLabel) endLabels.push(rightLabel);

  if (endLabels.length > 0) {
    // Collapse two pure miters into e.g. "45° / -45° miter" for readability
    if (
      endLabels.length === 2 &&
      leftCut &&
      rightCut &&
      Math.abs(leftCut.bevelDeg) <= 1e-6 &&
      Math.abs(rightCut.bevelDeg) <= 1e-6 &&
      Math.abs(leftCut.miterDeg) > 1e-6 &&
      Math.abs(rightCut.miterDeg) > 1e-6
    ) {
      return `${formatAngle(leftCut.miterDeg)} / ${formatAngle(rightCut.miterDeg)} miter`;
    }
    return endLabels.join(' / ');
  }

  // Fallback: check any angled rip bevel cut face
  for (const face of part.faces) {
    if (face.origin === 'cut' && face.cutMeta) {
      if (
        face.cutMeta.kind === 'dado' ||
        face.cutMeta.kind === 'groove' ||
        face.cutMeta.kind === 'cutout'
      ) {
        continue;
      }
      const label = formatSingleAngleCut(face.cutMeta);
      if (label) return label;
    }
  }

  return null;
}

function formatOffcutDisplayName(part: ConvexPart): string {
  if (!part.discarded) return part.id;
  if (part.id.startsWith('__trim_')) return 'trim offcut';
  if (part.id.startsWith('__stock_')) return 'stock';
  if (part.id.startsWith('__')) return 'offcut';
  const hashIdx = part.id.indexOf('#L');
  return hashIdx !== -1 ? part.id.slice(0, hashIdx) : part.id;
}

function formatCutPlaneCallout(plane: CutPlaneMeta): string {
  const detail =
    plane.label ??
    `${formatInches(plane.measuredDistance)}${
      Math.abs(plane.miterDeg) > 1e-6
        ? ` · ${formatAngle(plane.miterDeg)} miter`
        : ''
    }${
      Math.abs(plane.bevelDeg) > 1e-6
        ? ` · ${formatAngle(plane.bevelDeg)} bevel`
        : ''
    }`;
  return `Line ${plane.lineNumber}: ${plane.kind} ${detail}`;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(
    target.closest('[contenteditable="true"], .cm-editor, .cm-content'),
  );
}

function hasOpenModal(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('[aria-modal="true"]'));
}

function hasOpenDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector('[aria-modal="true"], [role="dialog"]'),
  );
}

function getDiagnosticCategoryMeta(
  category: DiagnosticCategory | undefined,
  severity: Diagnostic['severity'],
): { label: string; badgeClass: string; colorHex: string; bgHex: string } {
  switch (category) {
    case 'safety':
      return {
        label: 'SAFETY',
        badgeClass: 'border-amber-400/50 bg-amber-500/20 text-amber-200',
        colorHex: '#FCD34D',
        bgHex: 'rgba(245, 158, 11, 0.18)',
      };
    case 'tool-capacity':
      return {
        label: 'TOOL LIMIT',
        badgeClass: 'border-orange-400/50 bg-orange-500/18 text-orange-200',
        colorHex: '#FDBA74',
        bgHex: 'rgba(249, 115, 22, 0.18)',
      };
    case 'structural':
      return {
        label: 'STRUCTURAL',
        badgeClass: 'border-yellow-400/50 bg-yellow-500/18 text-yellow-200',
        colorHex: '#FDE047',
        bgHex: 'rgba(234, 179, 8, 0.16)',
      };
    case 'practice':
      return {
        label: 'SHOP TIP',
        badgeClass: 'border-sky-400/50 bg-sky-500/18 text-sky-200',
        colorHex: '#7DD3FC',
        bgHex: 'rgba(56, 189, 248, 0.16)',
      };
    case 'geometry':
      return {
        label: 'GEOMETRY',
        badgeClass: 'border-amber-400/50 bg-amber-500/15 text-amber-200',
        colorHex: '#FCD34D',
        bgHex: 'rgba(245, 158, 11, 0.15)',
      };
    case 'syntax':
      return {
        label: 'SYNTAX',
        badgeClass: 'border-rose-400/50 bg-rose-500/20 text-rose-200',
        colorHex: '#FDA4AF',
        bgHex: 'rgba(244, 63, 94, 0.18)',
      };
    default:
      if (severity === 'info') {
        return {
          label: 'SHOP TIP',
          badgeClass: 'border-sky-400/50 bg-sky-500/18 text-sky-200',
          colorHex: '#7DD3FC',
          bgHex: 'rgba(56, 189, 248, 0.16)',
        };
      }
      if (severity === 'warning') {
        return {
          label: 'WARNING',
          badgeClass: 'border-amber-400/50 bg-amber-500/20 text-amber-200',
          colorHex: '#FCD34D',
          bgHex: 'rgba(245, 158, 11, 0.18)',
        };
      }
      return {
        label: 'ERROR',
        badgeClass: 'border-rose-400/50 bg-rose-500/20 text-rose-200',
        colorHex: '#FDA4AF',
        bgHex: 'rgba(244, 63, 94, 0.18)',
      };
  }
}

function buildDiagnosticTooltipDom(diag: Diagnostic): HTMLElement {
  const root = document.createElement('div');
  root.style.display = 'flex';
  root.style.flexDirection = 'column';
  root.style.gap = '4px';
  root.style.lineHeight = '1.45';

  const header = document.createElement('div');
  header.style.display = 'flex';
  header.style.alignItems = 'center';
  header.style.gap = '6px';

  const meta = getDiagnosticCategoryMeta(diag.category, diag.severity);
  const badge = document.createElement('span');
  badge.textContent = meta.label;
  badge.style.fontSize = '10px';
  badge.style.fontWeight = '700';
  badge.style.letterSpacing = '0.04em';
  badge.style.padding = '1px 5px';
  badge.style.borderRadius = '4px';
  badge.style.color = meta.colorHex;
  badge.style.backgroundColor = meta.bgHex;
  header.appendChild(badge);

  if (diag.code) {
    const codeEl = document.createElement('span');
    codeEl.textContent = diag.code;
    codeEl.style.fontSize = '10px';
    codeEl.style.fontFamily = 'ui-monospace, monospace';
    codeEl.style.color = '#7B8494';
    header.appendChild(codeEl);
  }
  root.appendChild(header);

  const msgEl = document.createElement('div');
  msgEl.textContent = diag.message;
  msgEl.style.color = '#E6E8EC';
  root.appendChild(msgEl);

  if (diag.suggestion) {
    const fixEl = document.createElement('div');
    fixEl.style.paddingLeft = '8px';
    fixEl.style.borderLeft = '2px solid #3A4252';
    fixEl.style.color = '#B0B7C5';
    fixEl.style.fontSize = '11.5px';

    const fixLabel = document.createElement('strong');
    fixLabel.textContent = 'Fix: ';
    fixLabel.style.color = '#F2C97D';
    fixEl.appendChild(fixLabel);
    fixEl.appendChild(document.createTextNode(diag.suggestion));
    root.appendChild(fixEl);
  }

  return root;
}

export function CutEditorView() {
  const cutScript = useProjectStore((s) => s.cutScript);
  const evaluation = useProjectStore((s) => s.evaluation);
  const mutedLintRules = useProjectStore((s) => s.settings.mutedLintRules);
  const drawingVariables = useProjectStore((s) => s.drawingVariables);
  const drawingSolveStatus = useProjectStore((s) => s.drawingSolve.status);
  const activeCursorLine = useProjectStore((s) => s.activeCursorLine);
  const cutPreviewExploded = useProjectStore((s) => s.cutPreviewExploded);

  const setActiveCursorLine = useProjectStore((s) => s.setActiveCursorLine);
  const setCutPreviewExploded = useProjectStore((s) => s.setCutPreviewExploded);
  const muteLintRule = useProjectStore((s) => s.muteLintRule);
  const unmuteAllLintRules = useProjectStore((s) => s.unmuteAllLintRules);

  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [warningsExpanded, setWarningsExpanded] = useState(false);
  const closeHelp = useCallback(() => setHelpOpen(false), []);

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const viewportHostRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<CutPreviewScene | null>(null);
  const lastCursorLineRef = useRef<number>(activeCursorLine);

  const jumpToLine = useCallback((lineNumber: number, focusEditor: boolean) => {
    const view = editorViewRef.current;
    if (!view) return;
    const clamped = Math.min(Math.max(1, lineNumber), view.state.doc.lines);
    const line = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: 'nearest' }),
    });
    if (focusEditor) {
      view.focus();
    }
  }, []);

  const insertDrawingVariable = useCallback((varName: string) => {
    const view = editorViewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from, to, insert: varName },
      selection: { anchor: from + varName.length },
      scrollIntoView: true,
    });
    view.focus();
  }, []);

  // Mount CodeMirror 6 once
  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) return;

    const initialScript = useProjectStore.getState().cutScript;

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const nextText = update.state.doc.toString();
        if (nextText !== useProjectStore.getState().cutScript) {
          useProjectStore.getState().setCutScript(nextText);
        }
      }
      if (update.selectionSet || update.docChanged) {
        const lineNum = update.state.doc.lineAt(
          update.state.selection.main.head,
        ).number;
        if (lineNum !== lastCursorLineRef.current) {
          lastCursorLineRef.current = lineNum;
          useProjectStore.getState().setActiveCursorLine(lineNum);
        }
      }
    });

    const state = EditorState.create({
      doc: initialScript,
      extensions: [
        lineNumbers(),
        lintGutter(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        Prec.highest(
          keymap.of([
            {
              key: 'Escape',
              run: (view) => {
                if (hasOpenDialog()) return false;
                view.contentDOM.blur();
                return true;
              },
            },
          ]),
        ),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        cutDslLanguage,
        syntaxHighlighting(cutDslHighlightStyle),
        cutEditorTheme,
        updateListener,
      ],
    });

    const view = new EditorView({
      state,
      parent: host,
    });
    editorViewRef.current = view;

    const initialLine = view.state.doc.lineAt(
      view.state.selection.main.head,
    ).number;
    lastCursorLineRef.current = initialLine;
    setActiveCursorLine(initialLine);

    return () => {
      view.destroy();
      editorViewRef.current = null;
    };
  }, [setActiveCursorLine]);

  // Sync external store script changes (e.g. Open / Reset Project) into CodeMirror
  useEffect(() => {
    const view = editorViewRef.current;
    if (!view) return;
    const currentText = view.state.doc.toString();
    if (cutScript !== currentText) {
      view.dispatch({
        changes: { from: 0, to: currentText.length, insert: cutScript },
      });
    }
  }, [cutScript]);

  // Sync evaluator diagnostics into CodeMirror inline lint markers & tooltips
  useEffect(() => {
    const view = editorViewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    const cmDiagnostics: CmDiagnostic[] = evaluation.diagnostics.map((diag) => {
      const clampedLine = Math.min(Math.max(1, diag.lineNumber), doc.lines);
      const line = doc.line(clampedLine);
      const leadingWs = line.text.length - line.text.trimStart().length;
      const from = line.from + Math.min(leadingWs, line.length);
      const to = Math.max(from, line.to);
      const cmDiag: CmDiagnostic = {
        from,
        to,
        severity: diag.severity,
        message: diag.suggestion
          ? `${diag.message} Fix: ${diag.suggestion}`
          : diag.message,
        renderMessage: () => buildDiagnosticTooltipDom(diag),
      };
      if (diag.code) {
        const ruleCode = diag.code;
        cmDiag.actions = [
          {
            name: 'Mute rule',
            apply: () => {
              useProjectStore.getState().muteLintRule(ruleCode);
            },
          },
        ];
      }
      return cmDiag;
    });
    view.dispatch(setDiagnostics(view.state, cmDiagnostics));
  }, [evaluation.diagnostics]);

  // Mount Three.js CutPreviewScene once
  useEffect(() => {
    const host = viewportHostRef.current;
    if (!host) return;

    const scene = new CutPreviewScene({
      container: host,
      onSelectPart: (partId: string | null, info: SelectedPartInfo | null) => {
        setSelectedPartId(partId);
        if (info?.cutLine !== undefined) {
          jumpToLine(info.cutLine, false);
        }
      },
    });
    sceneRef.current = scene;

    const {
      evaluation: initialEval,
      activeCursorLine: initialLine,
      cutPreviewExploded: initialExploded,
    } = useProjectStore.getState();
    scene.update(initialEval, initialLine, initialExploded, null);

    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
  }, [jumpToLine]);

  // Partition preview parts into kept named parts and discarded/offcut pieces
  const { keptParts, offcutParts } = useMemo(() => {
    const kept: ConvexPart[] = [];
    const offcuts: ConvexPart[] = [];
    for (const part of evaluation.previewParts) {
      if (part.discarded) {
        offcuts.push(part);
      } else {
        kept.push(part);
      }
    }
    return { keptParts: kept, offcutParts: offcuts };
  }, [evaluation.previewParts]);

  // Resolve currently selected part against the latest evaluation
  const selectedPart = useMemo(() => {
    if (!selectedPartId) return null;
    return (
      evaluation.previewParts.find((part) => part.id === selectedPartId) ?? null
    );
  }, [evaluation.previewParts, selectedPartId]);

  const effectiveSelectedId = selectedPart ? selectedPart.id : null;

  // Sync Three.js viewport whenever evaluation, cursor line, exploded toggle, or selection changes
  useEffect(() => {
    sceneRef.current?.update(
      evaluation,
      activeCursorLine,
      cutPreviewExploded,
      effectiveSelectedId,
    );
  }, [evaluation, activeCursorLine, cutPreviewExploded, effectiveSelectedId]);

  // Camera view shortcuts (0=Home, 1=Top, 2=Front, 3=Right) and ? help toggle
  // outside text inputs / CodeMirror / modals
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        hasOpenModal() ||
        isEditableTarget(event.target) ||
        isEditableTarget(document.activeElement)
      ) {
        return;
      }

      if (event.key === '?') {
        event.preventDefault();
        setHelpOpen(true);
        return;
      }

      switch (event.key) {
        case '0':
          event.preventDefault();
          sceneRef.current?.resetView();
          break;
        case '1':
          event.preventDefault();
          sceneRef.current?.setCameraPreset('top');
          break;
        case '2':
          event.preventDefault();
          sceneRef.current?.setCameraPreset('front');
          break;
        case '3':
          event.preventDefault();
          sceneRef.current?.setCameraPreset('right');
          break;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Partition diagnostics into hard errors vs collapsible shop warnings & tips
  const { errorDiagnostics, warningCount, infoCount, advisoryDiagnostics } =
    useMemo(() => {
      const errors: Diagnostic[] = [];
      const advisory: Diagnostic[] = [];
      let wCount = 0;
      let iCount = 0;
      for (const diag of evaluation.diagnostics) {
        if (diag.severity === 'error') {
          errors.push(diag);
        } else {
          advisory.push(diag);
          if (diag.severity === 'warning') wCount++;
          else iCount++;
        }
      }
      return {
        errorDiagnostics: errors,
        warningCount: wCount,
        infoCount: iCount,
        advisoryDiagnostics: advisory,
      };
    }, [evaluation.diagnostics]);

  const mutedCount = mutedLintRules?.length ?? 0;

  const activeCutPlane = useMemo(() => {
    return (
      evaluation.cutPlanes.find((cp) => cp.lineNumber === activeCursorLine) ??
      null
    );
  }, [evaluation.cutPlanes, activeCursorLine]);

  const handleSelectChip = (part: ConvexPart) => {
    setSelectedPartId((prev) => (prev === part.id ? null : part.id));
    if (part.sourceLine !== undefined) {
      jumpToLine(part.sourceLine, false);
    }
  };

  return (
    <section
      aria-label="Cut Editor"
      className="flex h-full w-full overflow-hidden bg-[#181B20] text-[#E6E8EC]"
    >
      {/* Left Pane (~38%): Textual DSL Editor + Diagnostics + Resulting Parts Tray */}
      <div className="flex h-full w-[38%] min-w-[320px] max-w-[560px] shrink-0 flex-col border-r border-[#2E3440] bg-[#181B20]">
        {/* Left Pane Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#2E3440] bg-[#20242B] px-3.5 py-2">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-semibold tracking-tight text-[#E6E8EC]">
              Cut Script
            </h2>
            <span className="rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 font-mono text-[10px] text-[#9AA2B1]">
              DSL
            </span>
          </div>
          <button
            type="button"
            data-testid="dsl-help-button"
            onClick={() => setHelpOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={helpOpen}
            title="Cut DSL Syntax Reference (?)"
            className="flex cursor-pointer items-center gap-1.5 rounded-md border border-[#2E3440] bg-[#181B20] px-2.5 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:border-[#E08E45] hover:bg-[#262B34] hover:text-[#F8DFC2]"
          >
            <span
              aria-hidden="true"
              className="flex h-4 w-4 items-center justify-center rounded-full bg-[#E08E45]/18 font-mono text-[11px] font-bold text-[#E08E45]"
            >
              ?
            </span>
            <span>Syntax Help</span>
          </button>
        </div>

        {/* Linked Drawing Variables Strip (when named Drawing variables exist) */}
        {drawingVariables.length > 0 && (
          <div
            data-testid="cut-editor-drawing-vars"
            className="shrink-0 border-b border-[#2E3440] bg-[#1C2026] px-3.5 py-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <span className="text-[10.5px] font-semibold tracking-wider text-[#9AA2B1] uppercase">
                  Drawing Variables
                </span>
                <span className="rounded bg-[#20242B] px-1.5 py-px font-mono text-[10px] text-[#7B8494]">
                  {drawingVariables.length}
                </span>
              </div>
              {drawingSolveStatus === 'conflicted' ? (
                <span
                  data-testid="cut-editor-drawing-conflict-warning"
                  className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 bg-amber-500/15 px-2 py-px text-[10px] font-semibold text-amber-200"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                  Drawing conflicted — values may be approximate
                </span>
              ) : (
                <span className="text-[10px] text-[#7B8494]">
                  Click to insert at cursor
                </span>
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {drawingVariables.map((v) => {
                const formattedVal =
                  v.unit === 'angle'
                    ? formatAngle(v.value)
                    : formatLengthWithDecimal(v.value, 16, 3).combined;
                return (
                  <button
                    key={v.name}
                    type="button"
                    data-testid={`drawing-var-pill-${v.name}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => insertDrawingVariable(v.name)}
                    title={`Insert "${v.name}" at cursor (${v.unit === 'angle' ? 'angle' : 'length'}${v.driven ? ', Drawing measurement' : ', Drawing constraint'})`}
                    className="inline-flex cursor-pointer items-baseline gap-1 rounded-md border border-[#93C5FD]/35 bg-[#20242B] px-2 py-0.5 font-mono text-[11px] transition-colors hover:border-[#E08E45] hover:bg-[#262B34]"
                  >
                    <span className="font-semibold text-[#93C5FD]">
                      {v.name}
                    </span>
                    <span className="text-[#7B8494]">=</span>
                    <span className="text-[#F2C97D]">{formattedVal}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* CodeMirror 6 DSL Editor */}
        <div
          ref={editorHostRef}
          data-testid="cut-dsl-editor"
          aria-label="Cut DSL Script Editor"
          className="min-h-0 flex-1 overflow-hidden"
        />

        {/* Compact Inline Errors Banner (expanded whenever syntax/geometry errors exist) */}
        {errorDiagnostics.length > 0 && (
          <div
            role="status"
            data-testid="cut-diagnostics-banner"
            className="max-h-32 shrink-0 overflow-y-auto border-t border-rose-500/30 bg-rose-950/35 px-3 py-2"
          >
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-rose-300 uppercase">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-rose-400" />
              <span>
                {errorDiagnostics.length}{' '}
                {errorDiagnostics.length === 1 ? 'Issue' : 'Issues'}
              </span>
            </div>
            <ul className="space-y-1">
              {errorDiagnostics.map((diag, idx) => (
                <li key={`${diag.lineNumber}-${idx}`}>
                  <button
                    type="button"
                    onClick={() => jumpToLine(diag.lineNumber, true)}
                    className="flex w-full cursor-pointer items-baseline gap-2 rounded px-1.5 py-0.5 text-left text-xs text-rose-200 transition-colors hover:bg-rose-500/15"
                  >
                    <span className="shrink-0 font-mono text-[11px] font-semibold text-rose-400">
                      Line {diag.lineNumber}
                    </span>
                    <span className="min-w-0 truncate">{diag.message}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Collapsible Shop Warnings & Tips Bar */}
        {(advisoryDiagnostics.length > 0 || mutedCount > 0) && (
          <div
            data-testid="cut-warnings-bar"
            className={`shrink-0 border-t ${
              warningCount > 0
                ? 'border-amber-500/30 bg-amber-950/30'
                : 'border-sky-500/25 bg-sky-950/25'
            }`}
          >
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11.5px]">
              <div className="flex min-w-0 items-center gap-1.5">
                {advisoryDiagnostics.length > 0 ? (
                  <>
                    <span
                      aria-hidden="true"
                      className={
                        warningCount > 0 ? 'text-amber-400' : 'text-sky-400'
                      }
                    >
                      {warningCount > 0 ? '⚠' : 'ℹ'}
                    </span>
                    <span
                      className={`truncate font-medium ${
                        warningCount > 0 ? 'text-amber-200' : 'text-sky-200'
                      }`}
                    >
                      {[
                        warningCount > 0
                          ? `${warningCount} ${warningCount === 1 ? 'Shop Warning' : 'Shop Warnings'}`
                          : null,
                        infoCount > 0
                          ? `${infoCount} ${infoCount === 1 ? 'Tip' : 'Tips'}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </>
                ) : (
                  <span className="truncate text-[#9AA2B1]">
                    Shop checks
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {mutedCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[#9AA2B1]">
                    <span>Muted ({mutedCount})</span>
                    <span>·</span>
                    <button
                      type="button"
                      data-testid="cut-warnings-reset-muted"
                      onClick={unmuteAllLintRules}
                      className="cursor-pointer font-medium text-amber-300 underline-offset-2 transition-colors hover:text-amber-200 hover:underline"
                    >
                      Reset
                    </button>
                  </span>
                )}
                {advisoryDiagnostics.length > 0 && (
                  <button
                    type="button"
                    data-testid="cut-warnings-toggle"
                    aria-expanded={warningsExpanded}
                    onClick={() => setWarningsExpanded((prev) => !prev)}
                    className="cursor-pointer rounded border border-[#2E3440] bg-[#20242B]/80 px-2 py-0.5 text-[11px] font-medium text-[#E6E8EC] transition-colors hover:border-amber-400/60 hover:text-amber-200"
                  >
                    {warningsExpanded ? 'Hide' : 'Show'}
                  </button>
                )}
              </div>
            </div>

            {warningsExpanded && advisoryDiagnostics.length > 0 && (
              <ul
                data-testid="cut-warnings-list"
                className="max-h-44 space-y-1.5 overflow-y-auto border-t border-[#2E3440]/80 bg-[#181B20]/90 px-3 py-2"
              >
                {advisoryDiagnostics.map((diag, idx) => {
                  const catMeta = getDiagnosticCategoryMeta(
                    diag.category,
                    diag.severity,
                  );
                  return (
                    <li
                      key={`${diag.lineNumber}-${diag.code ?? idx}-${idx}`}
                      className="rounded-md border border-[#2E3440] bg-[#20242B]/85 px-2.5 py-1.5 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => jumpToLine(diag.lineNumber, true)}
                          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left transition-colors hover:text-[#F8DFC2]"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[11px] font-semibold text-[#E08E45]">
                              Line {diag.lineNumber}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-px text-[9.5px] font-semibold tracking-wider uppercase ${catMeta.badgeClass}`}
                            >
                              {catMeta.label}
                            </span>
                            {diag.code && (
                              <span className="font-mono text-[10px] text-[#7B8494]">
                                {diag.code}
                              </span>
                            )}
                          </div>
                          <span className="leading-snug text-[#E6E8EC]">
                            {diag.message}
                          </span>
                          {diag.suggestion && (
                            <span className="border-l-2 border-[#3A4252] pl-2 text-[11px] leading-snug text-[#B0B7C5]">
                              <strong className="font-semibold text-[#F2C97D]">
                                Fix:{' '}
                              </strong>
                              {diag.suggestion}
                            </span>
                          )}
                        </button>
                        {diag.code && (
                          <button
                            type="button"
                            data-testid={`mute-rule-${diag.code}`}
                            onClick={() => muteLintRule(diag.code!)}
                            title={`Mute "${diag.code}" for this project`}
                            className="shrink-0 cursor-pointer rounded border border-[#2E3440] bg-[#181B20] px-1.5 py-0.5 text-[10.5px] font-medium text-[#9AA2B1] transition-colors hover:border-amber-400/60 hover:text-amber-200"
                          >
                            Mute
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {/* Resulting Parts Tray (bottom-left) */}
        <div
          data-testid="resulting-parts-tray"
          className="shrink-0 border-t border-[#2E3440] bg-[#1C2026] px-3.5 py-3"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold tracking-tight text-[#E6E8EC]">
              Resulting Parts ({keptParts.length})
            </h2>
            {keptParts.length > 0 && (
              <span className="text-[11px] text-[#7B8494]">
                Click to inspect
              </span>
            )}
          </div>

          {keptParts.length === 0 ? (
            <p className="mt-2 text-xs text-[#7B8494]">
              No named parts yet. Use{' '}
              <code className="font-mono text-[#D9B07E]">as name</code> on a{' '}
              <code className="font-mono text-[#E08E45]">crosscut</code> or{' '}
              <code className="font-mono text-[#E08E45]">rip</code> to emit
              parts.
            </p>
          ) : (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {keptParts.map((part) => {
                const isSelected = effectiveSelectedId === part.id;
                const endCutSummary = summarizePartEndCuts(part);
                const lengthLabel = formatInches(part.dimensions.length);
                return (
                  <button
                    key={part.id}
                    type="button"
                    data-testid={`part-chip-${part.id}`}
                    onClick={() => handleSelectChip(part)}
                    className={`cursor-pointer rounded-md border px-2.5 py-1 font-mono text-xs transition-colors ${
                      isSelected
                        ? 'border-[#E08E45] bg-[#E08E45]/18 text-[#F8DFC2] shadow-sm'
                        : 'border-[#2E3440] bg-[#20242B] text-[#E6E8EC] hover:border-[#454E5E] hover:bg-[#262B34]'
                    }`}
                  >
                    <span className="font-semibold">{part.id}</span>{' '}
                    <span
                      className={
                        isSelected ? 'text-[#E08E45]' : 'text-[#9AA2B1]'
                      }
                    >
                      ({lengthLabel}
                      {endCutSummary ? ` · ${endCutSummary}` : ''})
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Muted Discarded / Offcut Pieces */}
          {offcutParts.length > 0 && (
            <div className="mt-2.5 border-t border-[#2E3440]/60 pt-2">
              <div className="flex flex-wrap gap-1.5">
                {offcutParts.map((part) => {
                  const isSelected = effectiveSelectedId === part.id;
                  const label = formatOffcutDisplayName(part);
                  const lengthLabel = formatInches(part.dimensions.length);
                  return (
                    <button
                      key={part.id}
                      type="button"
                      onClick={() => handleSelectChip(part)}
                      title="Discarded offcut (excluded from Assembly Parts Library)"
                      className={`cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                        isSelected
                          ? 'border-[#E08E45]/80 bg-[#E08E45]/12 text-[#D9B07E]'
                          : 'border-[#2E3440]/70 bg-[#181B20]/80 text-[#7B8494] hover:border-[#3E4656] hover:text-[#9AA2B1]'
                      }`}
                    >
                      {label} ({lengthLabel})
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right Pane (~62%): 3D Stock Viewport + Floating Controls & Readouts */}
      <div className="relative h-full flex-1 overflow-hidden bg-[#14171C]">
        <div
          ref={viewportHostRef}
          data-testid="cut-preview-viewport"
          className="h-full w-full"
        />

        {/* Top-right Viewport Controls */}
        <div className="pointer-events-none absolute top-3.5 right-4 z-10 flex items-center gap-2">
          <div
            role="group"
            aria-label="Camera views"
            className="pointer-events-auto flex items-center rounded-md border border-[#2E3440] bg-[#20242B]/90 p-0.5 shadow-md backdrop-blur-sm"
          >
            <button
              type="button"
              data-testid="camera-view-home"
              onClick={() => sceneRef.current?.resetView()}
              title="Home view (0)"
              className="cursor-pointer rounded px-2 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:bg-[#262B34] hover:text-[#F8DFC2] active:bg-[#E08E45] active:text-[#181B20]"
            >
              Home
            </button>
            <button
              type="button"
              data-testid="camera-view-top"
              onClick={() => sceneRef.current?.setCameraPreset('top')}
              title="Top view (1)"
              className="cursor-pointer rounded px-2 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:bg-[#262B34] hover:text-[#F8DFC2] active:bg-[#E08E45] active:text-[#181B20]"
            >
              Top
            </button>
            <button
              type="button"
              data-testid="camera-view-front"
              onClick={() => sceneRef.current?.setCameraPreset('front')}
              title="Front view (2)"
              className="cursor-pointer rounded px-2 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:bg-[#262B34] hover:text-[#F8DFC2] active:bg-[#E08E45] active:text-[#181B20]"
            >
              Front
            </button>
            <button
              type="button"
              data-testid="camera-view-right"
              onClick={() => sceneRef.current?.setCameraPreset('right')}
              title="Right view (3)"
              className="cursor-pointer rounded px-2 py-1 text-xs font-medium text-[#E6E8EC] transition-colors hover:bg-[#262B34] hover:text-[#F8DFC2] active:bg-[#E08E45] active:text-[#181B20]"
            >
              Right
            </button>
          </div>

          <div
            role="group"
            aria-label="Preview layout mode"
            className="pointer-events-auto flex items-center rounded-md border border-[#2E3440] bg-[#20242B]/90 p-0.5 shadow-md backdrop-blur-sm"
          >
            <button
              type="button"
              onClick={() => setCutPreviewExploded(true)}
              aria-pressed={cutPreviewExploded}
              className={`cursor-pointer rounded px-3 py-1 text-xs font-medium transition-colors ${
                cutPreviewExploded
                  ? 'bg-[#E08E45] text-[#181B20] shadow-sm'
                  : 'text-[#9AA2B1] hover:text-[#E6E8EC]'
              }`}
            >
              Exploded
            </button>
            <button
              type="button"
              onClick={() => setCutPreviewExploded(false)}
              aria-pressed={!cutPreviewExploded}
              className={`cursor-pointer rounded px-3 py-1 text-xs font-medium transition-colors ${
                !cutPreviewExploded
                  ? 'bg-[#E08E45] text-[#181B20] shadow-sm'
                  : 'text-[#9AA2B1] hover:text-[#E6E8EC]'
              }`}
            >
              Assembled
            </button>
          </div>
        </div>

        {/* Bottom-left Overlays: Active Cut Callout + Selected Part Readout Pill */}
        <div className="pointer-events-none absolute bottom-4 left-4 z-10 flex flex-col items-start gap-2">
          {activeCutPlane && (
            <div
              data-testid="active-cut-callout"
              className="pointer-events-auto flex items-center gap-2 rounded-md border border-[#E08E45]/50 bg-[#20242B]/92 px-3 py-1.5 font-mono text-xs text-[#F5D0A9] shadow-lg backdrop-blur-sm"
            >
              <span className="inline-block h-2 w-2 rounded-full bg-[#E08E45]" />
              <span>{formatCutPlaneCallout(activeCutPlane)}</span>
            </div>
          )}

          {selectedPart && (
            <div
              data-testid="selected-part-pill"
              className="pointer-events-auto flex items-center gap-2 rounded-md border border-[#2E3440] bg-[#20242B]/92 px-3 py-1.5 text-xs text-[#E6E8EC] shadow-lg backdrop-blur-sm"
            >
              <span className="text-[#9AA2B1]">Selected:</span>
              <span className="font-mono font-semibold text-[#E08E45]">
                {formatOffcutDisplayName(selectedPart)}
              </span>
              {selectedPart.discarded && (
                <span className="rounded bg-[#2E3440] px-1.5 py-0.5 text-[10px] font-medium text-[#9AA2B1]">
                  offcut
                </span>
              )}
              <span className="text-[#586274]">·</span>
              <span className="font-mono text-[#E6E8EC]">
                {formatInches(selectedPart.dimensions.thickness)} ×{' '}
                {formatInches(selectedPart.dimensions.width)} ×{' '}
                {formatInches(selectedPart.dimensions.length)}
              </span>
              {selectedPart.sourceLine !== undefined && (
                <>
                  <span className="text-[#586274]">·</span>
                  <span className="font-mono text-[11px] text-[#9AA2B1]">
                    Line {selectedPart.sourceLine}
                  </span>
                </>
              )}
              <button
                type="button"
                onClick={() => setSelectedPartId(null)}
                aria-label="Clear selected part"
                className="ml-1 cursor-pointer text-[#7B8494] transition-colors hover:text-[#E6E8EC]"
              >
                ✕
              </button>
            </div>
          )}
        </div>
      </div>
      <DslHelpModal open={helpOpen} onClose={closeHelp} />
    </section>
  );
}
