import { describe, expect, it } from 'vitest';
import type {
  AppMode,
  BoardCutPlan,
  CutListResult,
  ProjectFile,
  StockProfile,
} from './types';

describe('Knifeline scaffold smoke test', () => {
  it('supports canonical shared project and cutlist types', () => {
    const mode: AppMode = 'cut-editor';
    const profile: StockProfile = {
      label: '2x4',
      thickness: 1.5,
      width: 3.5,
      isNominal: true,
    };

    const project: ProjectFile = {
      schemaVersion: 1,
      name: 'Sawhorse',
      settings: {
        units: 'imperial',
        kerf: 0.125,
        gridSnap: { enabled: true, step: 0.125 },
        angleSnap: { enabled: true, stepDeg: 15 },
      },
      cutScript: "stock 2x4 8'\ncrosscut 32\" as leg\n",
      assembly: {
        instances: [
          {
            id: 'inst-1',
            label: 'leg #1',
            partId: 'leg',
            position: [0, 16, 0],
            quaternion: [0, 0, 0, 1],
          },
        ],
      },
    };

    const board: BoardCutPlan = {
      boardIndex: 1,
      groupKey: '2x4',
      stockProfile: profile,
      headerLabel: '2x4',
      boardLength: 96,
      isCustomLength: false,
      segments: [],
      steps: [],
      usedLength: 0,
      offcutLength: 96,
      yieldPercent: 0,
    };

    const cutList: CutListResult = {
      kerf: project.settings.kerf,
      boards: [board],
      sheetPlans: [],
      bom: [],
      schedule: [],
      totalPartLength: 0,
      totalBoardLength: 96,
      overallYieldPercent: 0,
      warnings: [],
    };

    expect(mode).toBe('cut-editor');
    expect(project.schemaVersion).toBe(1);
    expect(project.settings.kerf).toBe(0.125);
    expect(cutList.boards).toHaveLength(1);
    expect(cutList.boards[0].stockProfile.width).toBe(3.5);
  });
});
