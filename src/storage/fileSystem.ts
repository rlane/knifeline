import { ASSEMBLY_CONSTRAINT_KIND_SET } from '../assembly/constraints';
import {
  canonicalizeRegionEdgeIds,
  DRAWING_CONSTRAINT_KIND_SET,
} from '../drawing/geometry';
import type {
  AngleSnapSettings,
  AssemblyConstraint,
  AssemblyEdgeSignature,
  AssemblyFaceSignature,
  DrawingCircle,
  DrawingConstraint,
  DrawingConstraintKind,
  DrawingDocument,
  DrawingLine,
  DrawingPoint,
  DrawingRegionDepth,
  DrawingText,
  FacePaint,
  GridSnapSettings,
  PartInstance,
  ProjectFile,
  ProjectSettings,
} from '../types';

export const PROJECT_SCHEMA_VERSION = 1 as const;
export const PROJECT_FILE_EXTENSION = '.knifeline.json';

export interface FilePickerAcceptType {
  description?: string;
  accept: Record<string, string[]>;
}

export interface OpenFilePickerOptions {
  multiple?: boolean;
  excludeAcceptAllOption?: boolean;
  types?: FilePickerAcceptType[];
}

export interface SaveFilePickerOptions {
  suggestedName?: string;
  excludeAcceptAllOption?: boolean;
  types?: FilePickerAcceptType[];
}

export interface OpenProjectResult {
  project: ProjectFile;
  fileName: string;
  handle: FileSystemFileHandle | null;
}

export interface SaveProjectResult {
  fileName: string;
  handle: FileSystemFileHandle | null;
}

declare global {
  interface Window {
    showOpenFilePicker?: (
      options?: OpenFilePickerOptions,
    ) => Promise<FileSystemFileHandle[]>;
    showSaveFilePicker?: (
      options?: SaveFilePickerOptions,
    ) => Promise<FileSystemFileHandle>;
  }
}

export class ProjectValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectValidationError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function createPickerTypes(): FilePickerAcceptType[] {
  // Chromium rejects multi-dot extensions like ".knifeline.json" inside accept.
  return [
    {
      description: 'Knifeline Project',
      accept: { 'application/json': ['.json'] },
    },
  ];
}

export function slugifyProjectName(name: string): string {
  const withoutExt = name
    .trim()
    .replace(/\.knifeline\.json$/i, '')
    .replace(/\.json$/i, '');
  const slug = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug : 'project';
}

function validateDrawingDocument(raw: unknown): DrawingDocument {
  if (!isPlainObject(raw)) {
    throw new ProjectValidationError(
      'Invalid project file: "drawing" must be an object.',
    );
  }

  if (!Array.isArray(raw.points)) {
    throw new ProjectValidationError(
      'Invalid project file: "drawing.points" must be an array.',
    );
  }
  const pointIds = new Set<string>();
  const points: DrawingPoint[] = raw.points.map((item, index) => {
    const path = `drawing.points[${index}]`;
    if (!isPlainObject(item)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" must be an object.`,
      );
    }
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.id" must be a non-empty string.`,
      );
    }
    if (!isFiniteNumber(item.x) || !isFiniteNumber(item.y)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" coordinates must be finite numbers.`,
      );
    }
    pointIds.add(item.id);
    return { id: item.id, x: item.x, y: item.y };
  });

  if (!Array.isArray(raw.lines)) {
    throw new ProjectValidationError(
      'Invalid project file: "drawing.lines" must be an array.',
    );
  }
  const lineIds = new Set<string>();
  const lines: DrawingLine[] = raw.lines.map((item, index) => {
    const path = `drawing.lines[${index}]`;
    if (!isPlainObject(item)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" must be an object.`,
      );
    }
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.id" must be a non-empty string.`,
      );
    }
    if (typeof item.p1Id !== 'string' || !pointIds.has(item.p1Id)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.p1Id" must reference a valid drawing point.`,
      );
    }
    if (typeof item.p2Id !== 'string' || !pointIds.has(item.p2Id)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.p2Id" must reference a valid drawing point.`,
      );
    }
    if (item.construction !== undefined && typeof item.construction !== 'boolean') {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.construction" must be a boolean.`,
      );
    }
    lineIds.add(item.id);
    const validated: DrawingLine = {
      id: item.id,
      p1Id: item.p1Id,
      p2Id: item.p2Id,
    };
    if (item.construction !== undefined) {
      validated.construction = item.construction;
    }
    return validated;
  });

  if (!Array.isArray(raw.circles)) {
    throw new ProjectValidationError(
      'Invalid project file: "drawing.circles" must be an array.',
    );
  }
  const circleIds = new Set<string>();
  const circles: DrawingCircle[] = raw.circles.map((item, index) => {
    const path = `drawing.circles[${index}]`;
    if (!isPlainObject(item)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" must be an object.`,
      );
    }
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.id" must be a non-empty string.`,
      );
    }
    if (typeof item.centerId !== 'string' || !pointIds.has(item.centerId)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.centerId" must reference a valid drawing point.`,
      );
    }
    if (!isPositiveFiniteNumber(item.radius)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.radius" must be a positive finite number.`,
      );
    }
    if (item.construction !== undefined && typeof item.construction !== 'boolean') {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.construction" must be a boolean.`,
      );
    }
    circleIds.add(item.id);
    const validated: DrawingCircle = {
      id: item.id,
      centerId: item.centerId,
      radius: item.radius,
    };
    if (item.construction !== undefined) {
      validated.construction = item.construction;
    }
    return validated;
  });

  if (!Array.isArray(raw.texts)) {
    throw new ProjectValidationError(
      'Invalid project file: "drawing.texts" must be an array.',
    );
  }
  const texts: DrawingText[] = raw.texts.map((item, index) => {
    const path = `drawing.texts[${index}]`;
    if (!isPlainObject(item)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" must be an object.`,
      );
    }
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.id" must be a non-empty string.`,
      );
    }
    if (!isFiniteNumber(item.x) || !isFiniteNumber(item.y)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" coordinates must be finite numbers.`,
      );
    }
    if (typeof item.text !== 'string') {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.text" must be a string.`,
      );
    }
    return { id: item.id, x: item.x, y: item.y, text: item.text };
  });

  if (!Array.isArray(raw.constraints)) {
    throw new ProjectValidationError(
      'Invalid project file: "drawing.constraints" must be an array.',
    );
  }
  const validEntityIds = new Set<string>([...pointIds, ...lineIds, ...circleIds]);
  const constraints: DrawingConstraint[] = raw.constraints.map((item, index) => {
    const path = `drawing.constraints[${index}]`;
    if (!isPlainObject(item)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" must be an object.`,
      );
    }
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.id" must be a non-empty string.`,
      );
    }
    if (
      typeof item.kind !== 'string' ||
      !DRAWING_CONSTRAINT_KIND_SET.has(item.kind)
    ) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.kind" must be a valid drawing constraint kind.`,
      );
    }
    if (
      !Array.isArray(item.entityIds) ||
      item.entityIds.length === 0 ||
      !item.entityIds.every(
        (eid): eid is string =>
          typeof eid === 'string' && validEntityIds.has(eid),
      )
    ) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.entityIds" must be a non-empty array of valid drawing entity IDs.`,
      );
    }
    if (item.value !== undefined && !isFiniteNumber(item.value)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.value" must be a finite number.`,
      );
    }
    if (item.x !== undefined && !isFiniteNumber(item.x)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.x" must be a finite number.`,
      );
    }
    if (item.y !== undefined && !isFiniteNumber(item.y)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.y" must be a finite number.`,
      );
    }
    if (item.driven !== undefined && typeof item.driven !== 'boolean') {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.driven" must be a boolean.`,
      );
    }
    let name: string | undefined;
    if (item.name !== undefined) {
      if (typeof item.name !== 'string') {
        throw new ProjectValidationError(
          `Invalid project file: "${path}.name" must be a string.`,
        );
      }
      const trimmedName = item.name.trim();
      if (trimmedName.length > 0) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedName)) {
          throw new ProjectValidationError(
            `Invalid project file: "${path}.name" must be a valid variable identifier.`,
          );
        }
        name = trimmedName;
      }
    }
    let labelOffset: { dx: number; dy: number } | undefined;
    if (item.labelOffset !== undefined) {
      if (
        !isPlainObject(item.labelOffset) ||
        !isFiniteNumber(item.labelOffset.dx) ||
        !isFiniteNumber(item.labelOffset.dy)
      ) {
        throw new ProjectValidationError(
          `Invalid project file: "${path}.labelOffset" must have finite dx and dy numbers.`,
        );
      }
      labelOffset = { dx: item.labelOffset.dx, dy: item.labelOffset.dy };
    }

    const validated: DrawingConstraint = {
      id: item.id,
      kind: item.kind as DrawingConstraintKind,
      entityIds: [...item.entityIds],
    };
    if (item.value !== undefined) validated.value = item.value;
    if (item.x !== undefined) validated.x = item.x;
    if (item.y !== undefined) validated.y = item.y;
    if (item.driven !== undefined) validated.driven = item.driven;
    if (name !== undefined) validated.name = name;
    if (labelOffset !== undefined) validated.labelOffset = labelOffset;
    return validated;
  });

  if (!isPlainObject(raw.gridSnap)) {
    throw new ProjectValidationError(
      'Invalid project file: "drawing.gridSnap" must be an object.',
    );
  }
  if (typeof raw.gridSnap.enabled !== 'boolean') {
    throw new ProjectValidationError(
      'Invalid project file: "drawing.gridSnap.enabled" must be a boolean.',
    );
  }
  if (!isPositiveFiniteNumber(raw.gridSnap.step)) {
    throw new ProjectValidationError(
      'Invalid project file: "drawing.gridSnap.step" must be a positive finite number.',
    );
  }

  let regionDepths: DrawingRegionDepth[] | undefined;
  if (raw.regionDepths !== undefined) {
    if (!Array.isArray(raw.regionDepths)) {
      throw new ProjectValidationError(
        'Invalid project file: "drawing.regionDepths" must be an array.',
      );
    }
    regionDepths = raw.regionDepths.map((item, index) => {
      const path = `drawing.regionDepths[${index}]`;
      if (!isPlainObject(item)) {
        throw new ProjectValidationError(
          `Invalid project file: "${path}" must be an object.`,
        );
      }
      if (typeof item.id !== 'string' || item.id.trim().length === 0) {
        throw new ProjectValidationError(
          `Invalid project file: "${path}.id" must be a non-empty string.`,
        );
      }
      if (
        !Array.isArray(item.edgeIds) ||
        item.edgeIds.length === 0 ||
        !item.edgeIds.every(
          (eid): eid is string => typeof eid === 'string' && lineIds.has(eid),
        )
      ) {
        throw new ProjectValidationError(
          `Invalid project file: "${path}.edgeIds" must be a non-empty array of valid drawing line IDs.`,
        );
      }
      let depth: number | 'through';
      if (item.depth === 'through') {
        depth = 'through';
      } else if (isPositiveFiniteNumber(item.depth)) {
        depth = item.depth;
      } else {
        throw new ProjectValidationError(
          `Invalid project file: "${path}.depth" must be "through" or a positive finite number.`,
        );
      }
      let varName: string | undefined;
      if (item.varName !== undefined) {
        if (typeof item.varName !== 'string') {
          throw new ProjectValidationError(
            `Invalid project file: "${path}.varName" must be a string.`,
          );
        }
        const trimmedVar = item.varName.trim();
        if (trimmedVar.length > 0) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedVar)) {
            throw new ProjectValidationError(
              `Invalid project file: "${path}.varName" must be a valid variable identifier.`,
            );
          }
          varName = trimmedVar;
        }
      }

      const validated: DrawingRegionDepth = {
        id: item.id,
        edgeIds: canonicalizeRegionEdgeIds(item.edgeIds),
        depth,
      };
      if (varName !== undefined) {
        validated.varName = varName;
      }
      return validated;
    });
  }

  const doc: DrawingDocument = {
    points,
    lines,
    circles,
    texts,
    constraints,
    gridSnap: {
      enabled: raw.gridSnap.enabled,
      step: raw.gridSnap.step,
    },
  };
  if (regionDepths !== undefined) {
    doc.regionDepths = regionDepths;
  }
  return doc;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function validateFacePaints(
  raw: unknown,
  path: string,
): Record<string, FacePaint> | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    throw new ProjectValidationError(
      `Invalid project file: "${path}" must be an object.`,
    );
  }
  const validated: Record<string, FacePaint> = {};
  let count = 0;
  for (const [faceId, value] of Object.entries(raw)) {
    if (faceId.trim().length === 0) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" contains an empty face ID key.`,
      );
    }
    const entryPath = `${path}[${JSON.stringify(faceId)}]`;
    if (!isPlainObject(value)) {
      throw new ProjectValidationError(
        `Invalid project file: "${entryPath}" must be an object.`,
      );
    }
    if (typeof value.color !== 'string' || !HEX_COLOR_RE.test(value.color)) {
      throw new ProjectValidationError(
        `Invalid project file: "${entryPath}.color" must be a 6-digit hex color string (#rrggbb).`,
      );
    }
    if (!isFiniteNumber(value.translucency)) {
      throw new ProjectValidationError(
        `Invalid project file: "${entryPath}.translucency" must be a finite number.`,
      );
    }
    const clamped = Math.max(0, Math.min(1, value.translucency));
    validated[faceId] = {
      color: value.color.toLowerCase(),
      translucency: clamped,
    };
    count += 1;
  }
  return count > 0 ? validated : undefined;
}

function validateVec3Tuple(
  value: unknown,
  path: string,
): [number, number, number] {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every(isFiniteNumber)
  ) {
    throw new ProjectValidationError(
      `Invalid project file: "${path}" must be a 3-tuple of finite numbers.`,
    );
  }
  return [value[0], value[1], value[2]];
}

function validateAssemblyFaceSignature(
  raw: unknown,
  path: string,
): AssemblyFaceSignature {
  if (!isPlainObject(raw)) {
    throw new ProjectValidationError(
      `Invalid project file: "${path}" must be an object.`,
    );
  }
  if (typeof raw.instanceId !== 'string' || raw.instanceId.trim().length === 0) {
    throw new ProjectValidationError(
      `Invalid project file: "${path}.instanceId" must be a non-empty string.`,
    );
  }
  if (raw.faceId !== undefined && typeof raw.faceId !== 'string') {
    throw new ProjectValidationError(
      `Invalid project file: "${path}.faceId" must be a string.`,
    );
  }
  if (raw.origin !== 'stock' && raw.origin !== 'cut') {
    throw new ProjectValidationError(
      `Invalid project file: "${path}.origin" must be "stock" or "cut".`,
    );
  }
  const localNormal = validateVec3Tuple(raw.localNormal, `${path}.localNormal`);
  const normSq =
    localNormal[0] * localNormal[0] +
    localNormal[1] * localNormal[1] +
    localNormal[2] * localNormal[2];
  if (normSq <= 1e-12) {
    throw new ProjectValidationError(
      `Invalid project file: "${path}.localNormal" must be a non-zero vector.`,
    );
  }
  const localCentroid = validateVec3Tuple(
    raw.localCentroid,
    `${path}.localCentroid`,
  );

  const validated: AssemblyFaceSignature = {
    instanceId: raw.instanceId,
    origin: raw.origin,
    localNormal,
    localCentroid,
  };
  if (raw.faceId !== undefined) {
    validated.faceId = raw.faceId;
  }
  if (raw.localNormalizedCentroid !== undefined) {
    validated.localNormalizedCentroid = validateVec3Tuple(
      raw.localNormalizedCentroid,
      `${path}.localNormalizedCentroid`,
    );
  }
  return validated;
}

function validateAssemblyEdgeSignature(
  raw: unknown,
  path: string,
): AssemblyEdgeSignature {
  if (!isPlainObject(raw)) {
    throw new ProjectValidationError(
      `Invalid project file: "${path}" must be an object.`,
    );
  }
  if (typeof raw.instanceId !== 'string' || raw.instanceId.trim().length === 0) {
    throw new ProjectValidationError(
      `Invalid project file: "${path}.instanceId" must be a non-empty string.`,
    );
  }
  const localStart = validateVec3Tuple(raw.localStart, `${path}.localStart`);
  const localEnd = validateVec3Tuple(raw.localEnd, `${path}.localEnd`);
  const localMidpoint = validateVec3Tuple(
    raw.localMidpoint,
    `${path}.localMidpoint`,
  );

  const validated: AssemblyEdgeSignature = {
    instanceId: raw.instanceId,
    localStart,
    localEnd,
    localMidpoint,
  };
  if (raw.localNormalizedMidpoint !== undefined) {
    validated.localNormalizedMidpoint = validateVec3Tuple(
      raw.localNormalizedMidpoint,
      `${path}.localNormalizedMidpoint`,
    );
  }
  return validated;
}

function validateAssemblyConstraints(raw: unknown): AssemblyConstraint[] {
  if (!Array.isArray(raw)) {
    throw new ProjectValidationError(
      'Invalid project file: "assembly.constraints" must be an array.',
    );
  }

  return raw.map((item, index) => {
    const path = `assembly.constraints[${index}]`;
    if (!isPlainObject(item)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" must be an object.`,
      );
    }
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.id" must be a non-empty string.`,
      );
    }
    if (
      typeof item.kind !== 'string' ||
      !ASSEMBLY_CONSTRAINT_KIND_SET.has(item.kind)
    ) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.kind" must be a valid assembly constraint kind.`,
      );
    }

    if (item.kind === 'fix') {
      if (
        typeof item.instanceId !== 'string' ||
        item.instanceId.trim().length === 0
      ) {
        throw new ProjectValidationError(
          `Invalid project file: "${path}.instanceId" must be a non-empty string.`,
        );
      }
      return {
        id: item.id,
        kind: 'fix',
        instanceId: item.instanceId,
      };
    }

    if (item.kind === 'mate-edge') {
      return {
        id: item.id,
        kind: 'mate-edge',
        source: validateAssemblyEdgeSignature(item.source, `${path}.source`),
        target: validateAssemblyEdgeSignature(item.target, `${path}.target`),
      };
    }

    let parallelMode: 'opposing' | 'codirectional' | undefined;
    if (item.parallelMode !== undefined) {
      if (
        item.parallelMode !== 'opposing' &&
        item.parallelMode !== 'codirectional'
      ) {
        throw new ProjectValidationError(
          `Invalid project file: "${path}.parallelMode" must be "opposing" or "codirectional".`,
        );
      }
      parallelMode = item.parallelMode;
    }

    return {
      id: item.id,
      kind: item.kind as 'parallel' | 'mate' | 'flush',
      source: validateAssemblyFaceSignature(item.source, `${path}.source`),
      target: validateAssemblyFaceSignature(item.target, `${path}.target`),
      ...(parallelMode ? { parallelMode } : {}),
    };
  });
}

export function validateProjectFile(data: unknown): ProjectFile {
  if (!isPlainObject(data)) {
    throw new ProjectValidationError(
      'Invalid project file: expected a JSON object at the top level.',
    );
  }

  if (data.schemaVersion === undefined) {
    throw new ProjectValidationError(
      'Invalid project file: missing "schemaVersion" (expected 1).',
    );
  }
  if (data.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    throw new ProjectValidationError(
      `Unsupported project file version (${String(data.schemaVersion)}): Knifeline only supports schemaVersion ${PROJECT_SCHEMA_VERSION}.`,
    );
  }

  if (typeof data.name !== 'string' || data.name.trim().length === 0) {
    throw new ProjectValidationError(
      'Invalid project file: "name" must be a non-empty string.',
    );
  }

  if (!isPlainObject(data.settings)) {
    throw new ProjectValidationError(
      'Invalid project file: "settings" must be an object.',
    );
  }
  const rawSettings = data.settings;

  if (rawSettings.units !== 'imperial') {
    throw new ProjectValidationError(
      `Invalid project file: "settings.units" must be "imperial" (received ${JSON.stringify(rawSettings.units)}).`,
    );
  }

  if (!isPositiveFiniteNumber(rawSettings.kerf)) {
    throw new ProjectValidationError(
      'Invalid project file: "settings.kerf" must be a positive finite number.',
    );
  }

  if (!isPlainObject(rawSettings.gridSnap)) {
    throw new ProjectValidationError(
      'Invalid project file: "settings.gridSnap" must be an object.',
    );
  }
  const rawGridSnap = rawSettings.gridSnap;
  if (typeof rawGridSnap.enabled !== 'boolean') {
    throw new ProjectValidationError(
      'Invalid project file: "settings.gridSnap.enabled" must be a boolean.',
    );
  }
  if (!isPositiveFiniteNumber(rawGridSnap.step)) {
    throw new ProjectValidationError(
      'Invalid project file: "settings.gridSnap.step" must be a positive finite number.',
    );
  }

  if (!isPlainObject(rawSettings.angleSnap)) {
    throw new ProjectValidationError(
      'Invalid project file: "settings.angleSnap" must be an object.',
    );
  }
  const rawAngleSnap = rawSettings.angleSnap;
  if (typeof rawAngleSnap.enabled !== 'boolean') {
    throw new ProjectValidationError(
      'Invalid project file: "settings.angleSnap.enabled" must be a boolean.',
    );
  }
  if (!isPositiveFiniteNumber(rawAngleSnap.stepDeg)) {
    throw new ProjectValidationError(
      'Invalid project file: "settings.angleSnap.stepDeg" must be a positive finite number.',
    );
  }

  if (
    rawSettings.allowSheetRotation !== undefined &&
    typeof rawSettings.allowSheetRotation !== 'boolean'
  ) {
    throw new ProjectValidationError(
      'Invalid project file: "settings.allowSheetRotation" must be a boolean.',
    );
  }

  let mutedLintRules: string[] | undefined;
  if (rawSettings.mutedLintRules !== undefined) {
    if (!Array.isArray(rawSettings.mutedLintRules)) {
      throw new ProjectValidationError(
        'Invalid project file: "settings.mutedLintRules" must be an array of rule codes.',
      );
    }
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < rawSettings.mutedLintRules.length; i++) {
      const code = rawSettings.mutedLintRules[i];
      if (typeof code !== 'string' || code.trim().length === 0) {
        throw new ProjectValidationError(
          `Invalid project file: "settings.mutedLintRules[${i}]" must be a non-empty string.`,
        );
      }
      const normalized = code.trim();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        deduped.push(normalized);
      }
    }
    mutedLintRules = deduped;
  }

  if (typeof data.cutScript !== 'string') {
    throw new ProjectValidationError(
      'Invalid project file: "cutScript" must be a string.',
    );
  }

  if (!isPlainObject(data.assembly)) {
    throw new ProjectValidationError(
      'Invalid project file: "assembly" must be an object.',
    );
  }
  const rawAssembly = data.assembly;

  if (!Array.isArray(rawAssembly.instances)) {
    throw new ProjectValidationError(
      'Invalid project file: "assembly.instances" must be an array.',
    );
  }

  const instances: PartInstance[] = rawAssembly.instances.map((item, index) => {
    const path = `assembly.instances[${index}]`;
    if (!isPlainObject(item)) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}" must be an object.`,
      );
    }

    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.id" must be a non-empty string.`,
      );
    }

    if (typeof item.label !== 'string') {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.label" must be a string.`,
      );
    }

    if (typeof item.partId !== 'string' || item.partId.trim().length === 0) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.partId" must be a non-empty string.`,
      );
    }

    if (
      !Array.isArray(item.position) ||
      item.position.length !== 3 ||
      !item.position.every(isFiniteNumber)
    ) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.position" must be a 3-tuple of finite numbers.`,
      );
    }

    if (
      !Array.isArray(item.quaternion) ||
      item.quaternion.length !== 4 ||
      !item.quaternion.every(isFiniteNumber)
    ) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.quaternion" must be a 4-tuple of finite numbers.`,
      );
    }

    const [qx, qy, qz, qw] = item.quaternion;
    const normSq = qx * qx + qy * qy + qz * qz + qw * qw;
    if (normSq <= 1e-12) {
      throw new ProjectValidationError(
        `Invalid project file: "${path}.quaternion" must be a non-zero quaternion.`,
      );
    }

    const facePaints = validateFacePaints(item.facePaints, `${path}.facePaints`);

    return {
      id: item.id,
      label: item.label,
      partId: item.partId,
      position: [item.position[0], item.position[1], item.position[2]],
      quaternion: [qx, qy, qz, qw],
      ...(facePaints ? { facePaints } : {}),
    };
  });

  const gridSnap: GridSnapSettings = {
    enabled: rawGridSnap.enabled,
    step: rawGridSnap.step,
  };
  const angleSnap: AngleSnapSettings = {
    enabled: rawAngleSnap.enabled,
    stepDeg: rawAngleSnap.stepDeg,
  };
  const settings: ProjectSettings = {
    units: 'imperial',
    kerf: rawSettings.kerf,
    gridSnap,
    angleSnap,
  };
  if (mutedLintRules !== undefined) {
    settings.mutedLintRules = mutedLintRules;
  }
  if (rawSettings.allowSheetRotation !== undefined) {
    settings.allowSheetRotation = rawSettings.allowSheetRotation;
  }

  const projectFile: ProjectFile = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    name: data.name,
    settings,
    cutScript: data.cutScript,
    assembly: {
      instances,
    },
  };

  if (rawAssembly.constraints !== undefined) {
    projectFile.assembly.constraints = validateAssemblyConstraints(
      rawAssembly.constraints,
    );
  }

  if (data.drawing !== undefined) {
    projectFile.drawing = validateDrawingDocument(data.drawing);
  }

  return projectFile;
}

export function serializeProject(project: ProjectFile): string {
  const validated = validateProjectFile(project);
  return JSON.stringify(validated, null, 2);
}

export function parseProjectFile(jsonText: string): ProjectFile {
  if (typeof jsonText !== 'string') {
    throw new ProjectValidationError(
      'Invalid project file: expected JSON text.',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ProjectValidationError(
      `Invalid project file: malformed JSON (${detail}).`,
    );
  }

  return validateProjectFile(parsed);
}

export function isFileSystemAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.showOpenFilePicker === 'function' &&
    typeof window.showSaveFilePicker === 'function'
  );
}

function openProjectWithInputFallback(): Promise<OpenProjectResult | null> {
  if (typeof document === 'undefined') {
    return Promise.reject(
      new Error('Cannot open project file: browser document is unavailable.'),
    );
  }

  return new Promise<OpenProjectResult | null>((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    if (input.style) {
      input.style.display = 'none';
    }

    let settled = false;
    const cleanup = () => {
      input.removeEventListener('change', onChange);
      input.removeEventListener('cancel', onCancel);
      if (input.parentNode) {
        input.parentNode.removeChild(input);
      }
    };

    const finishResolve = (result: OpenProjectResult | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const finishReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onChange = () => {
      const file = input.files?.[0];
      if (!file) {
        finishResolve(null);
        return;
      }

      file
        .text()
        .then((text) => {
          const project = parseProjectFile(text);
          finishResolve({
            project,
            fileName: file.name,
            handle: null,
          });
        })
        .catch(finishReject);
    };

    const onCancel = () => {
      finishResolve(null);
    };

    input.addEventListener('change', onChange);
    input.addEventListener('cancel', onCancel);

    if (document.body) {
      document.body.appendChild(input);
    }
    input.click();
  });
}

export async function readProjectFromHandle(
  handle: FileSystemFileHandle,
): Promise<{ project: ProjectFile; fileName: string }> {
  const file = await handle.getFile();
  const text = await file.text();
  const project = parseProjectFile(text);

  return {
    project,
    fileName: file.name || handle.name,
  };
}

export async function openProjectFromDisk(): Promise<OpenProjectResult | null> {
  if (!isFileSystemAccessSupported()) {
    return openProjectWithInputFallback();
  }

  let handles: FileSystemFileHandle[];
  try {
    handles = await window.showOpenFilePicker!({
      types: createPickerTypes(),
    });
  } catch (error) {
    if (isAbortError(error)) {
      return null;
    }
    throw error;
  }

  const handle = handles[0];
  if (!handle) {
    return null;
  }

  const { project, fileName } = await readProjectFromHandle(handle);

  return {
    project,
    fileName,
    handle,
  };
}

function saveProjectWithBlobFallback(
  jsonText: string,
  suggestedName: string,
): SaveProjectResult {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    throw new Error(
      'Cannot save project file: browser download APIs are unavailable.',
    );
  }

  const blob = new Blob([jsonText], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const revokeObjectURL =
    typeof URL.revokeObjectURL === 'function'
      ? URL.revokeObjectURL.bind(URL)
      : null;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = suggestedName;
  if (anchor.style) {
    anchor.style.display = 'none';
  }

  if (document.body) {
    document.body.appendChild(anchor);
  }
  try {
    anchor.click();
  } finally {
    if (anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
    if (revokeObjectURL) {
      setTimeout(() => {
        revokeObjectURL(url);
      }, 100);
    }
  }

  return {
    fileName: suggestedName,
    handle: null,
  };
}

const handleWriteLocks = new WeakMap<FileSystemFileHandle, Promise<void>>();

async function writeTextToHandle(
  handle: FileSystemFileHandle,
  jsonText: string,
): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(jsonText);
    await writable.close();
  } catch (error) {
    if (typeof writable.abort === 'function') {
      await writable.abort().catch(() => {});
    }
    throw error;
  }
}

async function writeTextToHandleSerialized(
  handle: FileSystemFileHandle,
  jsonText: string,
): Promise<void> {
  const previous = handleWriteLocks.get(handle) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  handleWriteLocks.set(handle, chained);

  await previous;
  try {
    await writeTextToHandle(handle, jsonText);
  } finally {
    release();
    if (handleWriteLocks.get(handle) === chained) {
      handleWriteLocks.delete(handle);
    }
  }
}

export async function writeProjectToHandle(
  handle: FileSystemFileHandle,
  project: ProjectFile,
): Promise<{ fileName: string }> {
  const jsonText = serializeProject(project);
  const suggestedName = `${slugifyProjectName(project.name)}${PROJECT_FILE_EXTENSION}`;
  await writeTextToHandleSerialized(handle, jsonText);
  return {
    fileName: handle.name || suggestedName,
  };
}

export async function saveProjectToDisk(
  project: ProjectFile,
  existingHandle: FileSystemFileHandle | null,
  forceSaveAs = false,
): Promise<SaveProjectResult | null> {
  const jsonText = serializeProject(project);
  const suggestedName = `${slugifyProjectName(project.name)}${PROJECT_FILE_EXTENSION}`;

  if (existingHandle && !forceSaveAs) {
    try {
      await writeTextToHandleSerialized(existingHandle, jsonText);
    } catch (error) {
      if (isAbortError(error)) {
        return null;
      }
      throw error;
    }

    return {
      fileName: existingHandle.name || suggestedName,
      handle: existingHandle,
    };
  }

  if (!isFileSystemAccessSupported()) {
    return saveProjectWithBlobFallback(jsonText, suggestedName);
  }

  let handle: FileSystemFileHandle;
  try {
    handle = await window.showSaveFilePicker!({
      suggestedName,
      types: createPickerTypes(),
    });
  } catch (error) {
    if (isAbortError(error)) {
      return null;
    }
    throw error;
  }

  try {
    await writeTextToHandleSerialized(handle, jsonText);
  } catch (error) {
    if (isAbortError(error)) {
      return null;
    }
    throw error;
  }

  return {
    fileName: handle.name || suggestedName,
    handle,
  };
}
