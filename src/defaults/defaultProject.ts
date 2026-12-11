import { Quaternion, Vector3 } from 'three';
import { cloneAssemblyConstraints } from '../assembly/constraints';
import { cloneDrawingDocument } from '../drawing/geometry';
import { PROJECT_FILE_EXTENSION } from '../storage/fileSystem';
import type {
  AssemblyConstraint,
  ConvexPart,
  DrawingDocument,
  PartInstance,
  ProjectFile,
  ProjectSettings,
} from '../types';
import rawDefaultSawhorse from './defaultSawhorse.knifeline.json';

export const DEFAULT_SAWHORSE_PROJECT: ProjectFile = {
  schemaVersion: rawDefaultSawhorse.schemaVersion as 1,
  name: rawDefaultSawhorse.name,
  settings: {
    units: rawDefaultSawhorse.settings.units as 'imperial',
    kerf: rawDefaultSawhorse.settings.kerf,
    gridSnap: { ...rawDefaultSawhorse.settings.gridSnap },
    angleSnap: { ...rawDefaultSawhorse.settings.angleSnap },
  },
  cutScript: rawDefaultSawhorse.cutScript,
  assembly: {
    instances: rawDefaultSawhorse.assembly.instances.map((inst) => ({
      id: inst.id,
      label: inst.label,
      partId: inst.partId,
      position: [inst.position[0], inst.position[1], inst.position[2]],
      quaternion: [
        inst.quaternion[0],
        inst.quaternion[1],
        inst.quaternion[2],
        inst.quaternion[3],
      ],
    })),
    ...(rawDefaultSawhorse.assembly.constraints
      ? {
          constraints: cloneAssemblyConstraints(
            rawDefaultSawhorse.assembly.constraints as unknown as AssemblyConstraint[],
          ),
        }
      : {}),
  },
  ...(rawDefaultSawhorse.drawing
    ? {
        drawing: cloneDrawingDocument(
          rawDefaultSawhorse.drawing as unknown as DrawingDocument,
        ),
      }
    : {}),
};

export const DEFAULT_PROJECT_NAME = DEFAULT_SAWHORSE_PROJECT.name;
export const DEFAULT_FILE_NAME = `sawhorse${PROJECT_FILE_EXTENSION}`;
export const DEFAULT_SAWHORSE_DSL = DEFAULT_SAWHORSE_PROJECT.cutScript;

export function createDefaultProjectSettings(): ProjectSettings {
  return {
    units: DEFAULT_SAWHORSE_PROJECT.settings.units,
    kerf: DEFAULT_SAWHORSE_PROJECT.settings.kerf,
    gridSnap: { ...DEFAULT_SAWHORSE_PROJECT.settings.gridSnap },
    angleSnap: { ...DEFAULT_SAWHORSE_PROJECT.settings.angleSnap },
  };
}

function computeAssemblyMinY(
  instances: readonly PartInstance[],
  parts: Map<string, ConvexPart>,
): number {
  const v = new Vector3();
  let minY = Infinity;

  for (const inst of instances) {
    const part = parts.get(inst.partId);
    if (!part) continue;
    const q = new Quaternion(
      inst.quaternion[0],
      inst.quaternion[1],
      inst.quaternion[2],
      inst.quaternion[3],
    ).normalize();
    const pos = new Vector3(inst.position[0], inst.position[1], inst.position[2]);

    for (const face of part.faces) {
      for (const vertex of face.vertices) {
        v.set(vertex.x, vertex.y, vertex.z).applyQuaternion(q).add(pos);
        if (v.y < minY) minY = v.y;
      }
    }
  }

  return minY;
}

/**
 * Clones the 11-part stackable I-beam Sawhorse starter assembly
 * (3 × `crossmember`, 4 × `leg`, 4 × `gusset`)
 * and shifts uniformly in `+Y` by `-assemblyMinY` if needed so the legs rest
 * cleanly on the workshop floor (`worldMinY === 0`) while preserving every
 * relative position, quaternion, and joint.
 */
export function createDefaultSawhorseInstances(
  parts: Map<string, ConvexPart>,
): PartInstance[] {
  const instances: PartInstance[] = DEFAULT_SAWHORSE_PROJECT.assembly.instances.map(
    (inst) => ({
      id: inst.id,
      label: inst.label,
      partId: inst.partId,
      position: [inst.position[0], inst.position[1], inst.position[2]],
      quaternion: [
        inst.quaternion[0],
        inst.quaternion[1],
        inst.quaternion[2],
        inst.quaternion[3],
      ],
    }),
  );

  const assemblyMinY = computeAssemblyMinY(instances, parts);
  if (Number.isFinite(assemblyMinY) && Math.abs(assemblyMinY) > 1e-12) {
    const shiftY = -assemblyMinY;
    for (const inst of instances) {
      inst.position[1] += shiftY;
    }
  }

  return instances;
}
