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
const Q_RY_90 = quatFromAxisAngle(0, 1, 0, 90);
const Q_RY_180 = quatFromAxisAngle(0, 1, 0, 180);
const Q_RZ_90 = quatFromAxisAngle(0, 0, 1, 90);
const Q_RZ_NEG90 = quatFromAxisAngle(0, 0, 1, -90);
const Q_RZ_180 = quatFromAxisAngle(0, 0, 1, 180);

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
    'stock 0.75"x17" 8\'',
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
// 5. Dado & Rabbet Bookshelf (1x10 casework, end rabbets, shelf dados & rear groove)
// ---------------------------------------------------------------------------

function buildDadoBookshelfProject(): ProjectFile {
  const CASE_H = 36;
  const SHELF_W = 30;
  const BOARD_W = 9.25; // 1x10 actual width
  const BOARD_T = 0.75; // 1x10 actual thickness
  const DADO_D = 0.375; // 3/8" dado/rabbet/groove depth
  const GROOVE_OFFSET = 0.375; // 3/8" from back edge
  const GROOVE_W = 0.25; // 1/4" wide back-panel groove

  const GROOVE_Y_TOP = BOARD_W - GROOVE_OFFSET; // 8.875"
  const GROOVE_Y_BOT = GROOVE_Y_TOP - GROOVE_W; // 8.625"

  // Symmetrical 11" shelf bays:
  // [0, 0.75] bottom rabbet, [11.75, 12.5] shelf 1 dado, [23.5, 24.25] shelf 2 dado, [35.25, 36] top rabbet
  const RAB_L_X = BOARD_T; // 0.75"
  const D1_L_X = 11.75;
  const D1_R_X = D1_L_X + BOARD_T; // 12.5"
  const D2_L_X = 23.5;
  const D2_R_X = D2_L_X + BOARD_T; // 24.25"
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

      // End rabbet & shelf dado walls (Y in [0, 8.625] meeting rear groove front edge)
      { id: 'pRabLB', x: RAB_L_X, y: 0 },
      { id: 'pRabLT', x: RAB_L_X, y: GROOVE_Y_BOT },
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

      // Construction reference segments for named Drawing variables shelf_w & dado_d
      { id: 'pSW_L', x: 3, y: -3.5 },
      { id: 'pSW_R', x: 3 + SHELF_W, y: -3.5 },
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

      // Rabbet & dado walls
      { id: 'rab_l', p1Id: 'pRabLB', p2Id: 'pRabLT' },
      { id: 'd1_l', p1Id: 'pD1LB', p2Id: 'pD1LT' },
      { id: 'd1_r', p1Id: 'pD1RB', p2Id: 'pD1RT' },
      { id: 'd2_l', p1Id: 'pD2LB', p2Id: 'pD2LT' },
      { id: 'd2_r', p1Id: 'pD2RB', p2Id: 'pD2RT' },
      { id: 'rab_r', p1Id: 'pRabRB', p2Id: 'pRabRT' },

      // Construction variable references
      { id: 'l_shelf_w', p1Id: 'pSW_L', p2Id: 'pSW_R', construction: true },
      { id: 'l_dado_d', p1Id: 'pDD_B', p2Id: 'pDD_T', construction: true },
    ],
    circles: [],
    texts: [
      {
        id: 't_bookshelf',
        x: 0.5,
        y: 12.2,
        text: '1x10 UPRIGHT PLAN VIEW (36" × 9 1/4") — RABBETS, DADOS & REAR GROOVE',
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

      // Rear groove (1/4" wide, 3/8" from back edge)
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

      // End rabbets & interior shelf dados
      { id: 'c_v_rabl', kind: 'vertical', entityIds: ['rab_l'] },
      { id: 'c_v_d1l', kind: 'vertical', entityIds: ['d1_l'] },
      { id: 'c_v_d1r', kind: 'vertical', entityIds: ['d1_r'] },
      { id: 'c_v_d2l', kind: 'vertical', entityIds: ['d2_l'] },
      { id: 'c_v_d2r', kind: 'vertical', entityIds: ['d2_r'] },
      { id: 'c_v_rabr', kind: 'vertical', entityIds: ['rab_r'] },

      { id: 'c_pol_rablb', kind: 'point-on-line', entityIds: ['pRabLB', 'b_bot'] },
      { id: 'c_pol_rablt', kind: 'point-on-line', entityIds: ['pRabLT', 'g_bot'] },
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
        id: 'c_dist_rabl',
        kind: 'distance',
        entityIds: ['b_left', 'rab_l'],
        value: BOARD_T,
        labelOffset: { dx: 0, dy: 2.2 },
      },
      {
        id: 'c_dist_d1pos',
        kind: 'distance',
        entityIds: ['b_left', 'd1_l'],
        value: D1_L_X,
        labelOffset: { dx: 0, dy: -2.2 },
      },
      {
        id: 'c_dist_d1w',
        kind: 'distance',
        entityIds: ['d1_l', 'd1_r'],
        value: BOARD_T,
        labelOffset: { dx: 0, dy: 2.2 },
      },
      {
        id: 'c_dist_d2pos',
        kind: 'distance',
        entityIds: ['b_left', 'd2_l'],
        value: D2_L_X,
        labelOffset: { dx: 0, dy: -3.2 },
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

      // Named reference variables: shelf_w (30") and dado_d (3/8")
      { id: 'c_fix_swl', kind: 'fix', entityIds: ['pSW_L'], x: 3, y: -3.5 },
      { id: 'c_h_sw', kind: 'horizontal', entityIds: ['l_shelf_w'] },
      {
        id: 'c_shelf_w',
        kind: 'length',
        entityIds: ['l_shelf_w'],
        value: SHELF_W,
        name: 'shelf_w',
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
        id: 'rd-rab-left',
        edgeIds: ['b_bot', 'b_left', 'g_bot', 'rab_l'],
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
        id: 'rd-rab-right',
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
    '# Dado & Rabbet Bookshelf — live-linked from Drawing variables',
    '# Drawing exports: case_h (36"), shelf_w (30"), dado_d (3/8")',
    'board_t = 3/4"',
    'shelf_len = shelf_w - 2 * (board_t - dado_d)',
    '',
    '# Left & right 1x10 uprights (36" tall) with end rabbets, 2 shelf dados & rear groove',
    "stock 1x10 8'",
    'crosscut case_h as upright',
    'select upright',
    'dado 0" width board_t depth dado_d',
    'dado 11 3/4" width board_t depth dado_d',
    'dado 23 1/2" width board_t depth dado_d',
    'dado 0" width board_t depth dado_d from right',
    'groove 3/8" width 1/4" depth dado_d from back',
    '',
    '# 1x10 top, bottom, and 2 interior shelves (seated 3/8" deep into uprights)',
    "stock 1x10 8'",
    'crosscut shelf_len as shelf',
  ].join('\n');

  // Assembly (30" wide X in [-15, +15], 36" tall Y in [0, 36], 9 1/4" deep Z in [-4.625, +4.625]):
  // - Left upright:  R_z(-90°) maps local +Y (dados/groove) -> world +X (inward), local -Z (rear groove) -> world -Z (back)
  // - Right upright: R_z(+90°) maps local +Y (dados/groove) -> world -X (inward), local -Z (rear groove) -> world -Z (back)
  // - Shelves (29 1/4" long, X in [-14.625, +14.625]) seat flush 3/8" deep inside both uprights' rabbets & dados
  const uprightCenterX = SHELF_W / 2 - BOARD_T / 2; // 14.625"
  const uprightCenterY = CASE_H / 2; // 18.0"

  const instances: PartInstance[] = [
    {
      id: 'db-upright-left',
      label: 'upright (left)',
      partId: 'upright',
      position: [-uprightCenterX, uprightCenterY, 0],
      quaternion: Q_RZ_NEG90,
    },
    {
      id: 'db-upright-right',
      label: 'upright (right)',
      partId: 'upright',
      position: [uprightCenterX, uprightCenterY, 0],
      quaternion: Q_RZ_90,
    },
    {
      id: 'db-shelf-bottom',
      label: 'shelf (bottom)',
      partId: 'shelf',
      position: [0, BOARD_T / 2, 0],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'db-shelf-1',
      label: 'shelf (lower)',
      partId: 'shelf',
      position: [0, D1_L_X + BOARD_T / 2, 0],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'db-shelf-2',
      label: 'shelf (upper)',
      partId: 'shelf',
      position: [0, D2_L_X + BOARD_T / 2, 0],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'db-shelf-top',
      label: 'shelf (top)',
      partId: 'shelf',
      position: [0, CASE_H - BOARD_T / 2, 0],
      quaternion: Q_IDENTITY,
    },
  ];

  return {
    schemaVersion: 1,
    name: 'Dado & Rabbet Bookshelf',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// 6. Half-Lap Workbench Frame (2x4 interlocking half-laps on corner-notched 4x4 legs)
// ---------------------------------------------------------------------------

function buildHalfLapFrameProject(): ProjectFile {
  const RAIL_LEN = 48;
  const FRAME_D = 24;
  const LEG_H = 30;
  const BOARD_W = 3.5; // 2x4 & 4x4 actual width
  const BOARD_T = 1.5; // 2x4 actual thickness
  const LAP_D = 0.75; // 3/4" half-lap depth
  const LEG_NOTCH_D = 2.0; // 2" deep L-notch in 4x4 leg leaving 1 1/2" outer cheek

  const CENTER_LAP_X0 = (RAIL_LEN - BOARD_W) / 2; // 22.25"
  const CENTER_LAP_X1 = CENTER_LAP_X0 + BOARD_W; // 25.75"
  const RIGHT_LAP_X0 = RAIL_LEN - BOARD_W; // 44.5"

  // Side-elevation profile of the 1 1/2"-thick 2x4 front rail (zero depth tags, ready for On-Edge export!)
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
      { id: 'p9', x: BOARD_W, y: BOARD_T },
      { id: 'p10', x: BOARD_W, y: LAP_D },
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
        text: '2x4 FRONT RAIL SIDE ELEVATION (48" × 1 1/2") — EXPORT ON EDGE AS 2x4',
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
        value: BOARD_W,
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

      // Equal half-lap widths, equal depths (3/4" + 3/4" = 1 1/2"), and centered T-lap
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
    '# Half-Lap Workbench Frame — live-linked from Drawing variables',
    '# Drawing exports: rail_len (48"), lap_w (3 1/2"), lap_d (3/4")',
    'frame_d = 24"',
    'leg_h = 30"',
    'center_lap_x = (rail_len - lap_w) / 2',
    '',
    '# 2x4 front & back rails (48" long) with end half-laps & center T half-lap',
    "stock 2x4 8'",
    'crosscut rail_len as rail',
    'select rail',
    'dado 0" width lap_w depth lap_d',
    'dado center_lap_x width lap_w depth lap_d',
    'dado 0" width lap_w depth lap_d from right',
    '',
    '# 2x4 left, center & right cross-stiles (24" long) with end half-laps',
    "stock 2x4 8'",
    'crosscut frame_d as stile',
    'select stile',
    'dado 0" width lap_w depth lap_d',
    'dado 0" width lap_w depth lap_d from right',
    '',
    '# 4x4 corner legs (30" tall) with top corner L-notches cradling the half-lap apron',
    "stock 4x4 8'",
    'crosscut leg_h as leg',
    'select leg',
    'cutout x 0" z 0" size 1 1/2" 2"',
  ].join('\n');

  // Assembly (48" wide X in [-24, +24], 27" deep outer legs Z in [-13.5, +13.5], 30" tall Y in [0, 30]):
  // - Front/back rails lie flat (Y in [28.5, 30.0]) with top half-laps removed (lower half Y in [28.5, 29.25])
  // - Left/center/right stiles lie flat inverted (Y in [28.5, 30.0]) with bottom half-laps removed (upper half Y in [29.25, 30.0])
  // - 4x4 legs stand on Y = 0 with 1 1/2" tall x 2" deep top corner L-notches cradling the rails & stiles flush at Y = 30.0"
  const frameCenterY = LEG_H - BOARD_T / 2; // 29.25"
  const railCenterZ = FRAME_D / 2 - BOARD_W / 2; // 10.25" (rails span Z in [8.5, 12.0] and [-12.0, -8.5])
  const stileCenterX = RAIL_LEN / 2 - BOARD_W / 2; // 22.25"
  const legCenterZ = FRAME_D / 2 + (BOARD_W - LEG_NOTCH_D) - BOARD_W / 2; // 11.75" (Z in [10.0, 13.5], notch [10.0, 12.0])

  const qStile = quatMultiply(Q_RZ_180, Q_RY_90);
  const qLegFront = Q_RZ_NEG90;
  const qLegBack = quatMultiply(Q_RY_180, Q_RZ_NEG90);

  const instances: PartInstance[] = [
    // 2 interlocking front/back rails
    {
      id: 'hl-rail-front',
      label: 'rail (front)',
      partId: 'rail',
      position: [0, frameCenterY, railCenterZ],
      quaternion: Q_IDENTITY,
    },
    {
      id: 'hl-rail-back',
      label: 'rail (back)',
      partId: 'rail',
      position: [0, frameCenterY, -railCenterZ],
      quaternion: Q_IDENTITY,
    },
    // 3 interlocking cross-stiles (left, center, right)
    {
      id: 'hl-stile-left',
      label: 'stile (left)',
      partId: 'stile',
      position: [-stileCenterX, frameCenterY, 0],
      quaternion: qStile,
    },
    {
      id: 'hl-stile-center',
      label: 'stile (center)',
      partId: 'stile',
      position: [0, frameCenterY, 0],
      quaternion: qStile,
    },
    {
      id: 'hl-stile-right',
      label: 'stile (right)',
      partId: 'stile',
      position: [stileCenterX, frameCenterY, 0],
      quaternion: qStile,
    },
    // 4 corner-notched 4x4 legs
    {
      id: 'hl-leg-fl',
      label: 'leg (front-left)',
      partId: 'leg',
      position: [-stileCenterX, LEG_H / 2, legCenterZ],
      quaternion: qLegFront,
    },
    {
      id: 'hl-leg-fr',
      label: 'leg (front-right)',
      partId: 'leg',
      position: [stileCenterX, LEG_H / 2, legCenterZ],
      quaternion: qLegFront,
    },
    {
      id: 'hl-leg-bl',
      label: 'leg (back-left)',
      partId: 'leg',
      position: [-stileCenterX, LEG_H / 2, -legCenterZ],
      quaternion: qLegBack,
    },
    {
      id: 'hl-leg-br',
      label: 'leg (back-right)',
      partId: 'leg',
      position: [stileCenterX, LEG_H / 2, -legCenterZ],
      quaternion: qLegBack,
    },
  ];

  return {
    schemaVersion: 1,
    name: 'Half-Lap Workbench Frame',
    settings: createStandardSettings(),
    cutScript,
    assembly: { instances },
    drawing,
  };
}

// ---------------------------------------------------------------------------
// 7. Bridle-Joint Frame & Stretcher (2x4 corner tenon/fork bridle joints + slotted stretcher)
// ---------------------------------------------------------------------------

function buildBridleJointFrameProject(): ProjectFile {
  const RAIL_LEN = 30;
  const STILE_H = 24;
  const BOARD_W = 3.5; // 2x4 actual width (fork/tenon depth)
  const BOARD_T = 1.5; // 2x4 actual thickness
  const SLOT_W = 0.5; // 1/2" cheek / 1/2" slot / 1/2" cheek

  const SLOT_X = STILE_H - BOARD_W; // 20.5"
  const SLOT_Y_BOT = (BOARD_T - SLOT_W) / 2; // 0.5"
  const SLOT_Y_TOP = SLOT_Y_BOT + SLOT_W; // 1.0"
  const MID_Y = BOARD_T / 2; // 0.75"

  // Clean 2x4 edge profile showing the 1/2" bridle fork slot centered via Midpoint constraint
  const drawing: DrawingDocument = {
    points: [
      { id: 'pBL', x: 0, y: 0 },
      { id: 'pBR', x: STILE_H, y: 0 },
      { id: 'pSlotB_Out', x: STILE_H, y: SLOT_Y_BOT },
      { id: 'pSlotB_In', x: SLOT_X, y: SLOT_Y_BOT },
      { id: 'pSlotT_In', x: SLOT_X, y: SLOT_Y_TOP },
      { id: 'pSlotT_Out', x: STILE_H, y: SLOT_Y_TOP },
      { id: 'pTR', x: STILE_H, y: BOARD_T },
      { id: 'pTL', x: 0, y: BOARD_T },

      // Centerline & midpoint anchors centering the 1/2" fork slot
      { id: 'pMidL', x: 0, y: MID_Y },
      { id: 'pMidR', x: STILE_H, y: MID_Y },
      { id: 'pSlotMid', x: SLOT_X, y: MID_Y },

      // Named reference line for rail_len (30")
      { id: 'pRL_L', x: 0, y: -3.0 },
      { id: 'pRL_R', x: RAIL_LEN, y: -3.0 },
    ],
    lines: [
      // Stile edge outline with open right-end bridle fork slot
      { id: 'l_bot', p1Id: 'pBL', p2Id: 'pBR' },
      { id: 'l_cheek_b', p1Id: 'pBR', p2Id: 'pSlotB_Out' },
      { id: 'l_slot_b', p1Id: 'pSlotB_Out', p2Id: 'pSlotB_In' },
      { id: 'l_slot_back', p1Id: 'pSlotB_In', p2Id: 'pSlotT_In' },
      { id: 'l_slot_t', p1Id: 'pSlotT_In', p2Id: 'pSlotT_Out' },
      { id: 'l_cheek_t', p1Id: 'pSlotT_Out', p2Id: 'pTR' },
      { id: 'l_top', p1Id: 'pTR', p2Id: 'pTL' },
      { id: 'l_left', p1Id: 'pTL', p2Id: 'pBL' },

      // Construction references for Midpoint centering & rail_len variable
      { id: 'l_end_ref', p1Id: 'pBR', p2Id: 'pTR', construction: true },
      { id: 'l_center', p1Id: 'pMidL', p2Id: 'pMidR', construction: true },
      { id: 'l_rail_len', p1Id: 'pRL_L', p2Id: 'pRL_R', construction: true },
    ],
    circles: [],
    texts: [
      {
        id: 't_bridle',
        x: 0.5,
        y: 4.5,
        text: '2x4 BRIDLE FORK EDGE PROFILE (1/2" CHEEK · 1/2" SLOT · 1/2" CHEEK)',
      },
    ],
    constraints: [
      { id: 'c_fix_bl', kind: 'fix', entityIds: ['pBL'], x: 0, y: 0 },

      // Orthogonal profile
      { id: 'c_h_bot', kind: 'horizontal', entityIds: ['l_bot'] },
      { id: 'c_h_top', kind: 'horizontal', entityIds: ['l_top'] },
      { id: 'c_h_sb', kind: 'horizontal', entityIds: ['l_slot_b'] },
      { id: 'c_h_st', kind: 'horizontal', entityIds: ['l_slot_t'] },
      { id: 'c_v_left', kind: 'vertical', entityIds: ['l_left'] },
      { id: 'c_v_cb', kind: 'vertical', entityIds: ['l_cheek_b'] },
      { id: 'c_v_ct', kind: 'vertical', entityIds: ['l_cheek_t'] },
      { id: 'c_v_sback', kind: 'vertical', entityIds: ['l_slot_back'] },
      { id: 'c_v_endref', kind: 'vertical', entityIds: ['l_end_ref'] },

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
        entityIds: ['l_left'],
        value: BOARD_T,
        labelOffset: { dx: -3.2, dy: 0 },
      },
      {
        id: 'c_slot_d',
        kind: 'length',
        entityIds: ['l_slot_t'],
        value: BOARD_W,
        name: 'slot_d',
        labelOffset: { dx: 0, dy: 1.8 },
      },
      {
        id: 'c_slot_w',
        kind: 'length',
        entityIds: ['l_slot_back'],
        value: SLOT_W,
        name: 'slot_w',
        labelOffset: { dx: -3.2, dy: 0 },
      },

      // Midpoint constraints keeping the 1/2" bridle fork slot perfectly centered
      { id: 'c_mid_l', kind: 'midpoint', entityIds: ['pMidL', 'l_left'] },
      { id: 'c_mid_r', kind: 'midpoint', entityIds: ['pMidR', 'l_end_ref'] },
      { id: 'c_mid_slot', kind: 'midpoint', entityIds: ['pSlotMid', 'l_slot_back'] },
      { id: 'c_pol_smid', kind: 'point-on-line', entityIds: ['pSlotMid', 'l_center'] },

      // Named reference variable rail_len (30")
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
    '# Bridle-Joint Frame & Stretcher — live-linked from Drawing variables',
    '# Drawing exports: rail_len (30"), stile_h (24"), slot_w (1/2"), slot_d (3 1/2")',
    'cheek_d = (1 1/2" - slot_w) / 2',
    'stretcher_len = rail_len - 2 * slot_d',
    '',
    '# Top & bottom 2x4 rails (30" long) with two opposite 1/2" end cheeks forming 1/2" tenons',
    "stock 2x4 8'",
    'crosscut rail_len as rail',
    'select rail',
    'dado 0" width slot_d depth cheek_d',
    'dado 0" width slot_d depth cheek_d from right',
    'roll 180',
    'dado 0" width slot_d depth cheek_d',
    'dado 0" width slot_d depth cheek_d from right',
    '',
    '# Left & right 2x4 stiles (24" tall) with rolled centered 1/2" bridle fork slots',
    "stock 2x4 8'",
    'crosscut stile_h as stile',
    'select stile',
    'roll 90',
    'cutout x 0" z cheek_d size slot_d slot_w',
    'cutout x 0" from right z cheek_d size slot_d slot_w',
    'roll -90',
    '',
    '# Center 2x4 cross-stretcher (23" span) with centered interior through-slot',
    "stock 2x4 8'",
    'crosscut stretcher_len as stretcher',
    'select stretcher',
    'cutout x 7 1/2" z 1 1/4" size 8" 1"',
  ].join('\n');

  // Assembly standing upright on Y = 0 in XY plane (X in [-15, +15], Y in [0, 24], Z in [-0.75, +0.75]):
  // - Top & bottom rails (Q_RX_90): end tenons occupy Z in [-0.25, +0.25]
  // - Left & right stiles (Q_RZ_90 * Q_RX_90): end fork cheeks occupy Z in [-0.75, -0.25] & [+0.25, +0.75]
  // - Center stretcher spans X in [-11.5, +11.5] at mid-height Y = 12" with centered 8" x 1" through-slot
  const qRail = Q_RX_90;
  const qStile = quatMultiply(Q_RZ_90, Q_RX_90);
  const stileCenterX = RAIL_LEN / 2 - BOARD_W / 2; // 13.25"

  const instances: PartInstance[] = [
    {
      id: 'bj-rail-bottom',
      label: 'rail (bottom)',
      partId: 'rail',
      position: [0, BOARD_W / 2, 0],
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
    {
      id: 'bj-stretcher',
      label: 'stretcher (center)',
      partId: 'stretcher',
      position: [0, STILE_H / 2, 0],
      quaternion: qRail,
    },
  ];

  return {
    schemaVersion: 1,
    name: 'Bridle-Joint Frame & Stretcher',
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
    subtitle: '2x4 & 2x6 splayed-leg workshop step stool',
    description:
      'Showcases midpoint, collinear, and coincident Drawing constraints paired with ripped boards and 45° dog-ear corner chamfers.',
    tags: ['Drawing', 'Midpoint', 'Collinear', 'Rip & Trim'],
    initialMode: 'drawing',
    project: buildStepStoolProject(),
  },
  {
    id: 'dado-bookshelf',
    title: 'Dado & Rabbet Bookshelf',
    subtitle: '1x10 bookshelf with end rabbets, shelf dados & rear groove',
    description:
      '1x10 casework bookshelf with top/bottom end rabbets, two shelf dados, a rear back-panel groove, and hatched Drawing pocket depths.',
    tags: ['Dado', 'Groove', 'Rabbet', 'Pocket Depth', 'Assembly'],
    initialMode: 'assembly',
    project: buildDadoBookshelfProject(),
  },
  {
    id: 'half-lap-frame',
    title: 'Half-Lap Workbench Frame',
    subtitle: '2x4 half-lap apron frame on corner-notched 4x4 legs',
    description:
      'Interlocking 2x4 end & center T half-lap frame seated in corner-notched 4x4 legs, with an On-Edge exportable side-elevation Drawing.',
    tags: ['Half-Lap', 'Cutout', 'On-Edge Export', 'Assembly'],
    initialMode: 'drawing',
    project: buildHalfLapFrameProject(),
  },
  {
    id: 'bridle-joint-frame',
    title: 'Bridle-Joint Frame & Stretcher',
    subtitle: '2x4 corner bridle joints (tenon + fork) & slotted stretcher',
    description:
      'Rectangular 2x4 frame joined by four corner bridle joints (tenons seated inside rolled fork slots) with a centered slotted stretcher.',
    tags: ['Bridle Joint', 'Roll', 'Slot Cutout', 'Assembly'],
    initialMode: 'assembly',
    project: buildBridleJointFrameProject(),
  },
];
