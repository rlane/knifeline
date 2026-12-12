import type {
  AssemblyConstraint,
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
const Q_RX_NEG90 = quatFromAxisAngle(1, 0, 0, -90);
const Q_RY_90 = quatFromAxisAngle(0, 1, 0, 90);
const Q_RY_NEG90 = quatFromAxisAngle(0, 1, 0, -90);
const Q_RY_180 = quatFromAxisAngle(0, 1, 0, 180);
const Q_RZ_90 = quatFromAxisAngle(0, 0, 1, 90);
const Q_RZ_NEG90 = quatFromAxisAngle(0, 0, 1, -90);

// ---------------------------------------------------------------------------
// 2. Parametric Shop Table (48" × 24" × 34", laminated jack-stud 2x4 legs)
// ---------------------------------------------------------------------------

function buildShopTableProject(): ProjectFile {
  const TABLE_W = 48;
  const TABLE_D = 24;
  const TABLE_H = 34;
  const TOP_T = 1.5;
  const OVERHANG = 2;
  const RAIL_H = 3.5;
  const BOARD_T = 1.5;
  const SHELF_H = 6;

  const LEG_H = TABLE_H - TOP_T; // 32.5"
  const UPPER_RAIL_BOT = LEG_H - RAIL_H; // 29.0"
  const LOWER_RAIL_TOP = SHELF_H + RAIL_H; // 9.5"
  const BASE_W = TABLE_W - 2 * OVERHANG; // 44.0"
  const BASE_D = TABLE_D - 2 * OVERHANG; // 20.0"
  const SHORT_LEN = BASE_D - 2 * BOARD_T; // 17.0"
  const SHELF_LEN = BASE_W - 2 * RAIL_H; // 37.0"
  const SHELF_T = 0.75;
  const LEG_MID_H = LEG_H - 2 * RAIL_H - SHELF_H; // 19.5"

  const SIDE_X0 = 58;
  const SIDE_X1 = SIDE_X0 + TABLE_D; // 82"

  const drawing: DrawingDocument = {
    points: [
      // Front Elevation (X in [0, 48], Y in [0, 34])
      { id: 'f_top_tl', x: 0, y: TABLE_H },
      { id: 'f_top_tr', x: TABLE_W, y: TABLE_H },
      { id: 'f_top_bl', x: 0, y: LEG_H },
      { id: 'f_top_br', x: TABLE_W, y: LEG_H },

      // Base frame outer edges under 2" overhang (X in [2, 46])
      { id: 'f_ur_tl', x: OVERHANG, y: LEG_H },
      { id: 'f_ur_tr', x: TABLE_W - OVERHANG, y: LEG_H },
      { id: 'f_ur_bl', x: OVERHANG, y: UPPER_RAIL_BOT },
      { id: 'f_ur_br', x: TABLE_W - OVERHANG, y: UPPER_RAIL_BOT },

      // Left & right laminated leg columns (3.5" wide: [2, 5.5] and [42.5, 46])
      { id: 'f_legL_ti', x: OVERHANG + RAIL_H, y: UPPER_RAIL_BOT },
      { id: 'f_legR_ti', x: TABLE_W - OVERHANG - RAIL_H, y: UPPER_RAIL_BOT },
      { id: 'f_legL_mi', x: OVERHANG + RAIL_H, y: LOWER_RAIL_TOP },
      { id: 'f_legR_mi', x: TABLE_W - OVERHANG - RAIL_H, y: LOWER_RAIL_TOP },

      // Lower long rail (Y in [6.0, 9.5])
      { id: 'f_lr_tl', x: OVERHANG, y: LOWER_RAIL_TOP },
      { id: 'f_lr_tr', x: TABLE_W - OVERHANG, y: LOWER_RAIL_TOP },
      { id: 'f_lr_bl', x: OVERHANG, y: SHELF_H },
      { id: 'f_lr_br', x: TABLE_W - OVERHANG, y: SHELF_H },

      // Feet under lower rail (Y in [0, 6.0])
      { id: 'f_footL_ti', x: OVERHANG + RAIL_H, y: SHELF_H },
      { id: 'f_footR_ti', x: TABLE_W - OVERHANG - RAIL_H, y: SHELF_H },
      { id: 'f_legL_bo', x: OVERHANG, y: 0 },
      { id: 'f_legL_bi', x: OVERHANG + RAIL_H, y: 0 },
      { id: 'f_legR_bi', x: TABLE_W - OVERHANG - RAIL_H, y: 0 },
      { id: 'f_legR_bo', x: TABLE_W - OVERHANG, y: 0 },

      // Side Elevation (X in [58, 82], Y in [0, 34])
      { id: 's_top_tl', x: SIDE_X0, y: TABLE_H },
      { id: 's_top_tr', x: SIDE_X1, y: TABLE_H },
      { id: 's_top_bl', x: SIDE_X0, y: LEG_H },
      { id: 's_top_br', x: SIDE_X1, y: LEG_H },

      // Back & front laminated 2x4 leg profiles under 2" overhang (X in [60, 80])
      { id: 's_legB_to', x: SIDE_X0 + OVERHANG, y: LEG_H },
      { id: 's_legB_tm', x: SIDE_X0 + OVERHANG + BOARD_T, y: LEG_H },
      { id: 's_legB_ti', x: SIDE_X0 + OVERHANG + 2 * BOARD_T, y: LEG_H },
      { id: 's_legB_bo', x: SIDE_X0 + OVERHANG, y: 0 },
      { id: 's_legB_bm', x: SIDE_X0 + OVERHANG + BOARD_T, y: 0 },
      { id: 's_legB_bi', x: SIDE_X0 + OVERHANG + 2 * BOARD_T, y: 0 },

      { id: 's_legF_ti', x: SIDE_X1 - OVERHANG - 2 * BOARD_T, y: LEG_H },
      { id: 's_legF_tm', x: SIDE_X1 - OVERHANG - BOARD_T, y: LEG_H },
      { id: 's_legF_to', x: SIDE_X1 - OVERHANG, y: LEG_H },
      { id: 's_legF_bi', x: SIDE_X1 - OVERHANG - 2 * BOARD_T, y: 0 },
      { id: 's_legF_bm', x: SIDE_X1 - OVERHANG - BOARD_T, y: 0 },
      { id: 's_legF_bo', x: SIDE_X1 - OVERHANG, y: 0 },

      // Side elevation upper & lower cross-rail spans (between inner leg cores)
      { id: 's_ur_bl', x: SIDE_X0 + OVERHANG + 2 * BOARD_T, y: UPPER_RAIL_BOT },
      { id: 's_ur_br', x: SIDE_X1 - OVERHANG - 2 * BOARD_T, y: UPPER_RAIL_BOT },
      { id: 's_lr_tl', x: SIDE_X0 + OVERHANG + 2 * BOARD_T, y: LOWER_RAIL_TOP },
      { id: 's_lr_tr', x: SIDE_X1 - OVERHANG - 2 * BOARD_T, y: LOWER_RAIL_TOP },
      { id: 's_lr_bl', x: SIDE_X0 + OVERHANG + 2 * BOARD_T, y: SHELF_H },
      { id: 's_lr_br', x: SIDE_X1 - OVERHANG - 2 * BOARD_T, y: SHELF_H },
    ],
    lines: [
      // Front Elevation
      { id: 'f_top_t', p1Id: 'f_top_tl', p2Id: 'f_top_tr' },
      { id: 'f_top_b', p1Id: 'f_top_bl', p2Id: 'f_top_br' },
      { id: 'f_top_l', p1Id: 'f_top_tl', p2Id: 'f_top_bl' },
      { id: 'f_top_r', p1Id: 'f_top_tr', p2Id: 'f_top_br' },

      { id: 'f_ur_l', p1Id: 'f_ur_tl', p2Id: 'f_ur_bl' },
      { id: 'f_ur_r', p1Id: 'f_ur_tr', p2Id: 'f_ur_br' },
      { id: 'f_ur_b', p1Id: 'f_ur_bl', p2Id: 'f_ur_br' },

      { id: 'f_midL_o', p1Id: 'f_ur_bl', p2Id: 'f_lr_tl' },
      { id: 'f_midL_i', p1Id: 'f_legL_ti', p2Id: 'f_legL_mi' },
      { id: 'f_midR_o', p1Id: 'f_ur_br', p2Id: 'f_lr_tr' },
      { id: 'f_midR_i', p1Id: 'f_legR_ti', p2Id: 'f_legR_mi' },

      { id: 'f_lr_t', p1Id: 'f_lr_tl', p2Id: 'f_lr_tr' },
      { id: 'f_lr_l', p1Id: 'f_lr_tl', p2Id: 'f_lr_bl' },
      { id: 'f_lr_r', p1Id: 'f_lr_tr', p2Id: 'f_lr_br' },
      { id: 'f_lr_b', p1Id: 'f_lr_bl', p2Id: 'f_lr_br' },

      { id: 'f_footL_o', p1Id: 'f_lr_bl', p2Id: 'f_legL_bo' },
      { id: 'f_footL_i', p1Id: 'f_footL_ti', p2Id: 'f_legL_bi' },
      { id: 'f_footL_b', p1Id: 'f_legL_bo', p2Id: 'f_legL_bi' },
      { id: 'f_footR_o', p1Id: 'f_lr_br', p2Id: 'f_legR_bo' },
      { id: 'f_footR_i', p1Id: 'f_footR_ti', p2Id: 'f_legR_bi' },
      { id: 'f_footR_b', p1Id: 'f_legR_bi', p2Id: 'f_legR_bo' },

      // Side Elevation
      { id: 's_top_t', p1Id: 's_top_tl', p2Id: 's_top_tr' },
      { id: 's_top_b', p1Id: 's_top_bl', p2Id: 's_top_br' },
      { id: 's_top_l', p1Id: 's_top_tl', p2Id: 's_top_bl' },
      { id: 's_top_r', p1Id: 's_top_tr', p2Id: 's_top_br' },

      { id: 's_legB_o', p1Id: 's_legB_to', p2Id: 's_legB_bo' },
      { id: 's_legB_m', p1Id: 's_legB_tm', p2Id: 's_legB_bm' },
      { id: 's_legB_i', p1Id: 's_legB_ti', p2Id: 's_legB_bi' },
      { id: 's_legB_b1', p1Id: 's_legB_bo', p2Id: 's_legB_bm' },
      { id: 's_legB_b2', p1Id: 's_legB_bm', p2Id: 's_legB_bi' },

      { id: 's_legF_i', p1Id: 's_legF_ti', p2Id: 's_legF_bi' },
      { id: 's_legF_m', p1Id: 's_legF_tm', p2Id: 's_legF_bm' },
      { id: 's_legF_o', p1Id: 's_legF_to', p2Id: 's_legF_bo' },
      { id: 's_legF_b1', p1Id: 's_legF_bi', p2Id: 's_legF_bm' },
      { id: 's_legF_b2', p1Id: 's_legF_bm', p2Id: 's_legF_bo' },

      { id: 's_ur_b', p1Id: 's_ur_bl', p2Id: 's_ur_br' },
      { id: 's_lr_t', p1Id: 's_lr_tl', p2Id: 's_lr_tr' },
      { id: 's_lr_b', p1Id: 's_lr_bl', p2Id: 's_lr_br' },
    ],
    circles: [],
    texts: [
      { id: 't_front', x: 5, y: 40, text: 'FRONT ELEVATION (48" × 34" · JACK-STUD LEGS)' },
      { id: 't_side', x: 57, y: 40, text: 'SIDE ELEVATION (24" × 34")' },
    ],
    constraints: [
      // Front Elevation anchor & named driving variables
      { id: 'c_fix_f', kind: 'fix', entityIds: ['f_top_tl'], x: 0, y: TABLE_H },
      {
        id: 'c_table_w',
        kind: 'length',
        entityIds: ['f_top_t'],
        value: TABLE_W,
        name: 'table_w',
        labelOffset: { dx: 0, dy: 2.2 },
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
        id: 'c_overhang',
        kind: 'distance',
        entityIds: ['f_top_bl', 'f_ur_tl'],
        value: OVERHANG,
        name: 'overhang',
        labelOffset: { dx: -1.5, dy: -2.2 },
      },
      {
        id: 'c_rail_h',
        kind: 'length',
        entityIds: ['f_ur_l'],
        value: RAIL_H,
        name: 'rail_h',
        labelOffset: { dx: -5.2, dy: 0 },
      },
      {
        id: 'c_shelf_h',
        kind: 'length',
        entityIds: ['f_footL_o'],
        value: SHELF_H,
        name: 'shelf_h',
        labelOffset: { dx: -5.2, dy: 0 },
      },
      // Vertical table_h distance along the left leg line (exact 34" height variable)
      {
        id: 'c_table_h_vert',
        kind: 'distance',
        entityIds: ['f_top_t', 'f_footL_b'],
        value: TABLE_H,
        name: 'table_h',
        labelOffset: { dx: -6.5, dy: 0 },
      },

      // Front Elevation orthogonal & alignment constraints
      { id: 'c_fh_topt', kind: 'horizontal', entityIds: ['f_top_t'] },
      { id: 'c_fh_topb', kind: 'horizontal', entityIds: ['f_top_b'] },
      { id: 'c_fv_topl', kind: 'vertical', entityIds: ['f_top_l'] },
      { id: 'c_fv_topr', kind: 'vertical', entityIds: ['f_top_r'] },
      { id: 'c_fpol_url', kind: 'point-on-line', entityIds: ['f_ur_tl', 'f_top_b'] },
      { id: 'c_fpol_urr', kind: 'point-on-line', entityIds: ['f_ur_tr', 'f_top_b'] },
      { id: 'c_fdist_ohR', kind: 'distance', entityIds: ['f_ur_tr', 'f_top_br'], value: OVERHANG },
      { id: 'c_fv_url', kind: 'vertical', entityIds: ['f_ur_l'] },
      { id: 'c_fv_urr', kind: 'vertical', entityIds: ['f_ur_r'] },
      { id: 'c_fh_urb', kind: 'horizontal', entityIds: ['f_ur_b'] },

      { id: 'c_fv_midLo', kind: 'vertical', entityIds: ['f_midL_o'] },
      { id: 'c_fv_midLi', kind: 'vertical', entityIds: ['f_midL_i'] },
      { id: 'c_fv_midRo', kind: 'vertical', entityIds: ['f_midR_o'] },
      { id: 'c_fv_midRi', kind: 'vertical', entityIds: ['f_midR_i'] },
      { id: 'c_fpol_lLti', kind: 'point-on-line', entityIds: ['f_legL_ti', 'f_ur_b'] },
      { id: 'c_fpol_lRti', kind: 'point-on-line', entityIds: ['f_legR_ti', 'f_ur_b'] },
      { id: 'c_fpol_lLmi', kind: 'point-on-line', entityIds: ['f_legL_mi', 'f_lr_t'] },
      { id: 'c_fpol_lRmi', kind: 'point-on-line', entityIds: ['f_legR_mi', 'f_lr_t'] },
      { id: 'c_fh_lrt', kind: 'horizontal', entityIds: ['f_lr_t'] },
      { id: 'c_fv_lrl', kind: 'vertical', entityIds: ['f_lr_l'] },
      { id: 'c_fv_lrr', kind: 'vertical', entityIds: ['f_lr_r'] },
      { id: 'c_fh_lrb', kind: 'horizontal', entityIds: ['f_lr_b'] },
      { id: 'c_feq_lrh', kind: 'equal', entityIds: ['f_lr_l', 'f_ur_l'] },

      { id: 'c_fv_footLo', kind: 'vertical', entityIds: ['f_footL_o'] },
      { id: 'c_fv_footLi', kind: 'vertical', entityIds: ['f_footL_i'] },
      { id: 'c_fh_footLb', kind: 'horizontal', entityIds: ['f_footL_b'] },
      { id: 'c_fv_footRo', kind: 'vertical', entityIds: ['f_footR_o'] },
      { id: 'c_fv_footRi', kind: 'vertical', entityIds: ['f_footR_i'] },
      { id: 'c_fh_footRb', kind: 'horizontal', entityIds: ['f_footR_b'] },
      { id: 'c_fpol_fLti', kind: 'point-on-line', entityIds: ['f_footL_ti', 'f_lr_b'] },
      { id: 'c_fpol_fRti', kind: 'point-on-line', entityIds: ['f_footR_ti', 'f_lr_b'] },
      { id: 'c_feq_footLb', kind: 'equal', entityIds: ['f_footL_b', 'f_ur_l'] },
      { id: 'c_feq_footRb', kind: 'equal', entityIds: ['f_footR_b', 'f_ur_l'] },
      { id: 'c_fcol_midLi', kind: 'collinear', entityIds: ['f_midL_i', 'f_footL_i'] },
      { id: 'c_fcol_midRi', kind: 'collinear', entityIds: ['f_midR_i', 'f_footR_i'] },
      { id: 'c_fh_floor', kind: 'horizontal', entityIds: ['f_legL_bo', 'f_legR_bo'] },

      // Side Elevation anchor & named driving variables
      { id: 'c_fix_s', kind: 'fix', entityIds: ['s_top_tl'], x: SIDE_X0, y: TABLE_H },
      {
        id: 'c_table_d',
        kind: 'length',
        entityIds: ['s_top_t'],
        value: TABLE_D,
        name: 'table_d',
        labelOffset: { dx: 0, dy: 2.2 },
      },
      {
        id: 'c_board_t',
        kind: 'length',
        entityIds: ['s_legB_b1'],
        value: BOARD_T,
        name: 'board_t',
        labelOffset: { dx: -1.5, dy: -2.4 },
      },
      { id: 'c_sh_topt', kind: 'horizontal', entityIds: ['s_top_t'] },
      { id: 'c_sh_topb', kind: 'horizontal', entityIds: ['s_top_b'] },
      { id: 'c_sv_topl', kind: 'vertical', entityIds: ['s_top_l'] },
      { id: 'c_sv_topr', kind: 'vertical', entityIds: ['s_top_r'] },
      { id: 'c_seq_topT', kind: 'equal', entityIds: ['s_top_r', 'f_top_r'] },
      { id: 'c_spol_lBto', kind: 'point-on-line', entityIds: ['s_legB_to', 's_top_b'] },
      { id: 'c_spol_lBtm', kind: 'point-on-line', entityIds: ['s_legB_tm', 's_top_b'] },
      { id: 'c_spol_lBti', kind: 'point-on-line', entityIds: ['s_legB_ti', 's_top_b'] },
      { id: 'c_spol_lFti', kind: 'point-on-line', entityIds: ['s_legF_ti', 's_top_b'] },
      { id: 'c_spol_lFtm', kind: 'point-on-line', entityIds: ['s_legF_tm', 's_top_b'] },
      { id: 'c_spol_lFto', kind: 'point-on-line', entityIds: ['s_legF_to', 's_top_b'] },
      { id: 'c_sdist_ohB', kind: 'distance', entityIds: ['s_top_bl', 's_legB_to'], value: OVERHANG },
      { id: 'c_sdist_ohF', kind: 'distance', entityIds: ['s_legF_to', 's_top_br'], value: OVERHANG },
      { id: 'c_sv_lBo', kind: 'vertical', entityIds: ['s_legB_o'] },
      { id: 'c_sv_lBm', kind: 'vertical', entityIds: ['s_legB_m'] },
      { id: 'c_sv_lBi', kind: 'vertical', entityIds: ['s_legB_i'] },
      { id: 'c_sv_lFi', kind: 'vertical', entityIds: ['s_legF_i'] },
      { id: 'c_sv_lFm', kind: 'vertical', entityIds: ['s_legF_m'] },
      { id: 'c_sv_lFo', kind: 'vertical', entityIds: ['s_legF_o'] },
      { id: 'c_sh_lBb1', kind: 'horizontal', entityIds: ['s_legB_b1'] },
      { id: 'c_sh_lBb2', kind: 'horizontal', entityIds: ['s_legB_b2'] },
      { id: 'c_sh_lFb1', kind: 'horizontal', entityIds: ['s_legF_b1'] },
      { id: 'c_sh_lFb2', kind: 'horizontal', entityIds: ['s_legF_b2'] },
      { id: 'c_seq_lBb2', kind: 'equal', entityIds: ['s_legB_b2', 's_legB_b1'] },
      { id: 'c_seq_lFb1', kind: 'equal', entityIds: ['s_legF_b1', 's_legB_b1'] },
      { id: 'c_seq_lFb2', kind: 'equal', entityIds: ['s_legF_b2', 's_legB_b1'] },
      { id: 'c_sh_sfloor', kind: 'horizontal', entityIds: ['f_legL_bo', 's_legB_bo'] },
      { id: 'c_sh_sfloorF', kind: 'horizontal', entityIds: ['s_legB_bo', 's_legF_bo'] },
      { id: 'c_spol_urbl', kind: 'point-on-line', entityIds: ['s_ur_bl', 's_legB_i'] },
      { id: 'c_spol_urbr', kind: 'point-on-line', entityIds: ['s_ur_br', 's_legF_i'] },
      { id: 'c_sh_urb', kind: 'horizontal', entityIds: ['s_ur_b'] },
      { id: 'c_sh_urLink', kind: 'horizontal', entityIds: ['f_ur_bl', 's_ur_bl'] },
      { id: 'c_spol_lrtl', kind: 'point-on-line', entityIds: ['s_lr_tl', 's_legB_i'] },
      { id: 'c_spol_lrtr', kind: 'point-on-line', entityIds: ['s_lr_tr', 's_legF_i'] },
      { id: 'c_sh_lrt', kind: 'horizontal', entityIds: ['s_lr_t'] },
      { id: 'c_sh_lrtLink', kind: 'horizontal', entityIds: ['f_lr_tl', 's_lr_tl'] },
      { id: 'c_spol_lrbl', kind: 'point-on-line', entityIds: ['s_lr_bl', 's_legB_i'] },
      { id: 'c_spol_lrbr', kind: 'point-on-line', entityIds: ['s_lr_br', 's_legF_i'] },
      { id: 'c_sh_lrb', kind: 'horizontal', entityIds: ['s_lr_b'] },
      { id: 'c_sh_lrbLink', kind: 'horizontal', entityIds: ['f_lr_bl', 's_lr_bl'] },
    ],
    gridSnap: { enabled: true, step: 0.5 },
  };

  const cutScript = [
    '# Parametric Shop Table (48" x 24" x 34") — 100% straight 90° miter-saw cuts!',
    '# Drawing exports: table_w (48"), table_d (24"), table_h (34"), top_t (1 1/2"),',
    '#                  overhang (2"), rail_h (3 1/2"), board_t (1 1/2"), shelf_h (6")',
    'leg_len = table_h - top_t',
    'leg_mid_len = leg_len - 2 * rail_h - shelf_h',
    'base_w = table_w - 2 * overhang',
    'base_d = table_d - 2 * overhang',
    'short_len = base_d - 2 * board_t',
    'shelf_len = base_w - 2 * rail_h',
    '',
    '# Full-height 2x4 inner corner posts (4x, continuous floor-to-top compression)',
    "stock 2x4 8'",
    'crosscut leg_len as leg_core',
    '',
    '# Laminated 2x4 jack-stud spacers between upper & lower long rails (4x)',
    "stock 2x4 8'",
    'crosscut leg_mid_len as leg_mid',
    '',
    '# Laminated 2x4 feet directly under lower long rails down to Y = 0 (4x)',
    "stock 2x4 8'",
    'crosscut shelf_h as leg_foot',
    '',
    '# Upper & lower front/back 2x4 long rails (4x, bearing directly on jack-studs)',
    "stock 2x4 8'",
    'crosscut base_w as long_rail',
    '',
    '# Upper & lower left, center & right 2x4 cross-rails (6x, including center cross-braces)',
    "stock 2x4 8'",
    'crosscut short_len as short_rail',
    '',
    '# Doubled 3/4" ply/MDF tabletop (1x, solid gap-free top with 2" perimeter overhang)',
    'stock 1.5"x24" 8\'',
    'crosscut table_w as tabletop',
    '',
    '# 3/4" plywood lower shelf resting cleanly on the 3 lower cross-rails (1x)',
    'stock plywood 3/4"',
    'rip short_len as shelf_strip, _',
    'select shelf_strip',
    'crosscut shelf_len as lower_shelf',
  ].join('\n');

  // Orientations:
  // - leg_core / leg_mid / leg_foot: local X (length) -> world +Y, local Y (1.5") -> world +Z, local Z (3.5") -> world +X
  const qLeg = quatMultiply(Q_RZ_90, Q_RX_90);
  // - long_rail: local X (44") -> world +X, local Y (1.5") -> world +Z, local Z (3.5") -> world -Y
  const qLongRail = Q_RX_90;
  // - short_rail: local X (17") -> world -Z, local Y (1.5") -> world +X, local Z (3.5") -> world -Y
  const qShortRail = quatMultiply(Q_RY_90, Q_RX_90);
  // - tabletop / lower_shelf: flat (local X -> world +X, local Y -> world +Y, local Z -> world +Z)
  const qFlat = Q_IDENTITY;

  const legCenterX = BASE_W / 2 - RAIL_H / 2; // 20.25" (X in [±18.5, ±22.0])
  const outerZ = BASE_D / 2 - BOARD_T / 2; // 9.25" (Z in [±8.5, ±10.0])
  const innerZ = BASE_D / 2 - BOARD_T - BOARD_T / 2; // 7.75" (Z in [±7.0, ±8.5])
  const sideRailX = BASE_W / 2 - RAIL_H - BOARD_T / 2; // 17.75" (X in [±17.0, ±18.5])

  const legCoreCenterY = LEG_H / 2; // 16.25"
  const legMidCenterY = LOWER_RAIL_TOP + LEG_MID_H / 2; // 19.25"
  const legFootCenterY = SHELF_H / 2; // 3.0"
  const upperRailCenterY = LEG_H - RAIL_H / 2; // 30.75"
  const lowerRailCenterY = SHELF_H + RAIL_H / 2; // 7.75"
  const topCenterY = TABLE_H - TOP_T / 2; // 33.25"
  const shelfCenterY = LOWER_RAIL_TOP + SHELF_T / 2; // 9.875"

  const instances: PartInstance[] = [
    // 4 full-height inner corner posts (floor Y=0 to tabletop Y=32.5)
    { id: 'st-core-fl', label: 'leg_core (front-left)', partId: 'leg_core', position: [-legCenterX, legCoreCenterY, innerZ], quaternion: qLeg },
    { id: 'st-core-fr', label: 'leg_core (front-right)', partId: 'leg_core', position: [legCenterX, legCoreCenterY, innerZ], quaternion: qLeg },
    { id: 'st-core-bl', label: 'leg_core (back-left)', partId: 'leg_core', position: [-legCenterX, legCoreCenterY, -innerZ], quaternion: qLeg },
    { id: 'st-core-br', label: 'leg_core (back-right)', partId: 'leg_core', position: [legCenterX, legCoreCenterY, -innerZ], quaternion: qLeg },

    // 4 jack-stud mid spacers (between lower & upper long rails, Y in [9.5, 29.0])
    { id: 'st-mid-fl', label: 'leg_mid (front-left)', partId: 'leg_mid', position: [-legCenterX, legMidCenterY, outerZ], quaternion: qLeg },
    { id: 'st-mid-fr', label: 'leg_mid (front-right)', partId: 'leg_mid', position: [legCenterX, legMidCenterY, outerZ], quaternion: qLeg },
    { id: 'st-mid-bl', label: 'leg_mid (back-left)', partId: 'leg_mid', position: [-legCenterX, legMidCenterY, -outerZ], quaternion: qLeg },
    { id: 'st-mid-br', label: 'leg_mid (back-right)', partId: 'leg_mid', position: [legCenterX, legMidCenterY, -outerZ], quaternion: qLeg },

    // 4 feet (under lower long rails, Y in [0, 6.0])
    { id: 'st-foot-fl', label: 'leg_foot (front-left)', partId: 'leg_foot', position: [-legCenterX, legFootCenterY, outerZ], quaternion: qLeg },
    { id: 'st-foot-fr', label: 'leg_foot (front-right)', partId: 'leg_foot', position: [legCenterX, legFootCenterY, outerZ], quaternion: qLeg },
    { id: 'st-foot-bl', label: 'leg_foot (back-left)', partId: 'leg_foot', position: [-legCenterX, legFootCenterY, -outerZ], quaternion: qLeg },
    { id: 'st-foot-br', label: 'leg_foot (back-right)', partId: 'leg_foot', position: [legCenterX, legFootCenterY, -outerZ], quaternion: qLeg },

    // 4 long rails (upper & lower front/back, spanning 44" between outer corners)
    { id: 'st-lrail-uf', label: 'long_rail (upper front)', partId: 'long_rail', position: [0, upperRailCenterY, outerZ], quaternion: qLongRail },
    { id: 'st-lrail-ub', label: 'long_rail (upper back)', partId: 'long_rail', position: [0, upperRailCenterY, -outerZ], quaternion: qLongRail },
    { id: 'st-lrail-lf', label: 'long_rail (lower front)', partId: 'long_rail', position: [0, lowerRailCenterY, outerZ], quaternion: qLongRail },
    { id: 'st-lrail-lb', label: 'long_rail (lower back)', partId: 'long_rail', position: [0, lowerRailCenterY, -outerZ], quaternion: qLongRail },

    // 6 short rails (upper & lower left, center cross-brace, and right)
    { id: 'st-srail-ul', label: 'short_rail (upper left)', partId: 'short_rail', position: [-sideRailX, upperRailCenterY, 0], quaternion: qShortRail },
    { id: 'st-srail-uc', label: 'short_rail (upper center)', partId: 'short_rail', position: [0, upperRailCenterY, 0], quaternion: qShortRail },
    { id: 'st-srail-ur', label: 'short_rail (upper right)', partId: 'short_rail', position: [sideRailX, upperRailCenterY, 0], quaternion: qShortRail },
    { id: 'st-srail-ll', label: 'short_rail (lower left)', partId: 'short_rail', position: [-sideRailX, lowerRailCenterY, 0], quaternion: qShortRail },
    { id: 'st-srail-lc', label: 'short_rail (lower center)', partId: 'short_rail', position: [0, lowerRailCenterY, 0], quaternion: qShortRail },
    { id: 'st-srail-lr', label: 'short_rail (lower right)', partId: 'short_rail', position: [sideRailX, lowerRailCenterY, 0], quaternion: qShortRail },

    // Solid doubled tabletop (48" x 24" x 1.5") & 3/4" lower shelf (37" x 17" x 0.75")
    { id: 'st-tabletop', label: 'tabletop', partId: 'tabletop', position: [0, topCenterY, 0], quaternion: qFlat },
    { id: 'st-lower-shelf', label: 'lower_shelf', partId: 'lower_shelf', position: [0, shelfCenterY, 0], quaternion: qFlat },
  ];

  // Permanent Assembly Constraints locking left & right corners + cross-rails + top/shelf
  // so resizing table_w in Drawing replays cleanly with 0 interferences!
  const rightEndRail = (instanceId: string) => ({
    instanceId,
    origin: 'cut' as const,
    localNormal: [1, 0, 0] as [number, number, number],
    localCentroid: [BASE_W / 2, 0, 0] as [number, number, number],
    localNormalizedCentroid: [1, 0, 0] as [number, number, number],
  });
  const leftEndRail = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [-1, 0, 0] as [number, number, number],
    localCentroid: [-BASE_W / 2, 0, 0] as [number, number, number],
    localNormalizedCentroid: [-1, 0, 0] as [number, number, number],
  });
  const legRightFace = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 0, 1] as [number, number, number],
    localCentroid: [0, 0, RAIL_H / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, 1] as [number, number, number],
  });
  const legLeftFace = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 0, -1] as [number, number, number],
    localCentroid: [0, 0, -RAIL_H / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, -1] as [number, number, number],
  });

  const constraints: AssemblyConstraint[] = [
    // Right corner flush with long_rail right ends (+X)
    { id: 'st-c-core-fr', kind: 'flush', source: legRightFace('st-core-fr'), target: rightEndRail('st-lrail-uf') },
    { id: 'st-c-mid-fr', kind: 'flush', source: legRightFace('st-mid-fr'), target: rightEndRail('st-lrail-uf') },
    { id: 'st-c-foot-fr', kind: 'flush', source: legRightFace('st-foot-fr'), target: rightEndRail('st-lrail-lf') },
    { id: 'st-c-core-br', kind: 'flush', source: legRightFace('st-core-br'), target: rightEndRail('st-lrail-ub') },
    { id: 'st-c-mid-br', kind: 'flush', source: legRightFace('st-mid-br'), target: rightEndRail('st-lrail-ub') },
    { id: 'st-c-foot-br', kind: 'flush', source: legRightFace('st-foot-br'), target: rightEndRail('st-lrail-lb') },
    // Right short rails mated against right leg_core inner face (-X)
    {
      id: 'st-c-srail-ur',
      kind: 'mate',
      source: {
        instanceId: 'st-srail-ur',
        origin: 'stock',
        localNormal: [0, 1, 0],
        localCentroid: [0, BOARD_T / 2, 0],
        localNormalizedCentroid: [0, 1, 0],
      },
      target: legLeftFace('st-core-fr'),
    },
    {
      id: 'st-c-srail-lr',
      kind: 'mate',
      source: {
        instanceId: 'st-srail-lr',
        origin: 'stock',
        localNormal: [0, 1, 0],
        localCentroid: [0, BOARD_T / 2, 0],
        localNormalizedCentroid: [0, 1, 0],
      },
      target: legLeftFace('st-core-fr'),
    },

    // Left corner flush with long_rail left ends (-X)
    { id: 'st-c-core-fl', kind: 'flush', source: legLeftFace('st-core-fl'), target: leftEndRail('st-lrail-uf') },
    { id: 'st-c-mid-fl', kind: 'flush', source: legLeftFace('st-mid-fl'), target: leftEndRail('st-lrail-uf') },
    { id: 'st-c-foot-fl', kind: 'flush', source: legLeftFace('st-foot-fl'), target: leftEndRail('st-lrail-lf') },
    { id: 'st-c-core-bl', kind: 'flush', source: legLeftFace('st-core-bl'), target: leftEndRail('st-lrail-ub') },
    { id: 'st-c-mid-bl', kind: 'flush', source: legLeftFace('st-mid-bl'), target: leftEndRail('st-lrail-ub') },
    { id: 'st-c-foot-bl', kind: 'flush', source: legLeftFace('st-foot-bl'), target: leftEndRail('st-lrail-lb') },
    // Left short rails mated against left leg_core inner face (+X)
    {
      id: 'st-c-srail-ul',
      kind: 'mate',
      source: {
        instanceId: 'st-srail-ul',
        origin: 'stock',
        localNormal: [0, -1, 0],
        localCentroid: [0, -BOARD_T / 2, 0],
        localNormalizedCentroid: [0, -1, 0],
      },
      target: legRightFace('st-core-fl'),
    },
    {
      id: 'st-c-srail-ll',
      kind: 'mate',
      source: {
        instanceId: 'st-srail-ll',
        origin: 'stock',
        localNormal: [0, -1, 0],
        localCentroid: [0, -BOARD_T / 2, 0],
        localNormalizedCentroid: [0, -1, 0],
      },
      target: legRightFace('st-core-fl'),
    },

    // Tabletop seated on upper front long_rail, lower shelf seated on lower center short_rail
    {
      id: 'st-c-top-on-frame',
      kind: 'mate',
      source: {
        instanceId: 'st-tabletop',
        origin: 'stock',
        localNormal: [0, -1, 0],
        localCentroid: [0, -TOP_T / 2, 0],
        localNormalizedCentroid: [0, -1, 0],
      },
      target: {
        instanceId: 'st-lrail-uf',
        origin: 'stock',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -RAIL_H / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
    },
    {
      id: 'st-c-shelf-on-rail',
      kind: 'mate',
      source: {
        instanceId: 'st-lower-shelf',
        origin: 'stock',
        localNormal: [0, -1, 0],
        localCentroid: [0, -SHELF_T / 2, 0],
        localNormalizedCentroid: [0, -1, 0],
      },
      target: {
        instanceId: 'st-srail-lc',
        origin: 'stock',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -RAIL_H / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
    },
  ];

  // Sanity reference check kept explicit for readability:
  void SHORT_LEN;
  void SHELF_LEN;

  return {
    schemaVersion: 1,
    name: 'Parametric Shop Table',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances, constraints },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// 3. Z-Brace Barn Gate (36" × 42" portrait gate, 29" × 35" opening, half-lap corners + 1x6 pickets)
// ---------------------------------------------------------------------------

function buildZBraceGateProject(): ProjectFile {
  const L = 29; // opening_w
  const H = 35; // opening_h
  const W = 3.5; // frame_w (2x4 actual width)
  const T = 1.5; // 2x4 actual thickness
  const PICKET_T = 0.75; // 1x6 actual thickness
  const PICKET_W = 5.5; // 1x6 actual width
  const GATE_W = L + 2 * W; // 36"
  const GATE_H = H + 2 * W; // 42"

  // Exact analytical diagonal brace geometry (A1 ≈ 35.23° — safe on every miter saw!)
  const diag = Math.hypot(L, H);
  const phi = Math.atan2(H, L);
  const theta = phi + Math.asin(W / diag); // brace grain angle above horizontal (~54.772°)
  const thetaDeg = (theta * 180) / Math.PI;
  const l1Val = Math.sqrt(L * L + H * H - W * W); // ~45.3183"
  const a1Val = 90 - thetaDeg; // ~35.2278°

  const xTop = H / Math.tan(theta); // ~24.7176"
  const xBot = L - xTop; // ~4.2824"
  const projX = l1Val * Math.cos(theta);
  const projY = l1Val * Math.sin(theta);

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
      // Frame opening rectangle (29" × 35")
      { id: 'open-bot', p1Id: 'pBL', p2Id: 'pBR' },
      { id: 'open-right', p1Id: 'pBR', p2Id: 'pTR' },
      { id: 'open-top', p1Id: 'pTR', p2Id: 'pTL' },
      { id: 'open-left', p1Id: 'pTL', p2Id: 'pBL' },
      // Diagonal 2x4 brace polygon (bottom-left hinge corner -> top-right latch corner)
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
        x: -1,
        y: 40.5,
        text: 'Z-BRACE BARN GATE (36" × 42" · 29" × 35" OPENING)',
      },
      {
        id: 't_hinge',
        x: -1,
        y: 37.8,
        text: 'HINGES LEFT — BRACE IN COMPRESSION',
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
        labelOffset: { dx: 0, dy: -2.8 },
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
        labelOffset: { dx: -3.5, dy: 2.5 },
      },
      {
        id: 'c_A1',
        kind: 'angle',
        entityIds: ['sq-cut', 'brace-top'],
        value: a1Val,
        driven: true,
        name: 'A1',
        labelOffset: { dx: -3.8, dy: 2.4 },
      },
    ],
    gridSnap: { enabled: true, step: 0.25 },
  };

  const cutScript = [
    '# Z-Brace Barn Gate (36" W x 42" H) — half-lap 2x4 frame + 1x6 front pickets',
    '# Drawing exports: opening_w (29"), opening_h (35"), frame_w (3 1/2"), L1 (~45.32"), A1 (~35.23°)',
    'rail_len = opening_w + 2 * frame_w',
    'gate_h = opening_h + 2 * frame_w',
    '',
    '# Top & bottom horizontal 2x4 rails (36" long) with 3/4" corner half-laps',
    "stock 2x4 8'",
    'crosscut rail_len as rail',
    'select rail',
    'dado 0" width frame_w depth 3/4"',
    'dado 0" width frame_w depth 3/4" from right',
    '',
    '# Left (hinge) & right (latch) vertical 2x4 stiles (42" tall) with 3/4" corner half-laps',
    "stock 2x4 8'",
    'crosscut gate_h as stile',
    'select stile',
    'dado 0" width frame_w depth 3/4"',
    'dado 0" width frame_w depth 3/4" from right',
    '',
    '# Compression diagonal 2x4 brace (A1 ~ 35.23° — safe on every miter saw!)',
    '# Shop tip: dry-fit the half-lap frame dead-square first, then scribe-fit the brace in place.',
    "stock 2x4 8'",
    'trim left 0" miter A1',
    'crosscut L1 miter A1 as brace',
    '',
    '# 6 vertical 1x6 front pickets (42" tall) tying the frame & diagonal brace in-plane',
    "stock 1x6 8'",
    'crosscut gate_h as picket',
  ].join('\n');

  // Gate stands upright in XY plane on Y = 0:
  // - Frame & brace occupy Z in [-0.75, +0.75]:
  //   - Rails:  local +Y -> world +Z (half-lap cheek in back Z in [-0.75, 0], pocket in front [0, +0.75])
  //   - Stiles: local +Y -> world -Z (half-lap cheek in front Z in [0, +0.75], pocket in back [-0.75, 0])
  //   - Brace:  centered in 29" x 35" opening at [0, 21.0, 0]
  // - 6 vertical 1x6 front pickets occupy Z in [+0.75, +1.50] across X in [-18, +18]
  const qRail = Q_RX_90;
  const qStile = quatMultiply(Q_RY_180, quatMultiply(Q_RZ_90, Q_RX_90));
  const qBrace = quatMultiply(quatFromAxisAngle(0, 0, 1, thetaDeg), Q_RX_90);
  const qPicket = quatMultiply(Q_RZ_90, Q_RX_90);

  const openingCenterY = W + H / 2; // 21.0"
  const stileCenterX = L / 2 + W / 2; // 16.25"
  const picketCount = 6;
  const picketGap = (GATE_W - picketCount * PICKET_W) / (picketCount - 1); // 0.6"
  const picketCenterZ = T / 2 + PICKET_T / 2; // 1.125"

  const picketInstances: PartInstance[] = Array.from({ length: picketCount }, (_, idx) => {
    const x = -GATE_W / 2 + PICKET_W / 2 + idx * (PICKET_W + picketGap);
    return {
      id: `zb-picket-${idx + 1}`,
      label: `picket #${idx + 1}`,
      partId: 'picket',
      position: [x, GATE_H / 2, picketCenterZ],
      quaternion: qPicket,
    };
  });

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
      label: 'stile (left — hinge side)',
      partId: 'stile',
      position: [-stileCenterX, openingCenterY, 0],
      quaternion: qStile,
    },
    {
      id: 'zb-stile-right',
      label: 'stile (right — latch side)',
      partId: 'stile',
      position: [stileCenterX, openingCenterY, 0],
      quaternion: qStile,
    },
    {
      id: 'zb-brace',
      label: 'brace (diagonal — compression)',
      partId: 'brace',
      position: [0, openingCenterY, 0],
      quaternion: qBrace,
    },
    ...picketInstances,
  ];

  // Permanent Assembly Constraints mating half-lapped frame corners & front pickets cleanly
  const railFrontFace = {
    instanceId: 'zb-rail-bottom',
    origin: 'stock' as const,
    localNormal: [0, 1, 0] as [number, number, number],
    localCentroid: [0, T / 2, 0] as [number, number, number],
    localNormalizedCentroid: [0, 1, 0] as [number, number, number],
  };

  const constraints: AssemblyConstraint[] = [
    // Left stile outer edge (-X = local +Z) flush with bottom rail left end (-X = local -X)
    {
      id: 'zb-c-stileL-x',
      kind: 'flush',
      source: {
        instanceId: 'zb-stile-left',
        origin: 'stock',
        localNormal: [0, 0, 1],
        localCentroid: [0, 0, W / 2],
        localNormalizedCentroid: [0, 0, 1],
      },
      target: {
        instanceId: 'zb-rail-bottom',
        origin: 'stock',
        localNormal: [-1, 0, 0],
        localCentroid: [-GATE_W / 2, -T / 4, 0],
        localNormalizedCentroid: [-1, -0.5, 0],
      },
    },
    // Right stile outer edge (+X = local -Z) flush with bottom rail right end (+X = local +X)
    {
      id: 'zb-c-stileR-x',
      kind: 'flush',
      source: {
        instanceId: 'zb-stile-right',
        origin: 'stock',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -W / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
      target: {
        instanceId: 'zb-rail-bottom',
        origin: 'cut',
        localNormal: [1, 0, 0],
        localCentroid: [GATE_W / 2, -T / 4, 0],
        localNormalizedCentroid: [1, -0.5, 0],
      },
    },
    // Left & right stile bottom ends (-Y = local -X) flush with bottom rail bottom face (-Y = local +Z)
    {
      id: 'zb-c-stileL-y',
      kind: 'flush',
      source: {
        instanceId: 'zb-stile-left',
        origin: 'stock',
        localNormal: [-1, 0, 0],
        localCentroid: [-GATE_H / 2, -T / 4, 0],
        localNormalizedCentroid: [-1, -0.5, 0],
      },
      target: {
        instanceId: 'zb-rail-bottom',
        origin: 'stock',
        localNormal: [0, 0, 1],
        localCentroid: [0, 0, W / 2],
        localNormalizedCentroid: [0, 0, 1],
      },
    },
    {
      id: 'zb-c-stileR-y',
      kind: 'flush',
      source: {
        instanceId: 'zb-stile-right',
        origin: 'stock',
        localNormal: [-1, 0, 0],
        localCentroid: [-GATE_H / 2, -T / 4, 0],
        localNormalizedCentroid: [-1, -0.5, 0],
      },
      target: {
        instanceId: 'zb-rail-bottom',
        origin: 'stock',
        localNormal: [0, 0, 1],
        localCentroid: [0, 0, W / 2],
        localNormalizedCentroid: [0, 0, 1],
      },
    },
    // Top rail top face (+Y = local -Z) flush with left stile top end (+Y = local +X)
    {
      id: 'zb-c-railT-y',
      kind: 'flush',
      source: {
        instanceId: 'zb-rail-top',
        origin: 'stock',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -W / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
      target: {
        instanceId: 'zb-stile-left',
        origin: 'cut',
        localNormal: [1, 0, 0],
        localCentroid: [GATE_H / 2, -T / 4, 0],
        localNormalizedCentroid: [1, -0.5, 0],
      },
    },
    // All 6 vertical 1x6 front pickets mated flush onto the front face of the gate frame
    ...picketInstances.map(
      (picket, idx): AssemblyConstraint => ({
        id: `zb-c-picket-${idx + 1}`,
        kind: 'mate',
        source: {
          instanceId: picket.id,
          origin: 'stock',
          localNormal: [0, -1, 0],
          localCentroid: [0, -PICKET_T / 2, 0],
          localNormalizedCentroid: [0, -1, 0],
        },
        target: railFrontFace,
      }),
    ),
  ];

  return {
    schemaVersion: 1,
    name: 'Z-Brace Barn Gate',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances, constraints },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// 4. Splayed Step Stool (18" × 10" × 10 1/2", non-tipping 19.17" stance, inside-lapped stretchers & upper cleats)
// ---------------------------------------------------------------------------

function buildStepStoolProject(): ProjectFile {
  const STOOL_H = 10.5; // 10 1/2"
  const TOP_W = 18;
  const TREAD_T = 1.5;
  const TREAD_W = 5;
  const LEG_W = 3.5;
  const BOARD_T = 1.5;
  const STRETCHER_H = 2.5;
  const SPLAY_DEG = 10;
  const SPLAY_RAD = (SPLAY_DEG * Math.PI) / 180;
  const TOP_INSET = 1.0; // outer leg top corner inset from tread edge -> ±9.59" feet (19.17" stance > 18" top!)

  const LEG_H = STOOL_H - TREAD_T; // 9.0"
  const MID_X = TOP_W / 2; // 9.0"
  const MID_LEG_Y = LEG_H / 2; // 4.5"

  const tanA = Math.tan(SPLAY_RAD);
  const cosA = Math.cos(SPLAY_RAD);
  const sinA = Math.sin(SPLAY_RAD);

  const wHoriz = LEG_W / cosA; // ~3.55399"
  const dxSplay = LEG_H * tanA; // ~1.58694"

  // Left leg 2D corners (Drawing X in [0, 18] for tread, feet reach -0.587" / 18.587")
  const llTopOutX = TOP_INSET; // 1.0
  const llTopInX = llTopOutX + wHoriz; // ~4.55399
  const llBotOutX = llTopOutX - dxSplay; // ~ -0.58694
  const llBotInX = llBotOutX + wHoriz; // ~2.96705

  // Right leg 2D corners (symmetric across X = 9)
  const rlTopOutX = TOP_W - llTopOutX; // 17.0
  const rlTopInX = TOP_W - llTopInX; // ~13.44601
  const rlBotOutX = TOP_W - llBotOutX; // ~18.58694
  const rlBotInX = TOP_W - llBotInX; // ~15.03295

  // Driven leg long-point length along grain (pLL_BO -> pLL_Proj): 9.1388" edge + 0.6171" miter = 9.7560"
  const legLen = LEG_H / cosA + LEG_W * tanA;
  const projX = llBotOutX + legLen * sinA;
  const projY = legLen * cosA;

  // Inside-lapped stretcher centered vertically at leg outer-edge midpoint (Y in [3.25, 5.75]),
  // spanning collinearly between outer leg edges lLL_out & lRL_out for massive 3.5" x 2.5" face-to-face joints!
  const strTopY = MID_LEG_Y + STRETCHER_H / 2; // 5.75"
  const strBotY = MID_LEG_Y - STRETCHER_H / 2; // 3.25"
  const llMidOutX = (llTopOutX + llBotOutX) * 0.5;
  const stTopLX = llTopOutX - (LEG_H - strTopY) * tanA;
  const stTopRX = TOP_W - stTopLX;
  const stBotLX = llTopOutX - (LEG_H - strBotY) * tanA;
  const stBotRX = TOP_W - stBotLX;
  const stretcherLen = stBotRX - stBotLX; // ~18.02776"

  const FLOOR_EXT = 1.0; // floor reference line extends 1" past each tread edge under splayed feet

  const drawing: DrawingDocument = {
    points: [
      // Vertical centerline (uses coincident at top midpoint)
      { id: 'pFloorMid', x: MID_X, y: 0 },
      { id: 'pCenterTop', x: MID_X, y: STOOL_H },
      { id: 'pTopMid', x: MID_X, y: STOOL_H },

      // Floor baseline spanning cleanly beneath splayed feet (X in [-1, 19])
      { id: 'pFloorL', x: -FLOOR_EXT, y: 0 },
      { id: 'pFloorR', x: TOP_W + FLOOR_EXT, y: 0 },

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

      // Midpoint anchor on left leg outer edge & inside-lapped stretcher
      { id: 'pLegMidL', x: llMidOutX, y: MID_LEG_Y },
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

      // Inside-lapped stretcher spanning collinearly between outer leg edges
      { id: 'lStrTop', p1Id: 'pST_TL', p2Id: 'pST_TR' },
      { id: 'lStrBot', p1Id: 'pST_BL', p2Id: 'pST_BR' },
      { id: 'lStrL', p1Id: 'pST_TL', p2Id: 'pST_BL' },
      { id: 'lStrR', p1Id: 'pST_TR', p2Id: 'pST_BR' },
    ],
    circles: [],
    texts: [
      {
        id: 't_stool',
        x: 0.2,
        y: 13.5,
        text: 'SPLAYED STEP STOOL (18" × 10 1/2" · 19.2" FOOT STANCE)',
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
        labelOffset: { dx: 2.2, dy: 2.2 },
      },
      { id: 'c_coinc_top', kind: 'coincident', entityIds: ['pCenterTop', 'pTopMid'] },
      { id: 'c_h_floor', kind: 'horizontal', entityIds: ['lFloor'] },
      { id: 'c_len_floor', kind: 'length', entityIds: ['lFloor'], value: TOP_W + 2 * FLOOR_EXT },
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
      {
        id: 'c_ll_inset',
        kind: 'distance',
        entityIds: ['pUL', 'pLL_TO'],
        value: TOP_INSET,
        name: 'top_inset',
        labelOffset: { dx: -0.6, dy: -1.3 },
      },
      { id: 'c_v_vertL', kind: 'vertical', entityIds: ['lVertL'] },
      { id: 'c_pol_vertL', kind: 'point-on-line', entityIds: ['pVertL', 'lFloor'] },
      {
        id: 'c_splay_a',
        kind: 'angle',
        entityIds: ['lLL_out', 'lVertL'],
        value: SPLAY_DEG,
        name: 'splay_a',
        labelOffset: { dx: -2.4, dy: -3.6 },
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
        labelOffset: { dx: 2.2, dy: -2.8 },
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
        labelOffset: { dx: -4.2, dy: 2.0 },
      },

      // Inside-lapped stretcher centered at leg outer-edge midpoint via midpoint + collinear
      { id: 'c_mid_legOut', kind: 'midpoint', entityIds: ['pLegMidL', 'lLL_out'] },
      { id: 'c_col_strL', kind: 'collinear', entityIds: ['lLL_out', 'lStrL'] },
      { id: 'c_col_strR', kind: 'collinear', entityIds: ['lRL_out', 'lStrR'] },
      { id: 'c_mid_strL', kind: 'midpoint', entityIds: ['pLegMidL', 'lStrL'] },
      { id: 'c_h_strTop', kind: 'horizontal', entityIds: ['lStrTop'] },
      { id: 'c_h_strBot', kind: 'horizontal', entityIds: ['lStrBot'] },
      {
        id: 'c_str_h',
        kind: 'distance',
        entityIds: ['lStrTop', 'lStrBot'],
        value: STRETCHER_H,
        name: 'stretcher_h',
        labelOffset: { dx: 1.8, dy: 0 },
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
    '# Splayed Step Stool (18" x 10" x 10 1/2") — non-tipping 19.17" x 10" stance',
    '# Drawing exports: stool_h (10 1/2"), top_w (18"), splay_a (10°), top_inset (1"),',
    '#                  leg_len (~9.76"), stretcher_h (2 1/2"), stretcher_len (~18.03")',
    'tread_w = 5"',
    'chamfer = 3/4"',
    'cleat_len = 2 * tread_w - 3"',
    '',
    '# 2x6 top tread planks (2x, ripped to 5" — freshly ripped square edges meet at Z = 0,',
    '# 3/4" 45° dog-ear chamfers ONLY on outer Z = ±5" corners)',
    "stock 2x6 8'",
    'rip tread_w as tread_stock, _',
    'select tread_stock',
    'crosscut top_w as tread_plank',
    'select tread_plank',
    'trim left -(tread_w - chamfer) miter 45',
    'trim right -(tread_w - chamfer) miter -45',
    '',
    '# 2x4 splayed legs (4x, parallel 10° mitered top & foot cuts bearing flat on Y = 0 and Y = 9")',
    "stock 2x4 8'",
    'trim left 0" miter splay_a',
    'crosscut leg_len miter splay_a as leg',
    '',
    '# Consolidated 2x4 ripped to 2 1/2" for upper side cleats (2x) & inside-lapped stretchers (2x)',
    "stock 2x4 8'",
    'rip stretcher_h as rail_stock, _',
    'select rail_stock',
    'crosscut cleat_len as cleat, rail_rem',
    'select rail_rem',
    'trim left 0" miter -splay_a',
    'crosscut stretcher_len miter splay_a as stretcher',
  ].join('\n');

  // 3D Assembly coordinates (centered at X = 0, Z = 0, floor at Y = 0):
  // - Front tread plank: Z in [0, +5], Y in [9.0, 10.5], freshly ripped edge at Z = 0, dog-ears at (±9, +5)
  // - Back tread plank:  Z in [-5, 0], Y in [9.0, 10.5], freshly ripped edge at Z = 0, dog-ears at (±9, -5)
  // - Legs pushed flush to outer tread edges: Z in [+3.5, +5.0] and [-5.0, -3.5] (10.0" base depth = 10.0" top!)
  // - Front/back stretchers lap onto inside faces of legs: Z in [+2.0, +3.5] and [-3.5, -2.0] (center Z = ±2.75")
  // - Upper side cleats tucked between front/back legs at Z in [-3.5, +3.5], Y in [6.5, 9.0], X = ±6.25"
  const treadCenterY = STOOL_H - TREAD_T / 2; // 9.75"
  const legCenterY = LEG_H / 2; // 4.5"
  const leftLegCenterX = (llBotOutX + llTopInX) * 0.5 - MID_X;
  const frameZ = TREAD_W - BOARD_T / 2; // 4.25" (outer face at Z = ±5.0", inner face at Z = ±3.5")
  const stretcherZ = frameZ - BOARD_T; // 2.75" (lapped flush onto inside leg face at Z = ±3.5")
  const cleatCenterY = LEG_H - STRETCHER_H / 2; // 7.75" (Y in [6.5, 9.0], clears stretchers Y in [3.25, 5.75])
  const cleatCenterX = 6.25; // X in [±5.5, ±7.0], 100% bearing against front & back legs at Z = ±3.5"

  const qLegLeft = quatMultiply(quatFromAxisAngle(0, 0, 1, 90 - SPLAY_DEG), Q_RX_90);
  const qLegRight = quatMultiply(Q_RY_180, qLegLeft);
  const qStretcher = Q_RX_90;
  const qCleat = quatMultiply(Q_RY_90, Q_RX_90);

  const instances: PartInstance[] = [
    // 2 dog-ear chamfered top tread planks (18" × 10" total top, freshly ripped edges meeting at Z = 0)
    {
      id: 'ss-tread-front',
      label: 'tread_plank (front)',
      partId: 'tread_plank',
      position: [0, treadCenterY, TREAD_W / 2],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'ss-tread-back',
      label: 'tread_plank (back)',
      partId: 'tread_plank',
      position: [0, treadCenterY, -TREAD_W / 2],
      quaternion: Q_RY_180,
    },
    // 4 splayed 2x4 legs flush with front/back tread edges (19.17" × 10.0" non-tipping footprint)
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
    // 2 inside-lapped stretchers (front & back, 3.5" x 2.5" long-grain face-to-face joints)
    {
      id: 'ss-stretcher-front',
      label: 'stretcher (front — inside-lapped)',
      partId: 'stretcher',
      position: [0, MID_LEG_Y, stretcherZ],
      quaternion: qStretcher,
    },
    {
      id: 'ss-stretcher-back',
      label: 'stretcher (back — inside-lapped)',
      partId: 'stretcher',
      position: [0, MID_LEG_Y, -stretcherZ],
      quaternion: qStretcher,
    },
    // 2 full-depth upper cleats tying both tread planks together from underneath & locking Z-racking
    {
      id: 'ss-cleat-left',
      label: 'cleat (left — under tread)',
      partId: 'cleat',
      position: [-cleatCenterX, cleatCenterY, 0],
      quaternion: qCleat,
    },
    {
      id: 'ss-cleat-right',
      label: 'cleat (right — under tread)',
      partId: 'cleat',
      position: [cleatCenterX, cleatCenterY, 0],
      quaternion: qCleat,
    },
  ];

  // Permanent Assembly Constraints mating stretchers onto inside leg faces, cleats between legs & under treads,
  // and tread planks onto legs/cleats with freshly ripped center seam at Z = 0!
  const legTopMiterFace = (instanceId: string) => ({
    instanceId,
    origin: 'cut' as const,
    localNormal: [cosA, 0, -sinA] as [number, number, number],
    localCentroid: [legLen / 2 - (LEG_W * tanA) / 2, 0, 0] as [number, number, number],
    localNormalizedCentroid: [1, 0, 0] as [number, number, number],
  });

  const constraints: AssemblyConstraint[] = [
    // Front stretcher front face (+Z) mated flush onto front-left leg inside face (-Z at Z = +3.5")
    {
      id: 'ss-c-strF-legFL',
      kind: 'mate',
      source: {
        instanceId: 'ss-stretcher-front',
        origin: 'stock',
        localNormal: [0, 1, 0],
        localCentroid: [0, BOARD_T / 2, 0],
        localNormalizedCentroid: [0, 1, 0],
      },
      target: {
        instanceId: 'ss-leg-fl',
        origin: 'stock',
        localNormal: [0, -1, 0],
        localCentroid: [0, -BOARD_T / 2, 0],
        localNormalizedCentroid: [0, -1, 0],
      },
    },
    // Back stretcher back face (-Z) mated flush onto back-left leg inside face (+Z at Z = -3.5")
    {
      id: 'ss-c-strB-legBL',
      kind: 'mate',
      source: {
        instanceId: 'ss-stretcher-back',
        origin: 'stock',
        localNormal: [0, -1, 0],
        localCentroid: [0, -BOARD_T / 2, 0],
        localNormalizedCentroid: [0, -1, 0],
      },
      target: {
        instanceId: 'ss-leg-bl',
        origin: 'stock',
        localNormal: [0, 1, 0],
        localCentroid: [0, BOARD_T / 2, 0],
        localNormalizedCentroid: [0, 1, 0],
      },
    },
    // Left cleat front end (+Z) mated to front-left leg inside face & top edge (+Y) flush with leg top
    {
      id: 'ss-c-cleatL-legFL-z',
      kind: 'mate',
      source: {
        instanceId: 'ss-cleat-left',
        origin: 'stock',
        localNormal: [-1, 0, 0],
        localCentroid: [-3.5, 0, 0],
        localNormalizedCentroid: [-1, 0, 0],
      },
      target: {
        instanceId: 'ss-leg-fl',
        origin: 'stock',
        localNormal: [0, -1, 0],
        localCentroid: [0, -BOARD_T / 2, 0],
        localNormalizedCentroid: [0, -1, 0],
      },
    },
    {
      id: 'ss-c-cleatL-legFL-y',
      kind: 'flush',
      source: {
        instanceId: 'ss-cleat-left',
        origin: 'cut',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -STRETCHER_H / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
      target: legTopMiterFace('ss-leg-fl'),
    },
    // Right cleat front end (+Z) mated to front-right leg inside face & top edge (+Y) flush with leg top
    {
      id: 'ss-c-cleatR-legFR-z',
      kind: 'mate',
      source: {
        instanceId: 'ss-cleat-right',
        origin: 'stock',
        localNormal: [-1, 0, 0],
        localCentroid: [-3.5, 0, 0],
        localNormalizedCentroid: [-1, 0, 0],
      },
      target: {
        instanceId: 'ss-leg-fr',
        origin: 'stock',
        localNormal: [0, 1, 0],
        localCentroid: [0, BOARD_T / 2, 0],
        localNormalizedCentroid: [0, 1, 0],
      },
    },
    {
      id: 'ss-c-cleatR-legFR-y',
      kind: 'flush',
      source: {
        instanceId: 'ss-cleat-right',
        origin: 'cut',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -STRETCHER_H / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
      target: legTopMiterFace('ss-leg-fr'),
    },
    // Front tread seated dead-flat onto front-left leg top mitered end
    {
      id: 'ss-c-treadF-legFL',
      kind: 'mate',
      source: {
        instanceId: 'ss-tread-front',
        origin: 'stock',
        localNormal: [0, -1, 0],
        localCentroid: [0, -TREAD_T / 2, 0],
        localNormalizedCentroid: [0, -1, 0],
      },
      target: legTopMiterFace('ss-leg-fl'),
    },
    // Back tread seated dead-flat onto left cleat top edge & freshly ripped edges mated at Z = 0
    {
      id: 'ss-c-treadB-cleatL',
      kind: 'mate',
      source: {
        instanceId: 'ss-tread-back',
        origin: 'stock',
        localNormal: [0, -1, 0],
        localCentroid: [0, -TREAD_T / 2, 0],
        localNormalizedCentroid: [0, -1, 0],
      },
      target: {
        instanceId: 'ss-cleat-left',
        origin: 'cut',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -STRETCHER_H / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
    },
    {
      id: 'ss-c-treadB-treadF-seam',
      kind: 'mate',
      source: {
        instanceId: 'ss-tread-back',
        origin: 'cut',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -TREAD_W / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
      target: {
        instanceId: 'ss-tread-front',
        origin: 'cut',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -TREAD_W / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
    },
  ];

  return {
    schemaVersion: 1,
    name: 'Splayed Step Stool',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances, constraints },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// 5. Dado & Rabbet Bookshelf (24" W × 9 1/4" D × 36" H, 1/4" dados/rabbet/groove, 1/4" plywood back & 1x3 toe kick)
// ---------------------------------------------------------------------------

function buildDadoBookshelfProject(): ProjectFile {
  const CASE_W = 24;
  const CASE_H = 36;
  const BOARD_W = 9.25; // 1x10 actual width
  const BOARD_T = 0.75; // 1x10 actual thickness
  const DADO_D = 0.25; // textbook 1/4" (1/3-rule) dado/rabbet/groove depth in 3/4" stock
  const BASE_KICK = 2.5; // 2 1/2" raised bottom shelf (exact 1x3 toe-kick height!)
  const GROOVE_OFFSET = 0.375; // 3/8" from rear edge
  const GROOVE_W = 0.25; // 1/4" wide groove for 1/4" plywood back panel
  const SHELF_D = 8.625; // 8 5/8" ripped shelf depth: flush at front, stops cleanly at groove front edge!
  const BACK_T = 0.25;

  const GROOVE_Y_TOP = BOARD_W - GROOVE_OFFSET; // 8.875"
  const GROOVE_Y_BOT = GROOVE_Y_TOP - GROOVE_W; // 8.625"

  // Parametric equal-bay shelf spacing derived from case_h, base_kick & board_t:
  // Bottom dado: [2.5, 3.25], 3 equal bays of (36 - 2.5 - 3.0) / 3 = 10.1667", top rabbet: [35.25, 36.0]
  const BAY_H = (CASE_H - BASE_KICK - 4 * BOARD_T) / 3;
  const BOT_L_X = BASE_KICK; // 2.5"
  const BOT_R_X = BOT_L_X + BOARD_T; // 3.25"
  const D1_L_X = BOT_R_X + BAY_H;
  const D1_R_X = D1_L_X + BOARD_T;
  const D2_L_X = D1_R_X + BAY_H;
  const D2_R_X = D2_L_X + BOARD_T;
  const RAB_R_X = CASE_H - BOARD_T; // 35.25"

  const drawing: DrawingDocument = {
    points: [
      // 1x10 upright plan view outer corners (X in [0, 36], Y in [0, 9.25])
      { id: 'pBL', x: 0, y: 0 },
      { id: 'pBR', x: CASE_H, y: 0 },
      { id: 'pTR', x: CASE_H, y: BOARD_W },
      { id: 'pTL', x: 0, y: BOARD_W },

      // Full-length 1/4" rear back-panel groove (Y in [8.625, 8.875])
      { id: 'pGBL', x: 0, y: GROOVE_Y_BOT },
      { id: 'pGBR', x: CASE_H, y: GROOVE_Y_BOT },
      { id: 'pGTL', x: 0, y: GROOVE_Y_TOP },
      { id: 'pGTR', x: CASE_H, y: GROOVE_Y_TOP },

      // Raised bottom shelf dado, 2 interior shelf dados & top end rabbet walls (Y in [0, 8.625])
      { id: 'pBotLB', x: BOT_L_X, y: 0 },
      { id: 'pBotLT', x: BOT_L_X, y: GROOVE_Y_BOT },
      { id: 'pBotRB', x: BOT_R_X, y: 0 },
      { id: 'pBotRT', x: BOT_R_X, y: GROOVE_Y_BOT },
      { id: 'pD1LB', x: D1_L_X, y: 0 },
      { id: 'pD1LT', x: D1_L_X, y: GROOVE_Y_BOT },
      { id: 'pD1RB', x: D1_R_X, y: 0 },
      { id: 'pD1RT', x: D1_R_X, y: GROOVE_Y_BOT },
      { id: 'pD2LB', x: D2_L_X, y: 0 },
      { id: 'pD2LT', x: D2_L_X, y: GROOVE_Y_BOT },
      { id: 'pD2RB', x: D2_R_X, y: 0 },
      { id: 'pD2RT', x: D2_R_X, y: GROOVE_Y_BOT },
      { id: 'pRabRB', x: RAB_R_X, y: 0 },
      { id: 'pRabRT', x: RAB_R_X, y: GROOVE_Y_BOT },

      // Construction reference segments for named Drawing variables case_w (24") & dado_d (1/4")
      { id: 'pCW_L', x: 3, y: -3.5 },
      { id: 'pCW_R', x: 3 + CASE_W, y: -3.5 },
      { id: 'pDD_B', x: 0, y: -3.5 },
      { id: 'pDD_T', x: 0, y: -3.5 + DADO_D },
    ],
    lines: [
      // Upright perimeter
      { id: 'b_bot', p1Id: 'pBL', p2Id: 'pBR' },
      { id: 'b_right', p1Id: 'pBR', p2Id: 'pTR' },
      { id: 'b_top', p1Id: 'pTR', p2Id: 'pTL' },
      { id: 'b_left', p1Id: 'pTL', p2Id: 'pBL' },

      // Rear groove lines
      { id: 'g_bot', p1Id: 'pGBL', p2Id: 'pGBR' },
      { id: 'g_top', p1Id: 'pGTL', p2Id: 'pGTR' },

      // Raised bottom dado, 2 interior shelf dados & top end rabbet walls
      { id: 'bot_l', p1Id: 'pBotLB', p2Id: 'pBotLT' },
      { id: 'bot_r', p1Id: 'pBotRB', p2Id: 'pBotRT' },
      { id: 'd1_l', p1Id: 'pD1LB', p2Id: 'pD1LT' },
      { id: 'd1_r', p1Id: 'pD1RB', p2Id: 'pD1RT' },
      { id: 'd2_l', p1Id: 'pD2LB', p2Id: 'pD2LT' },
      { id: 'd2_r', p1Id: 'pD2RB', p2Id: 'pD2RT' },
      { id: 'rab_r', p1Id: 'pRabRB', p2Id: 'pRabRT' },

      // Equal-bay construction segments along front edge
      { id: 'l_bay1', p1Id: 'pBotRB', p2Id: 'pD1LB', construction: true },
      { id: 'l_bay2', p1Id: 'pD1RB', p2Id: 'pD2LB', construction: true },
      { id: 'l_bay3', p1Id: 'pD2RB', p2Id: 'pRabRB', construction: true },

      // Construction variable references
      { id: 'l_case_w', p1Id: 'pCW_L', p2Id: 'pCW_R', construction: true },
      { id: 'l_dado_d', p1Id: 'pDD_B', p2Id: 'pDD_T', construction: true },
    ],
    circles: [],
    texts: [
      {
        id: 't_bookshelf',
        x: 0.5,
        y: 12.2,
        text: '1x10 UPRIGHT ELEVATION (36" × 9 1/4") — 1/4" DADOS, TOP RABBET & BACK GROOVE',
      },
    ],
    constraints: [
      // Outer 1x10 board rectangle
      { id: 'c_fix_bl', kind: 'fix', entityIds: ['pBL'], x: 0, y: 0 },
      { id: 'c_h_bot', kind: 'horizontal', entityIds: ['b_bot'] },
      { id: 'c_h_top', kind: 'horizontal', entityIds: ['b_top'] },
      { id: 'c_v_left', kind: 'vertical', entityIds: ['b_left'] },
      { id: 'c_v_right', kind: 'vertical', entityIds: ['b_right'] },
      {
        id: 'c_case_h',
        kind: 'length',
        entityIds: ['b_bot'],
        value: CASE_H,
        name: 'case_h',
        labelOffset: { dx: 0, dy: -1.6 },
      },
      {
        id: 'c_board_w',
        kind: 'length',
        entityIds: ['b_left'],
        value: BOARD_W,
        labelOffset: { dx: -3.2, dy: 0 },
      },

      // Rear groove (1/4" wide, 3/8" from rear edge)
      { id: 'c_pol_gbl', kind: 'point-on-line', entityIds: ['pGBL', 'b_left'] },
      { id: 'c_pol_gbr', kind: 'point-on-line', entityIds: ['pGBR', 'b_right'] },
      { id: 'c_pol_gtl', kind: 'point-on-line', entityIds: ['pGTL', 'b_left'] },
      { id: 'c_pol_gtr', kind: 'point-on-line', entityIds: ['pGTR', 'b_right'] },
      { id: 'c_h_gbot', kind: 'horizontal', entityIds: ['g_bot'] },
      { id: 'c_h_gtop', kind: 'horizontal', entityIds: ['g_top'] },
      {
        id: 'c_g_off',
        kind: 'distance',
        entityIds: ['b_top', 'g_top'],
        value: GROOVE_OFFSET,
        labelOffset: { dx: -8, dy: 1.5 },
      },
      {
        id: 'c_g_w',
        kind: 'distance',
        entityIds: ['g_top', 'g_bot'],
        value: GROOVE_W,
        labelOffset: { dx: 8, dy: 1.5 },
      },

      // Vertical walls for raised bottom dado, 2 shelf dados & top end rabbet
      { id: 'c_v_botl', kind: 'vertical', entityIds: ['bot_l'] },
      { id: 'c_v_botr', kind: 'vertical', entityIds: ['bot_r'] },
      { id: 'c_v_d1l', kind: 'vertical', entityIds: ['d1_l'] },
      { id: 'c_v_d1r', kind: 'vertical', entityIds: ['d1_r'] },
      { id: 'c_v_d2l', kind: 'vertical', entityIds: ['d2_l'] },
      { id: 'c_v_d2r', kind: 'vertical', entityIds: ['d2_r'] },
      { id: 'c_v_rabr', kind: 'vertical', entityIds: ['rab_r'] },

      { id: 'c_pol_botlb', kind: 'point-on-line', entityIds: ['pBotLB', 'b_bot'] },
      { id: 'c_pol_botlt', kind: 'point-on-line', entityIds: ['pBotLT', 'g_bot'] },
      { id: 'c_pol_botrb', kind: 'point-on-line', entityIds: ['pBotRB', 'b_bot'] },
      { id: 'c_pol_botrt', kind: 'point-on-line', entityIds: ['pBotRT', 'g_bot'] },
      { id: 'c_pol_d1lb', kind: 'point-on-line', entityIds: ['pD1LB', 'b_bot'] },
      { id: 'c_pol_d1lt', kind: 'point-on-line', entityIds: ['pD1LT', 'g_bot'] },
      { id: 'c_pol_d1rb', kind: 'point-on-line', entityIds: ['pD1RB', 'b_bot'] },
      { id: 'c_pol_d1rt', kind: 'point-on-line', entityIds: ['pD1RT', 'g_bot'] },
      { id: 'c_pol_d2lb', kind: 'point-on-line', entityIds: ['pD2LB', 'b_bot'] },
      { id: 'c_pol_d2lt', kind: 'point-on-line', entityIds: ['pD2LT', 'g_bot'] },
      { id: 'c_pol_d2rb', kind: 'point-on-line', entityIds: ['pD2RB', 'b_bot'] },
      { id: 'c_pol_d2rt', kind: 'point-on-line', entityIds: ['pD2RT', 'g_bot'] },
      { id: 'c_pol_rabrb', kind: 'point-on-line', entityIds: ['pRabRB', 'b_bot'] },
      { id: 'c_pol_rabrt', kind: 'point-on-line', entityIds: ['pRabRT', 'g_bot'] },

      {
        id: 'c_base_kick',
        kind: 'distance',
        entityIds: ['b_left', 'bot_l'],
        value: BASE_KICK,
        name: 'base_kick',
        labelOffset: { dx: 0, dy: -2.2 },
      },
      {
        id: 'c_board_t',
        kind: 'distance',
        entityIds: ['bot_l', 'bot_r'],
        value: BOARD_T,
        name: 'board_t',
        labelOffset: { dx: 0, dy: 2.2 },
      },
      {
        id: 'c_dist_d1w',
        kind: 'distance',
        entityIds: ['d1_l', 'd1_r'],
        value: BOARD_T,
        labelOffset: { dx: 0, dy: 2.2 },
      },
      {
        id: 'c_dist_d2w',
        kind: 'distance',
        entityIds: ['d2_l', 'd2_r'],
        value: BOARD_T,
        labelOffset: { dx: 0, dy: 2.2 },
      },
      {
        id: 'c_dist_rabr',
        kind: 'distance',
        entityIds: ['rab_r', 'b_right'],
        value: BOARD_T,
        labelOffset: { dx: 0, dy: 2.2 },
      },

      // Parametric 3 equal bays (auto-rebalances if case_h changes!)
      { id: 'c_eq_bay12', kind: 'equal', entityIds: ['l_bay1', 'l_bay2'] },
      { id: 'c_eq_bay23', kind: 'equal', entityIds: ['l_bay2', 'l_bay3'] },

      // Named reference variables: case_w (24") and dado_d (1/4")
      { id: 'c_fix_cwl', kind: 'fix', entityIds: ['pCW_L'], x: 3, y: -3.5 },
      { id: 'c_h_cw', kind: 'horizontal', entityIds: ['l_case_w'] },
      {
        id: 'c_case_w',
        kind: 'length',
        entityIds: ['l_case_w'],
        value: CASE_W,
        name: 'case_w',
        labelOffset: { dx: 0, dy: -1.4 },
      },
      { id: 'c_fix_ddb', kind: 'fix', entityIds: ['pDD_B'], x: 0, y: -3.5 },
      { id: 'c_v_dd', kind: 'vertical', entityIds: ['l_dado_d'] },
      {
        id: 'c_dado_d',
        kind: 'length',
        entityIds: ['l_dado_d'],
        value: DADO_D,
        name: 'dado_d',
        labelOffset: { dx: -3.6, dy: 0 },
      },
    ],
    regionDepths: [
      {
        id: 'rd-dado-bot',
        edgeIds: ['b_bot', 'bot_l', 'bot_r', 'g_bot'],
        depth: DADO_D,
        varName: 'dado_d',
      },
      {
        id: 'rd-dado-1',
        edgeIds: ['b_bot', 'd1_l', 'd1_r', 'g_bot'],
        depth: DADO_D,
        varName: 'dado_d',
      },
      {
        id: 'rd-dado-2',
        edgeIds: ['b_bot', 'd2_l', 'd2_r', 'g_bot'],
        depth: DADO_D,
        varName: 'dado_d',
      },
      {
        id: 'rd-rab-top',
        edgeIds: ['b_bot', 'b_right', 'g_bot', 'rab_r'],
        depth: DADO_D,
        varName: 'dado_d',
      },
      {
        id: 'rd-rear-groove',
        edgeIds: ['b_left', 'b_right', 'g_bot', 'g_top'],
        depth: DADO_D,
        varName: 'dado_d',
      },
    ],
    gridSnap: { enabled: true, step: 0.125 },
  };

  const cutScript = [
    '# Dado & Rabbet Bookshelf (24" W x 9 1/4" D x 36" H) — textbook 1/4" (1/3-depth) casework',
    '# Drawing exports: case_w (24"), case_h (36"), board_t (3/4"), dado_d (1/4"), base_kick (2 1/2")',
    'bay_h = (case_h - base_kick - 4 * board_t) / 3',
    'd1_pos = base_kick + board_t + bay_h',
    'd2_pos = base_kick + 2 * board_t + 2 * bay_h',
    'shelf_len = case_w - 2 * (board_t - dado_d)',
    'back_h = case_h - base_kick',
    'toe_kick_len = case_w - 2 * board_t',
    '',
    '# Mirrored left & right 1x10 uprights (36" tall, both cut from one 8\' 1x10 board)',
    "stock 1x10 8'",
    'crosscut case_h as upright_l, upright_rem',
    'select upright_rem',
    'crosscut case_h as upright_r',
    '',
    'select upright_l',
    'dado base_kick width board_t depth dado_d',
    'dado d1_pos width board_t depth dado_d',
    'dado d2_pos width board_t depth dado_d',
    'dado 0" width board_t depth dado_d from right',
    'groove 3/8" width 1/4" depth dado_d from front',
    '',
    'select upright_r',
    'dado base_kick width board_t depth dado_d',
    'dado d1_pos width board_t depth dado_d',
    'dado d2_pos width board_t depth dado_d',
    'dado 0" width board_t depth dado_d from right',
    'groove 3/8" width 1/4" depth dado_d from back',
    '',
    '# 4x 1x10 shelves ripped to 8 5/8" (flush at front, stopping cleanly ahead of rear 1/4" groove)',
    "stock 1x10 8'",
    'rip 8 5/8" from front as shelf_stock, _',
    'select shelf_stock',
    'crosscut shelf_len as shelf',
    '',
    '# Real 1/4" plywood back panel (33 1/2" H x 23" W) seated cleanly inside rear 1/4" side grooves',
    "stock plywood 1/4\" 2'x4'",
    'rip shelf_len as back_stock, _',
    'select back_stock',
    'crosscut back_h as back_panel',
    '',
    '# 1x3 front toe kick tucked flush under the raised bottom shelf (Y in [0, 2 1/2"])',
    "stock 1x3 8'",
    'crosscut toe_kick_len as toe_kick',
  ].join('\n');

  // Assembly (24" wide X in [-12, +12], 36" tall Y in [0, 36], 9 1/4" deep Z in [-4.625, +4.625]):
  // - Left upright:  Ry(180°)*Rz(90°) maps local +X -> +Y, local +Y (dados/groove) -> +X (inward), local +Z (from front) -> -Z (rear)
  // - Right upright: Rz(90°)          maps local +X -> +Y, local +Y (dados/groove) -> -X (inward), local -Z (from back) -> -Z (rear)
  // - 4x ripped 8 5/8" shelves (23" long): X in [-11.5, +11.5], Z in [-4.00, +4.625] (center Z = +0.3125")
  // - 1/4" plywood back panel (33 1/2" x 23"): X in [-11.5, +11.5], Y in [2.5, 36.0], Z in [-4.25, -4.00]
  // - 1x3 front toe kick (22 1/2" x 2 1/2"): X in [-11.25, +11.25], Y in [0, 2.5], Z in [+3.875, +4.625]
  const qUprightLeft = quatMultiply(Q_RY_180, Q_RZ_90);
  const qUprightRight = Q_RZ_90;
  const qBackPanel = quatMultiply(Q_RZ_90, Q_RX_90);
  const qToeKick = Q_RX_90;

  const uprightCenterX = CASE_W / 2 - BOARD_T / 2; // 11.625"
  const uprightCenterY = CASE_H / 2; // 18.0"
  const shelfCenterZ = BOARD_W / 2 - SHELF_D / 2; // +0.3125" (Z in [-4.00, +4.625])
  const backCenterY = BASE_KICK + (CASE_H - BASE_KICK) / 2; // 19.25"
  const backCenterZ = -BOARD_W / 2 + GROOVE_OFFSET + BACK_T / 2; // -4.125" (Z in [-4.25, -4.00])
  const toeKickCenterZ = BOARD_W / 2 - BOARD_T / 2; // +4.25" (Z in [+3.875, +4.625])

  const instances: PartInstance[] = [
    {
      id: 'db-upright-left',
      label: 'upright_l (left)',
      partId: 'upright_l',
      position: [-uprightCenterX, uprightCenterY, 0],
      quaternion: qUprightLeft,
    },
    {
      id: 'db-upright-right',
      label: 'upright_r (right)',
      partId: 'upright_r',
      position: [uprightCenterX, uprightCenterY, 0],
      quaternion: qUprightRight,
    },
    {
      id: 'db-shelf-bottom',
      label: 'shelf (raised bottom)',
      partId: 'shelf',
      position: [0, BOT_L_X + BOARD_T / 2, shelfCenterZ],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'db-shelf-1',
      label: 'shelf (lower)',
      partId: 'shelf',
      position: [0, D1_L_X + BOARD_T / 2, shelfCenterZ],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'db-shelf-2',
      label: 'shelf (upper)',
      partId: 'shelf',
      position: [0, D2_L_X + BOARD_T / 2, shelfCenterZ],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'db-shelf-top',
      label: 'shelf (top)',
      partId: 'shelf',
      position: [0, CASE_H - BOARD_T / 2, shelfCenterZ],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'db-back-panel',
      label: 'back_panel (1/4" plywood)',
      partId: 'back_panel',
      position: [0, backCenterY, backCenterZ],
      quaternion: qBackPanel,
    },
    {
      id: 'db-toe-kick',
      label: 'toe_kick (1x3 front)',
      partId: 'toe_kick',
      position: [0, BASE_KICK / 2, toeKickCenterZ],
      quaternion: qToeKick,
    },
  ];

  // Permanent Assembly Constraints locking all 4 shelves in their 1/4" dados/rabbet,
  // back panel inside the rear 1/4" grooves, and toe kick tucked flush under bottom shelf
  const uprightLeftFrontEdge = {
    instanceId: 'db-upright-left',
    origin: 'stock' as const,
    localNormal: [0, 0, -1] as [number, number, number],
    localCentroid: [0, 0, -BOARD_W / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, -1] as [number, number, number],
  };
  const uprightLeftTopEnd = {
    instanceId: 'db-upright-left',
    origin: 'cut' as const,
    localNormal: [1, 0, 0] as [number, number, number],
    localCentroid: [CASE_H / 2, -DADO_D / 2, 0] as [number, number, number],
    localNormalizedCentroid: [1, -DADO_D / BOARD_T, 0] as [number, number, number],
  };
  const shelfFrontEdge = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 0, 1] as [number, number, number],
    localCentroid: [0, 0, SHELF_D / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, 1] as [number, number, number],
  });
  const shelfBottomFace = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, -1, 0] as [number, number, number],
    localCentroid: [0, -BOARD_T / 2, 0] as [number, number, number],
    localNormalizedCentroid: [0, -1, 0] as [number, number, number],
  });
  const dadoLowerShoulder = (xPos: number) => ({
    instanceId: 'db-upright-left',
    origin: 'cut' as const,
    localNormal: [1, 0, 0] as [number, number, number],
    localCentroid: [xPos - CASE_H / 2, BOARD_T / 2 - DADO_D / 2, 0] as [number, number, number],
    localNormalizedCentroid: [
      (xPos - CASE_H / 2) / (CASE_H / 2),
      (BOARD_T / 2 - DADO_D / 2) / (BOARD_T / 2),
      0,
    ] as [number, number, number],
  });

  const constraints: AssemblyConstraint[] = [
    // All 4 shelves flush at front (+Z = +4.625") with left upright front edge
    { id: 'db-c-sBot-z', kind: 'flush', source: shelfFrontEdge('db-shelf-bottom'), target: uprightLeftFrontEdge },
    { id: 'db-c-s1-z', kind: 'flush', source: shelfFrontEdge('db-shelf-1'), target: uprightLeftFrontEdge },
    { id: 'db-c-s2-z', kind: 'flush', source: shelfFrontEdge('db-shelf-2'), target: uprightLeftFrontEdge },
    { id: 'db-c-sTop-z', kind: 'flush', source: shelfFrontEdge('db-shelf-top'), target: uprightLeftFrontEdge },

    // All 4 shelves seated onto their exact 1/4" dado/rabbet shoulders in left upright
    { id: 'db-c-sBot-y', kind: 'mate', source: shelfBottomFace('db-shelf-bottom'), target: dadoLowerShoulder(BOT_L_X) },
    { id: 'db-c-s1-y', kind: 'mate', source: shelfBottomFace('db-shelf-1'), target: dadoLowerShoulder(D1_L_X) },
    { id: 'db-c-s2-y', kind: 'mate', source: shelfBottomFace('db-shelf-2'), target: dadoLowerShoulder(D2_L_X) },
    {
      id: 'db-c-sTop-y',
      kind: 'flush',
      source: {
        instanceId: 'db-shelf-top',
        origin: 'stock',
        localNormal: [0, 1, 0],
        localCentroid: [0, BOARD_T / 2, 0],
        localNormalizedCentroid: [0, 1, 0],
      },
      target: uprightLeftTopEnd,
    },

    // 1/4" back panel seated flush behind ripped shelves (Z = -4.00") & top flush with bookcase top
    {
      id: 'db-c-back-z',
      kind: 'mate',
      source: {
        instanceId: 'db-back-panel',
        origin: 'stock',
        localNormal: [0, 1, 0],
        localCentroid: [0, BACK_T / 2, 0],
        localNormalizedCentroid: [0, 1, 0],
      },
      target: {
        instanceId: 'db-shelf-top',
        origin: 'cut',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -SHELF_D / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
    },
    {
      id: 'db-c-back-y',
      kind: 'flush',
      source: {
        instanceId: 'db-back-panel',
        origin: 'cut',
        localNormal: [1, 0, 0],
        localCentroid: [(CASE_H - BASE_KICK) / 2, 0, 0],
        localNormalizedCentroid: [1, 0, 0],
      },
      target: uprightLeftTopEnd,
    },

    // 1x3 front toe kick tucked flush under raised bottom shelf & flush with front edge
    {
      id: 'db-c-kick-y',
      kind: 'mate',
      source: {
        instanceId: 'db-toe-kick',
        origin: 'stock',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -BASE_KICK / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
      target: shelfBottomFace('db-shelf-bottom'),
    },
    {
      id: 'db-c-kick-z',
      kind: 'flush',
      source: {
        instanceId: 'db-toe-kick',
        origin: 'stock',
        localNormal: [0, 1, 0],
        localCentroid: [0, BOARD_T / 2, 0],
        localNormalizedCentroid: [0, 1, 0],
      },
      target: shelfFrontEdge('db-shelf-bottom'),
    },
  ];

  return {
    schemaVersion: 1,
    name: 'Dado & Rabbet Bookshelf',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances, constraints },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// 6. Half-Lap Workbench Frame (47 1/2" × 23 1/2" × 31 3/4", stiff on-edge 2x4 upper & lower frames + 2-sided corner-notched 4x4 legs)
// ---------------------------------------------------------------------------

function buildHalfLapFrameProject(): ProjectFile {
  const RAIL_LEN = 47.5; // 47 1/2" (1 rail + 2 stiles fit on ONE 8' 2x4!)
  const FRAME_D = 23.5; // 23 1/2"
  const LEG_H = 31.75; // 31 3/4" (3 legs fit on ONE 8' 4x4!)
  const BOARD_W = 3.5; // 2x4 & 4x4 actual width
  const BOARD_T = 1.5; // 2x4 actual thickness (vertical lap width!)
  const LAP_D = 0.75; // 3/4" vertical half-lap / housing depth
  const LOWER_Y = 6.0; // lower stretcher frame 6" off floor

  const CENTER_LAP_X0 = (RAIL_LEN - BOARD_T) / 2; // 23.0"
  const CENTER_LAP_X1 = CENTER_LAP_X0 + BOARD_T; // 24.5"
  const RIGHT_LAP_X0 = RAIL_LEN - BOARD_T; // 46.0"

  // Top-down plan view of the 1 1/2"-thick on-edge 2x4 front rail (0 depth tags -> 100% On-Edge exportable as 2x4!)
  const drawing: DrawingDocument = {
    points: [
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: RAIL_LEN, y: 0 },
      { id: 'p2', x: RAIL_LEN, y: LAP_D },
      { id: 'p3', x: RIGHT_LAP_X0, y: LAP_D },
      { id: 'p4', x: RIGHT_LAP_X0, y: BOARD_T },
      { id: 'p5', x: CENTER_LAP_X1, y: BOARD_T },
      { id: 'p6', x: CENTER_LAP_X1, y: LAP_D },
      { id: 'p7', x: CENTER_LAP_X0, y: LAP_D },
      { id: 'p8', x: CENTER_LAP_X0, y: BOARD_T },
      { id: 'p9', x: BOARD_T, y: BOARD_T },
      { id: 'p10', x: BOARD_T, y: LAP_D },
      { id: 'p11', x: 0, y: LAP_D },
    ],
    lines: [
      { id: 'l_bot', p1Id: 'p0', p2Id: 'p1' },
      { id: 'l_r_end', p1Id: 'p1', p2Id: 'p2' },
      { id: 'l_r_lap', p1Id: 'p2', p2Id: 'p3' },
      { id: 'l_r_sh', p1Id: 'p3', p2Id: 'p4' },
      { id: 'l_top_r', p1Id: 'p4', p2Id: 'p5' },
      { id: 'l_c_rwall', p1Id: 'p5', p2Id: 'p6' },
      { id: 'l_c_lap', p1Id: 'p6', p2Id: 'p7' },
      { id: 'l_c_lwall', p1Id: 'p7', p2Id: 'p8' },
      { id: 'l_top_l', p1Id: 'p8', p2Id: 'p9' },
      { id: 'l_l_sh', p1Id: 'p9', p2Id: 'p10' },
      { id: 'l_l_lap', p1Id: 'p10', p2Id: 'p11' },
      { id: 'l_l_end', p1Id: 'p11', p2Id: 'p0' },
    ],
    circles: [],
    texts: [
      {
        id: 't_halflap',
        x: 1,
        y: 4.5,
        text: 'ON-EDGE 2x4 FRONT RAIL PLAN VIEW (47 1/2" × 1 1/2") — EXPORT ON EDGE AS 2x4',
      },
    ],
    constraints: [
      { id: 'c_fix_0', kind: 'fix', entityIds: ['p0'], x: 0, y: 0 },

      // Axis-aligned orthogonal profile
      { id: 'c_h_bot', kind: 'horizontal', entityIds: ['l_bot'] },
      { id: 'c_h_rlap', kind: 'horizontal', entityIds: ['l_r_lap'] },
      { id: 'c_h_topr', kind: 'horizontal', entityIds: ['l_top_r'] },
      { id: 'c_h_clap', kind: 'horizontal', entityIds: ['l_c_lap'] },
      { id: 'c_h_topl', kind: 'horizontal', entityIds: ['l_top_l'] },
      { id: 'c_h_llap', kind: 'horizontal', entityIds: ['l_l_lap'] },

      { id: 'c_v_rend', kind: 'vertical', entityIds: ['l_r_end'] },
      { id: 'c_v_rsh', kind: 'vertical', entityIds: ['l_r_sh'] },
      { id: 'c_v_crw', kind: 'vertical', entityIds: ['l_c_rwall'] },
      { id: 'c_v_clw', kind: 'vertical', entityIds: ['l_c_lwall'] },
      { id: 'c_v_lsh', kind: 'vertical', entityIds: ['l_l_sh'] },
      { id: 'c_v_lend', kind: 'vertical', entityIds: ['l_l_end'] },

      // Driving parametric dimensions
      {
        id: 'c_rail_len',
        kind: 'length',
        entityIds: ['l_bot'],
        value: RAIL_LEN,
        name: 'rail_len',
        labelOffset: { dx: 0, dy: -2.0 },
      },
      {
        id: 'c_lap_w',
        kind: 'length',
        entityIds: ['l_l_lap'],
        value: BOARD_T,
        name: 'lap_w',
        labelOffset: { dx: 0, dy: 2.2 },
      },
      {
        id: 'c_lap_d',
        kind: 'length',
        entityIds: ['l_l_end'],
        value: LAP_D,
        name: 'lap_d',
        labelOffset: { dx: -3.5, dy: 0 },
      },

      // Equal 1 1/2" lap widths, equal 3/4" depths (3/4" + 3/4" = 1 1/2"), and centered T-joint
      { id: 'c_eq_clap', kind: 'equal', entityIds: ['l_c_lap', 'l_l_lap'] },
      { id: 'c_eq_rlap', kind: 'equal', entityIds: ['l_r_lap', 'l_l_lap'] },
      { id: 'c_eq_spans', kind: 'equal', entityIds: ['l_top_l', 'l_top_r'] },
      { id: 'c_eq_lsh', kind: 'equal', entityIds: ['l_l_sh', 'l_l_end'] },
      { id: 'c_eq_clw', kind: 'equal', entityIds: ['l_c_lwall', 'l_l_end'] },
      { id: 'c_eq_crw', kind: 'equal', entityIds: ['l_c_rwall', 'l_l_end'] },
      { id: 'c_eq_rend', kind: 'equal', entityIds: ['l_r_end', 'l_l_end'] },
    ],
    gridSnap: { enabled: true, step: 0.25 },
  };

  const cutScript = [
    '# Half-Lap Workbench Frame (47 1/2" x 23 1/2" x 31 3/4") — stiff ON-EDGE 2x4 frames',
    '# Drawing exports: rail_len (47 1/2"), lap_w (1 1/2"), lap_d (3/4")',
    'frame_d = 23 1/2"',
    'leg_h = 31 3/4"',
    'lower_y = 6"',
    'center_lap_x = (rail_len - lap_w) / 2',
    'stile_len = frame_d - 2 * lap_d',
    '',
    '# On-edge 2x4 front & back rails (4x: upper & lower) with 1 1/2" x 3/4" vertical end & center laps',
    "stock 2x4 8'",
    'crosscut rail_len as rail',
    'select rail',
    'dado 0" width lap_w depth lap_d',
    'dado center_lap_x width lap_w depth lap_d',
    'dado 0" width lap_w depth lap_d from right',
    '',
    '# On-edge 2x4 left, center & right cross-stiles (6x: upper & lower) housed 3/4" deep into rails',
    "stock 2x4 8'",
    'crosscut stile_len as stile',
    '',
    '# True 2-sided corner-notched 4x4 legs (4x, 31 3/4" tall — 3 legs per 8\' 4x4!)',
    '# Adjacent 3 1/2" x 1 1/2" top & lower notches leave a stout 2"x2" inner corner post (0 horns!)',
    "stock 4x4 8'",
    'crosscut leg_h as leg',
    'select leg',
    'cutout x 0" z 0" size 3 1/2" 1 1/2"',
    'cutout x lower_y from right z 0" size 3 1/2" 1 1/2"',
    'roll 90',
    'cutout x 0" z 0" size 3 1/2" 1 1/2"',
    'cutout x lower_y from right z 0" size 3 1/2" 1 1/2"',
  ].join('\n');

  // Assembly (47 1/2" W X in [-23.75, +23.75], 23 1/2" D Z in [-11.75, +11.75], 31 3/4" H Y in [0, 31.75]):
  // - Single symmetrical 2-sided corner-notched 4x4 leg rotated 0°/90°/180°/270° around Y fits ALL 4 corners flush!
  //   - Upper notches: Y in [28.25, 31.75], Lower notches: Y in [6.0, 9.5]
  // - Upper & lower on-edge 2x4 rails (Z = ±11.0"): 1 1/2" x 3/4" pockets face INWARD, outer faces flush at Z = ±11.75"
  // - Upper & lower on-edge 2x4 stiles (22" long, Z in [-11.0, +11.0]): seat 3/4" deep inside rail pockets & leg notches!
  const upperY = LEG_H - BOARD_W / 2; // 30.0" (Y in [28.25, 31.75])
  const lowerY = LOWER_Y + BOARD_W / 2; // 7.75" (Y in [6.0, 9.5])
  const railCenterZ = FRAME_D / 2 - BOARD_T / 2; // 11.0" (Z in [±10.25, ±11.75])
  const stileCenterX = RAIL_LEN / 2 - BOARD_T / 2; // 23.0" (X in [±22.25, ±23.75])
  const legCenterX = RAIL_LEN / 2 - BOARD_W / 2; // 22.0" (X in [±20.25, ±23.75])
  const legCenterZ = FRAME_D / 2 - BOARD_W / 2; // 10.0" (Z in [±8.25, ±11.75])

  const qRailFront = Q_RX_NEG90; // local +X -> +X, local +Y (pockets) -> -Z (inward), local +Z -> +Y
  const qRailBack = Q_RX_90; // local +X -> +X, local +Y (pockets) -> +Z (inward), local -Z -> +Y
  const qStile = quatMultiply(Q_RY_90, Q_RX_90); // local +X -> -Z, local +Y -> +X, local -Z -> +Y

  // 2-sided corner-notched leg: under Q_RZ_NEG90, inner 2"x2" post is in (+X, +Z), notches on (-X, -Z) = Back-Left!
  const qLegBL = Q_RZ_NEG90;
  const qLegFL = quatMultiply(Q_RY_90, Q_RZ_NEG90);
  const qLegFR = quatMultiply(Q_RY_180, Q_RZ_NEG90);
  const qLegBR = quatMultiply(Q_RY_NEG90, Q_RZ_NEG90);

  const instances: PartInstance[] = [
    // 4 true 2-sided flush corner-notched 4x4 legs
    { id: 'hl-leg-fl', label: 'leg (front-left)', partId: 'leg', position: [-legCenterX, LEG_H / 2, legCenterZ], quaternion: qLegFL },
    { id: 'hl-leg-fr', label: 'leg (front-right)', partId: 'leg', position: [legCenterX, LEG_H / 2, legCenterZ], quaternion: qLegFR },
    { id: 'hl-leg-bl', label: 'leg (back-left)', partId: 'leg', position: [-legCenterX, LEG_H / 2, -legCenterZ], quaternion: qLegBL },
    { id: 'hl-leg-br', label: 'leg (back-right)', partId: 'leg', position: [legCenterX, LEG_H / 2, -legCenterZ], quaternion: qLegBR },

    // Upper on-edge 2x4 frame (Y in [28.25, 31.75])
    { id: 'hl-rail-uf', label: 'rail (upper front)', partId: 'rail', position: [0, upperY, railCenterZ], quaternion: qRailFront },
    { id: 'hl-rail-ub', label: 'rail (upper back)', partId: 'rail', position: [0, upperY, -railCenterZ], quaternion: qRailBack },
    { id: 'hl-stile-ul', label: 'stile (upper left)', partId: 'stile', position: [-stileCenterX, upperY, 0], quaternion: qStile },
    { id: 'hl-stile-uc', label: 'stile (upper center)', partId: 'stile', position: [0, upperY, 0], quaternion: qStile },
    { id: 'hl-stile-ur', label: 'stile (upper right)', partId: 'stile', position: [stileCenterX, upperY, 0], quaternion: qStile },

    // Lower on-edge 2x4 stretcher frame (Y in [6.0, 9.5])
    { id: 'hl-rail-lf', label: 'rail (lower front)', partId: 'rail', position: [0, lowerY, railCenterZ], quaternion: qRailFront },
    { id: 'hl-rail-lb', label: 'rail (lower back)', partId: 'rail', position: [0, lowerY, -railCenterZ], quaternion: qRailBack },
    { id: 'hl-stile-ll', label: 'stile (lower left)', partId: 'stile', position: [-stileCenterX, lowerY, 0], quaternion: qStile },
    { id: 'hl-stile-lc', label: 'stile (lower center)', partId: 'stile', position: [0, lowerY, 0], quaternion: qStile },
    { id: 'hl-stile-lr', label: 'stile (lower right)', partId: 'stile', position: [stileCenterX, lowerY, 0], quaternion: qStile },
  ];

  // Permanent Assembly Constraints locking upper & lower rails flush into corner-notched 4x4 legs
  // and stiles flush with rails & seated inside rail pockets!
  const legTopEnd = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [-1, 0, 0] as [number, number, number],
    localCentroid: [-LEG_H / 2, 0.75, 0.75] as [number, number, number],
    localNormalizedCentroid: [-1, 0.43, 0.43] as [number, number, number],
  });
  // Under qLegFL: local -Y -> world +Z (front outer face at Z = +11.75), local -Z -> world -X (left outer face at X = -23.75)
  const legFLFrontFace = {
    instanceId: 'hl-leg-fl',
    origin: 'stock' as const,
    localNormal: [0, -1, 0] as [number, number, number],
    localCentroid: [0, -BOARD_W / 2, 0] as [number, number, number],
    localNormalizedCentroid: [0, -1, 0] as [number, number, number],
  };
  const legFLLeftFace = {
    instanceId: 'hl-leg-fl',
    origin: 'stock' as const,
    localNormal: [0, 0, -1] as [number, number, number],
    localCentroid: [0, 0, -BOARD_W / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, -1] as [number, number, number],
  };
  // Under qLegBL: local -Z -> world -Z (back outer face at Z = -11.75)
  const legBLBackFace = {
    instanceId: 'hl-leg-bl',
    origin: 'stock' as const,
    localNormal: [0, 0, -1] as [number, number, number],
    localCentroid: [0, 0, -BOARD_W / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, -1] as [number, number, number],
  };
  // Lower notch bearing shelf on leg (world +Y = local -X at Y = 6.0" -> local x = LEG_H/2 - 6.0 = +9.875")
  const legLowerNotchShelf = (instanceId: string) => ({
    instanceId,
    origin: 'cut' as const,
    localNormal: [-1, 0, 0] as [number, number, number],
    localCentroid: [LEG_H / 2 - LOWER_Y, -0.5, -0.5] as [number, number, number],
    localNormalizedCentroid: [(LEG_H / 2 - LOWER_Y) / (LEG_H / 2), -0.3, -0.3] as [number, number, number],
  });

  const railFrontTopEdge = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 0, 1] as [number, number, number],
    localCentroid: [0, 0, BOARD_W / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, 1] as [number, number, number],
  });
  const railFrontBotEdge = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 0, -1] as [number, number, number],
    localCentroid: [0, 0, -BOARD_W / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, -1] as [number, number, number],
  });
  const railFrontOuterFace = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, -1, 0] as [number, number, number],
    localCentroid: [0, -BOARD_T / 2, 0] as [number, number, number],
    localNormalizedCentroid: [0, -1, 0] as [number, number, number],
  });
  const railBackTopEdge = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 0, -1] as [number, number, number],
    localCentroid: [0, 0, -BOARD_W / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, -1] as [number, number, number],
  });
  const railBackBotEdge = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 0, 1] as [number, number, number],
    localCentroid: [0, 0, BOARD_W / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, 1] as [number, number, number],
  });
  const railBackOuterFace = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, -1, 0] as [number, number, number],
    localCentroid: [0, -BOARD_T / 2, 0] as [number, number, number],
    localNormalizedCentroid: [0, -1, 0] as [number, number, number],
  });
  const railLeftEnd = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [-1, 0, 0] as [number, number, number],
    localCentroid: [-RAIL_LEN / 2, -LAP_D / 2, 0] as [number, number, number],
    localNormalizedCentroid: [-1, -0.5, 0] as [number, number, number],
  });
  const railRightEnd = (instanceId: string) => ({
    instanceId,
    origin: 'cut' as const,
    localNormal: [1, 0, 0] as [number, number, number],
    localCentroid: [RAIL_LEN / 2, -LAP_D / 2, 0] as [number, number, number],
    localNormalizedCentroid: [1, -0.5, 0] as [number, number, number],
  });
  const railCenterDadoFloor = (instanceId: string) => ({
    instanceId,
    origin: 'cut' as const,
    localNormal: [0, 1, 0] as [number, number, number],
    localCentroid: [0, 0, 0] as [number, number, number],
    localNormalizedCentroid: [0, 0, 0] as [number, number, number],
  });
  const stileTopEdge = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 0, -1] as [number, number, number],
    localCentroid: [0, 0, -BOARD_W / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, -1] as [number, number, number],
  });
  const stileFrontEnd = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [-1, 0, 0] as [number, number, number],
    localCentroid: [-(FRAME_D - 2 * LAP_D) / 2, 0, 0] as [number, number, number],
    localNormalizedCentroid: [-1, 0, 0] as [number, number, number],
  });
  const stileLeftFace = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, -1, 0] as [number, number, number],
    localCentroid: [0, -BOARD_T / 2, 0] as [number, number, number],
    localNormalizedCentroid: [0, -1, 0] as [number, number, number],
  });
  const stileRightFace = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 1, 0] as [number, number, number],
    localCentroid: [0, BOARD_T / 2, 0] as [number, number, number],
    localNormalizedCentroid: [0, 1, 0] as [number, number, number],
  });

  const constraints: AssemblyConstraint[] = [
    // Upper front & back rails flush with corner-notched legs
    { id: 'hl-c-ruf-y', kind: 'flush', source: railFrontTopEdge('hl-rail-uf'), target: legTopEnd('hl-leg-fl') },
    { id: 'hl-c-ruf-z', kind: 'flush', source: railFrontOuterFace('hl-rail-uf'), target: legFLFrontFace },
    { id: 'hl-c-ruf-x', kind: 'flush', source: railLeftEnd('hl-rail-uf'), target: legFLLeftFace },
    { id: 'hl-c-rub-y', kind: 'flush', source: railBackTopEdge('hl-rail-ub'), target: legTopEnd('hl-leg-bl') },
    { id: 'hl-c-rub-z', kind: 'flush', source: railBackOuterFace('hl-rail-ub'), target: legBLBackFace },

    // Lower front & back rails seated on lower leg notch bearing shelves & flush with outer faces
    { id: 'hl-c-rlf-y', kind: 'mate', source: railFrontBotEdge('hl-rail-lf'), target: legLowerNotchShelf('hl-leg-fl') },
    { id: 'hl-c-rlf-z', kind: 'flush', source: railFrontOuterFace('hl-rail-lf'), target: legFLFrontFace },
    { id: 'hl-c-rlb-y', kind: 'mate', source: railBackBotEdge('hl-rail-lb'), target: legLowerNotchShelf('hl-leg-bl') },
    { id: 'hl-c-rlb-z', kind: 'flush', source: railBackOuterFace('hl-rail-lb'), target: legBLBackFace },

    // Upper stiles seated flush with upper front rail & mated inside its 3/4" vertical dado/rabbets
    { id: 'hl-c-sul-y', kind: 'flush', source: stileTopEdge('hl-stile-ul'), target: railFrontTopEdge('hl-rail-uf') },
    { id: 'hl-c-sul-x', kind: 'flush', source: stileLeftFace('hl-stile-ul'), target: railLeftEnd('hl-rail-uf') },
    { id: 'hl-c-suc-y', kind: 'flush', source: stileTopEdge('hl-stile-uc'), target: railFrontTopEdge('hl-rail-uf') },
    { id: 'hl-c-suc-z', kind: 'mate', source: stileFrontEnd('hl-stile-uc'), target: railCenterDadoFloor('hl-rail-uf') },
    { id: 'hl-c-sur-y', kind: 'flush', source: stileTopEdge('hl-stile-ur'), target: railFrontTopEdge('hl-rail-uf') },
    { id: 'hl-c-sur-x', kind: 'flush', source: stileRightFace('hl-stile-ur'), target: railRightEnd('hl-rail-uf') },

    // Lower stiles seated flush with lower front rail & mated inside its 3/4" vertical dado/rabbets
    { id: 'hl-c-sll-y', kind: 'flush', source: stileTopEdge('hl-stile-ll'), target: railFrontTopEdge('hl-rail-lf') },
    { id: 'hl-c-sll-x', kind: 'flush', source: stileLeftFace('hl-stile-ll'), target: railLeftEnd('hl-rail-lf') },
    { id: 'hl-c-slc-y', kind: 'flush', source: stileTopEdge('hl-stile-lc'), target: railFrontTopEdge('hl-rail-lf') },
    { id: 'hl-c-slc-z', kind: 'mate', source: stileFrontEnd('hl-stile-lc'), target: railCenterDadoFloor('hl-rail-lf') },
    { id: 'hl-c-slr-y', kind: 'flush', source: stileTopEdge('hl-stile-lr'), target: railFrontTopEdge('hl-rail-lf') },
    { id: 'hl-c-slr-x', kind: 'flush', source: stileRightFace('hl-stile-lr'), target: railRightEnd('hl-rail-lf') },
  ];

  return {
    schemaVersion: 1,
    name: 'Half-Lap Workbench Frame',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances, constraints },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// 7. Bridle-Joint Wall Frame (24" W × 30" H S4S 2x2 corner bridles + functional through mortise-and-tenon stretcher)
// ---------------------------------------------------------------------------

function buildBridleJointFrameProject(): ProjectFile {
  const RAIL_LEN = 24;
  const STILE_H = 30;
  const BOARD_W = 1.5; // S4S 2x2 actual width (exact 1 1/2" fork/tenon depth)
  const BOARD_T = 1.5; // S4S 2x2 actual thickness
  const SLOT_W = 0.5; // exact 1/2" thirds rule (1/2" cheek · 1/2" slot · 1/2" cheek)

  const LEFT_SLOT_X = BOARD_W; // 1.5"
  const RIGHT_SLOT_X = STILE_H - BOARD_W; // 28.5"
  const MORTISE_X0 = (STILE_H - BOARD_W) / 2; // 14.25"
  const MORTISE_X1 = MORTISE_X0 + BOARD_W; // 15.75"
  const SLOT_Y_BOT = (BOARD_T - SLOT_W) / 2; // 0.5"
  const SLOT_Y_TOP = SLOT_Y_BOT + SLOT_W; // 1.0"
  const MID_X = STILE_H / 2; // 15.0"
  const MID_Y = BOARD_T / 2; // 0.75"

  // Clean 2x2 stile edge elevation showing BOTH top & bottom 1/2" x 1 1/2" bridle fork slots
  // AND the centered mid-height 1/2" x 1 1/2" through-mortise (all centered via Midpoint constraints!)
  const drawing: DrawingDocument = {
    points: [
      // Outer stile profile with open bridle fork slots on BOTH ends (X in [0, 30], Y in [0, 1.5])
      { id: 'pBL', x: 0, y: 0 },
      { id: 'pBR', x: STILE_H, y: 0 },
      { id: 'pRSlotB_Out', x: STILE_H, y: SLOT_Y_BOT },
      { id: 'pRSlotB_In', x: RIGHT_SLOT_X, y: SLOT_Y_BOT },
      { id: 'pRSlotT_In', x: RIGHT_SLOT_X, y: SLOT_Y_TOP },
      { id: 'pRSlotT_Out', x: STILE_H, y: SLOT_Y_TOP },
      { id: 'pTR', x: STILE_H, y: BOARD_T },
      { id: 'pTL', x: 0, y: BOARD_T },
      { id: 'pLSlotT_Out', x: 0, y: SLOT_Y_TOP },
      { id: 'pLSlotT_In', x: LEFT_SLOT_X, y: SLOT_Y_TOP },
      { id: 'pLSlotB_In', x: LEFT_SLOT_X, y: SLOT_Y_BOT },
      { id: 'pLSlotB_Out', x: 0, y: SLOT_Y_BOT },

      // Centered mid-height through-mortise (X in [14.25, 15.75], Y in [0.5, 1.0])
      { id: 'pM_BL', x: MORTISE_X0, y: SLOT_Y_BOT },
      { id: 'pM_BR', x: MORTISE_X1, y: SLOT_Y_BOT },
      { id: 'pM_TR', x: MORTISE_X1, y: SLOT_Y_TOP },
      { id: 'pM_TL', x: MORTISE_X0, y: SLOT_Y_TOP },

      // Centerline & midpoint anchors centering both fork slots & the through-mortise
      { id: 'pMidL', x: 0, y: MID_Y },
      { id: 'pMidR', x: STILE_H, y: MID_Y },
      { id: 'pCenter', x: MID_X, y: MID_Y },
      { id: 'pLSlotMid', x: LEFT_SLOT_X, y: MID_Y },
      { id: 'pRSlotMid', x: RIGHT_SLOT_X, y: MID_Y },

      // Named reference line for rail_len (24")
      { id: 'pRL_L', x: 0, y: -3.0 },
      { id: 'pRL_R', x: RAIL_LEN, y: -3.0 },
    ],
    lines: [
      // Stile edge outline with open bridle fork slots at BOTH ends
      { id: 'l_bot', p1Id: 'pBL', p2Id: 'pBR' },
      { id: 'l_r_cheek_b', p1Id: 'pBR', p2Id: 'pRSlotB_Out' },
      { id: 'l_r_slot_b', p1Id: 'pRSlotB_Out', p2Id: 'pRSlotB_In' },
      { id: 'l_r_slot_back', p1Id: 'pRSlotB_In', p2Id: 'pRSlotT_In' },
      { id: 'l_r_slot_t', p1Id: 'pRSlotT_In', p2Id: 'pRSlotT_Out' },
      { id: 'l_r_cheek_t', p1Id: 'pRSlotT_Out', p2Id: 'pTR' },
      { id: 'l_top', p1Id: 'pTR', p2Id: 'pTL' },
      { id: 'l_l_cheek_t', p1Id: 'pTL', p2Id: 'pLSlotT_Out' },
      { id: 'l_l_slot_t', p1Id: 'pLSlotT_Out', p2Id: 'pLSlotT_In' },
      { id: 'l_l_slot_back', p1Id: 'pLSlotT_In', p2Id: 'pLSlotB_In' },
      { id: 'l_l_slot_b', p1Id: 'pLSlotB_In', p2Id: 'pLSlotB_Out' },
      { id: 'l_l_cheek_b', p1Id: 'pLSlotB_Out', p2Id: 'pBL' },

      // Centered mid-height through-mortise for the center stretcher tenon
      { id: 'l_m_bot', p1Id: 'pM_BL', p2Id: 'pM_BR' },
      { id: 'l_m_right', p1Id: 'pM_BR', p2Id: 'pM_TR' },
      { id: 'l_m_top', p1Id: 'pM_TR', p2Id: 'pM_TL' },
      { id: 'l_m_left', p1Id: 'pM_TL', p2Id: 'pM_BL' },

      // Construction references for Midpoint centering & rail_len variable
      { id: 'l_left_ref', p1Id: 'pBL', p2Id: 'pTL', construction: true },
      { id: 'l_right_ref', p1Id: 'pBR', p2Id: 'pTR', construction: true },
      { id: 'l_center', p1Id: 'pMidL', p2Id: 'pMidR', construction: true },
      { id: 'l_m_diag', p1Id: 'pM_BL', p2Id: 'pM_TR', construction: true },
      { id: 'l_rail_len', p1Id: 'pRL_L', p2Id: 'pRL_R', construction: true },
    ],
    circles: [],
    texts: [
      {
        id: 't_bridle',
        x: 0.5,
        y: 4.5,
        text: '2x2 STILE ELEVATION (30" × 1 1/2") — BOTH 1/2" BRIDLE FORKS & CENTER THROUGH-MORTISE',
      },
    ],
    constraints: [
      { id: 'c_fix_bl', kind: 'fix', entityIds: ['pBL'], x: 0, y: 0 },

      // Orthogonal profile
      { id: 'c_h_bot', kind: 'horizontal', entityIds: ['l_bot'] },
      { id: 'c_h_top', kind: 'horizontal', entityIds: ['l_top'] },
      { id: 'c_h_rsb', kind: 'horizontal', entityIds: ['l_r_slot_b'] },
      { id: 'c_h_rst', kind: 'horizontal', entityIds: ['l_r_slot_t'] },
      { id: 'c_h_lsb', kind: 'horizontal', entityIds: ['l_l_slot_b'] },
      { id: 'c_h_lst', kind: 'horizontal', entityIds: ['l_l_slot_t'] },
      { id: 'c_v_lcb', kind: 'vertical', entityIds: ['l_l_cheek_b'] },
      { id: 'c_v_lct', kind: 'vertical', entityIds: ['l_l_cheek_t'] },
      { id: 'c_v_lsback', kind: 'vertical', entityIds: ['l_l_slot_back'] },
      { id: 'c_v_rcb', kind: 'vertical', entityIds: ['l_r_cheek_b'] },
      { id: 'c_v_rct', kind: 'vertical', entityIds: ['l_r_cheek_t'] },
      { id: 'c_v_rsback', kind: 'vertical', entityIds: ['l_r_slot_back'] },
      { id: 'c_v_leftref', kind: 'vertical', entityIds: ['l_left_ref'] },
      { id: 'c_v_rightref', kind: 'vertical', entityIds: ['l_right_ref'] },

      // Through-mortise rectangle
      { id: 'c_h_mbot', kind: 'horizontal', entityIds: ['l_m_bot'] },
      { id: 'c_h_mtop', kind: 'horizontal', entityIds: ['l_m_top'] },
      { id: 'c_v_mleft', kind: 'vertical', entityIds: ['l_m_left'] },
      { id: 'c_v_mright', kind: 'vertical', entityIds: ['l_m_right'] },

      // Driving dimensions
      {
        id: 'c_stile_h',
        kind: 'length',
        entityIds: ['l_bot'],
        value: STILE_H,
        name: 'stile_h',
        labelOffset: { dx: 0, dy: -1.4 },
      },
      {
        id: 'c_board_t',
        kind: 'length',
        entityIds: ['l_left_ref'],
        value: BOARD_T,
        labelOffset: { dx: -3.2, dy: 0 },
      },
      {
        id: 'c_slot_d',
        kind: 'length',
        entityIds: ['l_r_slot_t'],
        value: BOARD_W,
        name: 'slot_d',
        labelOffset: { dx: 0, dy: 1.8 },
      },
      {
        id: 'c_slot_w',
        kind: 'length',
        entityIds: ['l_r_slot_back'],
        value: SLOT_W,
        name: 'slot_w',
        labelOffset: { dx: -3.2, dy: 0 },
      },

      // Equal dimensions across left fork slot, center through-mortise & right fork slot
      { id: 'c_eq_lslot_d', kind: 'equal', entityIds: ['l_l_slot_t', 'l_r_slot_t'] },
      { id: 'c_eq_lslot_w', kind: 'equal', entityIds: ['l_l_slot_back', 'l_r_slot_back'] },
      { id: 'c_eq_m_d', kind: 'equal', entityIds: ['l_m_top', 'l_r_slot_t'] },
      { id: 'c_eq_m_w', kind: 'equal', entityIds: ['l_m_left', 'l_r_slot_back'] },

      // Midpoint constraints keeping both fork slots & the through-mortise dead-centered
      { id: 'c_mid_l', kind: 'midpoint', entityIds: ['pMidL', 'l_left_ref'] },
      { id: 'c_mid_r', kind: 'midpoint', entityIds: ['pMidR', 'l_right_ref'] },
      { id: 'c_mid_center', kind: 'midpoint', entityIds: ['pCenter', 'l_center'] },
      { id: 'c_mid_mortise', kind: 'midpoint', entityIds: ['pCenter', 'l_m_diag'] },
      { id: 'c_mid_lslot', kind: 'midpoint', entityIds: ['pLSlotMid', 'l_l_slot_back'] },
      { id: 'c_pol_lsmid', kind: 'point-on-line', entityIds: ['pLSlotMid', 'l_center'] },
      { id: 'c_mid_rslot', kind: 'midpoint', entityIds: ['pRSlotMid', 'l_r_slot_back'] },
      { id: 'c_pol_rsmid', kind: 'point-on-line', entityIds: ['pRSlotMid', 'l_center'] },

      // Named reference variable rail_len (24")
      { id: 'c_fix_rl', kind: 'fix', entityIds: ['pRL_L'], x: 0, y: -3.0 },
      { id: 'c_h_rl', kind: 'horizontal', entityIds: ['l_rail_len'] },
      {
        id: 'c_rail_len',
        kind: 'length',
        entityIds: ['l_rail_len'],
        value: RAIL_LEN,
        name: 'rail_len',
        labelOffset: { dx: 0, dy: -1.4 },
      },
    ],
    gridSnap: { enabled: true, step: 0.125 },
  };

  const cutScript = [
    '# Bridle-Joint Wall Frame (24" W x 30" H) — beginner-buildable S4S 2x2 thirds-rule joinery',
    '# Drawing exports: rail_len (24"), stile_h (30"), slot_w (1/2"), slot_d (1 1/2")',
    'cheek_d = (1 1/2" - slot_w) / 2',
    'mortise_x = (stile_h - slot_d) / 2',
    '',
    '# Top rail, bottom rail & center stretcher (3x identical 24" 2x2s with 1/2" x 1 1/2" end tenons)',
    "stock 2x2 8'",
    'crosscut rail_len as rail',
    'select rail',
    'dado 0" width slot_d depth cheek_d',
    'dado 0" width slot_d depth cheek_d from right',
    'roll 180',
    'dado 0" width slot_d depth cheek_d',
    'dado 0" width slot_d depth cheek_d from right',
    '',
    '# Left & right 2x2 stiles (2x, 30" tall) with rolled 1/2" fork slots on BOTH ends',
    '# PLUS a functional centered 1/2" x 1 1/2" through-mortise for the center stretcher!',
    "stock 2x2 8'",
    'crosscut stile_h as stile',
    'select stile',
    'roll 90',
    'cutout x 0" z cheek_d size slot_d slot_w',
    'cutout x mortise_x z cheek_d size slot_d slot_w',
    'cutout x 0" from right z cheek_d size slot_d slot_w',
    'roll -90',
  ].join('\n');

  // Assembly standing upright on Y = 0 in XY plane (24" W X in [-12, +12], 30" H Y in [0, 30], 1 1/2" D Z in [-0.75, +0.75]):
  // - Top rail, bottom rail & center stretcher (Q_RX_90): end tenons occupy Z in [-0.25, +0.25] across full 1 1/2" stile width
  // - Left & right stiles (Q_RZ_90 * Q_RX_90): fork cheeks & through-mortise walls occupy Z in [-0.75, -0.25] & [+0.25, +0.75]
  // - All 6 interlocking tenon joints (4 corner bridles + 2 center through mortise-and-tenons) seat dead-flush with 0 interferences!
  const qRail = Q_RX_90;
  const qStile = quatMultiply(Q_RZ_90, Q_RX_90);
  const stileCenterX = RAIL_LEN / 2 - BOARD_W / 2; // 11.25"

  const instances: PartInstance[] = [
    {
      id: 'bj-rail-bottom',
      label: 'rail (bottom)',
      partId: 'rail',
      position: [0, BOARD_W / 2, 0],
      quaternion: qRail,
    },
    {
      id: 'bj-stretcher',
      label: 'rail (center stretcher — through M&T)',
      partId: 'rail',
      position: [0, STILE_H / 2, 0],
      quaternion: qRail,
    },
    {
      id: 'bj-rail-top',
      label: 'rail (top)',
      partId: 'rail',
      position: [0, STILE_H - BOARD_W / 2, 0],
      quaternion: qRail,
    },
    {
      id: 'bj-stile-left',
      label: 'stile (left)',
      partId: 'stile',
      position: [-stileCenterX, STILE_H / 2, 0],
      quaternion: qStile,
    },
    {
      id: 'bj-stile-right',
      label: 'stile (right)',
      partId: 'stile',
      position: [stileCenterX, STILE_H / 2, 0],
      quaternion: qStile,
    },
  ];

  // Permanent Assembly Constraints locking all 4 corner bridles + 2 center through mortise-and-tenons
  const stileLeftOuterX = {
    instanceId: 'bj-stile-left',
    origin: 'stock' as const,
    localNormal: [0, 0, -1] as [number, number, number],
    localCentroid: [0, 0, -BOARD_W / 2] as [number, number, number],
    localNormalizedCentroid: [0, 0, -1] as [number, number, number],
  };
  const stileLeftFrontZ = {
    instanceId: 'bj-stile-left',
    origin: 'stock' as const,
    localNormal: [0, 1, 0] as [number, number, number],
    localCentroid: [0, BOARD_T / 2, 0] as [number, number, number],
    localNormalizedCentroid: [0, 1, 0] as [number, number, number],
  };
  const railLeftEnd = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [-1, 0, 0] as [number, number, number],
    localCentroid: [-RAIL_LEN / 2, 0, 0] as [number, number, number],
    localNormalizedCentroid: [-1, 0, 0] as [number, number, number],
  });
  const railFrontFace = (instanceId: string) => ({
    instanceId,
    origin: 'stock' as const,
    localNormal: [0, 1, 0] as [number, number, number],
    localCentroid: [0, BOARD_T / 2, 0] as [number, number, number],
    localNormalizedCentroid: [0, 1, 0] as [number, number, number],
  });

  const constraints: AssemblyConstraint[] = [
    // Bottom rail flush with left stile outer-left, bottom & front faces
    { id: 'bj-c-rBot-x', kind: 'flush', source: railLeftEnd('bj-rail-bottom'), target: stileLeftOuterX },
    {
      id: 'bj-c-rBot-y',
      kind: 'flush',
      source: {
        instanceId: 'bj-rail-bottom',
        origin: 'stock',
        localNormal: [0, 0, 1],
        localCentroid: [0, 0, BOARD_W / 2],
        localNormalizedCentroid: [0, 0, 1],
      },
      target: {
        instanceId: 'bj-stile-left',
        origin: 'stock',
        localNormal: [-1, 0, 0],
        localCentroid: [-STILE_H / 2, 0.5, 0],
        localNormalizedCentroid: [-1, 0.67, 0],
      },
    },
    { id: 'bj-c-rBot-z', kind: 'flush', source: railFrontFace('bj-rail-bottom'), target: stileLeftFrontZ },

    // Center stretcher seated inside left stile's centered through-mortise
    { id: 'bj-c-str-x', kind: 'flush', source: railLeftEnd('bj-stretcher'), target: stileLeftOuterX },
    {
      id: 'bj-c-str-y',
      kind: 'mate',
      source: {
        instanceId: 'bj-stretcher',
        origin: 'stock',
        localNormal: [0, 0, 1],
        localCentroid: [0, 0, BOARD_W / 2],
        localNormalizedCentroid: [0, 0, 1],
      },
      target: {
        instanceId: 'bj-stile-left',
        origin: 'cut',
        localNormal: [1, 0, 0],
        localCentroid: [-BOARD_W / 2, 0, 0],
        localNormalizedCentroid: [-BOARD_W / STILE_H, 0, 0],
      },
    },
    { id: 'bj-c-str-z', kind: 'flush', source: railFrontFace('bj-stretcher'), target: stileLeftFrontZ },

    // Top rail flush with left stile outer-left, top & front faces
    { id: 'bj-c-rTop-x', kind: 'flush', source: railLeftEnd('bj-rail-top'), target: stileLeftOuterX },
    {
      id: 'bj-c-rTop-y',
      kind: 'flush',
      source: {
        instanceId: 'bj-rail-top',
        origin: 'stock',
        localNormal: [0, 0, -1],
        localCentroid: [0, 0, -BOARD_W / 2],
        localNormalizedCentroid: [0, 0, -1],
      },
      target: {
        instanceId: 'bj-stile-left',
        origin: 'cut',
        localNormal: [1, 0, 0],
        localCentroid: [STILE_H / 2, 0.5, 0],
        localNormalizedCentroid: [1, 0.67, 0],
      },
    },
    { id: 'bj-c-rTop-z', kind: 'flush', source: railFrontFace('bj-rail-top'), target: stileLeftFrontZ },

    // Right stile flush with bottom rail right end, bottom edge & front face
    {
      id: 'bj-c-stileR-x',
      kind: 'flush',
      source: {
        instanceId: 'bj-stile-right',
        origin: 'stock',
        localNormal: [0, 0, 1],
        localCentroid: [0, 0, BOARD_W / 2],
        localNormalizedCentroid: [0, 0, 1],
      },
      target: {
        instanceId: 'bj-rail-bottom',
        origin: 'cut',
        localNormal: [1, 0, 0],
        localCentroid: [RAIL_LEN / 2, 0, 0],
        localNormalizedCentroid: [1, 0, 0],
      },
    },
    {
      id: 'bj-c-stileR-y',
      kind: 'flush',
      source: {
        instanceId: 'bj-stile-right',
        origin: 'stock',
        localNormal: [-1, 0, 0],
        localCentroid: [-STILE_H / 2, 0.5, 0],
        localNormalizedCentroid: [-1, 0.67, 0],
      },
      target: {
        instanceId: 'bj-rail-bottom',
        origin: 'stock',
        localNormal: [0, 0, 1],
        localCentroid: [0, 0, BOARD_W / 2],
        localNormalizedCentroid: [0, 0, 1],
      },
    },
    {
      id: 'bj-c-stileR-z',
      kind: 'flush',
      source: {
        instanceId: 'bj-stile-right',
        origin: 'stock',
        localNormal: [0, 1, 0],
        localCentroid: [0, BOARD_T / 2, 0],
        localNormalizedCentroid: [0, 1, 0],
      },
      target: railFrontFace('bj-rail-bottom'),
    },
  ];

  return {
    schemaVersion: 1,
    name: 'Bridle-Joint Wall Frame',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances, constraints },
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
    subtitle: '30" 2x4 I-beam shop sawhorse · 3 boards',
    description:
      'Stackable 30" 2x4 I-beam sawhorse with parallel 15° beveled legs, 4 symmetric opposite-mitered gussets, side-elevation Drawing, and a 3-board 8\' cut list.',
    tags: ['Bevel Cuts', 'Miters', 'Drawing', '3D Assembly'],
    initialMode: 'assembly',
    project: DEFAULT_SAWHORSE_PROJECT,
  },
  {
    id: 'shop-table',
    title: 'Parametric Shop Table',
    subtitle: '48" × 24" × 34" jack-stud workbench · 100% straight 90° cuts',
    description:
      'Laminated 2x4 jack-stud corner legs, doubled solid tabletop with 2" clamping overhang, center cross-braces, and lower shelf driven live from Drawing variables.',
    tags: ['Drawing', 'Named Variables', 'Arithmetic', 'Assembly'],
    initialMode: 'drawing',
    project: buildShopTableProject(),
  },
  {
    id: 'z-brace-gate',
    title: 'Z-Brace Barn Gate',
    subtitle: '36" × 42" half-lap 2x4 gate with 1x6 pickets & 35.2° compression brace',
    description:
      'Portrait 36" × 42" barn gate with 3/4" corner half-laps, 6 vertical 1x6 front pickets, and solver-computed diagonal brace (L1 & miter-saw-safe A1 = 35.23°).',
    tags: ['Drawing', 'Half-Lap', 'L1/A1 Export', 'Assembly'],
    initialMode: 'drawing',
    project: buildZBraceGateProject(),
  },
  {
    id: 'step-stool',
    title: 'Splayed Step Stool',
    subtitle: '18" × 10" × 10 1/2" non-tipping 2x4 & 2x6 stool',
    description:
      'Wide-stance 10° splayed step stool (19.2" × 10" footprint) with inside-lapped 2x4 stretchers, full-depth upper cleats, ripped 2x6 treads, and midpoint/collinear Drawing.',
    tags: ['Drawing', 'Midpoint', 'Collinear', 'Rip & Trim'],
    initialMode: 'drawing',
    project: buildStepStoolProject(),
  },
  {
    id: 'dado-bookshelf',
    title: 'Dado & Rabbet Bookshelf',
    subtitle: '24" × 9 1/4" × 36" 1x10 casework with 1/4" dados & plywood back',
    description:
      '1x10 casework bookshelf with textbook 1/4" (1/3-depth) top rabbet, raised bottom & shelf dados, ripped 8 5/8" shelves, recessed 1/4" plywood back panel, and 1x3 toe kick.',
    tags: ['Dado', 'Groove', 'Rabbet', 'Pocket Depth', 'Assembly'],
    initialMode: 'assembly',
    project: buildDadoBookshelfProject(),
  },
  {
    id: 'half-lap-frame',
    title: 'Half-Lap Workbench Frame',
    subtitle: '47 1/2" × 23 1/2" × 31 3/4" on-edge 2x4 frames & corner-notched 4x4 legs',
    description:
      'Stiff on-edge upper and lower 2x4 apron frames housed in 1 1/2" × 3/4" vertical joints on 2-sided corner-notched 4x4 legs, with an On-Edge exportable 2x4 Drawing.',
    tags: ['Half-Lap', 'Cutout', 'On-Edge Export', 'Assembly'],
    initialMode: 'drawing',
    project: buildHalfLapFrameProject(),
  },
  {
    id: 'bridle-joint-frame',
    title: 'Bridle-Joint Wall Frame',
    subtitle: '24" × 30" S4S 2x2 corner bridles & through mortise-and-tenon stretcher',
    description:
      'Beginner-buildable 2x2 wall frame joined by 1/2" thirds-rule corner bridle joints and a centered through mortise-and-tenon stretcher (0 bare butt joints).',
    tags: ['Bridle Joint', 'Roll', 'Slot Cutout', 'Assembly'],
    initialMode: 'assembly',
    project: buildBridleJointFrameProject(),
  },
];
