import type {
  DrawingDocument,
  PartInstance,
  ProjectFile,
  ProjectSettings,
} from '../types';
import { DEFAULT_SAWHORSE_PROJECT } from './defaultProject';

export interface GalleryProjectEntry {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  tags: readonly string[];
  initialMode: 'drawing' | 'cut-editor' | 'assembly';
  project: ProjectFile;
}

type Quat = [number, number, number, number];

function createStandardSettings(): ProjectSettings {
  return {
    units: 'imperial',
    kerf: 0.125,
    gridSnap: { enabled: true, step: 0.125 },
    angleSnap: { enabled: true, stepDeg: 15 },
  };
}

function quatFromAxisAngle(
  ax: number,
  ay: number,
  az: number,
  deg: number,
): Quat {
  const len = Math.hypot(ax, ay, az);
  const rad = ((deg * Math.PI) / 180) * 0.5;
  const s = Math.sin(rad) / len;
  const c = Math.cos(rad);
  return [ax * s, ay * s, az * s, c];
}

function quatMultiply(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  const x = aw * bx + ax * bw + ay * bz - az * by;
  const y = aw * by - ax * bz + ay * bw + az * bx;
  const z = aw * bz + ax * by - ay * bx + az * bw;
  const w = aw * bw - ax * bx - ay * by - az * bz;
  const norm = Math.hypot(x, y, z, w);
  return [x / norm, y / norm, z / norm, w / norm];
}

const Q_IDENTITY: Quat = [0, 0, 0, 1];
const Q_RX_90 = quatFromAxisAngle(1, 0, 0, 90);
const Q_RY_90 = quatFromAxisAngle(0, 1, 0, 90);
const Q_RY_180 = quatFromAxisAngle(0, 1, 0, 180);
const Q_RZ_90 = quatFromAxisAngle(0, 0, 1, 90);

// ---------------------------------------------------------------------------
// 2. Parametric Shop Table (48" × 24" × 30")
// ---------------------------------------------------------------------------

function buildShopTableProject(): ProjectFile {
  const TABLE_W = 48;
  const TABLE_D = 24;
  const TABLE_H = 30;
  const TOP_T = 1.5;
  const LEG_W = 3.5;
  const LEG_T = 1.5;
  const APRON_H = 3.5;

  const LEG_H = TABLE_H - TOP_T; // 28.5"
  const APRON_Y_BOT = LEG_H - APRON_H; // 25.0"
  const SIDE_X0 = 58;
  const SIDE_X1 = SIDE_X0 + TABLE_D; // 82"

  const drawing: DrawingDocument = {
    points: [
      // Front Elevation (X in [0, 48], Y in [0, 30])
      { id: 'f_top_tl', x: 0, y: TABLE_H },
      { id: 'f_top_tr', x: TABLE_W, y: TABLE_H },
      { id: 'f_top_bl', x: 0, y: LEG_H },
      { id: 'f_top_br', x: TABLE_W, y: LEG_H },
      { id: 'f_legL_bo', x: 0, y: 0 },
      { id: 'f_legL_bi', x: LEG_W, y: 0 },
      { id: 'f_legL_ti', x: LEG_W, y: LEG_H },
      { id: 'f_legR_bi', x: TABLE_W - LEG_W, y: 0 },
      { id: 'f_legR_bo', x: TABLE_W, y: 0 },
      { id: 'f_legR_ti', x: TABLE_W - LEG_W, y: LEG_H },
      { id: 'f_apr_bl', x: LEG_W, y: APRON_Y_BOT },
      { id: 'f_apr_br', x: TABLE_W - LEG_W, y: APRON_Y_BOT },

      // Side Elevation (X in [58, 82], Y in [0, 30])
      { id: 's_top_tl', x: SIDE_X0, y: TABLE_H },
      { id: 's_top_tr', x: SIDE_X1, y: TABLE_H },
      { id: 's_top_bl', x: SIDE_X0, y: LEG_H },
      { id: 's_top_br', x: SIDE_X1, y: LEG_H },
      { id: 's_legB_bo', x: SIDE_X0, y: 0 },
      { id: 's_legB_bi', x: SIDE_X0 + LEG_T, y: 0 },
      { id: 's_legB_ti', x: SIDE_X0 + LEG_T, y: LEG_H },
      { id: 's_legF_bi', x: SIDE_X1 - LEG_T, y: 0 },
      { id: 's_legF_bo', x: SIDE_X1, y: 0 },
      { id: 's_legF_ti', x: SIDE_X1 - LEG_T, y: LEG_H },
      { id: 's_apr_bl', x: SIDE_X0 + LEG_T, y: APRON_Y_BOT },
      { id: 's_apr_br', x: SIDE_X1 - LEG_T, y: APRON_Y_BOT },
    ],
    lines: [
      // Front Elevation
      { id: 'f_top_t', p1Id: 'f_top_tl', p2Id: 'f_top_tr' },
      { id: 'f_top_b', p1Id: 'f_top_bl', p2Id: 'f_top_br' },
      { id: 'f_top_l', p1Id: 'f_top_tl', p2Id: 'f_top_bl' },
      { id: 'f_top_r', p1Id: 'f_top_tr', p2Id: 'f_top_br' },
      { id: 'f_legL_o', p1Id: 'f_top_bl', p2Id: 'f_legL_bo' },
      { id: 'f_legL_iu', p1Id: 'f_legL_ti', p2Id: 'f_apr_bl' },
      { id: 'f_legL_il', p1Id: 'f_apr_bl', p2Id: 'f_legL_bi' },
      { id: 'f_legL_b', p1Id: 'f_legL_bo', p2Id: 'f_legL_bi' },
      { id: 'f_legR_o', p1Id: 'f_top_br', p2Id: 'f_legR_bo' },
      { id: 'f_legR_iu', p1Id: 'f_legR_ti', p2Id: 'f_apr_br' },
      { id: 'f_legR_il', p1Id: 'f_apr_br', p2Id: 'f_legR_bi' },
      { id: 'f_legR_b', p1Id: 'f_legR_bi', p2Id: 'f_legR_bo' },
      { id: 'f_apr_b', p1Id: 'f_apr_bl', p2Id: 'f_apr_br' },

      // Side Elevation
      { id: 's_top_t', p1Id: 's_top_tl', p2Id: 's_top_tr' },
      { id: 's_top_b', p1Id: 's_top_bl', p2Id: 's_top_br' },
      { id: 's_top_l', p1Id: 's_top_tl', p2Id: 's_top_bl' },
      { id: 's_top_r', p1Id: 's_top_tr', p2Id: 's_top_br' },
      { id: 's_legB_o', p1Id: 's_top_bl', p2Id: 's_legB_bo' },
      { id: 's_legB_iu', p1Id: 's_legB_ti', p2Id: 's_apr_bl' },
      { id: 's_legB_il', p1Id: 's_apr_bl', p2Id: 's_legB_bi' },
      { id: 's_legB_b', p1Id: 's_legB_bo', p2Id: 's_legB_bi' },
      { id: 's_legF_o', p1Id: 's_top_br', p2Id: 's_legF_bo' },
      { id: 's_legF_iu', p1Id: 's_legF_ti', p2Id: 's_apr_br' },
      { id: 's_legF_il', p1Id: 's_apr_br', p2Id: 's_legF_bi' },
      { id: 's_legF_b', p1Id: 's_legF_bi', p2Id: 's_legF_bo' },
      { id: 's_apr_b', p1Id: 's_apr_bl', p2Id: 's_apr_br' },
    ],
    circles: [],
    texts: [
      { id: 't_front', x: 10, y: 38.5, text: 'FRONT ELEVATION (48" × 30")' },
      { id: 't_side', x: 58, y: 38.5, text: 'SIDE ELEVATION (24" × 30")' },
    ],
    constraints: [
      // Front Elevation driving geometry & named variables
      { id: 'c_fix_f', kind: 'fix', entityIds: ['f_legL_bo'], x: 0, y: 0 },
      {
        id: 'c_table_w',
        kind: 'length',
        entityIds: ['f_top_t'],
        value: TABLE_W,
        name: 'table_w',
        labelOffset: { dx: 0, dy: 2.2 },
      },
      {
        id: 'c_table_h',
        kind: 'distance',
        entityIds: ['f_legL_bo', 'f_top_tl'],
        value: TABLE_H,
        name: 'table_h',
        labelOffset: { dx: -5.5, dy: 0 },
      },
      {
        id: 'c_top_t',
        kind: 'length',
        entityIds: ['f_top_r'],
        value: TOP_T,
        name: 'top_t',
        labelOffset: { dx: 4.2, dy: 0 },
      },
      {
        id: 'c_leg_w',
        kind: 'length',
        entityIds: ['f_legL_b'],
        value: LEG_W,
        name: 'leg_w',
        labelOffset: { dx: 0, dy: -2.4 },
      },
      { id: 'c_fh_topt', kind: 'horizontal', entityIds: ['f_top_t'] },
      { id: 'c_fh_topb', kind: 'horizontal', entityIds: ['f_top_b'] },
      { id: 'c_fv_topl', kind: 'vertical', entityIds: ['f_top_l'] },
      { id: 'c_fv_topr', kind: 'vertical', entityIds: ['f_top_r'] },
      { id: 'c_fv_legLo', kind: 'vertical', entityIds: ['f_legL_o'] },
      { id: 'c_fv_legLiu', kind: 'vertical', entityIds: ['f_legL_iu'] },
      { id: 'c_fv_legLil', kind: 'vertical', entityIds: ['f_legL_il'] },
      { id: 'c_fh_legLb', kind: 'horizontal', entityIds: ['f_legL_b'] },
      { id: 'c_fv_legRo', kind: 'vertical', entityIds: ['f_legR_o'] },
      { id: 'c_fv_legRiu', kind: 'vertical', entityIds: ['f_legR_iu'] },
      { id: 'c_fv_legRil', kind: 'vertical', entityIds: ['f_legR_il'] },
      { id: 'c_fh_legRb', kind: 'horizontal', entityIds: ['f_legR_b'] },
      { id: 'c_fh_floor', kind: 'horizontal', entityIds: ['f_legL_bo', 'f_legR_bo'] },
      { id: 'c_feq_legR', kind: 'equal', entityIds: ['f_legR_b', 'f_legL_b'] },
      { id: 'c_feq_aprH', kind: 'equal', entityIds: ['f_legL_iu', 'f_legL_b'] },
      { id: 'c_fh_aprb', kind: 'horizontal', entityIds: ['f_apr_b'] },
      { id: 'c_fpol_L', kind: 'point-on-line', entityIds: ['f_legL_ti', 'f_top_b'] },
      { id: 'c_fpol_R', kind: 'point-on-line', entityIds: ['f_legR_ti', 'f_top_b'] },

      // Side Elevation driving geometry & named variables
      { id: 'c_fix_s', kind: 'fix', entityIds: ['s_legB_bo'], x: SIDE_X0, y: 0 },
      {
        id: 'c_table_d',
        kind: 'length',
        entityIds: ['s_top_t'],
        value: TABLE_D,
        name: 'table_d',
        labelOffset: { dx: 0, dy: 2.2 },
      },
      {
        id: 'c_leg_t',
        kind: 'length',
        entityIds: ['s_legB_b'],
        value: LEG_T,
        name: 'leg_t',
        labelOffset: { dx: 0, dy: -2.4 },
      },
      { id: 'c_sh_topLink', kind: 'horizontal', entityIds: ['f_top_tl', 's_top_tl'] },
      { id: 'c_sh_topt', kind: 'horizontal', entityIds: ['s_top_t'] },
      { id: 'c_sh_topb', kind: 'horizontal', entityIds: ['s_top_b'] },
      { id: 'c_sv_topl', kind: 'vertical', entityIds: ['s_top_l'] },
      { id: 'c_sv_topr', kind: 'vertical', entityIds: ['s_top_r'] },
      { id: 'c_seq_topT', kind: 'equal', entityIds: ['s_top_r', 'f_top_r'] },
      { id: 'c_sv_legBo', kind: 'vertical', entityIds: ['s_legB_o'] },
      { id: 'c_sv_legBiu', kind: 'vertical', entityIds: ['s_legB_iu'] },
      { id: 'c_sv_legBil', kind: 'vertical', entityIds: ['s_legB_il'] },
      { id: 'c_sh_legBb', kind: 'horizontal', entityIds: ['s_legB_b'] },
      { id: 'c_sv_legFo', kind: 'vertical', entityIds: ['s_legF_o'] },
      { id: 'c_sv_legFiu', kind: 'vertical', entityIds: ['s_legF_iu'] },
      { id: 'c_sv_legFil', kind: 'vertical', entityIds: ['s_legF_il'] },
      { id: 'c_sh_legFb', kind: 'horizontal', entityIds: ['s_legF_b'] },
      { id: 'c_sh_floor', kind: 'horizontal', entityIds: ['s_legB_bo', 's_legF_bo'] },
      { id: 'c_seq_legF', kind: 'equal', entityIds: ['s_legF_b', 's_legB_b'] },
      { id: 'c_seq_aprH', kind: 'equal', entityIds: ['s_legB_iu', 'f_legL_b'] },
      { id: 'c_sh_aprb', kind: 'horizontal', entityIds: ['s_apr_b'] },
      { id: 'c_spol_B', kind: 'point-on-line', entityIds: ['s_legB_ti', 's_top_b'] },
      { id: 'c_spol_F', kind: 'point-on-line', entityIds: ['s_legF_ti', 's_top_b'] },
    ],
    gridSnap: { enabled: true, step: 0.5 },
  };

  const cutScript = [
    '# Parametric Shop Table — live-linked from Drawing variables!',
    '# Drawing exports: table_w (48"), table_d (24"), table_h (30"), leg_w (3 1/2"), leg_t (1 1/2"), top_t (1 1/2")',
    'leg_len = table_h - top_t',
    'apron_long = table_w - 2 * leg_w',
    'apron_short = table_d - 2 * leg_t',
    '',
    '# 2x4 legs (4x)',
    "stock 2x4 8'",
    'crosscut leg_len as leg',
    '',
    '# 2x4 front & back aprons (2x)',
    "stock 2x4 8'",
    'crosscut apron_long as long_apron',
    '',
    '# 2x4 left & right side aprons (2x)',
    "stock 2x4 8'",
    'crosscut apron_short as short_apron',
    '',
    '# 2x6 tabletop planks (4x, spanning 48" x 24")',
    "stock 2x6 8'",
    'crosscut table_w as top_plank',
  ].join('\n');

  // Orientations:
  // - leg: local X (length 28.5") -> world Y, local Z (width 3.5") -> world X, local Y (thickness 1.5") -> world Z
  const qLeg = quatMultiply(Q_RZ_90, Q_RX_90);
  // - long_apron: local X (41") -> world X, local Z (3.5") -> world Y, local Y (1.5") -> world Z
  const qLongApron = Q_RX_90;
  // - short_apron: local X (21") -> world Z, local Z (3.5") -> world Y, local Y (1.5") -> world X
  const qShortApron = quatMultiply(Q_RY_90, Q_RX_90);
  // - top_plank: flat (local X 48" -> world X, local Y 1.5" -> world Y, local Z 5.5" -> world Z)
  const qTopPlank = Q_IDENTITY;

  const legCenterY = LEG_H / 2; // 14.25"
  const apronCenterY = LEG_H - APRON_H / 2; // 26.75"
  const topCenterY = TABLE_H - TOP_T / 2; // 29.25"

  const legCenterX = TABLE_W / 2 - LEG_W / 2; // 22.25"
  const legCenterZ = TABLE_D / 2 - LEG_T / 2; // 11.25"
  const sideApronCenterX = TABLE_W / 2 - LEG_T / 2; // 23.25"

  // 4 x 2x6 (5.5" wide) planks flush with Z = -12" and Z = +12", equal 2/3" breather gaps
  const plankZs = [-9.25, -37 / 12, 37 / 12, 9.25];

  const instances: PartInstance[] = [
    // 4 legs
    {
      id: 'st-leg-fl',
      label: 'leg (front-left)',
      partId: 'leg',
      position: [-legCenterX, legCenterY, legCenterZ],
      quaternion: qLeg,
    },
    {
      id: 'st-leg-fr',
      label: 'leg (front-right)',
      partId: 'leg',
      position: [legCenterX, legCenterY, legCenterZ],
      quaternion: qLeg,
    },
    {
      id: 'st-leg-bl',
      label: 'leg (back-left)',
      partId: 'leg',
      position: [-legCenterX, legCenterY, -legCenterZ],
      quaternion: qLeg,
    },
    {
      id: 'st-leg-br',
      label: 'leg (back-right)',
      partId: 'leg',
      position: [legCenterX, legCenterY, -legCenterZ],
      quaternion: qLeg,
    },
    // 4 aprons
    {
      id: 'st-apron-front',
      label: 'long_apron (front)',
      partId: 'long_apron',
      position: [0, apronCenterY, legCenterZ],
      quaternion: qLongApron,
    },
    {
      id: 'st-apron-back',
      label: 'long_apron (back)',
      partId: 'long_apron',
      position: [0, apronCenterY, -legCenterZ],
      quaternion: qLongApron,
    },
    {
      id: 'st-apron-left',
      label: 'short_apron (left)',
      partId: 'short_apron',
      position: [-sideApronCenterX, apronCenterY, 0],
      quaternion: qShortApron,
    },
    {
      id: 'st-apron-right',
      label: 'short_apron (right)',
      partId: 'short_apron',
      position: [sideApronCenterX, apronCenterY, 0],
      quaternion: qShortApron,
    },
    // 4 tabletop planks
    ...plankZs.map((z, idx): PartInstance => ({
      id: `st-plank-${idx + 1}`,
      label: `top_plank #${idx + 1}`,
      partId: 'top_plank',
      position: [0, topCenterY, z],
      quaternion: qTopPlank,
    })),
  ];

  return {
    schemaVersion: 1,
    name: 'Parametric Shop Table',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// 3. Z-Brace Barn Gate (32" × 20" opening, solver-computed L1 & A1 brace)
// ---------------------------------------------------------------------------

function buildZBraceGateProject(): ProjectFile {
  const L = 32;
  const H = 20;
  const W = 3.5;

  // Exact analytical diagonal brace geometry
  const diag = Math.hypot(L, H);
  const phi = Math.atan2(H, L);
  const theta = phi + Math.asin(W / diag); // brace grain angle above horizontal (~37.3273°)
  const thetaDeg = (theta * 180) / Math.PI;
  const l1Val = Math.sqrt(L * L + H * H - W * W); // ~37.57326"
  const a1Val = 90 - thetaDeg; // ~52.67266°

  const xTop = H / Math.tan(theta); // ~26.22157"
  const xBot = L - xTop; // ~5.77843"
  const projX = l1Val * Math.cos(theta); // ~29.87810"
  const projY = l1Val * Math.sin(theta); // ~22.78348"

  const drawing: DrawingDocument = {
    points: [
      { id: 'pBL', x: 0, y: 0 },
      { id: 'pBR', x: L, y: 0 },
      { id: 'pTR', x: L, y: H },
      { id: 'pTL', x: 0, y: H },
      { id: 'pB1', x: xBot, y: 0 },
      { id: 'pT1', x: xTop, y: H },
      { id: 'pProj', x: projX, y: projY },
    ],
    lines: [
      // Frame opening rectangle (32" × 20")
      { id: 'open-bot', p1Id: 'pBL', p2Id: 'pBR' },
      { id: 'open-right', p1Id: 'pBR', p2Id: 'pTR' },
      { id: 'open-top', p1Id: 'pTR', p2Id: 'pTL' },
      { id: 'open-left', p1Id: 'pTL', p2Id: 'pBL' },
      // Diagonal 2x4 brace polygon
      { id: 'brace-bot', p1Id: 'pBL', p2Id: 'pB1' },
      { id: 'brace-right', p1Id: 'pB1', p2Id: 'pTR' },
      { id: 'brace-top', p1Id: 'pTR', p2Id: 'pT1' },
      { id: 'brace-left', p1Id: 'pT1', p2Id: 'pBL' },
      // Perpendicular square-cut reference line (construction)
      { id: 'sq-cut', p1Id: 'pProj', p2Id: 'pTR', construction: true },
    ],
    circles: [],
    texts: [
      {
        id: 't_gate',
        x: 1,
        y: 25.5,
        text: 'Z-BRACE GATE OPENING (32" × 20") — LIVE L1 & A1',
      },
    ],
    constraints: [
      { id: 'fix-bl', kind: 'fix', entityIds: ['pBL'], x: 0, y: 0 },
      { id: 'h-bot', kind: 'horizontal', entityIds: ['open-bot'] },
      { id: 'h-top', kind: 'horizontal', entityIds: ['open-top'] },
      { id: 'v-right', kind: 'vertical', entityIds: ['open-right'] },
      { id: 'v-left', kind: 'vertical', entityIds: ['open-left'] },
      {
        id: 'open-w',
        kind: 'length',
        entityIds: ['open-bot'],
        value: L,
        name: 'opening_w',
        labelOffset: { dx: 0, dy: -2.5 },
      },
      {
        id: 'open-h',
        kind: 'length',
        entityIds: ['open-left'],
        value: H,
        name: 'opening_h',
        labelOffset: { dx: -5.5, dy: 0 },
      },
      { id: 'pol-b1', kind: 'point-on-line', entityIds: ['pB1', 'open-bot'] },
      { id: 'pol-t1', kind: 'point-on-line', entityIds: ['pT1', 'open-top'] },
      {
        id: 'brace-width',
        kind: 'distance',
        entityIds: ['brace-left', 'brace-right'],
        value: W,
        name: 'frame_w',
        labelOffset: { dx: 0, dy: 0 },
      },
      { id: 'sq-perp', kind: 'perpendicular', entityIds: ['sq-cut', 'brace-left'] },
      { id: 'sq-pol', kind: 'point-on-line', entityIds: ['pProj', 'brace-left'] },
      {
        id: 'c_L1',
        kind: 'distance',
        entityIds: ['pBL', 'pProj'],
        value: l1Val,
        driven: true,
        name: 'L1',
        labelOffset: { dx: -3.2, dy: 2.8 },
      },
      {
        id: 'c_A1',
        kind: 'angle',
        entityIds: ['sq-cut', 'brace-top'],
        value: a1Val,
        driven: true,
        name: 'A1',
        labelOffset: { dx: -4.2, dy: 3.0 },
      },
    ],
    gridSnap: { enabled: true, step: 0.25 },
  };

  const cutScript = [
    '# Z-Brace Barn Gate — diagonal brace driven live by Drawing solver (L1, A1)',
    '# Frame opening: opening_w (32") x opening_h (20"), 2x4 frame width: frame_w (3 1/2")',
    'rail_len = opening_w + 2 * frame_w',
    '',
    '# Top & bottom horizontal 2x4 rails (39" long)',
    "stock 2x4 8'",
    'crosscut rail_len as rail',
    '',
    '# Left & right vertical 2x4 stiles (20" tall)',
    "stock 2x4 8'",
    'crosscut opening_h as stile',
    '',
    '# Solver-computed diagonal 2x4 Z-brace (long-point L1 ~ 37.573", miter A1 ~ 52.67°)',
    "stock 2x4 8'",
    'trim left 0" miter A1',
    'crosscut L1 miter A1 as brace',
  ].join('\n');

  // Gate stands upright in XY plane on Y = 0 (Z in [-0.75, +0.75]):
  // - Bottom rail: Y in [0, 3.5], X in [-19.5, +19.5]
  // - Top rail:    Y in [23.5, 27.0], X in [-19.5, +19.5]
  // - Left stile:  X in [-19.5, -16.0], Y in [3.5, 23.5]
  // - Right stile: X in [+16.0, +19.5], Y in [3.5, 23.5]
  // - Brace:       centered in opening [0, 13.5, 0], rotated R_z(+theta) * R_x(+90°)
  const qRail = Q_RX_90;
  const qStile = quatMultiply(Q_RZ_90, Q_RX_90);
  const qBrace = quatMultiply(quatFromAxisAngle(0, 0, 1, thetaDeg), Q_RX_90);

  const openingCenterY = W + H / 2; // 13.5"
  const stileCenterX = L / 2 + W / 2; // 17.75"

  const instances: PartInstance[] = [
    {
      id: 'zb-rail-bottom',
      label: 'rail (bottom)',
      partId: 'rail',
      position: [0, W / 2, 0],
      quaternion: qRail,
    },
    {
      id: 'zb-rail-top',
      label: 'rail (top)',
      partId: 'rail',
      position: [0, W + H + W / 2, 0],
      quaternion: qRail,
    },
    {
      id: 'zb-stile-left',
      label: 'stile (left)',
      partId: 'stile',
      position: [-stileCenterX, openingCenterY, 0],
      quaternion: qStile,
    },
    {
      id: 'zb-stile-right',
      label: 'stile (right)',
      partId: 'stile',
      position: [stileCenterX, openingCenterY, 0],
      quaternion: qStile,
    },
    {
      id: 'zb-brace',
      label: 'brace (diagonal)',
      partId: 'brace',
      position: [0, openingCenterY, 0],
      quaternion: qBrace,
    },
  ];

  return {
    schemaVersion: 1,
    name: 'Z-Brace Barn Gate',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// 4. Splayed Step Stool (2x4 & 2x6, Midpoint / Collinear / Coincident + Rip & Dog-Ear Trim)
// ---------------------------------------------------------------------------

function buildStepStoolProject(): ProjectFile {
  const STOOL_H = 12;
  const TOP_W = 18;
  const TREAD_T = 1.5;
  const LEG_W = 3.5;
  const STRETCHER_H = 2.5;
  const SPLAY_DEG = 10;
  const SPLAY_RAD = (SPLAY_DEG * Math.PI) / 180;
  const TOP_INSET = 2.5; // outer leg top corner inset from tread edge

  const LEG_H = STOOL_H - TREAD_T; // 10.5"
  const MID_X = TOP_W / 2; // 9.0"
  const MID_LEG_Y = LEG_H / 2; // 5.25"

  const tanA = Math.tan(SPLAY_RAD);
  const cosA = Math.cos(SPLAY_RAD);
  const sinA = Math.sin(SPLAY_RAD);

  const wHoriz = LEG_W / cosA; // ~3.55399"
  const dxSplay = LEG_H * tanA; // ~1.85143"

  // Left leg 2D corners (Drawing X in [0, 18], Y in [0, 12])
  const llTopOutX = TOP_INSET; // 2.5
  const llTopInX = llTopOutX + wHoriz; // ~6.05399
  const llBotOutX = llTopOutX - dxSplay; // ~0.64857
  const llBotInX = llBotOutX + wHoriz; // ~4.20256

  // Right leg 2D corners (symmetric across X = 9)
  const rlTopOutX = TOP_W - llTopOutX;
  const rlTopInX = TOP_W - llTopInX;
  const rlBotOutX = TOP_W - llBotOutX;
  const rlBotInX = TOP_W - llBotInX;

  // Driven leg long-point length along grain (pLL_BO -> pLL_Proj)
  const legLen = LEG_H / cosA + LEG_W * tanA; // ~11.27912"
  const projX = llBotOutX + legLen * sinA;
  const projY = legLen * cosA;

  // Lower stretcher centered vertically at leg midpoint (Y in [4.0, 6.5])
  const strTopY = MID_LEG_Y + STRETCHER_H / 2; // 6.5"
  const strBotY = MID_LEG_Y - STRETCHER_H / 2; // 4.0"
  const llMidInX = (llTopInX + llBotInX) * 0.5;
  const stTopLX = llTopInX - (LEG_H - strTopY) * tanA;
  const stTopRX = TOP_W - stTopLX;
  const stBotLX = llTopInX - (LEG_H - strBotY) * tanA;
  const stBotRX = TOP_W - stBotLX;
  const stretcherLen = stBotRX - stBotLX; // ~8.18426"

  const drawing: DrawingDocument = {
    points: [
      // Vertical centerline (uses coincident at top midpoint)
      { id: 'pFloorMid', x: MID_X, y: 0 },
      { id: 'pCenterTop', x: MID_X, y: STOOL_H },
      { id: 'pTopMid', x: MID_X, y: STOOL_H },

      // Floor baseline
      { id: 'pFloorL', x: 0, y: 0 },
      { id: 'pFloorR', x: TOP_W, y: 0 },

      // Top tread (18" × 1.5")
      { id: 'pTL', x: 0, y: STOOL_H },
      { id: 'pTR', x: TOP_W, y: STOOL_H },
      { id: 'pUL', x: 0, y: LEG_H },
      { id: 'pUR', x: TOP_W, y: LEG_H },

      // Left splayed 2x4 leg (+ vertical plumb reference line at top-outer corner)
      { id: 'pLL_TO', x: llTopOutX, y: LEG_H },
      { id: 'pLL_TI', x: llTopInX, y: LEG_H },
      { id: 'pLL_BO', x: llBotOutX, y: 0 },
      { id: 'pLL_BI', x: llBotInX, y: 0 },
      { id: 'pLL_Proj', x: projX, y: projY },
      { id: 'pVertL', x: llTopOutX, y: 0 },

      // Right splayed 2x4 leg (+ vertical plumb reference line at top-outer corner)
      { id: 'pRL_TO', x: rlTopOutX, y: LEG_H },
      { id: 'pRL_TI', x: rlTopInX, y: LEG_H },
      { id: 'pRL_BO', x: rlBotOutX, y: 0 },
      { id: 'pRL_BI', x: rlBotInX, y: 0 },
      { id: 'pVertR', x: rlTopOutX, y: 0 },

      // Midpoint anchor on left leg inner edge & lower cross-stretcher
      { id: 'pLegMidL', x: llMidInX, y: MID_LEG_Y },
      { id: 'pST_TL', x: stTopLX, y: strTopY },
      { id: 'pST_TR', x: stTopRX, y: strTopY },
      { id: 'pST_BL', x: stBotLX, y: strBotY },
      { id: 'pST_BR', x: stBotRX, y: strBotY },
    ],
    lines: [
      // Construction reference lines
      { id: 'lCenter', p1Id: 'pFloorMid', p2Id: 'pCenterTop', construction: true },
      { id: 'lFloor', p1Id: 'pFloorL', p2Id: 'pFloorR', construction: true },
      { id: 'lLL_sq', p1Id: 'pLL_TI', p2Id: 'pLL_Proj', construction: true },
      { id: 'lVertL', p1Id: 'pLL_TO', p2Id: 'pVertL', construction: true },
      { id: 'lVertR', p1Id: 'pRL_TO', p2Id: 'pVertR', construction: true },

      // Top tread outline
      { id: 'lTop', p1Id: 'pTL', p2Id: 'pTR' },
      { id: 'lUnder', p1Id: 'pUL', p2Id: 'pUR' },
      { id: 'lTreadL', p1Id: 'pTL', p2Id: 'pUL' },
      { id: 'lTreadR', p1Id: 'pTR', p2Id: 'pUR' },

      // Left leg
      { id: 'lLL_top', p1Id: 'pLL_TO', p2Id: 'pLL_TI' },
      { id: 'lLL_bot', p1Id: 'pLL_BO', p2Id: 'pLL_BI' },
      { id: 'lLL_out', p1Id: 'pLL_TO', p2Id: 'pLL_BO' },
      { id: 'lLL_in', p1Id: 'pLL_TI', p2Id: 'pLL_BI' },

      // Right leg
      { id: 'lRL_top', p1Id: 'pRL_TO', p2Id: 'pRL_TI' },
      { id: 'lRL_bot', p1Id: 'pRL_BO', p2Id: 'pRL_BI' },
      { id: 'lRL_out', p1Id: 'pRL_TO', p2Id: 'pRL_BO' },
      { id: 'lRL_in', p1Id: 'pRL_TI', p2Id: 'pRL_BI' },

      // Lower stretcher
      { id: 'lStrTop', p1Id: 'pST_TL', p2Id: 'pST_TR' },
      { id: 'lStrBot', p1Id: 'pST_BL', p2Id: 'pST_BR' },
      { id: 'lStrL', p1Id: 'pST_TL', p2Id: 'pST_BL' },
      { id: 'lStrR', p1Id: 'pST_TR', p2Id: 'pST_BR' },
    ],
    circles: [],
    texts: [
      {
        id: 't_stool',
        x: 0.5,
        y: 15,
        text: 'SPLAYED STEP STOOL (18" × 12", 10° SPLAY)',
      },
    ],
    constraints: [
      // Centerline & floor baseline
      { id: 'c_fix_floor', kind: 'fix', entityIds: ['pFloorMid'], x: MID_X, y: 0 },
      { id: 'c_v_center', kind: 'vertical', entityIds: ['lCenter'] },
      {
        id: 'c_stool_h',
        kind: 'length',
        entityIds: ['lCenter'],
        value: STOOL_H,
        name: 'stool_h',
        labelOffset: { dx: 2.2, dy: 2.6 },
      },
      { id: 'c_coinc_top', kind: 'coincident', entityIds: ['pCenterTop', 'pTopMid'] },
      { id: 'c_h_floor', kind: 'horizontal', entityIds: ['lFloor'] },
      { id: 'c_len_floor', kind: 'length', entityIds: ['lFloor'], value: TOP_W },
      { id: 'c_mid_floor', kind: 'midpoint', entityIds: ['pFloorMid', 'lFloor'] },

      // Top tread centered via midpoint
      { id: 'c_h_top', kind: 'horizontal', entityIds: ['lTop'] },
      {
        id: 'c_top_w',
        kind: 'length',
        entityIds: ['lTop'],
        value: TOP_W,
        name: 'top_w',
        labelOffset: { dx: 0, dy: 1.5 },
      },
      { id: 'c_mid_top', kind: 'midpoint', entityIds: ['pTopMid', 'lTop'] },
      { id: 'c_v_treadL', kind: 'vertical', entityIds: ['lTreadL'] },
      { id: 'c_tread_t', kind: 'length', entityIds: ['lTreadL'], value: TREAD_T },
      { id: 'c_v_treadR', kind: 'vertical', entityIds: ['lTreadR'] },
      { id: 'c_h_under', kind: 'horizontal', entityIds: ['lUnder'] },

      // Left leg (collinear ends on tread underside & floor, 10° splay from plumb, 3.5" width)
      { id: 'c_col_llTop', kind: 'collinear', entityIds: ['lUnder', 'lLL_top'] },
      { id: 'c_col_llBot', kind: 'collinear', entityIds: ['lFloor', 'lLL_bot'] },
      { id: 'c_ll_inset', kind: 'distance', entityIds: ['pUL', 'pLL_TO'], value: TOP_INSET },
      { id: 'c_v_vertL', kind: 'vertical', entityIds: ['lVertL'] },
      { id: 'c_pol_vertL', kind: 'point-on-line', entityIds: ['pVertL', 'lFloor'] },
      {
        id: 'c_splay_a',
        kind: 'angle',
        entityIds: ['lLL_out', 'lVertL'],
        value: SPLAY_DEG,
        name: 'splay_a',
        labelOffset: { dx: -2.4, dy: -4.4 },
      },
      { id: 'c_ll_w', kind: 'distance', entityIds: ['lLL_out', 'lLL_in'], value: LEG_W },

      // Right leg (symmetric)
      { id: 'c_col_rlTop', kind: 'collinear', entityIds: ['lUnder', 'lRL_top'] },
      { id: 'c_col_rlBot', kind: 'collinear', entityIds: ['lFloor', 'lRL_bot'] },
      { id: 'c_rl_inset', kind: 'distance', entityIds: ['pUR', 'pRL_TO'], value: TOP_INSET },
      { id: 'c_v_vertR', kind: 'vertical', entityIds: ['lVertR'] },
      { id: 'c_pol_vertR', kind: 'point-on-line', entityIds: ['pVertR', 'lFloor'] },
      {
        id: 'c_rl_angle',
        kind: 'angle',
        entityIds: ['lRL_out', 'lVertR'],
        value: SPLAY_DEG,
        labelOffset: { dx: 2.2, dy: -3.2 },
      },
      { id: 'c_rl_w', kind: 'distance', entityIds: ['lRL_out', 'lRL_in'], value: LEG_W },

      // Square-cut projection & driven leg long-point length
      { id: 'c_ll_perp', kind: 'perpendicular', entityIds: ['lLL_sq', 'lLL_out'] },
      { id: 'c_ll_projPol', kind: 'point-on-line', entityIds: ['pLL_Proj', 'lLL_out'] },
      {
        id: 'c_leg_len',
        kind: 'distance',
        entityIds: ['pLL_BO', 'pLL_Proj'],
        value: legLen,
        driven: true,
        name: 'leg_len',
        labelOffset: { dx: -4.2, dy: 2.2 },
      },

      // Lower cross-stretcher centered at leg inner midpoint via midpoint + collinear
      { id: 'c_mid_legIn', kind: 'midpoint', entityIds: ['pLegMidL', 'lLL_in'] },
      { id: 'c_col_strL', kind: 'collinear', entityIds: ['lLL_in', 'lStrL'] },
      { id: 'c_col_strR', kind: 'collinear', entityIds: ['lRL_in', 'lStrR'] },
      { id: 'c_mid_strL', kind: 'midpoint', entityIds: ['pLegMidL', 'lStrL'] },
      { id: 'c_h_strTop', kind: 'horizontal', entityIds: ['lStrTop'] },
      { id: 'c_h_strBot', kind: 'horizontal', entityIds: ['lStrBot'] },
      {
        id: 'c_str_h',
        kind: 'distance',
        entityIds: ['lStrTop', 'lStrBot'],
        value: STRETCHER_H,
        name: 'stretcher_h',
        labelOffset: { dx: 1.5, dy: 0 },
      },
      {
        id: 'c_str_len',
        kind: 'length',
        entityIds: ['lStrBot'],
        value: stretcherLen,
        driven: true,
        name: 'stretcher_len',
        labelOffset: { dx: 0, dy: -1.4 },
      },
    ],
    gridSnap: { enabled: true, step: 0.25 },
  };

  const cutScript = [
    '# Splayed Step Stool — Drawing variables (stool_h, top_w, splay_a, leg_len, stretcher_h, stretcher_len)',
    '# 2x6 top tread planks (ripped to 5" wide with 3/4" 45° dog-ear outer corner chamfers)',
    'tread_w = 5"',
    'chamfer = 3/4"',
    "stock 2x6 8'",
    'rip tread_w as tread_stock, _',
    'select tread_stock',
    'crosscut top_w as tread_plank',
    'select tread_plank',
    'trim left -(tread_w - chamfer) miter 45',
    'trim right -(tread_w - chamfer) miter -45',
    '',
    '# 2x4 splayed legs (parallel 10° mitered top & foot cuts)',
    "stock 2x4 8'",
    'trim left 0" miter splay_a',
    'crosscut leg_len miter splay_a as leg',
    '',
    '# 2x4 ripped to 2 1/2" for mitered cross-stretchers (front & back)',
    "stock 2x4 8'",
    'rip stretcher_h as stretcher_stock, _',
    'select stretcher_stock',
    'trim left 0" miter -splay_a',
    'crosscut stretcher_len miter splay_a as stretcher',
    '',
    '# Center H-tie bar connecting front & back stretchers (5" span)',
    "stock 2x4 8'",
    'rip stretcher_h as tie_stock, _',
    'select tie_stock',
    'crosscut 5" as tie_bar',
  ].join('\n');

  // 3D Assembly coordinates (centered at X = 0, Z = 0, floor at Y = 0):
  // - Front tread plank: Z in [0, +5], Y in [10.5, 12.0], chamfered at (-9, +5) and (+9, +5)
  // - Back tread plank:  Z in [-5, 0], Y in [10.5, 12.0], rotated 180° around Y
  const treadCenterY = STOOL_H - TREAD_T / 2; // 11.25"
  const legCenterY = LEG_H / 2; // 5.25"
  // World center X of left leg: average of extreme X vertices (-8.35143 and -2.94601)
  const leftLegCenterX = (llBotOutX + llTopInX) * 0.5 - MID_X; // ~ -5.64872"
  const frameZ = 3.25; // Front leg/stretcher plane Z in [+2.5, +4.0], back in [-4.0, -2.5]

  const qLegLeft = quatMultiply(quatFromAxisAngle(0, 0, 1, 90 - SPLAY_DEG), Q_RX_90);
  const qLegRight = quatMultiply(Q_RY_180, qLegLeft);
  const qStretcher = Q_RX_90;
  const qTieBar = quatMultiply(Q_RY_90, Q_RX_90);

  const instances: PartInstance[] = [
    // 2 dog-ear chamfered top tread planks (18" × 10" total top)
    {
      id: 'ss-tread-front',
      label: 'tread_plank (front)',
      partId: 'tread_plank',
      position: [0, treadCenterY, 2.5],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'ss-tread-back',
      label: 'tread_plank (back)',
      partId: 'tread_plank',
      position: [0, treadCenterY, -2.5],
      quaternion: Q_RY_180,
    },
    // 4 splayed 2x4 legs
    {
      id: 'ss-leg-fl',
      label: 'leg (front-left)',
      partId: 'leg',
      position: [leftLegCenterX, legCenterY, frameZ],
      quaternion: qLegLeft,
    },
    {
      id: 'ss-leg-bl',
      label: 'leg (back-left)',
      partId: 'leg',
      position: [leftLegCenterX, legCenterY, -frameZ],
      quaternion: qLegLeft,
    },
    {
      id: 'ss-leg-fr',
      label: 'leg (front-right)',
      partId: 'leg',
      position: [-leftLegCenterX, legCenterY, frameZ],
      quaternion: qLegRight,
    },
    {
      id: 'ss-leg-br',
      label: 'leg (back-right)',
      partId: 'leg',
      position: [-leftLegCenterX, legCenterY, -frameZ],
      quaternion: qLegRight,
    },
    // 2 mitered lower stretchers (front & back)
    {
      id: 'ss-stretcher-front',
      label: 'stretcher (front)',
      partId: 'stretcher',
      position: [0, MID_LEG_Y, frameZ],
      quaternion: qStretcher,
    },
    {
      id: 'ss-stretcher-back',
      label: 'stretcher (back)',
      partId: 'stretcher',
      position: [0, MID_LEG_Y, -frameZ],
      quaternion: qStretcher,
    },
    // Center H-tie bar
    {
      id: 'ss-tie-bar',
      label: 'tie_bar (center)',
      partId: 'tie_bar',
      position: [0, MID_LEG_Y, 0],
      quaternion: qTieBar,
    },
  ];

  return {
    schemaVersion: 1,
    name: 'Splayed Step Stool',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// Exported Project Gallery
// ---------------------------------------------------------------------------

export const GALLERY_PROJECTS: readonly GalleryProjectEntry[] = [
  {
    id: 'sawhorse',
    title: 'Stackable Sawhorse',
    subtitle: '2x4 I-beam shop sawhorse · 3 boards',
    description:
      'Classic 2x4 I-beam sawhorse with 15° beveled splay legs, opposite-mitered gussets, and a 3-board 8\' cut list.',
    tags: ['Bevel Cuts', 'Miters', '3D Assembly'],
    initialMode: 'assembly',
    project: DEFAULT_SAWHORSE_PROJECT,
  },
  {
    id: 'shop-table',
    title: 'Parametric Shop Table',
    subtitle: '48" × 24" × 30" framing table · parametric Drawing → Cut DSL',
    description:
      'Named 2D Drawing dimensions drive Cut DSL arithmetic for 2x4 legs, aprons, and a 2x6 plank tabletop.',
    tags: ['Drawing', 'Named Variables', 'Arithmetic', 'Assembly'],
    initialMode: 'drawing',
    project: buildShopTableProject(),
  },
  {
    id: 'z-brace-gate',
    title: 'Z-Brace Barn Gate',
    subtitle: 'Framed 2x4 panel with solver-computed diagonal brace',
    description:
      '2D geometric solver computes exact diagonal brace long-point length (L1) and miter angle (A1) live into the Cut DSL.',
    tags: ['Drawing', 'L1/A1 Export', 'Diagonal Miter', 'Assembly'],
    initialMode: 'drawing',
    project: buildZBraceGateProject(),
  },
  {
    id: 'step-stool',
    title: 'Splayed Step Stool',
    subtitle: '2x4 & 2x6 splayed-leg workshop step stool',
    description:
      'Showcases midpoint, collinear, and coincident Drawing constraints paired with ripped boards and 45° dog-ear corner chamfers.',
    tags: ['Drawing', 'Midpoint', 'Collinear', 'Rip & Trim'],
    initialMode: 'drawing',
    project: buildStepStoolProject(),
  },
];
