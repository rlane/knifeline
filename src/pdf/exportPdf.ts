/**
 * Multi-Page Workshop Plan PDF Composer using jsPDF (Section 7.2 of docs/design-doc.md).
 *
 * Pure function `generatePlanPdf` accepts pre-captured `CapturedAssemblyViews` so it is
 * 100% unit-testable in Node without WebGL, while browser callers pair it with
 * `captureAssemblyViews` from `src/viewport/PdfRenderer.ts`.
 *
 * Layout (US Letter 8.5" × 11", Portrait):
 * - Page 1: Assembly Plan (Title block + 2×2 Isometric/Front/Side/Top grid with
 *   native vector dimension arrows aligned to each view's projectedBounds)
 * - Page 2: Shopping List (BOM), Material Yield KPI, Warnings, and Parts Schedule Table
 * - Page 3+: 1D Board Cutting Diagrams (dynamically paginated, proportional tick ruler,
 *   labeled cut segments, end-cut indicators, dark kerf bars, hatched offcut remainders,
 *   and expanded per-cut checkboxed shop checklists)
 */

import { jsPDF } from 'jspdf';
import type {
  BoardCutPlan,
  BoardCutSegment,
  BoardCutStep,
  CutListResult,
  EndCutSpec,
  SheetCutPlan,
  SheetCutStep,
} from '../types.ts';
import type { CapturedAssemblyViews, CapturedView } from '../viewport/PdfRenderer.ts';
import { formatPlywoodThickness } from '../dsl/lumber.ts';
import {
  formatFeetInches,
  formatInches,
  formatLengthWithDecimal,
} from '../dsl/units.ts';

export interface PlanPdfParams {
  projectName: string;
  kerf: number;
  cutList: CutListResult;
  capturedViews: CapturedAssemblyViews;
  date?: Date;
}

const PAGE_W = 8.5;
const PAGE_H = 11.0;
const MARGIN_X = 0.5;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 7.5"
const FOOTER_RULE_Y = PAGE_H - 0.48;
const FOOTER_TEXT_Y = PAGE_H - 0.28;

// Page 3+ dynamic board diagram card & per-cut checklist layout constants (in inches)
const DIAGRAM_PAGE_START_Y = 0.44 + 0.56 + 0.16; // Matches drawPageHeader with subtitle
const DIAGRAM_PAGE_MAX_Y = FOOTER_RULE_Y - 0.14;
const CARD_HEADER_H = 0.25;
const CARD_DIAGRAM_H = 1.24;
const CONT_HEADER_H = 0.25;
const CONT_TOP_PAD = 0.08;
const STEP_LINE_H = 0.18;
const CARD_BOTTOM_PAD = 0.09;
const CARD_GAP = 0.14;
const CHECKBOX_SIZE = 0.095;

type Rgb = readonly [number, number, number];

const COLORS = {
  ink: [15, 23, 42] as Rgb,
  inkMuted: [71, 85, 105] as Rgb,
  inkSubtle: [100, 116, 139] as Rgb,
  border: [203, 213, 225] as Rgb,
  borderDark: [71, 85, 105] as Rgb,
  headerBg: [241, 245, 249] as Rgb,
  stripeBg: [248, 250, 252] as Rgb,
  white: [255, 255, 255] as Rgb,
  amberAccent: [180, 83, 9] as Rgb,
  amberBar: [217, 119, 6] as Rgb,
  amberBg: [254, 243, 199] as Rgb,
  woodFill: [245, 230, 211] as Rgb,
  birchFill: [248, 240, 222] as Rgb,
  woodStroke: [120, 53, 15] as Rgb,
  joineryFill: [233, 211, 184] as Rgb,
  joineryThroughFill: [215, 222, 232] as Rgb,
  cutCrosscutBlue: [2, 132, 199] as Rgb,
  trackBg: [226, 232, 240] as Rgb,
  hatchStroke: [203, 213, 225] as Rgb,
  yieldGreen: [21, 128, 61] as Rgb,
  kerfDark: [15, 23, 42] as Rgb,
} as const;

function setFill(doc: jsPDF, rgb: Rgb): void {
  doc.setFillColor(rgb[0], rgb[1], rgb[2]);
}

function setDraw(doc: jsPDF, rgb: Rgb): void {
  doc.setDrawColor(rgb[0], rgb[1], rgb[2]);
}

function setText(doc: jsPDF, rgb: Rgb): void {
  doc.setTextColor(rgb[0], rgb[1], rgb[2]);
}

function formatIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatLinearFeet(inches: number): string {
  return `${(inches / 12).toFixed(1)} ft`;
}

function fitTextToWidth(doc: jsPDF, text: string, maxWidthIn: number): string {
  if (maxWidthIn <= 0) return '';
  if (doc.getTextWidth(text) <= maxWidthIn) return text;
  const ellipsis = '...';
  let trimmed = text;
  while (trimmed.length > 1 && doc.getTextWidth(trimmed + ellipsis) > maxWidthIn) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed.length > 0 ? trimmed + ellipsis : '';
}

function compactEndCutTag(end: EndCutSpec): string {
  if (end.isSquare) return 'Sq';
  const parts: string[] = [];
  if (Math.abs(end.miterDeg) >= 0.05) {
    const val = Number.isInteger(end.miterDeg) ? `${end.miterDeg}` : end.miterDeg.toFixed(1);
    parts.push(`${val}°M`);
  }
  if (Math.abs(end.bevelDeg) >= 0.05) {
    const val = Number.isInteger(end.bevelDeg) ? `${end.bevelDeg}` : end.bevelDeg.toFixed(1);
    parts.push(`${val}°B`);
  }
  return parts.join('/');
}

function formatSegmentAnglesBadge(seg: BoardCutSegment): string | null {
  if (seg.leftEnd.isSquare && seg.rightEnd.isSquare) return null;
  return `${compactEndCutTag(seg.leftEnd)} / ${compactEndCutTag(seg.rightEnd)}`;
}

function drawPageHeader(
  doc: jsPDF,
  projectName: string,
  sectionTitle: string,
  subtitle?: string,
): number {
  const topY = 0.44;
  const headerH = subtitle ? 0.56 : 0.44;

  setFill(doc, COLORS.headerBg);
  setDraw(doc, COLORS.border);
  doc.setLineWidth(0.01);
  doc.rect(MARGIN_X, topY, CONTENT_W, headerH, 'FD');

  // Left accent bar
  setFill(doc, COLORS.amberBar);
  doc.rect(MARGIN_X, topY, 0.06, headerH, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  setText(doc, COLORS.ink);
  const fullTitle = `${projectName.toUpperCase()} — ${sectionTitle}`;
  doc.text(fitTextToWidth(doc, fullTitle, CONTENT_W - 0.3), MARGIN_X + 0.16, topY + 0.25);

  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    setText(doc, COLORS.inkMuted);
    doc.text(fitTextToWidth(doc, subtitle, CONTENT_W - 0.3), MARGIN_X + 0.16, topY + 0.45);
  }

  return topY + headerH + 0.16;
}

/**
 * Draw a horizontal vector dimension arrow with extension lines and centered label,
 * clamped strictly within the given viewport cell bounds.
 */
function drawHorizontalDimension(
  doc: jsPDF,
  x1: number,
  x2: number,
  refY: number,
  dimY: number,
  label: string,
  bounds: { minX: number; maxX: number; maxY: number },
): void {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const span = right - left;
  if (span < 0.04) return;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  const padX = 0.045;
  const maxLabelW = Math.max(0.2, bounds.maxX - bounds.minX - padX * 2);
  const fittedLabel = fitTextToWidth(doc, label, maxLabelW);
  const textW = doc.getTextWidth(fittedLabel);
  const pillW = Math.min(bounds.maxX - bounds.minX, textW + padX * 2);
  const pillH = 0.145;

  const safeDimY = Math.min(dimY, bounds.maxY - pillH * 0.5);
  const extEndY = Math.min(bounds.maxY, safeDimY + 0.045);

  // Extension lines
  setDraw(doc, COLORS.inkSubtle);
  doc.setLineWidth(0.006);
  doc.line(left, refY + 0.03, left, extEndY);
  doc.line(right, refY + 0.03, right, extEndY);

  // Dimension line
  setDraw(doc, COLORS.ink);
  doc.setLineWidth(0.008);
  doc.line(left, safeDimY, right, safeDimY);

  // Arrowheads
  const arrowLen = Math.min(0.07, span * 0.25);
  const arrowHalfH = 0.025;
  setFill(doc, COLORS.ink);
  doc.triangle(left, safeDimY, left + arrowLen, safeDimY - arrowHalfH, left + arrowLen, safeDimY + arrowHalfH, 'F');
  doc.triangle(right, safeDimY, right - arrowLen, safeDimY - arrowHalfH, right - arrowLen, safeDimY + arrowHalfH, 'F');

  // Label with white pill backdrop clamped inside horizontal cell bounds
  const midX = (left + right) * 0.5;
  const pillCenterX = Math.max(
    bounds.minX + pillW * 0.5,
    Math.min(bounds.maxX - pillW * 0.5, midX),
  );

  setFill(doc, COLORS.white);
  doc.rect(pillCenterX - pillW * 0.5, safeDimY - pillH * 0.5, pillW, pillH, 'F');

  setText(doc, COLORS.ink);
  doc.text(fittedLabel, pillCenterX, safeDimY + 0.033, { align: 'center' });
}

/**
 * Draw a vertical vector dimension arrow with extension lines and centered label
 * (with optional stacked decimal sub-label), clamped strictly so the pill and
 * extension lines never clip past the viewport cell's right border.
 */
function drawVerticalDimension(
  doc: jsPDF,
  y1: number,
  y2: number,
  refX: number,
  primaryLabel: string,
  secondaryLabel: string | null,
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
): void {
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  const span = bottom - top;
  if (span < 0.04) return;

  const padX = 0.04;
  const maxPillW = Math.max(0.28, bounds.maxX - bounds.minX);
  const maxTextW = Math.max(0.2, maxPillW - padX * 2);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  const fittedPrimary = fitTextToWidth(doc, primaryLabel, maxTextW);
  const primaryW = doc.getTextWidth(fittedPrimary);

  let fittedSecondary: string | null = null;
  let secondaryW = 0;
  if (secondaryLabel) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6);
    fittedSecondary = fitTextToWidth(doc, secondaryLabel, maxTextW);
    secondaryW = doc.getTextWidth(fittedSecondary);
  }

  const pillW = Math.min(maxPillW, Math.max(primaryW, secondaryW) + padX * 2);
  const pillH = fittedSecondary ? 0.24 : 0.145;

  // Position the dimension line cleanly to the right of the projected geometry
  // while guaranteeing the centered pill never crosses `bounds.maxX`.
  const maxDimX = bounds.maxX - pillW * 0.5;
  const minDimX = bounds.minX + pillW * 0.5;
  const desiredDimX = refX + Math.max(0.18, pillW * 0.5 + 0.05);
  const dimX = Math.max(minDimX, Math.min(maxDimX, desiredDimX));
  const extStartX = Math.min(refX + 0.03, dimX);
  const extEndX = Math.min(bounds.maxX, dimX + 0.045);

  // Extension lines
  setDraw(doc, COLORS.inkSubtle);
  doc.setLineWidth(0.006);
  doc.line(extStartX, top, extEndX, top);
  doc.line(extStartX, bottom, extEndX, bottom);

  // Dimension line
  setDraw(doc, COLORS.ink);
  doc.setLineWidth(0.008);
  doc.line(dimX, top, dimX, bottom);

  // Arrowheads
  const arrowLen = Math.min(0.07, span * 0.25);
  const arrowHalfW = 0.025;
  setFill(doc, COLORS.ink);
  doc.triangle(dimX, top, dimX - arrowHalfW, top + arrowLen, dimX + arrowHalfW, top + arrowLen, 'F');
  doc.triangle(dimX, bottom, dimX - arrowHalfW, bottom - arrowLen, dimX + arrowHalfW, bottom - arrowLen, 'F');

  // Label with white pill backdrop strictly within cell bounds
  const midY = (top + bottom) * 0.5;
  const pillCenterX = Math.max(minDimX, Math.min(maxDimX, dimX));
  const pillCenterY = Math.max(
    bounds.minY + pillH * 0.5,
    Math.min(bounds.maxY - pillH * 0.5, midY),
  );

  setFill(doc, COLORS.white);
  doc.rect(pillCenterX - pillW * 0.5, pillCenterY - pillH * 0.5, pillW, pillH, 'F');

  if (fittedSecondary) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    setText(doc, COLORS.ink);
    doc.text(fittedPrimary, pillCenterX, pillCenterY - 0.015, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6);
    setText(doc, COLORS.inkMuted);
    doc.text(fittedSecondary, pillCenterX, pillCenterY + 0.08, { align: 'center' });
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    setText(doc, COLORS.ink);
    doc.text(fittedPrimary, pillCenterX, pillCenterY + 0.033, { align: 'center' });
  }
}

/**
 * Draw Page 1: Title Block + 2×2 Assembly Views with vector dimension arrows.
 */
function renderAssemblyPlanPage(doc: jsPDF, params: PlanPdfParams, planDate: Date): void {
  const { projectName, kerf, capturedViews } = params;
  const { length, width, height } = capturedViews.overallSize;
  const hasGeometry = length > 1e-4 || width > 1e-4 || height > 1e-4;

  // Title Block
  const tbY = 0.44;
  const tbH = 0.82;
  setFill(doc, COLORS.white);
  setDraw(doc, COLORS.borderDark);
  doc.setLineWidth(0.014);
  doc.rect(MARGIN_X, tbY, CONTENT_W, tbH, 'FD');

  // Amber left stripe
  setFill(doc, COLORS.amberBar);
  doc.rect(MARGIN_X, tbY, 0.07, tbH, 'F');

  // Left title column
  const metaStartX = MARGIN_X + 4.35;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  setText(doc, COLORS.amberAccent);
  doc.text('KNIFELINE WORKSHOP PLAN', MARGIN_X + 0.18, tbY + 0.24);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  setText(doc, COLORS.ink);
  const planHeadline = `${projectName.toUpperCase()} — ASSEMBLY PLAN`;
  doc.text(fitTextToWidth(doc, planHeadline, metaStartX - MARGIN_X - 0.3), MARGIN_X + 0.18, tbY + 0.56);

  // Right metadata columns
  setDraw(doc, COLORS.border);
  doc.setLineWidth(0.008);
  doc.line(metaStartX, tbY, metaStartX, tbY + tbH);
  doc.line(metaStartX, tbY + tbH * 0.5, MARGIN_X + CONTENT_W, tbY + tbH * 0.5);

  const midColX = metaStartX + 1.58;
  doc.line(midColX, tbY, midColX, tbY + tbH * 0.5);

  // Top-left meta: DATE
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  setText(doc, COLORS.inkSubtle);
  doc.text('DATE', metaStartX + 0.1, tbY + 0.15);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  setText(doc, COLORS.ink);
  doc.text(formatIsoDate(planDate), metaStartX + 0.1, tbY + 0.32);

  // Top-right meta: SAW KERF
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  setText(doc, COLORS.inkSubtle);
  doc.text('SAW KERF', midColX + 0.1, tbY + 0.15);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  setText(doc, COLORS.ink);
  doc.text(formatInches(kerf), midColX + 0.1, tbY + 0.32);

  // Bottom full meta: OVERALL DIMENSIONS
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  setText(doc, COLORS.inkSubtle);
  doc.text('OVERALL DIMENSIONS (L × W × H)', metaStartX + 0.1, tbY + tbH * 0.5 + 0.15);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  setText(doc, COLORS.ink);
  const dimsText = hasGeometry
    ? `${formatInches(length)} × ${formatInches(width)} × ${formatInches(height)}`
    : 'Empty Assembly (0" × 0" × 0")';
  doc.text(
    fitTextToWidth(doc, dimsText, MARGIN_X + CONTENT_W - metaStartX - 0.18),
    metaStartX + 0.1,
    tbY + tbH * 0.5 + 0.32,
  );

  // 2×2 Assembly View Grid
  const gridTopY = tbY + tbH + 0.18;
  const gridBottomY = FOOTER_RULE_Y - 0.16;
  const gapX = 0.2;
  const gapY = 0.2;
  const cellW = (CONTENT_W - gapX) / 2;
  const cellH = (gridBottomY - gridTopY - gapY) / 2;

  interface GridCellSpec {
    col: number;
    row: number;
    title: string;
    badge: string;
    view: CapturedView;
    horizAxis?: 'L' | 'W' | 'H';
    horizDim?: number;
    vertAxis?: 'L' | 'W' | 'H';
    vertDim?: number;
  }

  const cells: GridCellSpec[] = [
    {
      col: 0,
      row: 0,
      title: 'ISOMETRIC VIEW',
      badge: '3D SHADED',
      view: capturedViews.views.isometric,
    },
    {
      col: 1,
      row: 0,
      title: 'FRONT VIEW (+Z)',
      badge: 'ORTHO · UNIFIED SCALE',
      view: capturedViews.views.front,
      horizAxis: 'L',
      horizDim: length,
      vertAxis: 'H',
      vertDim: height,
    },
    {
      col: 0,
      row: 1,
      title: 'SIDE VIEW (+X)',
      badge: 'ORTHO · UNIFIED SCALE',
      view: capturedViews.views.side,
      horizAxis: 'W',
      horizDim: width,
      vertAxis: 'H',
      vertDim: height,
    },
    {
      col: 1,
      row: 1,
      title: 'TOP VIEW (+Y)',
      badge: 'ORTHO · UNIFIED SCALE',
      view: capturedViews.views.top,
      horizAxis: 'L',
      horizDim: length,
      vertAxis: 'W',
      vertDim: width,
    },
  ];

  for (const cell of cells) {
    const cx = MARGIN_X + cell.col * (cellW + gapX);
    const cy = gridTopY + cell.row * (cellH + gapY);
    const headerH = 0.26;

    // Outer viewport card
    setFill(doc, COLORS.white);
    setDraw(doc, COLORS.border);
    doc.setLineWidth(0.01);
    doc.rect(cx, cy, cellW, cellH, 'FD');

    // Header strip
    setFill(doc, COLORS.headerBg);
    doc.rect(cx, cy, cellW, headerH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    setText(doc, COLORS.ink);
    doc.text(cell.title, cx + 0.1, cy + 0.175);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    setText(doc, COLORS.inkSubtle);
    doc.text(cell.badge, cx + cellW - 0.1, cy + 0.175, { align: 'right' });

    const isOrtho = cell.horizDim !== undefined && cell.vertDim !== undefined;
    const padLeft = 0.14;
    const padRight = isOrtho ? 0.72 : 0.14;
    const padTop = 0.12;
    const padBottom = isOrtho ? 0.34 : 0.12;

    const availX = cx + padLeft;
    const availY = cy + headerH + padTop;
    const availW = cellW - padLeft - padRight;
    const availH = cellH - headerH - padTop - padBottom;

    const imgAspect =
      cell.view.widthPx > 0 && cell.view.heightPx > 0
        ? cell.view.widthPx / cell.view.heightPx
        : 4 / 3;

    let imgW = availW;
    let imgH = imgW / imgAspect;
    if (imgH > availH) {
      imgH = availH;
      imgW = imgH * imgAspect;
    }
    const imgX = availX + (availW - imgW) * 0.5;
    const imgY = availY + (availH - imgH) * 0.5;

    if (cell.view.dataUrl) {
      doc.addImage(cell.view.dataUrl, 'PNG', imgX, imgY, imgW, imgH);
    }

    if (!hasGeometry) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.5);
      setText(doc, COLORS.inkSubtle);
      doc.text('No parts placed in assembly', cx + cellW * 0.5, cy + headerH + (cellH - headerH) * 0.5, {
        align: 'center',
      });
      continue;
    }

    if (isOrtho) {
      const b = cell.view.projectedBounds;
      const partLeft = imgX + b.minU * imgW;
      const partRight = imgX + b.maxU * imgW;
      const partTop = imgY + b.minV * imgH;
      const partBottom = imgY + b.maxV * imgH;
      const cellBounds = {
        minX: cx + 0.06,
        maxX: cx + cellW - 0.05,
        minY: cy + headerH + 0.04,
        maxY: cy + cellH - 0.04,
      };

      if (cell.horizDim && cell.horizDim > 1e-4 && cell.horizAxis) {
        const hFmt = formatLengthWithDecimal(cell.horizDim, 16, 3);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.2);
        const fullHorizLabel = `${cell.horizAxis}: ${hFmt.combined}`;
        const horizLabel =
          doc.getTextWidth(fullHorizLabel) <= cellBounds.maxX - cellBounds.minX - 0.12
            ? fullHorizLabel
            : `${cell.horizAxis}: ${hFmt.fraction}`;
        const dimY = Math.min(cy + cellH - 0.13, partBottom + 0.17);
        drawHorizontalDimension(
          doc,
          partLeft,
          partRight,
          partBottom,
          dimY,
          horizLabel,
          cellBounds,
        );
      }

      if (cell.vertDim && cell.vertDim > 1e-4 && cell.vertAxis) {
        const vFmt = formatLengthWithDecimal(cell.vertDim, 16, 3);
        const primaryVertLabel = `${cell.vertAxis}: ${vFmt.fraction}`;
        const secondaryVertLabel = vFmt.showDecimal ? `(${vFmt.decimal})` : null;
        drawVerticalDimension(
          doc,
          partTop,
          partBottom,
          partRight,
          primaryVertLabel,
          secondaryVertLabel,
          cellBounds,
        );
      }
    }
  }
}

/**
 * Draw Page 2 (with automatic continuation if tables overflow):
 * Raw Lumber Shopping List (BOM), Material Yield KPI, Warnings, and Parts Schedule Table.
 */
function renderShoppingListAndSchedulePages(doc: jsPDF, params: PlanPdfParams): void {
  const { projectName, cutList } = params;
  const hasSheets = cutList.sheetPlans.length > 0;
  const totalBoards = cutList.boards.length;
  const totalSheets = cutList.sheetPlans.length;
  const totalSheetSqFt = cutList.sheetPlans.reduce(
    (acc, sheet) => acc + sheet.totalArea / 144,
    0,
  );
  let y = drawPageHeader(
    doc,
    projectName,
    'SHOPPING LIST (BOM) & PARTS SCHEDULE',
    hasSheets
      ? 'Raw lumber, plywood sheet goods requirements, and complete cut-part schedule'
      : 'Raw dimensional lumber requirements and complete cut-part schedule',
  );

  // KPI Summary Strip (3 cards)
  const kpiGap = 0.15;
  const kpiW = (CONTENT_W - kpiGap * 2) / 3;
  const kpiH = 0.72;
  const totalPartsCount = cutList.schedule.reduce((acc, row) => acc + row.quantity, 0);

  // KPI 1: Raw Lumber / Sheet Goods
  const k1X = MARGIN_X;
  setFill(doc, COLORS.white);
  setDraw(doc, COLORS.border);
  doc.setLineWidth(0.01);
  doc.rect(k1X, y, kpiW, kpiH, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  setText(doc, COLORS.inkSubtle);
  doc.text(
    hasSheets && totalBoards > 0
      ? 'RAW LUMBER & SHEETS'
      : hasSheets
        ? 'SHEET GOODS TOTAL'
        : 'RAW LUMBER TOTAL',
    k1X + 0.12,
    y + 0.18,
  );
  doc.setFontSize(12);
  setText(doc, COLORS.ink);
  const kpi1Main =
    hasSheets && totalBoards > 0
      ? `${totalBoards} ${totalBoards === 1 ? 'Board' : 'Boards'} + ${totalSheets} ${totalSheets === 1 ? 'Sheet' : 'Sheets'}`
      : hasSheets
        ? `${totalSheets} ${totalSheets === 1 ? 'Sheet' : 'Sheets'}`
        : `${totalBoards} ${totalBoards === 1 ? 'Board' : 'Boards'}`;
  doc.text(fitTextToWidth(doc, kpi1Main, kpiW - 0.24), k1X + 0.12, y + 0.42);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  setText(doc, COLORS.inkMuted);
  const kpi1Sub =
    hasSheets && totalBoards > 0
      ? `${formatLinearFeet(cutList.totalBoardLength)} · ${totalSheetSqFt.toFixed(1)} sq ft`
      : hasSheets
        ? `${totalSheetSqFt.toFixed(1)} sq ft total sheet area`
        : `${formatFeetInches(cutList.totalBoardLength)} (${formatLinearFeet(cutList.totalBoardLength)})`;
  doc.text(fitTextToWidth(doc, kpi1Sub, kpiW - 0.24), k1X + 0.12, y + 0.6);

  // KPI 2: Material Yield %
  const k2X = MARGIN_X + kpiW + kpiGap;
  setFill(doc, COLORS.white);
  setDraw(doc, COLORS.border);
  doc.rect(k2X, y, kpiW, kpiH, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  setText(doc, COLORS.inkSubtle);
  doc.text('MATERIAL YIELD', k2X + 0.12, y + 0.18);
  doc.setFontSize(12);
  setText(doc, COLORS.ink);
  doc.text(`${cutList.overallYieldPercent.toFixed(1)}%`, k2X + 0.12, y + 0.42);

  // Progress bar
  const barX = k2X + 0.12;
  const barY = y + 0.52;
  const barW = kpiW - 0.24;
  const barH = 0.09;
  setFill(doc, COLORS.headerBg);
  setDraw(doc, COLORS.border);
  doc.setLineWidth(0.006);
  doc.rect(barX, barY, barW, barH, 'FD');
  const clampedYield = Math.max(0, Math.min(100, cutList.overallYieldPercent));
  if (clampedYield > 0) {
    setFill(doc, clampedYield >= 70 ? COLORS.yieldGreen : COLORS.amberBar);
    doc.rect(barX, barY, (barW * clampedYield) / 100, barH, 'F');
  }

  // KPI 3: Saw Kerf & Cut Count
  const k3X = MARGIN_X + (kpiW + kpiGap) * 2;
  setFill(doc, COLORS.white);
  setDraw(doc, COLORS.border);
  doc.setLineWidth(0.01);
  doc.rect(k3X, y, kpiW, kpiH, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  setText(doc, COLORS.inkSubtle);
  doc.text('SAW KERF & PARTS', k3X + 0.12, y + 0.18);
  doc.setFontSize(12);
  setText(doc, COLORS.ink);
  doc.text(formatInches(cutList.kerf), k3X + 0.12, y + 0.42);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  setText(doc, COLORS.inkMuted);
  doc.text(
    `${totalPartsCount} ${totalPartsCount === 1 ? 'part' : 'parts'} across ${cutList.schedule.length} ${cutList.schedule.length === 1 ? 'type' : 'types'}`,
    k3X + 0.12,
    y + 0.6,
  );

  y += kpiH + 0.2;

  // Custom-length / optimizer warning callout
  if (cutList.warnings.length > 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const wrappedLines: string[] = [];
    for (const w of cutList.warnings) {
      const split = doc.splitTextToSize(`• ${w}`, CONTENT_W - 0.32) as string[];
      wrappedLines.push(...split);
    }
    const boxH = 0.28 + wrappedLines.length * 0.16;
    setFill(doc, COLORS.amberBg);
    setDraw(doc, COLORS.amberBar);
    doc.setLineWidth(0.01);
    doc.rect(MARGIN_X, y, CONTENT_W, boxH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    setText(doc, COLORS.amberAccent);
    doc.text('CUSTOM LENGTH / OPTIMIZER NOTICES', MARGIN_X + 0.14, y + 0.18);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    setText(doc, COLORS.ink);
    let wy = y + 0.34;
    for (const line of wrappedLines) {
      doc.text(line, MARGIN_X + 0.16, wy);
      wy += 0.155;
    }
    y += boxH + 0.18;
  }

  // Section 1: Raw Lumber Shopping List (BOM)
  const ensureSpace = (neededH: number, contHeading: string): void => {
    if (y + neededH > FOOTER_RULE_Y - 0.14) {
      doc.addPage();
      y = drawPageHeader(doc, projectName, contHeading);
    }
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  setText(doc, COLORS.ink);
  doc.text(
    hasSheets ? 'SHOPPING LIST (BOM — LUMBER & SHEET GOODS)' : 'RAW LUMBER SHOPPING LIST (BOM)',
    MARGIN_X,
    y + 0.12,
  );
  y += 0.22;

  const bomCols = [
    { label: 'Stock', width: 1.35, align: 'left' as const },
    { label: hasSheets ? 'Size / Length' : 'Standard Length', width: 1.35, align: 'left' as const },
    { label: 'Qty', width: 0.65, align: 'right' as const },
    { label: hasSheets ? 'Total' : 'Total Linear', width: 1.5, align: 'right' as const },
    { label: 'Notes', width: 2.65, align: 'left' as const },
  ];

  const drawBomTableHeader = (): void => {
    const rowH = 0.26;
    setFill(doc, COLORS.headerBg);
    setDraw(doc, COLORS.border);
    doc.setLineWidth(0.008);
    doc.rect(MARGIN_X, y, CONTENT_W, rowH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    setText(doc, COLORS.ink);
    let colX = MARGIN_X;
    for (const col of bomCols) {
      const tx = col.align === 'right' ? colX + col.width - 0.1 : colX + 0.1;
      doc.text(col.label, tx, y + 0.17, { align: col.align });
      colX += col.width;
    }
    y += rowH;
  };

  drawBomTableHeader();

  const rowH = 0.25;
  if (cutList.bom.length === 0) {
    setFill(doc, COLORS.white);
    setDraw(doc, COLORS.border);
    doc.rect(MARGIN_X, y, CONTENT_W, rowH, 'FD');
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    setText(doc, COLORS.inkSubtle);
    doc.text('No raw lumber required (assembly is empty).', MARGIN_X + 0.1, y + 0.165);
    y += rowH;
  } else {
    for (let i = 0; i < cutList.bom.length; i++) {
      if (y + rowH > FOOTER_RULE_Y - 0.2) {
        doc.addPage();
        y = drawPageHeader(doc, projectName, 'SHOPPING LIST (BOM) — CONTINUED');
        drawBomTableHeader();
      }
      const entry = cutList.bom[i];
      setFill(doc, i % 2 === 1 ? COLORS.stripeBg : COLORS.white);
      setDraw(doc, COLORS.border);
      doc.setLineWidth(0.006);
      doc.rect(MARGIN_X, y, CONTENT_W, rowH, 'FD');

      const notes: string[] = [];
      if (entry.rippedNote) notes.push(entry.rippedNote);
      if (entry.isCustomLength) {
        notes.push(entry.material === 'plywood' ? 'Custom sheet size' : 'Custom length (> 16\')');
      }
      if (entry.material === 'plywood' && notes.length === 0) {
        notes.push('Sheet goods');
      }

      const totalCell =
        entry.material === 'plywood'
          ? `${(((entry.sheetWidth ?? 48) * (entry.sheetLength ?? entry.boardLength) * entry.quantity) / 144).toFixed(1)} sq ft`
          : `${formatFeetInches(entry.boardLength * entry.quantity)} (${formatLinearFeet(entry.boardLength * entry.quantity)})`;

      const cells = [
        entry.stockLabel,
        entry.boardLengthLabel,
        String(entry.quantity),
        totalCell,
        notes.join(' · ') || '—',
      ];

      let colX = MARGIN_X;
      for (let c = 0; c < bomCols.length; c++) {
        const col = bomCols[c];
        doc.setFont('helvetica', c === 0 || c === 2 ? 'bold' : 'normal');
        doc.setFontSize(8);
        setText(doc, COLORS.ink);
        const tx = col.align === 'right' ? colX + col.width - 0.1 : colX + 0.1;
        doc.text(fitTextToWidth(doc, cells[c], col.width - 0.18), tx, y + 0.165, {
          align: col.align,
        });
        colX += col.width;
      }
      y += rowH;
    }

    // Totals footer row
    setFill(doc, COLORS.headerBg);
    setDraw(doc, COLORS.borderDark);
    doc.setLineWidth(0.008);
    doc.rect(MARGIN_X, y, CONTENT_W, rowH, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    setText(doc, COLORS.ink);
    doc.text('TOTAL', MARGIN_X + 0.1, y + 0.165);
    doc.text(
      String(totalBoards + totalSheets),
      MARGIN_X + bomCols[0].width + bomCols[1].width + bomCols[2].width - 0.1,
      y + 0.165,
      { align: 'right' },
    );
    const totalSummaryStr =
      hasSheets && totalBoards > 0
        ? `${formatLinearFeet(cutList.totalBoardLength)} + ${totalSheetSqFt.toFixed(1)} sq ft`
        : hasSheets
          ? `${totalSheetSqFt.toFixed(1)} sq ft`
          : `${formatFeetInches(cutList.totalBoardLength)} (${formatLinearFeet(cutList.totalBoardLength)})`;
    doc.text(
      fitTextToWidth(doc, totalSummaryStr, bomCols[3].width - 0.14),
      MARGIN_X + bomCols[0].width + bomCols[1].width + bomCols[2].width + bomCols[3].width - 0.1,
      y + 0.165,
      { align: 'right' },
    );
    y += rowH;
  }

  y += 0.28;

  // Section 2: Parts Schedule Table
  ensureSpace(0.9, 'PARTS SCHEDULE — CONTINUED');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  setText(doc, COLORS.ink);
  doc.text('PARTS SCHEDULE', MARGIN_X, y + 0.12);
  y += 0.22;

  const schedCols = [
    { label: 'Part', width: 1.85, align: 'left' as const },
    { label: 'Qty', width: 0.6, align: 'right' as const },
    { label: 'Stock', width: 1.65, align: 'left' as const },
    { label: 'Cut Length', width: 1.15, align: 'right' as const },
    { label: 'End Cuts', width: 2.25, align: 'left' as const },
  ];

  const drawScheduleHeader = (): void => {
    const hdrH = 0.26;
    setFill(doc, COLORS.headerBg);
    setDraw(doc, COLORS.border);
    doc.setLineWidth(0.008);
    doc.rect(MARGIN_X, y, CONTENT_W, hdrH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    setText(doc, COLORS.ink);
    let colX = MARGIN_X;
    for (const col of schedCols) {
      const tx = col.align === 'right' ? colX + col.width - 0.1 : colX + 0.1;
      doc.text(col.label, tx, y + 0.17, { align: col.align });
      colX += col.width;
    }
    y += hdrH;
  };

  drawScheduleHeader();

  if (cutList.schedule.length === 0) {
    setFill(doc, COLORS.white);
    setDraw(doc, COLORS.border);
    doc.rect(MARGIN_X, y, CONTENT_W, rowH, 'FD');
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    setText(doc, COLORS.inkSubtle);
    doc.text('No parts placed in assembly.', MARGIN_X + 0.1, y + 0.165);
  } else {
    for (let i = 0; i < cutList.schedule.length; i++) {
      if (y + rowH > FOOTER_RULE_Y - 0.14) {
        doc.addPage();
        y = drawPageHeader(doc, projectName, 'PARTS SCHEDULE — CONTINUED');
        drawScheduleHeader();
      }
      const row = cutList.schedule[i];
      setFill(doc, i % 2 === 1 ? COLORS.stripeBg : COLORS.white);
      setDraw(doc, COLORS.border);
      doc.setLineWidth(0.006);
      doc.rect(MARGIN_X, y, CONTENT_W, rowH, 'FD');

      const ripParts: string[] = [];
      if (row.rippedWidth !== undefined) {
        ripParts.push(`rip ${formatInches(row.rippedWidth)}`);
      }
      if (row.rippedThickness !== undefined) {
        ripParts.push(`rip ${formatInches(row.rippedThickness)} thick`);
      }
      const stockDisplay =
        ripParts.length > 0 ? `${row.stockLabel} (${ripParts.join(', ')})` : row.stockLabel;

      const cells = [
        row.partId,
        String(row.quantity),
        stockDisplay,
        formatInches(row.cutLength),
        row.endCutsLabel,
      ];

      let colX = MARGIN_X;
      for (let c = 0; c < schedCols.length; c++) {
        const col = schedCols[c];
        doc.setFont('helvetica', c === 0 ? 'bold' : 'normal');
        doc.setFontSize(8);
        setText(doc, COLORS.ink);
        const tx = col.align === 'right' ? colX + col.width - 0.1 : colX + 0.1;
        doc.text(fitTextToWidth(doc, cells[c], col.width - 0.18), tx, y + 0.165, {
          align: col.align,
        });
        colX += col.width;
      }
      y += rowH;
    }
  }
}

/**
 * Compute visual centroid and horizontal chord width at the centroid of a 2D convex polygon
 * so segment labels stay neatly centered inside parallelograms, triangles, and pentagons.
 */
function computePdfPolygonLabelMetrics(
  pts: ReadonlyArray<{ x: number; y: number }>,
  fallbackCx: number,
  fallbackCy: number,
  fallbackW: number,
  fallbackMinY: number,
  fallbackMaxY: number,
): { cx: number; cy: number; chordWidth: number; minY: number; maxY: number } {
  if (pts.length < 3) {
    return {
      cx: fallbackCx,
      cy: fallbackCy,
      chordWidth: fallbackW,
      minY: fallbackMinY,
      maxY: fallbackMaxY,
    };
  }

  let area2 = 0;
  let cxSum = 0;
  let cySum = 0;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const cross = a.x * b.y - b.x * a.y;
    area2 += cross;
    cxSum += (a.x + b.x) * cross;
    cySum += (a.y + b.y) * cross;
    if (a.y < minY) minY = a.y;
    if (a.y > maxY) maxY = a.y;
  }

  const centroidX = Math.abs(area2) > 1e-6 ? cxSum / (3 * area2) : fallbackCx;
  const centroidY = Math.abs(area2) > 1e-6 ? cySum / (3 * area2) : fallbackCy;

  let chordMinX = Infinity;
  let chordMaxX = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if ((a.y <= centroidY && b.y >= centroidY) || (b.y <= centroidY && a.y >= centroidY)) {
      const dy = b.y - a.y;
      if (Math.abs(dy) < 1e-6) {
        chordMinX = Math.min(chordMinX, a.x, b.x);
        chordMaxX = Math.max(chordMaxX, a.x, b.x);
      } else {
        const t = (centroidY - a.y) / dy;
        const ix = a.x + t * (b.x - a.x);
        if (ix < chordMinX) chordMinX = ix;
        if (ix > chordMaxX) chordMaxX = ix;
      }
    }
  }

  const hasChord =
    Number.isFinite(chordMinX) && Number.isFinite(chordMaxX) && chordMaxX > chordMinX;

  return {
    cx: hasChord ? (chordMinX + chordMaxX) * 0.5 : centroidX,
    cy: centroidY,
    chordWidth: hasChord ? chordMaxX - chordMinX : fallbackW,
    minY: Number.isFinite(minY) ? minY : fallbackMinY,
    maxY: Number.isFinite(maxY) ? maxY : fallbackMaxY,
  };
}

/**
 * Draw 45° diagonal hatch lines clipped mathematically inside rectangle (x0, y0, w, h).
 */
function drawHatchedRect(
  doc: jsPDF,
  x0: number,
  y0: number,
  w: number,
  h: number,
  spacing: number = 0.085,
): void {
  if (w <= 0.005 || h <= 0.005) return;
  setDraw(doc, COLORS.hatchStroke);
  doc.setLineWidth(0.006);

  const maxS = w + h;
  for (let s = spacing; s < maxS; s += spacing) {
    const dx1 = Math.max(0, s - h);
    const dy1 = s - dx1;
    const dx2 = Math.min(w, s);
    const dy2 = s - dx2;
    if (dx2 - dx1 > 0.002) {
      doc.line(x0 + dx1, y0 + dy1, x0 + dx2, y0 + dy2);
    }
  }
}

function resolveBoardSteps(board: BoardCutPlan): BoardCutStep[] {
  if (board.steps && board.steps.length > 0) {
    return board.steps;
  }
  const fallback: BoardCutStep[] = [];
  if (board.rippedWidth !== undefined) {
    fallback.push({
      kind: 'rip',
      description: `Rip board to ${formatInches(board.rippedWidth)} wide`,
      partId: '',
    });
  }
  if (board.rippedThickness !== undefined) {
    fallback.push({
      kind: 'roll',
      description: 'Roll 90°',
      partId: '',
    });
    fallback.push({
      kind: 'rip',
      description: `Rip to ${formatInches(board.rippedThickness)} thick`,
      partId: '',
    });
  }
  for (let i = 0; i < board.segments.length; i++) {
    const seg = board.segments[i];
    if (!seg.leftEnd.isSquare) {
      fallback.push({
        kind: 'trim',
        description: `Trim left end at ${formatInches(seg.start)} (${seg.leftEnd.label})`,
        partId: seg.partId,
      });
    }
    fallback.push({
      kind: 'crosscut',
      description: `Crosscut at ${formatInches(seg.end)} (${formatInches(seg.cutLength)} long, ${seg.rightEnd.label})`,
      partId: seg.partId,
      finishedPartId: seg.partId,
    });
  }
  return fallback;
}

/**
 * Draw checkboxed per-cut shop instructions (WinAnsi-safe ASCII `->` for finished pieces).
 */
function drawCutChecklistSteps(
  doc: jsPDF,
  steps: readonly BoardCutStep[],
  stepStartIdx: number,
  stepEndIdx: number,
  barX: number,
  barW: number,
  startY: number,
): void {
  const textX = barX + CHECKBOX_SIZE + 0.075;
  const maxTextW = barX + barW - textX;

  for (let idx = stepStartIdx; idx < stepEndIdx; idx++) {
    const step = steps[idx];
    const rowTopY = startY + (idx - stepStartIdx) * STEP_LINE_H;
    const cbY = rowTopY + (STEP_LINE_H - CHECKBOX_SIZE) * 0.5;
    const baselineY = rowTopY + 0.126;

    // Crisp vector checkbox
    setDraw(doc, COLORS.borderDark);
    doc.setLineWidth(0.008);
    doc.rect(barX, cbY, CHECKBOX_SIZE, CHECKBOX_SIZE, 'S');

    if (step.finishedPartId && step.kind !== 'roll') {
      const suffix = ` -> ${step.finishedPartId}`;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.6);
      const suffixW = doc.getTextWidth(suffix);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      setText(doc, COLORS.ink);
      const fittedDesc = fitTextToWidth(
        doc,
        step.description,
        Math.max(0.4, maxTextW - suffixW - 0.02),
      );
      doc.text(fittedDesc, textX, baselineY);

      const descW = doc.getTextWidth(fittedDesc);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.6);
      setText(doc, COLORS.amberAccent);
      doc.text(suffix, textX + descW + 0.03, baselineY);
    } else {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      setText(doc, COLORS.ink);
      doc.text(fitTextToWidth(doc, step.description, maxTextW), textX, baselineY);
    }
  }
}

/**
 * Draw a single 1D board cutting diagram card with its per-cut checkboxed checklist.
 */
function drawBoardDiagramCard(
  doc: jsPDF,
  board: BoardCutPlan,
  x: number,
  y: number,
  w: number,
  h: number,
  steps: readonly BoardCutStep[],
  stepStartIdx: number,
  stepEndIdx: number,
): void {
  // Card container
  setFill(doc, COLORS.white);
  setDraw(doc, COLORS.border);
  doc.setLineWidth(0.01);
  doc.rect(x, y, w, h, 'FD');

  // Top header row inside card
  const headerH = CARD_HEADER_H;
  setFill(doc, COLORS.headerBg);
  doc.rect(x, y, w, headerH, 'FD');

  const boardTitle = `Board #${board.boardIndex} — ${board.headerLabel} @ ${formatFeetInches(board.boardLength)}${board.isCustomLength ? ' [CUSTOM]' : ''}`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  setText(doc, COLORS.ink);
  doc.text(fitTextToWidth(doc, boardTitle, w * 0.56), x + 0.12, y + 0.165);

  const metrics = `Used ${formatInches(board.usedLength)} · Offcut ${formatInches(board.offcutLength)} · Yield ${board.yieldPercent.toFixed(1)}%`;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  setText(doc, COLORS.inkMuted);
  doc.text(metrics, x + w - 0.12, y + 0.165, { align: 'right' });

  // Ruler & Board bar geometry
  const barX = x + 0.18;
  const barW = w - 0.36;
  const rulerBaseY = y + 0.49;
  const barY = rulerBaseY + 0.05;
  const barH = 0.62;
  const safeBoardLen = Math.max(board.boardLength, 1);
  const pxPerInch = barW / safeBoardLen;

  // Proportional tick ruler (0" to boardLength")
  const majorStep = safeBoardLen > 144 ? 24 : 12;
  const minorStep = majorStep / 2;

  setDraw(doc, COLORS.inkSubtle);
  doc.setLineWidth(0.006);
  doc.line(barX, rulerBaseY, barX + barW, rulerBaseY);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  setText(doc, COLORS.inkSubtle);

  for (let inch = 0; inch <= safeBoardLen + 1e-6; inch += minorStep) {
    const clampedInch = Math.min(inch, safeBoardLen);
    const tx = barX + clampedInch * pxPerInch;
    const isMajor = Math.abs(clampedInch % majorStep) < 1e-4 || Math.abs(clampedInch - safeBoardLen) < 1e-4;
    const tickH = isMajor ? 0.06 : 0.032;
    doc.line(tx, rulerBaseY - tickH, tx, rulerBaseY);
    if (isMajor) {
      const tickLabel = `${Math.round(clampedInch)}"`;
      const align = clampedInch === 0 ? 'left' : Math.abs(clampedInch - safeBoardLen) < 1e-4 ? 'right' : 'center';
      doc.text(tickLabel, tx, rulerBaseY - 0.085, { align });
    }
  }
  // Ensure exact end tick if boardLength wasn't a multiple of minorStep (e.g. custom length)
  if (Math.abs(safeBoardLen % minorStep) >= 1e-4) {
    const endX = barX + barW;
    doc.line(endX, rulerBaseY - 0.06, endX, rulerBaseY);
    doc.text(`${Math.round(safeBoardLen)}"`, endX, rulerBaseY - 0.085, { align: 'right' });
  }

  // Recessed raw-board track background behind segments (exposes trimmed miter/triangle waste)
  setFill(doc, COLORS.trackBg);
  setDraw(doc, COLORS.borderDark);
  doc.setLineWidth(0.01);
  doc.rect(barX, barY, barW, barH, 'FD');
  const usedTrackW = Math.min(barW, Math.max(0, board.usedLength * pxPerInch));
  if (usedTrackW > 0.02) {
    drawHatchedRect(doc, barX, barY, usedTrackW, barH, 0.09);
  }

  // Render each cut segment + kerf mark
  for (let i = 0; i < board.segments.length; i++) {
    const seg = board.segments[i];
    const segX = barX + seg.start * pxPerInch;
    const segW = Math.max(0.015, seg.cutLength * pxPerInch);

    const polyPts =
      seg.outline && seg.outline.length >= 3
        ? seg.outline.map((pt) => ({
            x: segX + pt.x * pxPerInch,
            y: barY + pt.z * barH,
          }))
        : null;

    setFill(doc, COLORS.woodFill);
    setDraw(doc, COLORS.woodStroke);
    doc.setLineWidth(0.008);
    if (polyPts) {
      const deltas: number[][] = [];
      for (let k = 1; k < polyPts.length; k++) {
        deltas.push([polyPts[k].x - polyPts[k - 1].x, polyPts[k].y - polyPts[k - 1].y]);
      }
      doc.lines(deltas, polyPts[0].x, polyPts[0].y, [1, 1], 'FD', true);
    } else {
      doc.rect(segX, barY, segW, barH, 'FD');
    }

    // Subtle dashed inner crease lines for beveled end cuts
    if (seg.bevelLines && seg.bevelLines.length > 0) {
      setDraw(doc, COLORS.woodStroke);
      doc.setLineWidth(0.008);
      doc.setLineDashPattern([0.04, 0.03], 0);
      for (const bl of seg.bevelLines) {
        doc.line(
          segX + bl.x1 * pxPerInch,
          barY + bl.z1 * barH,
          segX + bl.x2 * pxPerInch,
          barY + bl.z2 * barH,
        );
      }
      doc.setLineDashPattern([], 0);
    }

    // Crisp dashed top-down joinery overlays (dados, grooves, rabbets, cutouts)
    if (seg.joineryOverlays && seg.joineryOverlays.length > 0) {
      setDraw(doc, COLORS.woodStroke);
      doc.setLineWidth(0.009);
      doc.setLineDashPattern([0.04, 0.025], 0);
      for (const ov of seg.joineryOverlays) {
        const ox = segX + ov.xMin * pxPerInch;
        const ow = Math.max(0.015, (ov.xMax - ov.xMin) * pxPerInch);
        const oy = barY + ov.zMin * barH;
        const oh = Math.max(0.015, (ov.zMax - ov.zMin) * barH);
        setFill(doc, ov.isThrough ? COLORS.joineryThroughFill : COLORS.joineryFill);

        if (ov.kind === 'dado' && ov.miterDeg && Math.abs(ov.miterDeg) > 0.05) {
          const boardW = board.rippedWidth ?? board.stockProfile.width;
          const minEdgeIn = Math.min(ow * 0.2, 0.015);
          const dxSkew = Math.min(
            Math.max(0, ow - minEdgeIn),
            Math.abs(Math.tan((ov.miterDeg * Math.PI) / 180)) * boardW * pxPerInch,
          );
          const pts =
            ov.miterDeg > 0
              ? [
                  { x: ox, y: oy },
                  { x: ox + ow - dxSkew, y: oy },
                  { x: ox + ow, y: oy + oh },
                  { x: ox + dxSkew, y: oy + oh },
                ]
              : [
                  { x: ox + dxSkew, y: oy },
                  { x: ox + ow, y: oy },
                  { x: ox + ow - dxSkew, y: oy + oh },
                  { x: ox, y: oy + oh },
                ];
          const deltas = [
            [pts[1].x - pts[0].x, pts[1].y - pts[0].y],
            [pts[2].x - pts[1].x, pts[2].y - pts[1].y],
            [pts[3].x - pts[2].x, pts[3].y - pts[2].y],
          ];
          doc.lines(deltas, pts[0].x, pts[0].y, [1, 1], 'FD', true);
        } else {
          doc.rect(ox, oy, ow, oh, 'FD');
        }
      }
      doc.setLineDashPattern([], 0);
    }

    // Segment internal text labels positioned at polygon centroid / widest horizontal band
    const labelMetrics = computePdfPolygonLabelMetrics(
      polyPts ?? [],
      segX + segW * 0.5,
      barY + barH * 0.5,
      segW,
      barY,
      barY + barH,
    );
    const cx = labelMetrics.cx;
    const cy = labelMetrics.cy;
    const innerMaxW = labelMetrics.chordWidth - 0.06;
    const polySpanY = labelMetrics.maxY - labelMetrics.minY;
    const angleBadge = formatSegmentAnglesBadge(seg);
    const lenLabel = formatInches(seg.cutLength);

    if (innerMaxW >= 0.30) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(innerMaxW >= 0.45 ? 7.8 : 7.0);
      setText(doc, COLORS.ink);
      const nameText = fitTextToWidth(doc, seg.partId, innerMaxW);
      if (angleBadge && innerMaxW >= 0.62 && polySpanY >= 0.45) {
        const y1 = Math.min(
          Math.max(cy - 0.14, labelMetrics.minY + 0.16),
          labelMetrics.maxY - 0.38,
        );
        doc.text(nameText, cx, y1, { align: 'center' });
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.2);
        setText(doc, COLORS.inkMuted);
        doc.text(fitTextToWidth(doc, lenLabel, innerMaxW), cx, y1 + 0.165, { align: 'center' });
        doc.setFontSize(6.4);
        setText(doc, COLORS.amberAccent);
        doc.text(fitTextToWidth(doc, angleBadge, innerMaxW), cx, y1 + 0.325, { align: 'center' });
      } else {
        const y1 = Math.min(
          Math.max(cy - 0.06, labelMetrics.minY + 0.14),
          labelMetrics.maxY - 0.22,
        );
        doc.text(nameText, cx, y1, { align: 'center' });
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(innerMaxW >= 0.45 ? 7.2 : 6.6);
        setText(doc, COLORS.inkMuted);
        doc.text(fitTextToWidth(doc, lenLabel, innerMaxW), cx, y1 + 0.155, { align: 'center' });
      }
    } else if (innerMaxW >= 0.14) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      setText(doc, COLORS.ink);
      doc.text(String(i + 1), cx, cy + 0.03, { align: 'center' });
    }

    // Kerf bar immediately following this segment
    if (seg.kerfAfter > 0 && seg.end < safeBoardLen - 1e-4) {
      const kerfX = barX + seg.end * pxPerInch;
      const kerfW = Math.max(0.018, seg.kerfAfter * pxPerInch);
      const clampedW = Math.min(kerfW, barX + barW - kerfX);
      if (clampedW > 0) {
        setFill(doc, COLORS.kerfDark);
        doc.rect(kerfX, barY, clampedW, barH, 'F');
      }
    }
  }

  // Hatched offcut remainder
  const offcutStart = Math.min(safeBoardLen, Math.max(0, board.usedLength));
  const offcutW = Math.max(0, (safeBoardLen - offcutStart) * pxPerInch);
  if (board.offcutLength > 0.01 && offcutW > 0.015) {
    const offX = barX + offcutStart * pxPerInch;
    setFill(doc, COLORS.stripeBg);
    doc.rect(offX, barY, offcutW, barH, 'F');
    drawHatchedRect(doc, offX, barY, offcutW, barH, 0.085);
    setDraw(doc, COLORS.borderDark);
    doc.setLineWidth(0.008);
    doc.rect(offX, barY, offcutW, barH, 'S');

    if (offcutW >= 0.68) {
      const offLabel = `Offcut ${formatInches(board.offcutLength)}`;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      const lw = Math.min(offcutW - 0.1, doc.getTextWidth(offLabel) + 0.1);
      const lx = offX + offcutW * 0.5;
      setFill(doc, COLORS.white);
      doc.rect(lx - lw * 0.5, barY + barH * 0.5 - 0.08, lw, 0.16, 'F');
      setText(doc, COLORS.inkSubtle);
      doc.text(fitTextToWidth(doc, offLabel, offcutW - 0.14), lx, barY + barH * 0.5 + 0.03, {
        align: 'center',
      });
    }
  }

  // Crisp outer frame redraw so borders stay clean over hatches & kerfs
  setDraw(doc, COLORS.borderDark);
  doc.setLineWidth(0.01);
  doc.rect(barX, barY, barW, barH, 'S');

  // Subtle divider & per-cut checkboxed checklist beneath the board bar
  if (stepEndIdx > stepStartIdx) {
    setDraw(doc, COLORS.border);
    doc.setLineWidth(0.005);
    doc.line(barX, barY + barH + 0.045, barX + barW, barY + barH + 0.045);
    drawCutChecklistSteps(doc, steps, stepStartIdx, stepEndIdx, barX, barW, y + CARD_DIAGRAM_H);
  }
}

/**
 * Draw a continuation card when a single board's cut checklist spans across pages.
 */
function drawBoardContinuationCard(
  doc: jsPDF,
  board: BoardCutPlan,
  x: number,
  y: number,
  w: number,
  h: number,
  steps: readonly BoardCutStep[],
  stepStartIdx: number,
  stepEndIdx: number,
): void {
  setFill(doc, COLORS.white);
  setDraw(doc, COLORS.border);
  doc.setLineWidth(0.01);
  doc.rect(x, y, w, h, 'FD');

  setFill(doc, COLORS.headerBg);
  doc.rect(x, y, w, CONT_HEADER_H, 'FD');

  const contTitle = `Board #${board.boardIndex} — ${board.headerLabel} @ ${formatFeetInches(board.boardLength)}${board.isCustomLength ? ' [CUSTOM]' : ''} (continued)`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  setText(doc, COLORS.ink);
  doc.text(fitTextToWidth(doc, contTitle, w * 0.68), x + 0.12, y + 0.165);

  const rangeText = `Steps ${stepStartIdx + 1}–${stepEndIdx} of ${steps.length}`;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  setText(doc, COLORS.inkMuted);
  doc.text(rangeText, x + w - 0.12, y + 0.165, { align: 'right' });

  const barX = x + 0.18;
  const barW = w - 0.36;
  drawCutChecklistSteps(
    doc,
    steps,
    stepStartIdx,
    stepEndIdx,
    barX,
    barW,
    y + CONT_HEADER_H + CONT_TOP_PAD,
  );
}

interface PlannedBoardChunk {
  board: BoardCutPlan;
  steps: BoardCutStep[];
  isContinuation: boolean;
  stepStartIdx: number;
  stepEndIdx: number;
  y: number;
  height: number;
}

interface PlannedDiagramPage {
  chunks: PlannedBoardChunk[];
  firstBoardIndex: number;
  lastBoardIndex: number;
}

function planBoardDiagramPages(boards: readonly BoardCutPlan[]): PlannedDiagramPage[] {
  const pages: PlannedDiagramPage[] = [];
  let currentChunks: PlannedBoardChunk[] = [];
  let y = DIAGRAM_PAGE_START_Y;

  const flushPage = (): void => {
    if (currentChunks.length === 0) return;
    pages.push({
      chunks: currentChunks,
      firstBoardIndex: currentChunks[0].board.boardIndex,
      lastBoardIndex: currentChunks[currentChunks.length - 1].board.boardIndex,
    });
    currentChunks = [];
    y = DIAGRAM_PAGE_START_Y;
  };

  for (let i = 0; i < boards.length; i++) {
    const board = boards[i];
    const steps = resolveBoardSteps(board);
    const fullH =
      steps.length > 0
        ? CARD_DIAGRAM_H + steps.length * STEP_LINE_H + CARD_BOTTOM_PAD
        : CARD_DIAGRAM_H + 0.08;

    // Case 1: Fits completely on the current page
    if (y + fullH <= DIAGRAM_PAGE_MAX_Y + 1e-6) {
      currentChunks.push({
        board,
        steps,
        isContinuation: false,
        stepStartIdx: 0,
        stepEndIdx: steps.length,
        y,
        height: fullH,
      });
      y += fullH + CARD_GAP;
      continue;
    }

    // Case 2: Start a fresh page if current page already has boards
    if (currentChunks.length > 0) {
      flushPage();
      if (y + fullH <= DIAGRAM_PAGE_MAX_Y + 1e-6) {
        currentChunks.push({
          board,
          steps,
          isContinuation: false,
          stepStartIdx: 0,
          stepEndIdx: steps.length,
          y,
          height: fullH,
        });
        y += fullH + CARD_GAP;
        continue;
      }
    }

    // Case 3: Single board exceeds a full page — split mid-checklist with (continued) headers
    const firstAvail = DIAGRAM_PAGE_MAX_Y - y - CARD_DIAGRAM_H - CARD_BOTTOM_PAD;
    const firstCount = Math.min(steps.length, Math.max(1, Math.floor(firstAvail / STEP_LINE_H)));
    const firstH = CARD_DIAGRAM_H + firstCount * STEP_LINE_H + CARD_BOTTOM_PAD;
    currentChunks.push({
      board,
      steps,
      isContinuation: false,
      stepStartIdx: 0,
      stepEndIdx: firstCount,
      y,
      height: firstH,
    });

    let cursor = firstCount;
    while (cursor < steps.length) {
      flushPage();
      const contAvail = DIAGRAM_PAGE_MAX_Y - y - (CONT_HEADER_H + CONT_TOP_PAD) - CARD_BOTTOM_PAD;
      const contCount = Math.min(
        steps.length - cursor,
        Math.max(1, Math.floor(contAvail / STEP_LINE_H)),
      );
      const contH = CONT_HEADER_H + CONT_TOP_PAD + contCount * STEP_LINE_H + CARD_BOTTOM_PAD;
      currentChunks.push({
        board,
        steps,
        isContinuation: true,
        stepStartIdx: cursor,
        stepEndIdx: cursor + contCount,
        y,
        height: contH,
      });
      cursor += contCount;
      if (cursor >= steps.length) {
        y += contH + CARD_GAP;
      }
    }
  }

  flushPage();
  return pages;
}

/**
 * Draw Page 3+: 1D Board Cutting Diagrams with dynamic vertical pagination and per-cut checklists.
 */
function renderBoardCuttingDiagramPages(doc: jsPDF, params: PlanPdfParams): void {
  const { projectName, kerf, cutList } = params;
  const boards = cutList.boards;

  if (boards.length === 0) {
    if (cutList.sheetPlans.length > 0) {
      return;
    }
    doc.addPage();
    const y = drawPageHeader(
      doc,
      projectName,
      '1D BOARD CUTTING DIAGRAMS',
      `Saw Kerf ${formatInches(kerf)}`,
    );
    setFill(doc, COLORS.stripeBg);
    setDraw(doc, COLORS.border);
    doc.setLineWidth(0.01);
    doc.rect(MARGIN_X, y + 0.2, CONTENT_W, 1.4, 'FD');
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9.5);
    setText(doc, COLORS.inkSubtle);
    doc.text(
      'No cutting diagrams — place parts in the Assembly to generate an optimized cut list.',
      MARGIN_X + CONTENT_W * 0.5,
      y + 0.94,
      { align: 'center' },
    );
    return;
  }

  const plannedPages = planBoardDiagramPages(boards);
  for (let p = 0; p < plannedPages.length; p++) {
    const page = plannedPages[p];
    doc.addPage();
    const boardRange =
      page.firstBoardIndex === page.lastBoardIndex
        ? `Board ${page.firstBoardIndex} of ${boards.length}`
        : `Boards ${page.firstBoardIndex}–${page.lastBoardIndex} of ${boards.length}`;
    const subtitle = `${boardRange} · Saw Kerf ${formatInches(kerf)} · Scale proportional to board length`;
    drawPageHeader(doc, projectName, '1D BOARD CUTTING DIAGRAMS', subtitle);

    for (let c = 0; c < page.chunks.length; c++) {
      const chunk = page.chunks[c];
      if (chunk.isContinuation) {
        drawBoardContinuationCard(
          doc,
          chunk.board,
          MARGIN_X,
          chunk.y,
          CONTENT_W,
          chunk.height,
          chunk.steps,
          chunk.stepStartIdx,
          chunk.stepEndIdx,
        );
      } else {
        drawBoardDiagramCard(
          doc,
          chunk.board,
          MARGIN_X,
          chunk.y,
          CONTENT_W,
          chunk.height,
          chunk.steps,
          chunk.stepStartIdx,
          chunk.stepEndIdx,
        );
      }
    }
  }
}

function sheetStepsToBoardSteps(steps: readonly SheetCutStep[]): BoardCutStep[] {
  return steps.map((step) => {
    const resultingPartName = step.resultingPartName;
    let description = step.text;
    if (resultingPartName) {
      const token = ` -> ${resultingPartName}`;
      const idx = description.indexOf(token);
      if (idx !== -1) {
        const before = description.slice(0, idx).trim();
        const after = description.slice(idx + token.length).trim();
        description = after ? `${before} ${after}` : before;
      }
    }
    return {
      kind: step.kind === 'joinery' ? 'dado' : step.kind,
      description,
      partId: resultingPartName ?? '',
      ...(resultingPartName ? { finishedPartId: resultingPartName } : {}),
    };
  });
}

function computeSheetDiagramBlockHeight(sheet: SheetCutPlan): {
  diagramBlockH: number;
  drawW: number;
  drawH: number;
  scale: number;
} {
  const safeLen = Math.max(sheet.sheetLength, 1);
  const safeWid = Math.max(sheet.sheetWidth, 1);
  const maxDrawW = CONTENT_W - 0.86; // left Z-dim margin + right pad
  const maxDrawH = 3.45;
  const scale = Math.min(maxDrawW / safeLen, maxDrawH / safeWid);
  const drawW = safeLen * scale;
  const drawH = safeWid * scale;
  // Header + top dim/grain + diagram + legend + divider
  const diagramBlockH = CARD_HEADER_H + 0.34 + drawH + 0.24;
  return { diagramBlockH, drawW, drawH, scale };
}

function drawSheetDiagramCard(
  doc: jsPDF,
  sheet: SheetCutPlan,
  x: number,
  y: number,
  w: number,
  h: number,
  steps: readonly BoardCutStep[],
  stepStartIdx: number,
  stepEndIdx: number,
): void {
  const { diagramBlockH, drawW, drawH, scale } = computeSheetDiagramBlockHeight(sheet);
  const thicknessLabel = formatPlywoodThickness(sheet.stockProfile.thickness);
  const usedPct =
    sheet.totalArea > 1e-6
      ? Math.max(0, Math.min(100, (sheet.usedArea / sheet.totalArea) * 100))
      : 0;

  // Card outer border
  setFill(doc, COLORS.white);
  setDraw(doc, COLORS.border);
  doc.setLineWidth(0.01);
  doc.rect(x, y, w, h, 'FD');

  // Card header strip
  setFill(doc, COLORS.headerBg);
  doc.rect(x, y, w, CARD_HEADER_H, 'FD');

  const sheetTitle = `Sheet #${sheet.sheetIndex} — ${thicknessLabel} Plywood (${sheet.sheetLabel})`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  setText(doc, COLORS.ink);
  doc.text(fitTextToWidth(doc, sheetTitle, w * 0.54), x + 0.12, y + 0.165);

  const grainNote = sheet.grainRotationAllowed ? '90° rotation allowed' : 'Grain locked';
  const metrics = `${usedPct.toFixed(1)}% used · ${sheet.wastePercent.toFixed(1)}% waste · ${grainNote}`;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  setText(doc, COLORS.inkMuted);
  doc.text(fitTextToWidth(doc, metrics, w * 0.44), x + w - 0.12, y + 0.165, { align: 'right' });

  // 2D scaled sheet box centered horizontally with left Z-dim space
  const leftMargin = 0.54;
  const rightMargin = 0.24;
  const availW = w - leftMargin - rightMargin;
  const sheetX = x + leftMargin + (availW - drawW) * 0.5;
  const sheetY = y + CARD_HEADER_H + 0.3;

  // Top X-axis outer dimension line
  setDraw(doc, COLORS.inkSubtle);
  doc.setLineWidth(0.006);
  const topDimY = sheetY - 0.12;
  doc.line(sheetX, topDimY, sheetX + drawW, topDimY);
  doc.line(sheetX, topDimY - 0.04, sheetX, topDimY + 0.04);
  doc.line(sheetX + drawW, topDimY - 0.04, sheetX + drawW, topDimY + 0.04);

  const lenLabel = formatFeetInches(sheet.sheetLength);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  const lenTextW = doc.getTextWidth(lenLabel) + 0.12;
  setFill(doc, COLORS.white);
  doc.rect(sheetX + drawW * 0.5 - lenTextW * 0.5, topDimY - 0.065, lenTextW, 0.13, 'F');
  setText(doc, COLORS.ink);
  doc.text(lenLabel, sheetX + drawW * 0.5, topDimY + 0.03, { align: 'center' });

  // Subtle face-grain indicator along +X
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.2);
  setText(doc, COLORS.inkMuted);
  doc.text('Face grain ->', sheetX + drawW, sheetY - 0.19, { align: 'right' });

  // Left Z-axis outer dimension line
  const leftDimX = sheetX - 0.12;
  setDraw(doc, COLORS.inkSubtle);
  doc.setLineWidth(0.006);
  doc.line(leftDimX, sheetY, leftDimX, sheetY + drawH);
  doc.line(leftDimX - 0.04, sheetY, leftDimX + 0.04, sheetY);
  doc.line(leftDimX - 0.04, sheetY + drawH, leftDimX + 0.04, sheetY + drawH);

  const widLabel = formatFeetInches(sheet.sheetWidth);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  setText(doc, COLORS.ink);
  doc.text(widLabel, leftDimX - 0.07, sheetY + drawH * 0.5 + 0.025, { align: 'right' });

  // Raw sheet background + hatched waste pattern
  setFill(doc, COLORS.stripeBg);
  setDraw(doc, COLORS.borderDark);
  doc.setLineWidth(0.01);
  doc.rect(sheetX, sheetY, drawW, drawH, 'FD');
  drawHatchedRect(doc, sheetX, sheetY, drawW, drawH, 0.11);

  // Placed parts
  for (let i = 0; i < sheet.placedParts.length; i++) {
    const part = sheet.placedParts[i];
    const px = sheetX + part.x * scale;
    const py = sheetY + part.z * scale;
    const pw = Math.max(0.015, part.length * scale);
    const ph = Math.max(0.015, part.width * scale);

    const polyPts =
      part.outline2D && part.outline2D.length >= 3
        ? part.outline2D.map((pt) => ({
            x: px + pt.x * scale,
            y: py + pt.z * ph,
          }))
        : null;

    setFill(doc, COLORS.birchFill);
    setDraw(doc, COLORS.woodStroke);
    doc.setLineWidth(0.009);
    if (polyPts) {
      const deltas: number[][] = [];
      for (let k = 1; k < polyPts.length; k++) {
        deltas.push([polyPts[k].x - polyPts[k - 1].x, polyPts[k].y - polyPts[k - 1].y]);
      }
      doc.lines(deltas, polyPts[0].x, polyPts[0].y, [1, 1], 'FD', true);
    } else {
      doc.rect(px, py, pw, ph, 'FD');
    }

    // Dashed joinery overlays (dados, grooves, rabbets, cutouts)
    if (part.joinery2D && part.joinery2D.length > 0) {
      setDraw(doc, COLORS.woodStroke);
      doc.setLineWidth(0.008);
      doc.setLineDashPattern([0.04, 0.025], 0);
      for (const ov of part.joinery2D) {
        const ox = px + ov.xMin * scale;
        const ow = Math.max(0.015, (ov.xMax - ov.xMin) * scale);
        const oy = py + ov.zMin * ph;
        const oh = Math.max(0.015, (ov.zMax - ov.zMin) * ph);
        setFill(doc, ov.isThrough ? COLORS.joineryThroughFill : COLORS.joineryFill);
        doc.rect(ox, oy, ow, oh, 'FD');
      }
      doc.setLineDashPattern([], 0);
    }

    // Part label + L × W dimensions
    const labelMetrics = computePdfPolygonLabelMetrics(
      polyPts ?? [],
      px + pw * 0.5,
      py + ph * 0.5,
      pw,
      py,
      py + ph,
    );
    const cx = labelMetrics.cx;
    const cy = labelMetrics.cy;
    const innerMaxW = labelMetrics.chordWidth - 0.06;
    const innerMaxH = labelMetrics.maxY - labelMetrics.minY;
    const partTitle = part.rotated ? `${part.partName} [90°]` : part.partName;
    const dimsText = `${formatInches(part.length)} × ${formatInches(part.width)}`;

    if (innerMaxW >= 0.42 && innerMaxH >= 0.3) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(innerMaxW >= 0.85 ? 7.8 : 6.8);
      setText(doc, COLORS.ink);
      doc.text(fitTextToWidth(doc, partTitle, innerMaxW), cx, cy - 0.02, { align: 'center' });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(innerMaxW >= 0.85 ? 7.0 : 6.2);
      setText(doc, COLORS.inkMuted);
      doc.text(fitTextToWidth(doc, dimsText, innerMaxW), cx, cy + 0.115, { align: 'center' });
    } else if (innerMaxW >= 0.22 && innerMaxH >= 0.16) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.2);
      setText(doc, COLORS.ink);
      doc.text(fitTextToWidth(doc, partTitle, innerMaxW), cx, cy + 0.025, { align: 'center' });
    }
  }

  // Guillotine cut lines (dashed rip & crosscut paths)
  if (sheet.cutLines.length > 0) {
    doc.setLineWidth(0.011);
    doc.setLineDashPattern([0.055, 0.032], 0);
    for (const line of sheet.cutLines) {
      setDraw(doc, line.orientation === 'rip' ? COLORS.amberBar : COLORS.cutCrosscutBlue);
      doc.line(
        sheetX + line.x1 * scale,
        sheetY + line.z1 * scale,
        sheetX + line.x2 * scale,
        sheetY + line.z2 * scale,
      );
    }
    doc.setLineDashPattern([], 0);
  }

  // Crisp outer sheet border redraw
  setDraw(doc, COLORS.borderDark);
  doc.setLineWidth(0.012);
  doc.rect(sheetX, sheetY, drawW, drawH, 'S');

  // Compact legend row beneath sheet diagram
  const legendY = sheetY + drawH + 0.14;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  setText(doc, COLORS.inkMuted);
  let lx = x + 0.18;
  setDraw(doc, COLORS.amberBar);
  doc.setLineWidth(0.011);
  doc.setLineDashPattern([0.04, 0.025], 0);
  doc.line(lx, legendY - 0.025, lx + 0.22, legendY - 0.025);
  doc.setLineDashPattern([], 0);
  doc.text('Rip cut', lx + 0.27, legendY);

  lx += 0.85;
  setDraw(doc, COLORS.cutCrosscutBlue);
  doc.setLineDashPattern([0.04, 0.025], 0);
  doc.line(lx, legendY - 0.025, lx + 0.22, legendY - 0.025);
  doc.setLineDashPattern([], 0);
  doc.text('Crosscut', lx + 0.27, legendY);

  lx += 0.95;
  setFill(doc, COLORS.stripeBg);
  setDraw(doc, COLORS.borderDark);
  doc.setLineWidth(0.006);
  doc.rect(lx, legendY - 0.075, 0.14, 0.085, 'FD');
  doc.text('Offcut / waste', lx + 0.19, legendY);

  // Subtle divider & checkboxed breakdown steps
  if (stepEndIdx > stepStartIdx) {
    const barX = x + 0.18;
    const barW = w - 0.36;
    const dividerY = y + diagramBlockH - 0.03;
    setDraw(doc, COLORS.border);
    doc.setLineWidth(0.005);
    doc.line(barX, dividerY, barX + barW, dividerY);
    drawCutChecklistSteps(doc, steps, stepStartIdx, stepEndIdx, barX, barW, y + diagramBlockH + 0.02);
  }
}

function drawSheetContinuationCard(
  doc: jsPDF,
  sheet: SheetCutPlan,
  x: number,
  y: number,
  w: number,
  h: number,
  steps: readonly BoardCutStep[],
  stepStartIdx: number,
  stepEndIdx: number,
): void {
  const thicknessLabel = formatPlywoodThickness(sheet.stockProfile.thickness);

  setFill(doc, COLORS.white);
  setDraw(doc, COLORS.border);
  doc.setLineWidth(0.01);
  doc.rect(x, y, w, h, 'FD');

  setFill(doc, COLORS.headerBg);
  doc.rect(x, y, w, CONT_HEADER_H, 'FD');

  const contTitle = `Sheet #${sheet.sheetIndex} — ${thicknessLabel} Plywood (${sheet.sheetLabel}) (continued)`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  setText(doc, COLORS.ink);
  doc.text(fitTextToWidth(doc, contTitle, w * 0.68), x + 0.12, y + 0.165);

  const rangeText = `Steps ${stepStartIdx + 1}–${stepEndIdx} of ${steps.length}`;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  setText(doc, COLORS.inkMuted);
  doc.text(rangeText, x + w - 0.12, y + 0.165, { align: 'right' });

  const barX = x + 0.18;
  const barW = w - 0.36;
  drawCutChecklistSteps(
    doc,
    steps,
    stepStartIdx,
    stepEndIdx,
    barX,
    barW,
    y + CONT_HEADER_H + CONT_TOP_PAD,
  );
}

interface PlannedSheetChunk {
  sheet: SheetCutPlan;
  steps: BoardCutStep[];
  isContinuation: boolean;
  stepStartIdx: number;
  stepEndIdx: number;
  y: number;
  height: number;
}

interface PlannedSheetPage {
  chunks: PlannedSheetChunk[];
  firstSheetIndex: number;
  lastSheetIndex: number;
}

function planSheetDiagramPages(sheets: readonly SheetCutPlan[]): PlannedSheetPage[] {
  const pages: PlannedSheetPage[] = [];
  let currentChunks: PlannedSheetChunk[] = [];
  let y = DIAGRAM_PAGE_START_Y;

  const flushPage = (): void => {
    if (currentChunks.length === 0) return;
    pages.push({
      chunks: currentChunks,
      firstSheetIndex: currentChunks[0].sheet.sheetIndex,
      lastSheetIndex: currentChunks[currentChunks.length - 1].sheet.sheetIndex,
    });
    currentChunks = [];
    y = DIAGRAM_PAGE_START_Y;
  };

  for (let i = 0; i < sheets.length; i++) {
    const sheet = sheets[i];
    const steps = sheetStepsToBoardSteps(sheet.cutSteps);
    const { diagramBlockH } = computeSheetDiagramBlockHeight(sheet);
    const fullH =
      steps.length > 0
        ? diagramBlockH + 0.02 + steps.length * STEP_LINE_H + CARD_BOTTOM_PAD
        : diagramBlockH + 0.06;

    // Case 1: Fits completely on the current page
    if (y + fullH <= DIAGRAM_PAGE_MAX_Y + 1e-6) {
      currentChunks.push({
        sheet,
        steps,
        isContinuation: false,
        stepStartIdx: 0,
        stepEndIdx: steps.length,
        y,
        height: fullH,
      });
      y += fullH + CARD_GAP;
      continue;
    }

    // Case 2: Start a fresh page if current page already has sheets
    if (currentChunks.length > 0) {
      flushPage();
      if (y + fullH <= DIAGRAM_PAGE_MAX_Y + 1e-6) {
        currentChunks.push({
          sheet,
          steps,
          isContinuation: false,
          stepStartIdx: 0,
          stepEndIdx: steps.length,
          y,
          height: fullH,
        });
        y += fullH + CARD_GAP;
        continue;
      }
    }

    // Case 3: Split checklist across continuation pages
    const firstAvail = DIAGRAM_PAGE_MAX_Y - y - diagramBlockH - 0.02 - CARD_BOTTOM_PAD;
    const firstCount = Math.min(steps.length, Math.max(0, Math.floor(firstAvail / STEP_LINE_H)));
    const firstH =
      firstCount > 0
        ? diagramBlockH + 0.02 + firstCount * STEP_LINE_H + CARD_BOTTOM_PAD
        : diagramBlockH + 0.06;
    currentChunks.push({
      sheet,
      steps,
      isContinuation: false,
      stepStartIdx: 0,
      stepEndIdx: firstCount,
      y,
      height: firstH,
    });

    let cursor = firstCount;
    while (cursor < steps.length) {
      flushPage();
      const contAvail = DIAGRAM_PAGE_MAX_Y - y - (CONT_HEADER_H + CONT_TOP_PAD) - CARD_BOTTOM_PAD;
      const contCount = Math.min(
        steps.length - cursor,
        Math.max(1, Math.floor(contAvail / STEP_LINE_H)),
      );
      const contH = CONT_HEADER_H + CONT_TOP_PAD + contCount * STEP_LINE_H + CARD_BOTTOM_PAD;
      currentChunks.push({
        sheet,
        steps,
        isContinuation: true,
        stepStartIdx: cursor,
        stepEndIdx: cursor + contCount,
        y,
        height: contH,
      });
      cursor += contCount;
      if (cursor >= steps.length) {
        y += contH + CARD_GAP;
      }
    }
  }

  flushPage();
  return pages;
}

/**
 * Draw 2D Plywood Sheet Cutting Diagram pages with scaled vector layouts and breakdown checklists.
 */
function renderSheetCuttingDiagramPages(doc: jsPDF, params: PlanPdfParams): void {
  const { projectName, kerf, cutList } = params;
  const sheets = cutList.sheetPlans;
  if (sheets.length === 0) return;

  const plannedPages = planSheetDiagramPages(sheets);
  for (let p = 0; p < plannedPages.length; p++) {
    const page = plannedPages[p];
    doc.addPage();
    const sheetRange =
      page.firstSheetIndex === page.lastSheetIndex
        ? `Sheet ${page.firstSheetIndex} of ${sheets.length}`
        : `Sheets ${page.firstSheetIndex}–${page.lastSheetIndex} of ${sheets.length}`;
    const subtitle = `${sheetRange} · Saw Kerf ${formatInches(kerf)} · 2D guillotine sheet breakdown`;
    drawPageHeader(doc, projectName, '2D PLYWOOD SHEET DIAGRAMS', subtitle);

    for (let c = 0; c < page.chunks.length; c++) {
      const chunk = page.chunks[c];
      if (chunk.isContinuation) {
        drawSheetContinuationCard(
          doc,
          chunk.sheet,
          MARGIN_X,
          chunk.y,
          CONTENT_W,
          chunk.height,
          chunk.steps,
          chunk.stepStartIdx,
          chunk.stepEndIdx,
        );
      } else {
        drawSheetDiagramCard(
          doc,
          chunk.sheet,
          MARGIN_X,
          chunk.y,
          CONTENT_W,
          chunk.height,
          chunk.steps,
          chunk.stepStartIdx,
          chunk.stepEndIdx,
        );
      }
    }
  }
}

/**
 * Stamp consistent page footers (`Page X of Y`) on every page.
 */
function renderFooters(doc: jsPDF, projectName: string, planDate: Date): void {
  const totalPages = doc.getNumberOfPages();
  const dateStr = formatIsoDate(planDate);

  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    setDraw(doc, COLORS.border);
    doc.setLineWidth(0.008);
    doc.line(MARGIN_X, FOOTER_RULE_Y, MARGIN_X + CONTENT_W, FOOTER_RULE_Y);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    setText(doc, COLORS.inkSubtle);
    doc.text(`Knifeline CAD · ${projectName} · ${dateStr}`, MARGIN_X, FOOTER_TEXT_Y);
    doc.text(`Page ${p} of ${totalPages}`, MARGIN_X + CONTENT_W, FOOTER_TEXT_Y, { align: 'right' });
  }
}

/**
 * Build a clean kebab-case PDF filename from a project name (e.g. "Sawhorse" -> "sawhorse-plan.pdf").
 */
export function buildPlanPdfFileName(projectName: string): string {
  const slug = projectName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'knifeline'}-plan.pdf`;
}

/**
 * Compose a complete multi-page US Letter workshop plan PDF document.
 * Pure function taking pre-captured views so it runs identically in browser & Node tests.
 */
export function generatePlanPdf(params: PlanPdfParams): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'in',
    format: 'letter',
  });

  const projectName = params.projectName.trim() || 'Untitled Project';
  const normalizedParams: PlanPdfParams = { ...params, projectName };
  const planDate = params.date ?? new Date();

  // Page 1: Assembly Plan (2×2 views + vector dimension arrows)
  renderAssemblyPlanPage(doc, normalizedParams, planDate);

  // Page 2+: Shopping List (BOM) & Parts Schedule
  doc.addPage();
  renderShoppingListAndSchedulePages(doc, normalizedParams);

  // Page 3+: 1D Board Cutting Diagrams (5 boards/page)
  renderBoardCuttingDiagramPages(doc, normalizedParams);

  // Subsequent pages (when plywood sheets exist): 2D Plywood Sheet Cutting Diagrams
  renderSheetCuttingDiagramPages(doc, normalizedParams);

  // Stamp Page X of Y footers across all pages
  renderFooters(doc, projectName, planDate);

  return doc;
}

/**
 * Generate the PDF and return an object Blob URL suitable for `<iframe src={blobUrl}>`.
 * Callers should revoke prior URLs via `URL.revokeObjectURL(url)` on regeneration.
 */
export function generatePlanPdfBlobUrl(params: PlanPdfParams): string {
  const doc = generatePlanPdf(params);
  const blobUrl = doc.output('bloburl');
  return typeof blobUrl === 'string' ? blobUrl : String(blobUrl);
}

/**
 * Generate and trigger a browser download of `<project-name>-plan.pdf`.
 */
export function downloadPlanPdf(params: PlanPdfParams, fileName?: string): void {
  const doc = generatePlanPdf(params);
  doc.save(fileName ?? buildPlanPdfFileName(params.projectName));
}
