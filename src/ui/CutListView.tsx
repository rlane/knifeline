import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { optimizeCutList } from '../cutlist/optimizer.ts';
import { formatPlywoodThickness } from '../dsl/lumber.ts';
import {
  formatFeetInches,
  formatInches,
  formatLengthWithDecimal,
} from '../dsl/units.ts';
import { downloadPlanPdf, generatePlanPdfBlobUrl } from '../pdf/exportPdf.ts';
import { useProjectStore } from '../store/projectStore.ts';
import type {
  BoardCutPlan,
  BoardCutSegment,
  ConvexPart,
  EndCutSpec,
  PartInstance,
  SheetCutPlan,
  SheetCutStep,
} from '../types.ts';
import {
  captureAssemblyViews,
  type CapturedAssemblyViews,
  type PdfViewName,
} from '../viewport/PdfRenderer.ts';

function computeAssemblyOverallSize(
  parts: Map<string, ConvexPart>,
  instances: PartInstance[],
): { length: number; width: number; height: number } {
  const worldBox = new THREE.Box3();
  const matrix = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3(1, 1, 1);
  const wp = new THREE.Vector3();
  let hasVerts = false;

  for (const instance of instances) {
    const part = parts.get(instance.partId);
    if (!part || part.faces.length === 0) continue;

    pos.set(instance.position[0], instance.position[1], instance.position[2]);
    quat
      .set(
        instance.quaternion[0],
        instance.quaternion[1],
        instance.quaternion[2],
        instance.quaternion[3],
      )
      .normalize();
    matrix.compose(pos, quat, scale);

    for (const face of part.faces) {
      for (const v of face.vertices) {
        wp.set(v.x, v.y, v.z).applyMatrix4(matrix);
        worldBox.expandByPoint(wp);
        hasVerts = true;
      }
    }
  }

  if (!hasVerts || worldBox.isEmpty()) {
    return { length: 0, width: 0, height: 0 };
  }

  const size = worldBox.getSize(new THREE.Vector3());
  return {
    length: Math.abs(size.x) < 1e-6 ? 0 : size.x,
    width: Math.abs(size.z) < 1e-6 ? 0 : size.z,
    height: Math.abs(size.y) < 1e-6 ? 0 : size.y,
  };
}

const FALLBACK_WHITE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

function buildFallbackCapturedViews(): CapturedAssemblyViews {
  const makeView = (view: PdfViewName) => ({
    view,
    dataUrl: FALLBACK_WHITE_PNG,
    widthPx: 900,
    heightPx: 675,
    projectedBounds: { minU: 0.5, maxU: 0.5, minV: 0.5, maxV: 0.5 },
  });
  return {
    views: {
      isometric: makeView('isometric'),
      front: makeView('front'),
      side: makeView('side'),
      top: makeView('top'),
    },
    overallSize: { length: 0, width: 0, height: 0 },
  };
}

function compactEndAngle(end: EndCutSpec): string {
  if (end.isSquare) return 'Sq';
  const parts: string[] = [];
  if (Math.abs(end.miterDeg) >= 0.05) {
    const v = Number.isInteger(end.miterDeg) ? `${end.miterDeg}` : end.miterDeg.toFixed(1);
    parts.push(`${v}°`);
  }
  if (Math.abs(end.bevelDeg) >= 0.05) {
    const v = Number.isInteger(end.bevelDeg) ? `${end.bevelDeg}` : end.bevelDeg.toFixed(1);
    parts.push(`${v}°B`);
  }
  return parts.join('/');
}

function formatSegmentAngleBadge(seg: BoardCutSegment): string | null {
  if (seg.leftEnd.isSquare && seg.rightEnd.isSquare) return null;
  if (
    !seg.leftEnd.isSquare &&
    !seg.rightEnd.isSquare &&
    Math.abs(seg.leftEnd.miterDeg - seg.rightEnd.miterDeg) < 0.05 &&
    Math.abs(seg.leftEnd.bevelDeg - seg.rightEnd.bevelDeg) < 0.05
  ) {
    return compactEndAngle(seg.leftEnd);
  }
  return `${compactEndAngle(seg.leftEnd)}/${compactEndAngle(seg.rightEnd)}`;
}

interface PolygonLabelMetrics {
  cx: number;
  cy: number;
  chordWidth: number;
  minY: number;
  maxY: number;
}

function computePolygonLabelMetrics(
  pts: ReadonlyArray<{ x: number; y: number }>,
  fallbackCx: number,
  fallbackCy: number,
  fallbackW: number,
  fallbackMinY: number,
  fallbackMaxY: number,
): PolygonLabelMetrics {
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

function BoardDiagramCard({ board }: { board: BoardCutPlan }) {
  const svgW = 800;
  const barX = 2;
  const barW = svgW - barX * 2;
  const rulerY = 21;
  const barY = 26;
  const barH = 44;
  const svgH = 76;

  const safeLen = Math.max(board.boardLength, 1);
  const pxPerInch = barW / safeLen;
  const majorStep = safeLen > 144 ? 24 : 12;
  const minorStep = majorStep / 2;

  const ticks: Array<{ inch: number; x: number; major: boolean }> = [];
  for (let inch = 0; inch <= safeLen + 1e-6; inch += minorStep) {
    const clamped = Math.min(inch, safeLen);
    const major =
      Math.abs(clamped % majorStep) < 1e-4 || Math.abs(clamped - safeLen) < 1e-4;
    ticks.push({ inch: clamped, x: barX + clamped * pxPerInch, major });
  }
  if (Math.abs(safeLen % minorStep) >= 1e-4) {
    ticks.push({ inch: safeLen, x: barX + barW, major: true });
  }

  const offcutStart = Math.min(safeLen, Math.max(0, board.usedLength));
  const offcutX = barX + offcutStart * pxPerInch;
  const offcutW = Math.max(0, (safeLen - offcutStart) * pxPerInch);
  const gradId = `wood-grad-${board.boardIndex}`;
  const hatchId = `offcut-hatch-${board.boardIndex}`;
  const wasteHatchId = `waste-hatch-${board.boardIndex}`;

  return (
    <div
      data-testid={`board-diagram-${board.boardIndex}`}
      className="rounded-lg border border-[#2E3440] bg-[#20242B] p-3"
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-[#E6E8EC]">
          <span className="font-semibold">Board #{board.boardIndex}</span>
          <span className="text-[#9AA2B1]">—</span>
          <span>
            {board.headerLabel} × {formatFeetInches(board.boardLength)} ({Math.round(board.boardLength)}&quot;)
          </span>
          {board.isCustomLength && (
            <span className="rounded bg-[#E08E45]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#E08E45] ring-1 ring-[#E08E45]/40">
              Custom
            </span>
          )}
        </div>
        <div className="font-mono text-[11px] text-[#9AA2B1]">
          Used {formatInches(board.usedLength)} · Offcut {formatInches(board.offcutLength)} ·{' '}
          <span className="text-[#E6E8EC]">{board.yieldPercent.toFixed(1)}%</span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="block h-auto w-full select-none"
        role="img"
        aria-label={`Board #${board.boardIndex} ${board.headerLabel} cutting diagram`}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#E6B274" />
            <stop offset="100%" stopColor="#D6944D" />
          </linearGradient>
          <pattern
            id={hatchId}
            width="8"
            height="8"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="8" height="8" fill="#B6BDC9" />
            <line x1="0" y1="0" x2="0" y2="8" stroke="#8C95A6" strokeWidth="2" />
          </pattern>
          <pattern
            id={wasteHatchId}
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(-45)"
          >
            <rect width="6" height="6" fill="#232730" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="#303746" strokeWidth="1.5" />
          </pattern>
        </defs>

        {/* Flush 0" to boardLength tick ruler */}
        <line x1={barX} y1={rulerY} x2={barX + barW} y2={rulerY} stroke="#454E5E" strokeWidth="1" />
        {ticks.map((t, idx) => {
          const isStart = t.inch === 0;
          const isEnd = Math.abs(t.inch - safeLen) < 1e-4;
          const anchor = isStart ? 'start' : isEnd ? 'end' : 'middle';
          return (
            <g key={`${t.inch}-${idx}`}>
              <line
                x1={t.x}
                y1={t.major ? rulerY - 6 : rulerY - 3}
                x2={t.x}
                y2={rulerY}
                stroke={t.major ? '#6B7588' : '#454E5E'}
                strokeWidth="1"
              />
              {t.major && (
                <text
                  x={t.x}
                  y={rulerY - 9}
                  textAnchor={anchor}
                  fill="#9AA2B1"
                  fontSize="10"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  {Math.round(t.inch)}&quot;
                </text>
              )}
            </g>
          );
        })}

        {/* Recessed dark-gray raw-board track behind segments (exposes trimmed miter/triangle waste) */}
        <rect
          x={barX}
          y={barY}
          width={barW}
          height={barH}
          rx={3}
          fill={`url(#${wasteHatchId})`}
          stroke="#454E5E"
          strokeWidth="1"
        />

        {/* Cut segments & kerf bars */}
        {board.segments.map((seg, idx) => {
          const segX = barX + seg.start * pxPerInch;
          const segW = Math.max(2, seg.cutLength * pxPerInch);
          const angleBadge = formatSegmentAngleBadge(seg);
          const lenStr = formatInches(seg.cutLength);
          const fullLabel = angleBadge
            ? `${seg.partId} · ${lenStr} · ${angleBadge}`
            : `${seg.partId} · ${lenStr}`;
          const shortLabel = `${seg.partId} · ${lenStr}`;

          const polyPts =
            seg.outline && seg.outline.length >= 3
              ? seg.outline.map((pt) => ({
                  x: segX + pt.x * pxPerInch,
                  y: barY + pt.z * barH,
                }))
              : null;

          const labelMetrics = computePolygonLabelMetrics(
            polyPts ?? [],
            segX + segW / 2,
            barY + barH / 2,
            segW,
            barY,
            barY + barH,
          );
          const centerX = labelMetrics.cx;
          const centerY = labelMetrics.cy;
          const availW = labelMetrics.chordWidth;
          const twoLineY1 = Math.min(
            Math.max(centerY - 2, labelMetrics.minY + 12),
            labelMetrics.maxY - 15,
          );
          const twoLineY2 = twoLineY1 + 12;
          const maxPartChars = Math.max(4, Math.floor((availW - 6) / 5.8));
          const compactPartId =
            seg.partId.length > maxPartChars
              ? `${seg.partId.slice(0, Math.max(3, maxPartChars - 1))}…`
              : seg.partId;

          const kerfX = barX + seg.end * pxPerInch;
          const kerfW =
            seg.kerfAfter > 0 && seg.end < safeLen - 1e-4
              ? Math.min(Math.max(2.5, seg.kerfAfter * pxPerInch), barX + barW - kerfX)
              : 0;

          return (
            <g key={`${seg.partId}-${idx}`}>
              <title>
                {`${seg.partId}: ${lenStr} (${formatInches(seg.start)}–${formatInches(seg.end)}) | Ends: ${seg.leftEnd.label} / ${seg.rightEnd.label}`}
              </title>
              {polyPts ? (
                <polygon
                  points={polyPts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}
                  fill={`url(#${gradId})`}
                  stroke="#2B1D10"
                  strokeWidth="1.2"
                  strokeLinejoin="round"
                />
              ) : (
                <rect
                  x={segX}
                  y={barY}
                  width={segW}
                  height={barH}
                  rx={2}
                  fill={`url(#${gradId})`}
                  stroke="#2B1D10"
                  strokeWidth="1.2"
                />
              )}
              {seg.bevelLines?.map((bl, bIdx) => (
                <line
                  key={bIdx}
                  x1={segX + bl.x1 * pxPerInch}
                  y1={barY + bl.z1 * barH}
                  x2={segX + bl.x2 * pxPerInch}
                  y2={barY + bl.z2 * barH}
                  stroke="#78350F"
                  strokeWidth="1.2"
                  strokeDasharray="3 2"
                />
              ))}
              {seg.joineryOverlays?.map((ov, oIdx) => {
                const ox = segX + ov.xMin * pxPerInch;
                const ow = Math.max(2, (ov.xMax - ov.xMin) * pxPerInch);
                const oy = barY + ov.zMin * barH;
                const oh = Math.max(2, (ov.zMax - ov.zMin) * barH);
                const fill = ov.isThrough
                  ? 'rgba(24, 27, 32, 0.34)'
                  : 'rgba(120, 53, 15, 0.20)';

                if (ov.kind === 'dado' && ov.miterDeg && Math.abs(ov.miterDeg) > 0.05) {
                  const boardW = board.rippedWidth ?? board.stockProfile.width;
                  const minEdgePx = Math.min(ow * 0.2, 2);
                  const dxSkew = Math.min(
                    Math.max(0, ow - minEdgePx),
                    Math.abs(Math.tan((ov.miterDeg * Math.PI) / 180)) * boardW * pxPerInch,
                  );
                  const pts =
                    ov.miterDeg > 0
                      ? [
                          `${ox.toFixed(2)},${oy.toFixed(2)}`,
                          `${(ox + ow - dxSkew).toFixed(2)},${oy.toFixed(2)}`,
                          `${(ox + ow).toFixed(2)},${(oy + oh).toFixed(2)}`,
                          `${(ox + dxSkew).toFixed(2)},${(oy + oh).toFixed(2)}`,
                        ]
                      : [
                          `${(ox + dxSkew).toFixed(2)},${oy.toFixed(2)}`,
                          `${(ox + ow).toFixed(2)},${oy.toFixed(2)}`,
                          `${(ox + ow - dxSkew).toFixed(2)},${(oy + oh).toFixed(2)}`,
                          `${ox.toFixed(2)},${(oy + oh).toFixed(2)}`,
                        ];
                  return (
                    <polygon
                      key={`jo-${oIdx}`}
                      data-testid="joinery-overlay"
                      points={pts.join(' ')}
                      fill={fill}
                      stroke="#5C2808"
                      strokeWidth="1.2"
                      strokeDasharray="3 2"
                    />
                  );
                }

                return (
                  <rect
                    key={`jo-${oIdx}`}
                    data-testid="joinery-overlay"
                    x={ox}
                    y={oy}
                    width={ow}
                    height={oh}
                    fill={fill}
                    stroke="#5C2808"
                    strokeWidth="1.2"
                    strokeDasharray="3 2"
                  />
                );
              })}

              {availW >= 115 ? (
                <text
                  x={centerX}
                  y={centerY + 4.5}
                  textAnchor="middle"
                  fill="#181B20"
                  fontSize="12"
                  fontWeight="600"
                >
                  {fullLabel.length * 6.8 <= availW - 10 ? fullLabel : shortLabel}
                </text>
              ) : availW >= 44 ? (
                <>
                  <text
                    x={centerX}
                    y={twoLineY1}
                    textAnchor="middle"
                    fill="#181B20"
                    fontSize={availW >= 58 ? '10.5' : '9.5'}
                    fontWeight="600"
                  >
                    {compactPartId}
                  </text>
                  <text
                    x={centerX}
                    y={twoLineY2}
                    textAnchor="middle"
                    fill="#3F240D"
                    fontSize={availW >= 58 ? '10' : '9.5'}
                    fontWeight="500"
                  >
                    {lenStr}
                  </text>
                </>
              ) : availW >= 20 ? (
                <text
                  x={centerX}
                  y={centerY + 4}
                  textAnchor="middle"
                  fill="#181B20"
                  fontSize="10"
                  fontWeight="700"
                >
                  {idx + 1}
                </text>
              ) : null}

              {kerfW > 0 && (
                <rect x={kerfX} y={barY} width={kerfW} height={barH} fill="#0F1115" />
              )}
            </g>
          );
        })}

        {/* Diagonal-hatched offcut remainder */}
        {board.offcutLength > 0.01 && offcutW > 2 && (
          <g>
            <title>{`Offcut remainder: ${formatInches(board.offcutLength)}`}</title>
            <rect
              x={offcutX}
              y={barY}
              width={offcutW}
              height={barH}
              rx={2}
              fill={`url(#${hatchId})`}
              stroke="#4B5563"
              strokeWidth="1"
            />
            {offcutW >= 82 ? (
              <g>
                <rect
                  x={offcutX + offcutW / 2 - Math.min(offcutW / 2 - 4, 52)}
                  y={barY + 12}
                  width={Math.min(offcutW - 8, 104)}
                  height={20}
                  rx={3}
                  fill="#E5E7EB"
                  fillOpacity="0.9"
                />
                <text
                  x={offcutX + offcutW / 2}
                  y={barY + 26}
                  textAnchor="middle"
                  fill="#181B20"
                  fontSize="11"
                  fontWeight="600"
                >
                  Offcut {formatInches(board.offcutLength)}
                </text>
              </g>
            ) : offcutW >= 34 ? (
              <g>
                <rect
                  x={offcutX + 2}
                  y={barY + 6}
                  width={offcutW - 4}
                  height={barH - 12}
                  rx={2}
                  fill="#E5E7EB"
                  fillOpacity="0.92"
                />
                <text
                  x={offcutX + offcutW / 2}
                  y={barY + 20}
                  textAnchor="middle"
                  fill="#181B20"
                  fontSize="9"
                  fontWeight="600"
                >
                  Offcut
                </text>
                <text
                  x={offcutX + offcutW / 2}
                  y={barY + 32}
                  textAnchor="middle"
                  fill="#181B20"
                  fontSize="9"
                  fontWeight="600"
                >
                  {formatInches(board.offcutLength)}
                </text>
              </g>
            ) : null}
          </g>
        )}

        {/* Crisp outer board frame */}
        <rect
          x={barX}
          y={barY}
          width={barW}
          height={barH}
          rx={3}
          fill="none"
          stroke="#454E5E"
          strokeWidth="1"
          pointerEvents="none"
        />
      </svg>
    </div>
  );
}

function parseSheetStepDisplay(step: SheetCutStep): {
  bodyText: string;
  badgePartName?: string;
} {
  if (!step.resultingPartName) {
    return { bodyText: step.text };
  }
  const arrowToken = ` -> ${step.resultingPartName}`;
  const idx = step.text.indexOf(arrowToken);
  if (idx !== -1) {
    const before = step.text.slice(0, idx).trim();
    const after = step.text.slice(idx + arrowToken.length).trim();
    const bodyText = after ? `${before} ${after}` : before;
    return { bodyText, badgePartName: step.resultingPartName };
  }
  return { bodyText: step.text, badgePartName: step.resultingPartName };
}

function SheetDiagramCard({ sheet }: { sheet: SheetCutPlan }) {
  const safeLen = Math.max(sheet.sheetLength, 1);
  const safeWid = Math.max(sheet.sheetWidth, 1);

  const svgW = 800;
  const marginLeft = 46;
  const marginRight = 18;
  const marginTop = 30;
  const marginBottom = 14;
  const availW = svgW - marginLeft - marginRight;
  const maxDrawH = 420;

  const pxPerInch = Math.min(availW / safeLen, maxDrawH / safeWid);
  const drawW = safeLen * pxPerInch;
  const drawH = safeWid * pxPerInch;
  const sheetX = marginLeft + (availW - drawW) * 0.5;
  const sheetY = marginTop;
  const svgH = Math.ceil(marginTop + drawH + marginBottom);

  const usedPct =
    sheet.totalArea > 1e-6
      ? Math.max(0, Math.min(100, (sheet.usedArea / sheet.totalArea) * 100))
      : 0;
  const thicknessLabel = formatPlywoodThickness(sheet.stockProfile.thickness);

  const birchGradId = `sheet-birch-grad-${sheet.sheetIndex}`;
  const wasteHatchId = `sheet-waste-hatch-${sheet.sheetIndex}`;

  const toSvgX = (inX: number) => sheetX + inX * pxPerInch;
  const toSvgY = (inZ: number) => sheetY + inZ * pxPerInch;
  const hasRotatedPart = sheet.placedParts.some((p) => p.rotated);

  return (
    <div
      data-testid="sheet-cut-plan"
      data-sheet-index={sheet.sheetIndex}
      className="rounded-lg border border-[#2E3440] bg-[#20242B] p-3"
    >
      {/* Card Header */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#E6E8EC]">
          <span className="font-semibold">Sheet #{sheet.sheetIndex}</span>
          <span className="text-[#9AA2B1]">—</span>
          <span>
            {thicknessLabel} Plywood ({sheet.sheetLabel})
          </span>
          <span
            data-testid="sheet-grain-badge"
            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ${
              sheet.grainRotationAllowed
                ? 'bg-sky-500/15 text-sky-300 ring-sky-400/35'
                : 'bg-[#E8D5B5]/15 text-[#E8D5B5] ring-[#E8D5B5]/35'
            }`}
          >
            {sheet.grainRotationAllowed ? '90° rotation allowed' : 'Grain locked'}
          </span>
        </div>

        <div
          data-testid="sheet-utilization-pill"
          className="rounded-full border border-[#2E3440] bg-[#181B20] px-2.5 py-0.5 font-mono text-[11px] text-[#9AA2B1]"
        >
          <span className="font-semibold text-[#E6E8EC]">{usedPct.toFixed(1)}%</span> used ·{' '}
          <span>{sheet.wastePercent.toFixed(1)}% waste</span>
        </div>
      </div>

      {/* 2D Proportional SVG Sheet Diagram */}
      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="block h-auto w-full select-none"
        role="img"
        aria-label={`Sheet #${sheet.sheetIndex} ${thicknessLabel} Plywood ${sheet.sheetLabel} 2D cutting diagram`}
      >
        <defs>
          <linearGradient id={birchGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F2E2C4" />
            <stop offset="100%" stopColor="#DFC69B" />
          </linearGradient>
          <pattern
            id={wasteHatchId}
            width="9"
            height="9"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="9" height="9" fill="#252A34" />
            <line x1="0" y1="0" x2="0" y2="9" stroke="#333A48" strokeWidth="1.6" />
          </pattern>
        </defs>

        {/* Top X-axis outer dimension line + face grain indicator */}
        <line
          x1={sheetX}
          y1={sheetY - 11}
          x2={sheetX + drawW}
          y2={sheetY - 11}
          stroke="#596377"
          strokeWidth="1"
        />
        <line
          x1={sheetX}
          y1={sheetY - 15}
          x2={sheetX}
          y2={sheetY - 7}
          stroke="#596377"
          strokeWidth="1"
        />
        <line
          x1={sheetX + drawW}
          y1={sheetY - 15}
          x2={sheetX + drawW}
          y2={sheetY - 7}
          stroke="#596377"
          strokeWidth="1"
        />
        <rect
          x={sheetX + drawW * 0.5 - 32}
          y={sheetY - 20}
          width={64}
          height={15}
          rx={3}
          fill="#20242B"
        />
        <text
          x={sheetX + drawW * 0.5}
          y={sheetY - 9}
          textAnchor="middle"
          fill="#CBD5E1"
          fontSize="10.5"
          fontWeight="600"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {formatFeetInches(sheet.sheetLength)}
        </text>

        {/* Subtle face-grain arrow indicator along +X */}
        <g opacity="0.85">
          <line
            x1={sheetX + drawW - 108}
            y1={sheetY - 21}
            x2={sheetX + drawW - 10}
            y2={sheetY - 21}
            stroke="#C7B28E"
            strokeWidth="1"
          />
          <polygon
            points={`${sheetX + drawW - 10},${sheetY - 21} ${sheetX + drawW - 16},${sheetY - 24} ${sheetX + drawW - 16},${sheetY - 18}`}
            fill="#C7B28E"
          />
          <text
            x={sheetX + drawW - 60}
            y={sheetY - 23}
            textAnchor="middle"
            fill="#C7B28E"
            fontSize="8.5"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            face grain
          </text>
        </g>

        {/* Left Z-axis outer dimension line */}
        <line
          x1={sheetX - 14}
          y1={sheetY}
          x2={sheetX - 14}
          y2={sheetY + drawH}
          stroke="#596377"
          strokeWidth="1"
        />
        <line
          x1={sheetX - 18}
          y1={sheetY}
          x2={sheetX - 10}
          y2={sheetY}
          stroke="#596377"
          strokeWidth="1"
        />
        <line
          x1={sheetX - 18}
          y1={sheetY + drawH}
          x2={sheetX - 10}
          y2={sheetY + drawH}
          stroke="#596377"
          strokeWidth="1"
        />
        <g
          transform={`translate(${sheetX - 24}, ${sheetY + drawH * 0.5}) rotate(-90)`}
        >
          <text
            x={0}
            y={0}
            textAnchor="middle"
            fill="#CBD5E1"
            fontSize="10.5"
            fontWeight="600"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            {formatFeetInches(sheet.sheetWidth)}
          </text>
        </g>

        {/* Raw plywood sheet background with subtle diagonal waste/offcut hatch */}
        <rect
          x={sheetX}
          y={sheetY}
          width={drawW}
          height={drawH}
          rx={2}
          fill={`url(#${wasteHatchId})`}
          stroke="#64748B"
          strokeWidth="1.2"
        />

        {/* Placed parts */}
        {sheet.placedParts.map((part, idx) => {
          const px = toSvgX(part.x);
          const py = toSvgY(part.z);
          const pw = Math.max(2, part.length * pxPerInch);
          const ph = Math.max(2, part.width * pxPerInch);

          const polyPts =
            part.outline2D && part.outline2D.length >= 3
              ? part.outline2D.map((pt) => ({
                  x: px + pt.x * pxPerInch,
                  y: py + pt.z * ph,
                }))
              : null;

          const labelMetrics = computePolygonLabelMetrics(
            polyPts ?? [],
            px + pw * 0.5,
            py + ph * 0.5,
            pw,
            py,
            py + ph,
          );
          const cx = labelMetrics.cx;
          const cy = labelMetrics.cy;
          const availLabelW = labelMetrics.chordWidth;
          const availLabelH = labelMetrics.maxY - labelMetrics.minY;

          const dimsStr = `${formatInches(part.length)} × ${formatInches(part.width)}`;
          const rotReserve = part.rotated ? 3 : 0;
          const maxChars = Math.max(4, Math.floor((availLabelW - 8) / 6.2) - rotReserve);
          const fittedName =
            part.partName.length > maxChars
              ? `${part.partName.slice(0, Math.max(3, maxChars - 1))}…`
              : part.partName;
          const nameFontSize = availLabelW >= 110 && availLabelH >= 48 ? 12 : 10.5;
          const approxNameW = fittedName.length * (nameFontSize * 0.58);

          return (
            <g
              key={`${part.partId}-${part.copyIndex}-${idx}`}
              data-testid="sheet-placed-part"
            >
              <title>
                {`${part.partName}: ${dimsStr} @ (${formatInches(part.x)}, ${formatInches(part.z)})${part.rotated ? ' · Rotated 90°' : ''}`}
              </title>

              {polyPts ? (
                <polygon
                  points={polyPts
                    .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
                    .join(' ')}
                  fill={`url(#${birchGradId})`}
                  stroke="#3A2814"
                  strokeWidth="1.25"
                  strokeLinejoin="round"
                />
              ) : (
                <rect
                  x={px}
                  y={py}
                  width={pw}
                  height={ph}
                  fill={`url(#${birchGradId})`}
                  stroke="#3A2814"
                  strokeWidth="1.25"
                />
              )}

              {/* Dashed joinery overlays (dados, grooves, rabbets, cutouts) */}
              {part.joinery2D?.map((ov, oIdx) => {
                const ox = px + ov.xMin * pxPerInch;
                const ow = Math.max(2, (ov.xMax - ov.xMin) * pxPerInch);
                const oy = py + ov.zMin * ph;
                const oh = Math.max(2, (ov.zMax - ov.zMin) * ph);
                const fill = ov.isThrough
                  ? 'rgba(24, 27, 32, 0.34)'
                  : 'rgba(120, 53, 15, 0.20)';
                return (
                  <rect
                    key={`sjo-${oIdx}`}
                    data-testid="sheet-joinery-overlay"
                    x={ox}
                    y={oy}
                    width={ow}
                    height={oh}
                    fill={fill}
                    stroke="#5C2808"
                    strokeWidth="1.15"
                    strokeDasharray="3 2"
                  />
                );
              })}

              {/* Part Name & L × W label */}
              {availLabelW >= 54 && availLabelH >= 28 ? (
                <>
                  <text
                    x={part.rotated ? cx - 6 : cx}
                    y={cy - 2}
                    textAnchor="middle"
                    fill="#181B20"
                    fontSize={nameFontSize}
                    fontWeight="700"
                  >
                    {fittedName}
                  </text>
                  {part.rotated && (
                    <g
                      data-testid="sheet-part-rotated-icon"
                      transform={`translate(${cx + approxNameW * 0.5 - 2}, ${cy - 11})`}
                    >
                      <path
                        d="M 7.5 4.2 A 3.6 3.6 0 1 1 5.6 1.5"
                        fill="none"
                        stroke="#473016"
                        strokeWidth="1.35"
                        strokeLinecap="round"
                      />
                      <polygon points="8.6,4.5 5.8,3.6 7.4,1.6" fill="#473016" />
                    </g>
                  )}
                  <text
                    x={cx}
                    y={cy + 12}
                    textAnchor="middle"
                    fill="#473016"
                    fontSize={availLabelW >= 110 && availLabelH >= 48 ? '10.5' : '9.5'}
                    fontWeight="600"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {dimsStr}
                  </text>
                </>
              ) : availLabelW >= 28 && availLabelH >= 16 ? (
                <text
                  x={cx}
                  y={cy + 3.5}
                  textAnchor="middle"
                  fill="#181B20"
                  fontSize="9.5"
                  fontWeight="700"
                >
                  {fittedName}
                </text>
              ) : null}
            </g>
          );
        })}

        {/* Guillotine rip & crosscut breakdown paths */}
        {sheet.cutLines.map((line, idx) => {
          const isRip = line.orientation === 'rip';
          const x1 = toSvgX(line.x1);
          const y1 = toSvgY(line.z1);
          const x2 = toSvgX(line.x2);
          const y2 = toSvgY(line.z2);
          return (
            <g key={`cutline-${idx}`} data-testid="sheet-cut-line">
              <title>{line.label}</title>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#0F1115"
                strokeWidth="2.4"
                strokeOpacity="0.65"
              />
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={isRip ? '#F59E0B' : '#38BDF8'}
                strokeWidth="1.5"
                strokeDasharray="6 3"
              />
            </g>
          );
        })}

        {/* Crisp outer sheet border */}
        <rect
          x={sheetX}
          y={sheetY}
          width={drawW}
          height={drawH}
          rx={2}
          fill="none"
          stroke="#7C879C"
          strokeWidth="1.25"
          pointerEvents="none"
        />
      </svg>

      {/* Compact Diagram Legend */}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10.5px] text-[#9AA2B1]">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-[#F59E0B]" />
          Rip cut
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-[#38BDF8]" />
          Crosscut
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-3.5 rounded-[2px] border border-[#64748B] bg-[#2B313D]" />
          Offcut / waste
        </span>
        {hasRotatedPart && (
          <span className="inline-flex items-center gap-1 text-[#CBD5E1]">
            <svg
              aria-hidden="true"
              viewBox="0 0 12 12"
              className="h-3 w-3 shrink-0"
            >
              <path
                d="M 9.2 5.4 A 4 4 0 1 1 7.1 2.3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <polygon points="10.4,5.7 7.3,4.7 9.1,2.5" fill="currentColor" />
            </svg>
            Rotated 90° across grain
          </span>
        )}
      </div>

      {/* Ordered Step-by-step Sheet Breakdown Checklist */}
      {sheet.cutSteps.length > 0 && (
        <div
          data-testid="sheet-cut-steps"
          className="mt-2.5 border-t border-[#2E3440] pt-2.5"
        >
          <div className="mb-1.5 text-[10.5px] font-semibold tracking-wide text-[#9AA2B1] uppercase">
            Sheet Breakdown Steps
          </div>
          <ol className="space-y-1.5">
            {sheet.cutSteps.map((step) => {
              const { bodyText, badgePartName } = parseSheetStepDisplay(step);
              return (
                <li
                  key={step.id}
                  className="flex items-start gap-2 text-xs leading-snug text-[#CBD5E1]"
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 inline-block h-3 w-3 shrink-0 rounded-[2px] border border-[#6B7588]"
                  />
                  <span className="min-w-0 flex-1">
                    <span>{bodyText}</span>
                    {badgePartName && (
                      <span className="ml-1.5 inline-flex items-center rounded bg-[#E08E45]/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[#F2C97D] ring-1 ring-[#E08E45]/35">
                        → {badgePartName}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}

export function CutListView() {
  const projectName = useProjectStore((s) => s.name);
  const kerf = useProjectStore((s) => s.settings.kerf);
  const allowSheetRotation = useProjectStore((s) => Boolean(s.settings.allowSheetRotation));
  const setAllowSheetRotation = useProjectStore((s) => s.setAllowSheetRotation);
  const evaluation = useProjectStore((s) => s.evaluation);
  const partCache = useProjectStore((s) => s.partCache);
  const instances = useProjectStore((s) => s.instances);

  const resolvedPartsMap = useMemo(() => {
    const merged = new Map<string, ConvexPart>(partCache);
    for (const [id, part] of evaluation.parts.entries()) {
      merged.set(id, part);
    }
    return merged;
  }, [partCache, evaluation.parts]);

  const cutList = useMemo(
    () => optimizeCutList(resolvedPartsMap, instances, kerf, { allowSheetRotation }),
    [resolvedPartsMap, instances, kerf, allowSheetRotation],
  );

  const totalPartsCount = useMemo(
    () => cutList.schedule.reduce((sum, row) => sum + row.quantity, 0),
    [cutList.schedule],
  );

  const overallSize = useMemo(
    () => computeAssemblyOverallSize(resolvedPartsMap, instances),
    [resolvedPartsMap, instances],
  );
  const hasOverallGeometry =
    overallSize.length > 1e-4 ||
    overallSize.width > 1e-4 ||
    overallSize.height > 1e-4;

  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);

  const blobUrlRef = useRef<string | null>(null);
  const capturedCacheRef = useRef<{
    parts: Map<string, ConvexPart>;
    instances: typeof instances;
    views: CapturedAssemblyViews;
  } | null>(null);
  const hasGeneratedOnceRef = useRef<boolean>(false);

  const buildPdfPreview = useCallback(() => {
    setIsGenerating(true);
    setPreviewError(null);
    try {
      const captured = captureAssemblyViews(resolvedPartsMap, instances);
      capturedCacheRef.current = {
        parts: resolvedPartsMap,
        instances,
        views: captured,
      };
      const nextUrl = generatePlanPdfBlobUrl({
        projectName,
        kerf,
        cutList,
        capturedViews: captured,
      });

      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
      }
      blobUrlRef.current = nextUrl;
      setPdfBlobUrl(nextUrl);
      hasGeneratedOnceRef.current = true;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to render WebGL PDF preview.';
      setPreviewError(message);
      capturedCacheRef.current = null;
    } finally {
      setIsGenerating(false);
    }
  }, [resolvedPartsMap, instances, projectName, kerf, cutList]);

  // Generate on mount immediately, then debounce 250ms on subsequent state changes
  useEffect(() => {
    let cancelled = false;
    const delayMs = hasGeneratedOnceRef.current ? 250 : 0;
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        buildPdfPreview();
      }
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [buildPdfPreview]);

  // Always revoke active Blob URL on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  const handleExportPdf = () => {
    const cache = capturedCacheRef.current;
    let captured =
      cache && cache.parts === resolvedPartsMap && cache.instances === instances
        ? cache.views
        : null;
    if (!captured) {
      try {
        captured = captureAssemblyViews(resolvedPartsMap, instances);
        capturedCacheRef.current = {
          parts: resolvedPartsMap,
          instances,
          views: captured,
        };
      } catch {
        captured = buildFallbackCapturedViews();
      }
    }
    downloadPlanPdf({
      projectName,
      kerf,
      cutList,
      capturedViews: captured,
    });
  };

  const clampedYield = Math.max(0, Math.min(100, cutList.overallYieldPercent));
  const hasAnyStock = cutList.boards.length > 0 || cutList.sheetPlans.length > 0;
  const offcutPct = hasAnyStock ? Math.max(0, 100 - clampedYield) : 0;
  const totalSheetSqFt = useMemo(
    () =>
      cutList.sheetPlans.reduce((sum, s) => sum + (s.totalArea || 0) / 144, 0),
    [cutList.sheetPlans],
  );

  return (
    <div className="flex h-full w-full min-h-0 overflow-hidden bg-[#181B20] text-[#E6E8EC]">
      {/* Left Column (~60%): Optimized Cut List, Shopping List, 1D/2D SVG Diagrams & Parts Schedule */}
      <section className="flex min-w-0 flex-[3] flex-col overflow-y-auto border-r border-[#2E3440] p-5">
        {/* Header Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[#E6E8EC]">
              Optimized Cut List &amp; Shopping List
            </h1>
            <p className="text-xs text-[#9AA2B1]">
              {cutList.sheetPlans.length > 0 && cutList.boards.length > 0
                ? 'Kerf-aware 1D board & 2D plywood sheet packing computed from placed Assembly instances'
                : cutList.sheetPlans.length > 0
                  ? '2D kerf-aware guillotine sheet packing computed from placed Assembly instances'
                  : '1D kerf-aware board packing computed from placed Assembly instances'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {cutList.sheetPlans.length > 0 && (
              <label
                title="Ignore plywood face grain direction to pack parts more tightly"
                className="flex cursor-pointer items-center gap-2 rounded-md border border-[#2E3440] bg-[#20242B] px-3 py-1.5 text-xs text-[#E6E8EC] transition-colors hover:border-[#454E5E]"
              >
                <input
                  type="checkbox"
                  data-testid="cutlist-sheet-rotation-toggle"
                  checked={allowSheetRotation}
                  onChange={(e) => setAllowSheetRotation(e.target.checked)}
                  className="h-3.5 w-3.5 cursor-pointer accent-[#E08E45]"
                />
                <span className="font-medium">Allow 90° sheet rotation</span>
              </label>
            )}
            <div
              data-testid="cutlist-overall-dims"
              title={
                hasOverallGeometry
                  ? `Assembled overall dimensions (L × W × H): ${formatLengthWithDecimal(overallSize.length).combined} × ${formatLengthWithDecimal(overallSize.width).combined} × ${formatLengthWithDecimal(overallSize.height).combined}`
                  : 'No parts placed in assembly'
              }
              className="flex items-center gap-2 rounded-md border border-[#2E3440] bg-[#20242B] px-3 py-1.5 text-xs"
            >
              <span className="text-[10px] font-semibold tracking-wide text-[#9AA2B1] uppercase">
                Overall (L × W × H)
              </span>
              <span className="font-mono font-semibold text-[#E6E8EC]">
                {hasOverallGeometry
                  ? `${formatInches(overallSize.length)} × ${formatInches(overallSize.width)} × ${formatInches(overallSize.height)}`
                  : '0" × 0" × 0"'}
              </span>
            </div>
            <button
              type="button"
              onClick={handleExportPdf}
              className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-[#E08E45] px-4 py-2 text-xs font-semibold text-[#181B20] shadow-sm transition-colors hover:bg-[#EA9E59]"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                fill="currentColor"
                className="h-4 w-4"
              >
                <path
                  fillRule="evenodd"
                  d="M4.5 2A1.5 1.5 0 0 0 3 3.5v13A1.5 1.5 0 0 0 4.5 18h11a1.5 1.5 0 0 0 1.5-1.5V7.621a1.5 1.5 0 0 0-.44-1.06l-4.12-4.122A1.5 1.5 0 0 0 11.378 2H4.5Zm5.5 5a.75.75 0 0 1 .75.75v3.69l1.22-1.22a.75.75 0 1 1 1.06 1.06l-2.5 2.5a.75.75 0 0 1-1.06 0l-2.5-2.5a.75.75 0 1 1 1.06-1.06l1.22 1.22V7.75A.75.75 0 0 1 10 7Z"
                  clipRule="evenodd"
                />
              </svg>
              Export PDF Plan
            </button>
          </div>
        </div>

        {/* 3 Summary KPI Cards */}
        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
          {/* Card 1: Raw Lumber / Sheet Goods Needed */}
          <div className="rounded-lg border border-[#2E3440] bg-[#20242B] p-3.5">
            <div className="text-xs font-medium text-[#9AA2B1]">
              {cutList.sheetPlans.length > 0 && cutList.boards.length > 0
                ? 'Raw Lumber & Sheets Needed'
                : cutList.sheetPlans.length > 0
                  ? 'Sheet Goods Needed'
                  : 'Raw Lumber Needed'}
            </div>
            <div className="mt-1.5 space-y-1">
              {cutList.bom.length === 0 ? (
                <div className="text-sm font-medium text-[#9AA2B1]">No boards required</div>
              ) : (
                cutList.bom.map((entry, idx) => (
                  <div
                    key={`${entry.stockLabel}-${entry.boardLength}-${entry.boardLengthLabel}-${entry.rippedNote ?? ''}-${idx}`}
                    className="flex flex-wrap items-baseline gap-1.5 text-base font-semibold leading-tight text-[#E6E8EC]"
                  >
                    {entry.material === 'plywood' ? (
                      <span>
                        {entry.quantity}× {entry.stockLabel} · {entry.boardLengthLabel}
                      </span>
                    ) : (
                      <span>
                        {entry.quantity} × {entry.stockLabel} @ {entry.boardLengthLabel}
                      </span>
                    )}
                    {entry.rippedNote && (
                      <span className="text-[11px] font-normal text-[#9AA2B1]">
                        ({entry.rippedNote})
                      </span>
                    )}
                    {entry.isCustomLength && (
                      <span className="rounded bg-[#E08E45]/20 px-1 py-0.5 text-[10px] font-semibold text-[#E08E45]">
                        Custom
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
            <div className="mt-2 font-mono text-[11px] text-[#9AA2B1]">
              {cutList.boards.length > 0 && cutList.sheetPlans.length > 0 ? (
                <>
                  {formatFeetInches(cutList.totalBoardLength)} (
                  {(cutList.totalBoardLength / 12).toFixed(1)} lin. ft) ·{' '}
                  {cutList.sheetPlans.length}{' '}
                  {cutList.sheetPlans.length === 1 ? 'sheet' : 'sheets'} (
                  {totalSheetSqFt.toFixed(1)} sq. ft)
                </>
              ) : cutList.sheetPlans.length > 0 ? (
                <>
                  Total: {cutList.sheetPlans.length}{' '}
                  {cutList.sheetPlans.length === 1 ? 'sheet' : 'sheets'} (
                  {totalSheetSqFt.toFixed(1)} sq. ft)
                </>
              ) : (
                <>
                  Total: {formatFeetInches(cutList.totalBoardLength)} (
                  {(cutList.totalBoardLength / 12).toFixed(1)} lin. ft)
                </>
              )}
            </div>
          </div>

          {/* Card 2: Material Yield */}
          <div className="rounded-lg border border-[#2E3440] bg-[#20242B] p-3.5">
            <div className="text-xs font-medium text-[#9AA2B1]">Material Yield</div>
            <div className="mt-1.5 text-2xl font-bold tracking-tight text-[#E6E8EC]">
              {clampedYield.toFixed(1)}%
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#2E3440]">
              <div
                className={`h-full rounded-full transition-all ${
                  clampedYield >= 70 ? 'bg-emerald-400' : 'bg-[#E08E45]'
                }`}
                style={{ width: `${clampedYield}%` }}
              />
            </div>
            <div className="mt-1.5 text-[11px] text-[#9AA2B1]">
              {offcutPct.toFixed(1)}% offcut &amp; kerf
            </div>
          </div>

          {/* Card 3: Saw Kerf */}
          <div className="rounded-lg border border-[#2E3440] bg-[#20242B] p-3.5">
            <div className="text-xs font-medium text-[#9AA2B1]">Saw Kerf</div>
            <div className="mt-1.5 font-mono text-xl font-bold tracking-tight text-[#E6E8EC]">
              {formatInches(kerf, 32)}{' '}
              <span className="text-sm font-medium text-[#9AA2B1]">
                ({kerf.toFixed(3)}&quot;)
              </span>
            </div>
            <div className="mt-2 text-[11px] text-[#9AA2B1]">
              {totalPartsCount} cut {totalPartsCount === 1 ? 'part' : 'parts'} across{' '}
              {cutList.boards.length > 0 && cutList.sheetPlans.length > 0
                ? `${cutList.boards.length} ${cutList.boards.length === 1 ? 'board' : 'boards'} & ${cutList.sheetPlans.length} ${cutList.sheetPlans.length === 1 ? 'sheet' : 'sheets'}`
                : cutList.sheetPlans.length > 0
                  ? `${cutList.sheetPlans.length} ${cutList.sheetPlans.length === 1 ? 'sheet' : 'sheets'}`
                  : `${cutList.boards.length} ${cutList.boards.length === 1 ? 'board' : 'boards'}`}
            </div>
          </div>
        </div>

        {/* Custom-Length / Optimizer Warning Banner */}
        {cutList.warnings.length > 0 && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-[#E08E45]/50 bg-[#E08E45]/10 px-3.5 py-2.5 text-xs text-[#F3C08C]"
          >
            <div className="font-semibold text-[#E08E45]">Cut List Notices</div>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {cutList.warnings.map((warning, idx) => (
                <li key={idx}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        {/* 1D Board Cutting Diagrams */}
        {(cutList.boards.length > 0 || cutList.sheetPlans.length === 0) && (
          <div className="mt-5">
            <div className="mb-2.5 flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-[#E6E8EC]">
                1D Board Cutting Diagrams{' '}
                <span className="font-normal text-[#9AA2B1]">(8&apos; Standard Stock)</span>
              </h2>
              <span className="text-[11px] text-[#9AA2B1]">
                Hover any segment for exact tape-measure stops
              </span>
            </div>

            {cutList.boards.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#2E3440] bg-[#20242B]/60 p-6 text-center text-xs text-[#9AA2B1]">
                No parts placed in the Assembly yet. Add parts in the Assembly tab to generate
                optimized cutting diagrams.
              </div>
            ) : (
              <div className="space-y-3">
                {cutList.boards.map((board) => (
                  <BoardDiagramCard key={board.boardIndex} board={board} />
                ))}
              </div>
            )}
          </div>
        )}

        {/* 2D Plywood Sheet Diagrams */}
        {cutList.sheetPlans.length > 0 && (
          <div data-testid="cutlist-sheet-diagrams" className="mt-5">
            <div className="mb-2.5 flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-[#E6E8EC]">
                Plywood Sheet Diagrams{' '}
                <span className="font-normal text-[#9AA2B1]">(2D Guillotine Layouts)</span>
              </h2>
              <span className="text-[11px] text-[#9AA2B1]">
                Hover any panel for coordinates &amp; cut lines
              </span>
            </div>
            <div className="space-y-3">
              {cutList.sheetPlans.map((sheet) => (
                <SheetDiagramCard key={sheet.sheetIndex} sheet={sheet} />
              ))}
            </div>
          </div>
        )}

        {/* Parts Schedule Table */}
        <div className="mt-5 pb-4">
          <h2 className="mb-2.5 text-sm font-semibold text-[#E6E8EC]">Parts Schedule</h2>
          <div className="overflow-hidden rounded-lg border border-[#2E3440] bg-[#20242B]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#2E3440] bg-[#262B34] text-[11px] font-semibold uppercase tracking-wide text-[#9AA2B1]">
                  <th className="px-3.5 py-2">Part</th>
                  <th className="px-3.5 py-2 text-right">Qty</th>
                  <th className="px-3.5 py-2">Stock</th>
                  <th className="px-3.5 py-2 text-right">Length</th>
                  <th className="px-3.5 py-2">End Cuts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2E3440]">
                {cutList.schedule.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3.5 py-4 text-center text-[#9AA2B1]">
                      No parts in assembly schedule.
                    </td>
                  </tr>
                ) : (
                  cutList.schedule.map((row) => (
                    <tr
                      key={row.partId}
                      className="transition-colors hover:bg-[#262B34]/70"
                    >
                      <td className="px-3.5 py-2 font-medium text-[#E6E8EC]">{row.partId}</td>
                      <td className="px-3.5 py-2 text-right font-mono text-[#E6E8EC]">
                        {row.quantity}
                      </td>
                      <td className="px-3.5 py-2 text-[#E6E8EC]">
                        {row.stockLabel}
                        {(row.rippedWidth !== undefined || row.rippedThickness !== undefined) && (
                          <span className="ml-1 text-[#9AA2B1]">
                            (
                            {[
                              row.rippedWidth !== undefined
                                ? `rip ${formatInches(row.rippedWidth)}`
                                : null,
                              row.rippedThickness !== undefined
                                ? `rip ${formatInches(row.rippedThickness)} thick`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(', ')}
                            )
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-2 text-right font-mono text-[#E6E8EC]">
                        {formatInches(row.cutLength)}
                      </td>
                      <td className="px-3.5 py-2 text-[#9AA2B1]">{row.endCutsLabel}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Right Column (~40%): Native Browser PDF Print Preview */}
      <aside className="flex min-w-[340px] flex-[2] flex-col bg-[#16191E]">
        <div className="flex shrink-0 items-center justify-between border-b border-[#2E3440] bg-[#20242B] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-[#E6E8EC]">PDF Print Preview</h2>
            {isGenerating && (
              <span className="rounded bg-[#E08E45]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#E08E45]">
                Updating…
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={buildPdfPreview}
            disabled={isGenerating}
            className="cursor-pointer rounded bg-[#262B34] px-2.5 py-1 text-xs font-medium text-[#E6E8EC] ring-1 ring-[#2E3440] transition-colors hover:bg-[#2F3642] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Refresh Preview
          </button>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col p-3">
          {previewError ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-[#2E3440] bg-[#20242B] p-6 text-center">
              <p className="text-sm font-medium text-[#E6E8EC]">
                PDF Preview Unavailable
              </p>
              <p className="mt-1 max-w-xs text-xs text-[#9AA2B1]">{previewError}</p>
              <button
                type="button"
                onClick={buildPdfPreview}
                className="mt-3 cursor-pointer rounded bg-[#E08E45] px-3 py-1.5 text-xs font-semibold text-[#181B20] hover:bg-[#EA9E59]"
              >
                Retry Preview
              </button>
            </div>
          ) : pdfBlobUrl ? (
            <iframe
              src={pdfBlobUrl}
              title="Knifeline PDF Plan Preview"
              className="h-full w-full flex-1 rounded-md border border-[#2E3440] bg-white shadow-lg"
            />
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-lg border border-[#2E3440] bg-[#20242B] text-xs text-[#9AA2B1]">
              Rendering 4-view assembly snapshots and composing PDF plan…
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
