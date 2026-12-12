import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectFile } from '../types';
import {
  ProjectValidationError,
  isFileSystemAccessSupported,
  openProjectFromDisk,
  parseProjectFile,
  saveProjectToDisk,
  serializeProject,
  slugifyProjectName,
  validateProjectFile,
  type OpenFilePickerOptions,
  type SaveFilePickerOptions,
} from './fileSystem';

function makeValidProject(): ProjectFile {
  return {
    schemaVersion: 1,
    name: 'Sawhorse',
    settings: {
      units: 'imperial',
      kerf: 0.125,
      gridSnap: { enabled: true, step: 0.125 },
      angleSnap: { enabled: true, stepDeg: 15 },
    },
    cutScript: 'stock 2x4 8\'\ncrosscut 32" miter 15 as leg\n',
    assembly: {
      instances: [
        {
          id: 'inst-1',
          label: 'top_beam #1',
          partId: 'top_beam',
          position: [0, 28.25, 0],
          quaternion: [0, 0, 0, 1],
        },
      ],
    },
  };
}

function makeAbortError(): Error {
  const err = new Error('The user aborted a request.');
  err.name = 'AbortError';
  return err;
}

function makeMockHandle(name: string, initialText = '') {
  let content = initialText;
  const write = vi.fn(async (data: string) => {
    content = data;
  });
  const close = vi.fn(async () => {});
  const abort = vi.fn(async () => {});
  const createWritable = vi.fn(async () => ({
    write,
    close,
    abort,
  }));
  const getFile = vi.fn(async () => ({
    name,
    text: async () => content,
  }));

  const handle = {
    kind: 'file',
    name,
    getFile,
    createWritable,
  } as unknown as FileSystemFileHandle;

  return {
    handle,
    getFile,
    createWritable,
    write,
    close,
    abort,
    getContent: () => content,
  };
}

describe('slugifyProjectName', () => {
  it('produces clean lowercase slugs and strips existing json extensions', () => {
    expect(slugifyProjectName('Sawhorse')).toBe('sawhorse');
    expect(slugifyProjectName('Shop Bench #2 (Heavy Duty)')).toBe(
      'shop-bench-2-heavy-duty',
    );
    expect(slugifyProjectName('sawhorse.knifeline.json')).toBe('sawhorse');
    expect(slugifyProjectName('MyProject.json')).toBe('myproject');
    expect(slugifyProjectName('   ')).toBe('project');
  });
});

describe('serializeProject and parseProjectFile', () => {
  it('serializes pretty-printed 2-space JSON with schemaVersion 1 and round-trips cleanly', () => {
    const project = makeValidProject();
    const json = serializeProject(project);

    expect(json).toContain('\n  "schemaVersion": 1,');
    expect(json).toBe(JSON.stringify(project, null, 2));

    const parsed = parseProjectFile(json);
    expect(parsed).toEqual(project);
    expect(parsed).not.toBe(project);
    expect(parsed.assembly.instances[0].position).not.toBe(
      project.assembly.instances[0].position,
    );
  });

  it('accepts empty cutScript and empty instances array', () => {
    const project = makeValidProject();
    project.cutScript = '';
    project.assembly.instances = [];

    const parsed = parseProjectFile(serializeProject(project));
    expect(parsed.cutScript).toBe('');
    expect(parsed.assembly.instances).toEqual([]);
  });

  it('rejects malformed JSON with a clear ProjectValidationError', () => {
    expect(() => parseProjectFile('{ "schemaVersion": 1, ')).toThrowError(
      ProjectValidationError,
    );
    expect(() => parseProjectFile('{ "schemaVersion": 1, ')).toThrowError(
      /malformed JSON/i,
    );
  });

  it('rejects wrong or missing schemaVersion', () => {
    const wrongVersion = { ...makeValidProject(), schemaVersion: 2 };
    expect(() => parseProjectFile(JSON.stringify(wrongVersion))).toThrowError(
      /schemaVersion/i,
    );

    const missingVersion = { ...makeValidProject() } as Record<string, unknown>;
    delete missingVersion.schemaVersion;
    expect(() => parseProjectFile(JSON.stringify(missingVersion))).toThrowError(
      /missing "schemaVersion"/i,
    );
  });

  it('rejects empty name and invalid settings including non-positive kerf', () => {
    const emptyName = { ...makeValidProject(), name: '   ' };
    expect(() => parseProjectFile(JSON.stringify(emptyName))).toThrowError(
      /"name"/,
    );

    const zeroKerf = makeValidProject();
    zeroKerf.settings.kerf = 0;
    expect(() => parseProjectFile(JSON.stringify(zeroKerf))).toThrowError(
      /"settings\.kerf"/,
    );

    const negativeKerf = makeValidProject();
    negativeKerf.settings.kerf = -0.125;
    expect(() => parseProjectFile(JSON.stringify(negativeKerf))).toThrowError(
      /"settings\.kerf"/,
    );

    const badUnits = {
      ...makeValidProject(),
      settings: { ...makeValidProject().settings, units: 'metric' },
    };
    expect(() => parseProjectFile(JSON.stringify(badUnits))).toThrowError(
      /"settings\.units"/,
    );
  });

  it('rejects NaN, Infinity, null, and wrong-length position/quaternion tuples', () => {
    const withNaNPosition = makeValidProject();
    withNaNPosition.assembly.instances[0].position = [Number.NaN, 0, 0];

    // Direct validation rejects NaN
    expect(() => validateProjectFile(withNaNPosition)).toThrowError(
      /position.*3-tuple of finite numbers/i,
    );
    // serializeProject refuses to silently write NaN as null
    expect(() => serializeProject(withNaNPosition)).toThrowError(
      ProjectValidationError,
    );
    // JSON.stringify turns NaN into null, which parseProjectFile rejects
    expect(() =>
      parseProjectFile(JSON.stringify(withNaNPosition)),
    ).toThrowError(/position.*3-tuple of finite numbers/i);
    // Raw non-standard JSON literal NaN is rejected as malformed JSON
    expect(() =>
      parseProjectFile(
        serializeProject(makeValidProject()).replace('28.25', 'NaN'),
      ),
    ).toThrowError(ProjectValidationError);

    const withInfinity = makeValidProject();
    withInfinity.assembly.instances[0].position = [0, Number.POSITIVE_INFINITY, 0];
    expect(() => validateProjectFile(withInfinity)).toThrowError(
      /position.*3-tuple of finite numbers/i,
    );

    const badPosLength = makeValidProject() as unknown as {
      assembly: { instances: Array<{ position: number[] }> };
    };
    badPosLength.assembly.instances[0].position = [0, 1];
    expect(() => parseProjectFile(JSON.stringify(badPosLength))).toThrowError(
      /position.*3-tuple of finite numbers/i,
    );

    const zeroQuat = makeValidProject();
    zeroQuat.assembly.instances[0].quaternion = [0, 0, 0, 0];
    expect(() => parseProjectFile(JSON.stringify(zeroQuat))).toThrowError(
      /non-zero quaternion/i,
    );

    const badQuatLength = makeValidProject() as unknown as {
      assembly: { instances: Array<{ quaternion: number[] }> };
    };
    badQuatLength.assembly.instances[0].quaternion = [0, 0, 1];
    expect(() => parseProjectFile(JSON.stringify(badQuatLength))).toThrowError(
      /quaternion.*4-tuple of finite numbers/i,
    );
  });

  it('rejects non-string cutScript and non-array assembly.instances', () => {
    const badScript = { ...makeValidProject(), cutScript: 42 };
    expect(() => parseProjectFile(JSON.stringify(badScript))).toThrowError(
      /"cutScript"/,
    );

    const badInstances = {
      ...makeValidProject(),
      assembly: { instances: {} },
    };
    expect(() => parseProjectFile(JSON.stringify(badInstances))).toThrowError(
      /"assembly\.instances"/,
    );
  });

  it('remains 100% backwards-compatible with legacy projects omitting drawing, and round-trips projects WITH drawing', () => {
    // Legacy project without drawing field
    const legacy = makeValidProject();
    expect(legacy.drawing).toBeUndefined();
    const parsedLegacy = parseProjectFile(serializeProject(legacy));
    expect(parsedLegacy.drawing).toBeUndefined();
    expect(parsedLegacy).toEqual(legacy);

    // Project with full 2D drawing document
    const withDrawing: ProjectFile = {
      ...makeValidProject(),
      drawing: {
        points: [
          { id: 'pt-1', x: 0, y: 0 },
          { id: 'pt-2', x: 12, y: 0 },
          { id: 'pt-3', x: 6, y: 8 },
        ],
        lines: [
          { id: 'ln-1', p1Id: 'pt-1', p2Id: 'pt-2' },
          { id: 'ln-2', p1Id: 'pt-1', p2Id: 'pt-3', construction: true },
        ],
        circles: [
          { id: 'ci-1', centerId: 'pt-3', radius: 2.5, construction: false },
        ],
        texts: [{ id: 'tx-1', x: 3, y: 4, text: 'Sawhorse profile' }],
        constraints: [
          { id: 'cn-1', kind: 'fix', entityIds: ['pt-1'], x: 0, y: 0 },
          {
            id: 'cn-2',
            kind: 'length',
            entityIds: ['ln-1'],
            value: 12,
            labelOffset: { dx: 0.5, dy: -1.25 },
          },
          {
            id: 'cn-3',
            kind: 'radius',
            entityIds: ['ci-1'],
            value: 2.5,
            driven: true,
          },
          {
            id: 'cn-4',
            kind: 'collinear',
            entityIds: ['ln-1', 'ln-2'],
            labelOffset: { dx: -8, dy: 12 },
          },
          {
            id: 'cn-5',
            kind: 'midpoint',
            entityIds: ['pt-3', 'ln-1'],
            labelOffset: { dx: 4, dy: -6 },
          },
        ],
        gridSnap: { enabled: true, step: 0.25 },
      },
    };

    const json = serializeProject(withDrawing);
    const parsedWithDrawing = parseProjectFile(json);
    expect(parsedWithDrawing).toEqual(withDrawing);
    expect(parsedWithDrawing.drawing).not.toBe(withDrawing.drawing);
    expect(parsedWithDrawing.drawing!.points[0]).not.toBe(
      withDrawing.drawing!.points[0],
    );
  });

  it('rejects invalid drawing fields (non-finite coords, non-positive radius, invalid constraint kind, dangling refs)', () => {
    const baseWithDrawing = (): ProjectFile => ({
      ...makeValidProject(),
      drawing: {
        points: [
          { id: 'pt-1', x: 0, y: 0 },
          { id: 'pt-2', x: 10, y: 0 },
        ],
        lines: [{ id: 'ln-1', p1Id: 'pt-1', p2Id: 'pt-2' }],
        circles: [{ id: 'ci-1', centerId: 'pt-1', radius: 3 }],
        texts: [{ id: 'tx-1', x: 1, y: 2, text: 'Note' }],
        constraints: [
          { id: 'cn-1', kind: 'length', entityIds: ['ln-1'], value: 10 },
        ],
        gridSnap: { enabled: true, step: 0.125 },
      },
    });

    const badPoint = baseWithDrawing();
    badPoint.drawing!.points[0].x = Number.NaN;
    expect(() => validateProjectFile(badPoint)).toThrowError(
      /drawing\.points\[0\].*finite/i,
    );

    const badRadius = baseWithDrawing();
    badRadius.drawing!.circles[0].radius = 0;
    expect(() => validateProjectFile(badRadius)).toThrowError(
      /drawing\.circles\[0\]\.radius.*positive finite/i,
    );

    const badLineRef = baseWithDrawing();
    badLineRef.drawing!.lines[0].p2Id = 'pt-missing';
    expect(() => validateProjectFile(badLineRef)).toThrowError(
      /drawing\.lines\[0\]\.p2Id/i,
    );

    const badConstraintKind = baseWithDrawing();
    (badConstraintKind.drawing!.constraints[0] as { kind: string }).kind =
      'tangent-bogus';
    expect(() => validateProjectFile(badConstraintKind)).toThrowError(
      /drawing\.constraints\[0\]\.kind/i,
    );

    const badConstraintRef = baseWithDrawing();
    badConstraintRef.drawing!.constraints[0].entityIds = ['ln-missing'];
    expect(() => validateProjectFile(badConstraintRef)).toThrowError(
      /drawing\.constraints\[0\]\.entityIds/i,
    );
  });
});

describe('File System Access API integration and fallbacks', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }

    if (originalDocument === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      Object.defineProperty(globalThis, 'document', {
        value: originalDocument,
        configurable: true,
        writable: true,
      });
    }

    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  function setMockWindow(mockWindow: Record<string, unknown>) {
    Object.defineProperty(globalThis, 'window', {
      value: mockWindow,
      configurable: true,
      writable: true,
    });
  }

  it('detects File System Access API support accurately', () => {
    delete (globalThis as Record<string, unknown>).window;
    expect(isFileSystemAccessSupported()).toBe(false);

    setMockWindow({ showOpenFilePicker: vi.fn() });
    expect(isFileSystemAccessSupported()).toBe(false);

    setMockWindow({
      showOpenFilePicker: vi.fn(),
      showSaveFilePicker: vi.fn(),
    });
    expect(isFileSystemAccessSupported()).toBe(true);
  });

  it('openProjectFromDisk passes ONLY [".json"] in accept and loads valid project', async () => {
    const project = makeValidProject();
    const mock = makeMockHandle(
      'sawhorse.knifeline.json',
      serializeProject(project),
    );
    const showOpenFilePicker = vi.fn(
      async (_options?: OpenFilePickerOptions) => [mock.handle],
    );
    const showSaveFilePicker = vi.fn();

    setMockWindow({ showOpenFilePicker, showSaveFilePicker });

    const result = await openProjectFromDisk();

    expect(showOpenFilePicker).toHaveBeenCalledTimes(1);
    const passedOptions = showOpenFilePicker.mock.calls[0][0];
    expect(passedOptions?.types).toEqual([
      {
        description: 'Knifeline Project',
        accept: { 'application/json': ['.json'] },
      },
    ]);
    expect(passedOptions?.types?.[0].accept['application/json']).toEqual([
      '.json',
    ]);

    expect(result).toEqual({
      project,
      fileName: 'sawhorse.knifeline.json',
      handle: mock.handle,
    });
  });

  it('openProjectFromDisk returns null on AbortError', async () => {
    const showOpenFilePicker = vi.fn(async () => {
      throw makeAbortError();
    });
    setMockWindow({
      showOpenFilePicker,
      showSaveFilePicker: vi.fn(),
    });

    await expect(openProjectFromDisk()).resolves.toBeNull();
  });

  it('saveProjectToDisk calls showSaveFilePicker with slug suggestedName and ONLY [".json"] in accept', async () => {
    const project = makeValidProject();
    project.name = 'Shop Sawhorse #1';
    const mock = makeMockHandle('shop-sawhorse-1.knifeline.json');
    const showSaveFilePicker = vi.fn(
      async (_options?: SaveFilePickerOptions) => mock.handle,
    );

    setMockWindow({
      showOpenFilePicker: vi.fn(),
      showSaveFilePicker,
    });

    const result = await saveProjectToDisk(project, null);

    expect(showSaveFilePicker).toHaveBeenCalledTimes(1);
    const passedOptions = showSaveFilePicker.mock.calls[0][0];
    expect(passedOptions?.suggestedName).toBe('shop-sawhorse-1.knifeline.json');
    expect(passedOptions?.types).toEqual([
      {
        description: 'Knifeline Project',
        accept: { 'application/json': ['.json'] },
      },
    ]);
    expect(passedOptions?.types?.[0].accept['application/json']).toEqual([
      '.json',
    ]);

    expect(mock.createWritable).toHaveBeenCalledTimes(1);
    expect(mock.write).toHaveBeenCalledWith(serializeProject(project));
    expect(mock.close).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      fileName: 'shop-sawhorse-1.knifeline.json',
      handle: mock.handle,
    });
  });

  it('saveProjectToDisk returns null when showSaveFilePicker throws AbortError', async () => {
    const showSaveFilePicker = vi.fn(async () => {
      throw makeAbortError();
    });
    setMockWindow({
      showOpenFilePicker: vi.fn(),
      showSaveFilePicker,
    });

    await expect(
      saveProjectToDisk(makeValidProject(), null),
    ).resolves.toBeNull();
  });

  it('saveProjectToDisk writes in-place to existingHandle without re-prompting', async () => {
    const project = makeValidProject();
    const existing = makeMockHandle('sawhorse.knifeline.json');
    const showSaveFilePicker = vi.fn();

    setMockWindow({
      showOpenFilePicker: vi.fn(),
      showSaveFilePicker,
    });

    const result = await saveProjectToDisk(project, existing.handle);

    expect(showSaveFilePicker).not.toHaveBeenCalled();
    expect(existing.createWritable).toHaveBeenCalledTimes(1);
    expect(existing.write).toHaveBeenCalledWith(serializeProject(project));
    expect(existing.close).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      fileName: 'sawhorse.knifeline.json',
      handle: existing.handle,
    });
  });

  it('saveProjectToDisk prompts showSaveFilePicker when forceSaveAs is true', async () => {
    const project = makeValidProject();
    const existing = makeMockHandle('old.knifeline.json');
    const fresh = makeMockHandle('new.knifeline.json');
    const showSaveFilePicker = vi.fn(async () => fresh.handle);

    setMockWindow({
      showOpenFilePicker: vi.fn(),
      showSaveFilePicker,
    });

    const result = await saveProjectToDisk(project, existing.handle, true);

    expect(showSaveFilePicker).toHaveBeenCalledTimes(1);
    expect(existing.createWritable).not.toHaveBeenCalled();
    expect(fresh.createWritable).toHaveBeenCalledTimes(1);
    expect(fresh.write).toHaveBeenCalledWith(serializeProject(project));
    expect(result).toEqual({
      fileName: 'new.knifeline.json',
      handle: fresh.handle,
    });
  });

  it('falls back to <input type="file" accept=".json"> when FS Access is unavailable', async () => {
    const project = makeValidProject();
    setMockWindow({});

    const listeners: Record<string, Array<() => void>> = {};
    const mockInput = {
      type: '',
      accept: '',
      style: { display: '' },
      files: null as Array<{ name: string; text: () => Promise<string> }> | null,
      parentNode: null as { removeChild: (el: unknown) => void } | null,
      addEventListener: vi.fn((event: string, cb: () => void) => {
        listeners[event] ??= [];
        listeners[event].push(cb);
      }),
      removeEventListener: vi.fn(),
      click: vi.fn(() => {
        mockInput.files = [
          {
            name: 'fallback.knifeline.json',
            text: async () => serializeProject(project),
          },
        ];
        for (const cb of listeners.change ?? []) {
          cb();
        }
      }),
    };

    const removeChild = vi.fn();
    const appendChild = vi.fn((el: typeof mockInput) => {
      el.parentNode = { removeChild };
    });

    Object.defineProperty(globalThis, 'document', {
      value: {
        createElement: vi.fn(() => mockInput),
        body: { appendChild },
      },
      configurable: true,
      writable: true,
    });

    const result = await openProjectFromDisk();

    expect(mockInput.type).toBe('file');
    expect(mockInput.accept).toBe('.json');
    expect(mockInput.click).toHaveBeenCalledTimes(1);
    expect(removeChild).toHaveBeenCalledWith(mockInput);
    expect(result).toEqual({
      project,
      fileName: 'fallback.knifeline.json',
      handle: null,
    });
  });

  it('falls back to <input type="file" accept=".json"> and returns null on cancel', async () => {
    setMockWindow({});

    const listeners: Record<string, Array<() => void>> = {};
    const mockInput = {
      type: '',
      accept: '',
      style: { display: '' },
      files: null,
      parentNode: null as { removeChild: (el: unknown) => void } | null,
      addEventListener: vi.fn((event: string, cb: () => void) => {
        listeners[event] ??= [];
        listeners[event].push(cb);
      }),
      removeEventListener: vi.fn(),
      click: vi.fn(() => {
        for (const cb of listeners.cancel ?? []) {
          cb();
        }
      }),
    };

    const removeChild = vi.fn();
    const appendChild = vi.fn((el: typeof mockInput) => {
      el.parentNode = { removeChild };
    });

    Object.defineProperty(globalThis, 'document', {
      value: {
        createElement: vi.fn(() => mockInput),
        body: { appendChild },
      },
      configurable: true,
      writable: true,
    });

    await expect(openProjectFromDisk()).resolves.toBeNull();
    expect(removeChild).toHaveBeenCalledWith(mockInput);
  });

  it('aborts writable stream and rethrows when writing to handle fails', async () => {
    const project = makeValidProject();
    const existing = makeMockHandle('sawhorse.knifeline.json');
    existing.write.mockRejectedValueOnce(new Error('Disk full'));

    setMockWindow({
      showOpenFilePicker: vi.fn(),
      showSaveFilePicker: vi.fn(),
    });

    await expect(
      saveProjectToDisk(project, existing.handle),
    ).rejects.toThrowError('Disk full');
    expect(existing.abort).toHaveBeenCalledTimes(1);
    expect(existing.close).not.toHaveBeenCalled();
  });

  it('falls back to Blob download when FS Access is unavailable', async () => {
    vi.useFakeTimers();
    try {
      const project = makeValidProject();
      setMockWindow({});

      const createObjectURL = vi.fn(
        (_obj: Blob | MediaSource) => 'blob:mock-knifeline',
      );
      const revokeObjectURL = vi.fn((_url: string) => {});
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;

      const mockAnchor = {
        href: '',
        download: '',
        style: { display: '' },
        parentNode: null as { removeChild: (el: unknown) => void } | null,
        click: vi.fn(),
      };
      const removeChild = vi.fn();
      const appendChild = vi.fn((el: typeof mockAnchor) => {
        el.parentNode = { removeChild };
      });

      Object.defineProperty(globalThis, 'document', {
        value: {
          createElement: vi.fn(() => mockAnchor),
          body: { appendChild },
        },
        configurable: true,
        writable: true,
      });

      const result = await saveProjectToDisk(project, null);

      expect(createObjectURL).toHaveBeenCalledTimes(1);
      const blobArg = createObjectURL.mock.calls[0][0];
      expect(blobArg).toBeInstanceOf(Blob);
      expect(await (blobArg as Blob).text()).toBe(serializeProject(project));
      expect(mockAnchor.href).toBe('blob:mock-knifeline');
      expect(mockAnchor.download).toBe('sawhorse.knifeline.json');
      expect(mockAnchor.click).toHaveBeenCalledTimes(1);
      expect(removeChild).toHaveBeenCalledWith(mockAnchor);
      expect(result).toEqual({
        fileName: 'sawhorse.knifeline.json',
        handle: null,
      });

      vi.runAllTimers();
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-knifeline');
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves and validates optional DrawingConstraint.name across serialize/parse round-trips', () => {
    const project = makeValidProject();
    project.drawing = {
      points: [
        { id: 'p1', x: 0, y: 0 },
        { id: 'p2', x: 32, y: 0 },
        { id: 'p3', x: 32, y: 20 },
      ],
      lines: [
        { id: 'l1', p1Id: 'p1', p2Id: 'p2' },
        { id: 'l2', p1Id: 'p2', p2Id: 'p3' },
      ],
      circles: [],
      texts: [],
      constraints: [
        { id: 'c1', kind: 'length', entityIds: ['l1'], value: 32, name: 'L1', driven: true },
        { id: 'c2', kind: 'angle', entityIds: ['l1', 'l2'], value: 90, name: 'A1' },
        { id: 'c3', kind: 'horizontal', entityIds: ['l1'] },
      ],
      gridSnap: { enabled: true, step: 0.125 },
    };

    const json = serializeProject(project);
    const parsed = parseProjectFile(json);
    expect(parsed.drawing?.constraints[0].name).toBe('L1');
    expect(parsed.drawing?.constraints[0].driven).toBe(true);
    expect(parsed.drawing?.constraints[1].name).toBe('A1');
    expect(parsed.drawing?.constraints[2].name).toBeUndefined();

    // Reject non-string constraint.name
    const badType = JSON.parse(json);
    badType.drawing.constraints[0].name = 42;
    expect(() => validateProjectFile(badType)).toThrow(ProjectValidationError);

    // Reject invalid identifier syntax in constraint.name
    const badIdent = JSON.parse(json);
    badIdent.drawing.constraints[0].name = 'bad name!';
    expect(() => validateProjectFile(badIdent)).toThrow(ProjectValidationError);

    // Empty/whitespace constraint.name is normalized away (omitted)
    const emptyName = JSON.parse(json);
    emptyName.drawing.constraints[0].name = '   ';
    const validatedEmpty = validateProjectFile(emptyName);
    expect(validatedEmpty.drawing?.constraints[0].name).toBeUndefined();
  });

  it('round-trips optional assembly.constraints cleanly and rejects malformed constraints', () => {
    // Legacy project omitting assembly.constraints stays backwards-compatible
    const legacy = makeValidProject();
    expect(legacy.assembly.constraints).toBeUndefined();
    const parsedLegacy = parseProjectFile(serializeProject(legacy));
    expect(parsedLegacy.assembly.constraints).toBeUndefined();
    expect(parsedLegacy).toEqual(legacy);

    // Project with face and edge assembly constraints
    const withConstraints: ProjectFile = {
      ...makeValidProject(),
      assembly: {
        instances: [
          ...makeValidProject().assembly.instances,
          {
            id: 'inst-2',
            label: 'leg #1',
            partId: 'leg',
            position: [15, 14, 0],
            quaternion: [0, 0, 0, 1],
          },
        ],
        constraints: [
          {
            id: 'ac-1',
            kind: 'mate',
            source: {
              instanceId: 'inst-2',
              faceId: 'face-0',
              origin: 'cut',
              localNormal: [-1, 0, 0],
              localCentroid: [-16, 0, 0],
              localNormalizedCentroid: [-1, 0, 0],
            },
            target: {
              instanceId: 'inst-1',
              origin: 'stock',
              localNormal: [1, 0, 0],
              localCentroid: [15, 0, 0],
            },
          },
          {
            id: 'ac-2',
            kind: 'flush',
            source: {
              instanceId: 'inst-2',
              origin: 'stock',
              localNormal: [0, 1, 0],
              localCentroid: [0, 0.75, 0],
              localNormalizedCentroid: [0, 1, 0],
            },
            target: {
              instanceId: 'inst-1',
              origin: 'stock',
              localNormal: [0, 1, 0],
              localCentroid: [0, 0.75, 0],
              localNormalizedCentroid: [0, 1, 0],
            },
          },
          {
            id: 'ac-3',
            kind: 'mate-edge',
            source: {
              instanceId: 'inst-2',
              localStart: [-16, 0.75, 1.75],
              localEnd: [16, 0.75, 1.75],
              localMidpoint: [0, 0.75, 1.75],
              localNormalizedMidpoint: [0, 1, 1],
            },
            target: {
              instanceId: 'inst-1',
              localStart: [-15, 0.75, -1.75],
              localEnd: [15, 0.75, -1.75],
              localMidpoint: [0, 0.75, -1.75],
              localNormalizedMidpoint: [0, 1, -1],
            },
          },
        ],
      },
    };

    const json = serializeProject(withConstraints);
    const parsed = parseProjectFile(json);
    expect(parsed).toEqual(withConstraints);
    expect(parsed.assembly.constraints).not.toBe(
      withConstraints.assembly.constraints,
    );
    const parsedFirst = parsed.assembly.constraints![0];
    const origFirst = withConstraints.assembly.constraints![0];
    if (parsedFirst.kind !== 'fix' && origFirst.kind !== 'fix') {
      expect(parsedFirst.source).not.toBe(origFirst.source);
    }

    // Reject non-array assembly.constraints
    const notArray = JSON.parse(json);
    notArray.assembly.constraints = {};
    expect(() => validateProjectFile(notArray)).toThrowError(
      /"assembly\.constraints"/,
    );

    // Reject invalid kind
    const badKind = JSON.parse(json);
    badKind.assembly.constraints[0].kind = 'weld';
    expect(() => validateProjectFile(badKind)).toThrowError(
      /assembly\.constraints\[0\]\.kind/,
    );

    // Reject zero localNormal
    const zeroNormal = JSON.parse(json);
    zeroNormal.assembly.constraints[0].source.localNormal = [0, 0, 0];
    expect(() => validateProjectFile(zeroNormal)).toThrowError(
      /localNormal.*non-zero/i,
    );

    // Reject invalid origin
    const badOrigin = JSON.parse(json);
    badOrigin.assembly.constraints[0].source.origin = 'milled';
    expect(() => validateProjectFile(badOrigin)).toThrowError(
      /origin.*stock.*cut/i,
    );

    // Reject non-finite edge tuple
    const badEdge = JSON.parse(json);
    badEdge.assembly.constraints[2].target.localEnd = [15, null, -1.75];
    expect(() => validateProjectFile(badEdge)).toThrowError(
      /localEnd.*3-tuple of finite numbers/i,
    );
  });

  it('round-trips optional drawing.regionDepths cleanly and rejects malformed entries', () => {
    const project = makeValidProject();
    project.drawing = {
      points: [
        { id: 'p1', x: 0, y: 0 },
        { id: 'p2', x: 10, y: 0 },
        { id: 'p3', x: 10, y: 4 },
        { id: 'p4', x: 0, y: 4 },
      ],
      lines: [
        { id: 'l1', p1Id: 'p1', p2Id: 'p2' },
        { id: 'l2', p1Id: 'p2', p2Id: 'p3' },
        { id: 'l3', p1Id: 'p3', p2Id: 'p4' },
        { id: 'l4', p1Id: 'p4', p2Id: 'p1' },
      ],
      circles: [],
      texts: [],
      constraints: [],
      gridSnap: { enabled: true, step: 0.125 },
    };

    // Backwards-compatible when regionDepths is omitted
    const parsedWithout = parseProjectFile(serializeProject(project));
    expect(parsedWithout.drawing?.regionDepths).toBeUndefined();

    // Round-trip partial depth (numeric + varName) and 'through'
    project.drawing.regionDepths = [
      {
        id: 'rd-1',
        edgeIds: ['l1', 'l2', 'l3', 'l4'],
        depth: 0.375,
        varName: 'dado_d',
      },
      {
        id: 'rd-2',
        edgeIds: ['l1', 'l2', 'l3', 'l4'],
        depth: 'through',
      },
    ];
    const json = serializeProject(project);
    const parsedWith = parseProjectFile(json);
    expect(parsedWith.drawing?.regionDepths).toEqual(project.drawing.regionDepths);
    expect(parsedWith.drawing?.regionDepths).not.toBe(project.drawing.regionDepths);

    // Reject non-array regionDepths
    const notArray = JSON.parse(json);
    notArray.drawing.regionDepths = {};
    expect(() => validateProjectFile(notArray)).toThrowError(
      /"drawing\.regionDepths"/,
    );

    // Reject unknown line ID in edgeIds
    const badEdgeId = JSON.parse(json);
    badEdgeId.drawing.regionDepths[0].edgeIds = ['l1', 'missing_line'];
    expect(() => validateProjectFile(badEdgeId)).toThrowError(
      /drawing\.regionDepths\[0\]\.edgeIds/,
    );

    // Reject non-positive depth
    const badDepth = JSON.parse(json);
    badDepth.drawing.regionDepths[0].depth = 0;
    expect(() => validateProjectFile(badDepth)).toThrowError(
      /drawing\.regionDepths\[0\]\.depth/,
    );

    // Reject invalid string depth
    const badDepthStr = JSON.parse(json);
    badDepthStr.drawing.regionDepths[0].depth = 'half';
    expect(() => validateProjectFile(badDepthStr)).toThrowError(
      /drawing\.regionDepths\[0\]\.depth/,
    );

    // Reject invalid varName identifier
    const badVarName = JSON.parse(json);
    badVarName.drawing.regionDepths[0].varName = '123bad';
    expect(() => validateProjectFile(badVarName)).toThrowError(
      /drawing\.regionDepths\[0\]\.varName/,
    );
  });

  it('round-trips optional settings.mutedLintRules cleanly and rejects malformed values', () => {
    const base = makeValidProject();
    const baseParsed = parseProjectFile(serializeProject(base));
    expect(baseParsed.settings.mutedLintRules).toBeUndefined();

    const withMuted = makeValidProject();
    withMuted.settings.mutedLintRules = [
      'miter-exceeds-saw-stop',
      'thin-rip-sliver',
      'miter-exceeds-saw-stop',
    ];
    const json = serializeProject(withMuted);
    const parsed = parseProjectFile(json);
    expect(parsed.settings.mutedLintRules).toEqual([
      'miter-exceeds-saw-stop',
      'thin-rip-sliver',
    ]);

    const notArray = JSON.parse(json);
    notArray.settings.mutedLintRules = 'miter-exceeds-saw-stop';
    expect(() => validateProjectFile(notArray)).toThrowError(
      /"settings\.mutedLintRules"/,
    );

    const emptyItem = JSON.parse(json);
    emptyItem.settings.mutedLintRules = ['miter-exceeds-saw-stop', '   '];
    expect(() => validateProjectFile(emptyItem)).toThrowError(
      /settings\.mutedLintRules\[1\]/,
    );
  });

  it('round-trips optional AssemblyConstraint.parallelMode and rejects invalid values', () => {
    const project = makeValidProject();
    project.assembly.instances.push({
      id: 'inst-2',
      label: 'leg #1',
      partId: 'leg',
      position: [15, 14, 0],
      quaternion: [0, 0, 0, 1],
    });
    project.assembly.constraints = [
      {
        id: 'ac-par-1',
        kind: 'parallel',
        source: {
          instanceId: 'inst-2',
          origin: 'stock',
          localNormal: [0, 1, 0],
          localCentroid: [0, 0.75, 0],
        },
        target: {
          instanceId: 'inst-1',
          origin: 'stock',
          localNormal: [0, 1, 0],
          localCentroid: [0, 0.75, 0],
        },
        parallelMode: 'codirectional',
      },
    ];

    const json = serializeProject(project);
    const parsed = parseProjectFile(json);
    expect(parsed.assembly.constraints?.[0].kind).toBe('parallel');
    if (parsed.assembly.constraints?.[0].kind === 'parallel') {
      expect(parsed.assembly.constraints[0].parallelMode).toBe('codirectional');
    }

    const badMode = JSON.parse(json);
    badMode.assembly.constraints[0].parallelMode = 'nearest';
    expect(() => validateProjectFile(badMode)).toThrowError(
      /assembly\.constraints\[0\]\.parallelMode/,
    );
  });

  it('round-trips assembly fix constraints and rejects malformed fix entries', () => {
    const project = makeValidProject();
    project.assembly.constraints = [
      {
        id: 'ac-fix-1',
        kind: 'fix',
        instanceId: 'inst-1',
      },
    ];

    const json = serializeProject(project);
    const parsed = parseProjectFile(json);
    expect(parsed).toEqual(project);
    expect(parsed.assembly.constraints).toEqual([
      {
        id: 'ac-fix-1',
        kind: 'fix',
        instanceId: 'inst-1',
      },
    ]);
    expect(parsed.assembly.constraints![0]).not.toBe(
      project.assembly.constraints[0],
    );

    // Reject empty/whitespace instanceId on fix constraint
    const emptyId = JSON.parse(json);
    emptyId.assembly.constraints[0].instanceId = '   ';
    expect(() => validateProjectFile(emptyId)).toThrowError(
      /assembly\.constraints\[0\]\.instanceId/,
    );

    // Reject missing instanceId on fix constraint
    const missingId = JSON.parse(json);
    delete missingId.assembly.constraints[0].instanceId;
    expect(() => validateProjectFile(missingId)).toThrowError(
      /assembly\.constraints\[0\]\.instanceId/,
    );
  });

  it('validates, normalizes, clamps, and round-trips instance facePaints cleanly', () => {
    const project = makeValidProject();
    project.assembly.instances[0].facePaints = {
      'face-0': { color: '#26466D', translucency: 0 },
      'face-1': { color: '#5c3a21', translucency: 0.55 },
      'face-clamped-hi': { color: '#abcdef', translucency: 1.5 },
      'face-clamped-lo': { color: '#112233', translucency: -0.25 },
    };

    const json = serializeProject(project);
    const parsed = parseProjectFile(json);
    expect(parsed.assembly.instances[0].facePaints).toEqual({
      'face-0': { color: '#26466d', translucency: 0 },
      'face-1': { color: '#5c3a21', translucency: 0.55 },
      'face-clamped-hi': { color: '#abcdef', translucency: 1 },
      'face-clamped-lo': { color: '#112233', translucency: 0 },
    });

    // Empty facePaints map is omitted cleanly
    const withEmpty = makeValidProject();
    withEmpty.assembly.instances[0].facePaints = {};
    const parsedEmpty = parseProjectFile(serializeProject(withEmpty));
    expect(parsedEmpty.assembly.instances[0].facePaints).toBeUndefined();

    // Rejects invalid hex color
    const badHex = JSON.parse(json);
    badHex.assembly.instances[0].facePaints['face-0'].color = 'navy';
    expect(() => validateProjectFile(badHex)).toThrowError(/facePaints.*color/);

    // Rejects non-finite translucency
    const badTrans = JSON.parse(json);
    badTrans.assembly.instances[0].facePaints['face-0'].translucency = 'half';
    expect(() => validateProjectFile(badTrans)).toThrowError(
      /facePaints.*translucency/,
    );

    // Rejects non-object facePaints
    const badMap = JSON.parse(json);
    badMap.assembly.instances[0].facePaints = ['#26466d'];
    expect(() => validateProjectFile(badMap)).toThrowError(/facePaints/);
  });
});
