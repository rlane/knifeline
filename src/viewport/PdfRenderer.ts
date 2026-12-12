/**
 * Singleton Offscreen 4-View PDF Renderer (Section 7.1 of docs/design-doc.md).
 *
 * Maintains ONE lazy offscreen THREE.WebGLRenderer so repeated Cut List previews
 * and PDF exports never hit Chrome's 8–16 WebGL context limit. Renders crisp
 * print-ready Isometric, Front (+Z), Side (+X), and Top (+Y, up -Z) views with:
 * - Pure white #FFFFFF background
 * - Warm pine (#E8C69B) shaded fill on Isometric, bright architectural (#FAF8F5)
 *   fill on orthographic views, both with polygonOffset to prevent z-fighting
 * - Screen-space 2px #1E293B outlines via Three.js LineSegments2 / LineMaterial
 * - Exact 8-corner view-space Box3 framing (preventing isometric corner clipping)
 * - Unified orthographic scale across Front, Side, and Top (with 15% margin)
 * - Exact normalized [minU, maxU, minV, maxV] screen-space bounds for jsPDF arrows
 */

import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { ConvexPart, PartInstance } from '../types.ts';
import {
  buildPartEdgesGeometry,
  buildPartGeometry,
  buildPartGeometryWithPaints,
} from '../geometry/meshBuilder.ts';
import {
  BIRCH_PLYWOOD_PDF_ISO_HEX,
  createBirchPlywoodTexture,
  WoodPaintMaterialCache,
} from './woodTexture.ts';

export type PdfViewName = 'isometric' | 'front' | 'side' | 'top';

export interface ProjectedBounds {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
}

export interface CapturedView {
  view: PdfViewName;
  dataUrl: string;
  widthPx: number;
  heightPx: number;
  projectedBounds: ProjectedBounds;
}

export interface CapturedAssemblyViews {
  views: Record<PdfViewName, CapturedView>;
  overallSize: {
    length: number;
    width: number;
    height: number;
  };
}

export interface CaptureOptions {
  /** Output image width in pixels (default 900) */
  widthPx?: number;
  /** Output image height in pixels (default 675) */
  heightPx?: number;
}

const DEFAULT_WIDTH_PX = 900;
const DEFAULT_HEIGHT_PX = 675;
/** 15% margin on each side around the 8-corner projected bounding box */
const FRAMING_MARGIN_FACTOR = 1.3;
const EDGE_THRESHOLD_DEG = 15;
const OUTLINE_COLOR = 0x1e293b;
const OUTLINE_LINEWIDTH_PX = 2;
const ISO_FILL_COLOR = 0xe8c69b;
const ORTHO_FILL_COLOR = 0xfaf8f5;

interface ViewSpec {
  name: PdfViewName;
  direction: THREE.Vector3;
  up: THREE.Vector3;
}

const VIEW_SPECS: readonly ViewSpec[] = [
  {
    name: 'isometric',
    direction: new THREE.Vector3(1, 1, 1).normalize(),
    up: new THREE.Vector3(0, 1, 0),
  },
  {
    name: 'front',
    direction: new THREE.Vector3(0, 0, 1),
    up: new THREE.Vector3(0, 1, 0),
  },
  {
    name: 'side',
    direction: new THREE.Vector3(1, 0, 0),
    up: new THREE.Vector3(0, 1, 0),
  },
  {
    name: 'top',
    direction: new THREE.Vector3(0, 1, 0),
    up: new THREE.Vector3(0, 0, -1),
  },
];

let singletonRenderer: THREE.WebGLRenderer | null = null;

function getSingletonRenderer(widthPx: number, heightPx: number): THREE.WebGLRenderer {
  if (singletonRenderer) {
    const gl = singletonRenderer.getContext();
    if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) {
      singletonRenderer.dispose();
      singletonRenderer = null;
    }
  }

  if (!singletonRenderer) {
    singletonRenderer = new THREE.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
      alpha: false,
    });
    singletonRenderer.setPixelRatio(1);
    singletonRenderer.outputColorSpace = THREE.SRGBColorSpace;
  }

  singletonRenderer.setSize(widthPx, heightPx, false);
  singletonRenderer.setClearColor(0xffffff, 1);
  return singletonRenderer;
}

/**
 * Dispose the lazy singleton offscreen WebGLRenderer and release its WebGL context.
 */
export function disposePdfRenderer(): void {
  if (singletonRenderer) {
    singletonRenderer.dispose();
    singletonRenderer = null;
  }
}

interface ViewSpaceExtents {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  spanU: number;
  spanV: number;
  midU: number;
  midV: number;
}

function getBoxCorners(box: THREE.Box3): THREE.Vector3[] {
  const { min, max } = box;
  return [
    new THREE.Vector3(min.x, min.y, min.z),
    new THREE.Vector3(min.x, min.y, max.z),
    new THREE.Vector3(min.x, max.y, min.z),
    new THREE.Vector3(min.x, max.y, max.z),
    new THREE.Vector3(max.x, min.y, min.z),
    new THREE.Vector3(max.x, min.y, max.z),
    new THREE.Vector3(max.x, max.y, min.z),
    new THREE.Vector3(max.x, max.y, max.z),
  ];
}

function buildOrientedCamera(
  center: THREE.Vector3,
  distance: number,
  spec: ViewSpec,
): THREE.OrthographicCamera {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, distance * 4);
  camera.up.copy(spec.up);
  camera.position.copy(center).addScaledVector(spec.direction, distance);
  camera.lookAt(center);
  camera.updateMatrixWorld(true);
  return camera;
}

function computeViewSpaceExtents(
  corners: readonly THREE.Vector3[],
  camera: THREE.OrthographicCamera,
): ViewSpaceExtents {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const tmp = new THREE.Vector3();
  for (let i = 0; i < corners.length; i++) {
    tmp.copy(corners[i]).applyMatrix4(camera.matrixWorldInverse);
    if (tmp.x < minX) minX = tmp.x;
    if (tmp.x > maxX) maxX = tmp.x;
    if (tmp.y < minY) minY = tmp.y;
    if (tmp.y > maxY) maxY = tmp.y;
    if (tmp.z < minZ) minZ = tmp.z;
    if (tmp.z > maxZ) maxZ = tmp.z;
  }

  return {
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
    spanU: Math.max(0, maxX - minX),
    spanV: Math.max(0, maxY - minY),
    midU: 0.5 * (minX + maxX),
    midV: 0.5 * (minY + maxY),
  };
}

function applyOrthoFrustum(
  camera: THREE.OrthographicCamera,
  extents: ViewSpaceExtents,
  frustumWidth: number,
  frustumHeight: number,
  depthPadding: number,
): void {
  camera.left = extents.midU - frustumWidth * 0.5;
  camera.right = extents.midU + frustumWidth * 0.5;
  camera.top = extents.midV + frustumHeight * 0.5;
  camera.bottom = extents.midV - frustumHeight * 0.5;
  // In Three.js camera space, objects in front of the camera have negative Z.
  camera.near = Math.max(0.01, -extents.maxZ - depthPadding);
  camera.far = Math.max(camera.near + 1, -extents.minZ + depthPadding);
  camera.updateProjectionMatrix();
}

function clamp01(v: number): number {
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

function computeProjectedBounds(
  worldPoints: readonly THREE.Vector3[],
  camera: THREE.OrthographicCamera,
): ProjectedBounds {
  if (worldPoints.length === 0) {
    return { minU: 0.5, maxU: 0.5, minV: 0.5, maxV: 0.5 };
  }

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  const ndc = new THREE.Vector3();
  for (let i = 0; i < worldPoints.length; i++) {
    ndc.copy(worldPoints[i]).project(camera);
    const u = (ndc.x + 1) * 0.5;
    const v = (1 - ndc.y) * 0.5;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  return {
    minU: clamp01(minU),
    maxU: clamp01(maxU),
    minV: clamp01(minV),
    maxV: clamp01(maxV),
  };
}

function collectWorldBoundsAndPoints(
  parts: Map<string, ConvexPart>,
  instances: PartInstance[],
): {
  worldBox: THREE.Box3;
  worldPoints: THREE.Vector3[];
  validInstances: Array<{ instance: PartInstance; part: ConvexPart }>;
} {
  const worldBox = new THREE.Box3();
  const worldPoints: THREE.Vector3[] = [];
  const validInstances: Array<{ instance: PartInstance; part: ConvexPart }> = [];

  const matrix = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3(1, 1, 1);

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

    let hasVerts = false;
    for (const face of part.faces) {
      for (const v of face.vertices) {
        const wp = new THREE.Vector3(v.x, v.y, v.z).applyMatrix4(matrix);
        worldBox.expandByPoint(wp);
        worldPoints.push(wp);
        hasVerts = true;
      }
    }

    if (hasVerts) {
      validInstances.push({ instance, part });
    }
  }

  return { worldBox, worldPoints, validInstances };
}

/**
 * Render Isometric, Front (+Z), Side (+X), and Top (+Y, up -Z) snapshots of the
 * assembled woodworking project on a pure white background using the singleton
 * offscreen WebGLRenderer.
 */
export function captureAssemblyViews(
  parts: Map<string, ConvexPart>,
  instances: PartInstance[],
  options?: CaptureOptions,
): CapturedAssemblyViews {
  const widthPx = Math.max(64, Math.round(options?.widthPx ?? DEFAULT_WIDTH_PX));
  const heightPx = Math.max(64, Math.round(options?.heightPx ?? DEFAULT_HEIGHT_PX));
  const aspect = widthPx / heightPx;

  const renderer = getSingletonRenderer(widthPx, heightPx);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xffffff);

  const { worldBox, worldPoints, validInstances } = collectWorldBoundsAndPoints(parts, instances);

  // Empty assembly fast-path: render clean white frames with zero overall dimensions
  if (validInstances.length === 0 || worldBox.isEmpty()) {
    const emptyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    emptyCam.position.set(0, 0, 5);
    emptyCam.lookAt(0, 0, 0);
    renderer.render(scene, emptyCam);
    const blankUrl = renderer.domElement.toDataURL('image/png');
    const emptyBounds: ProjectedBounds = { minU: 0.5, maxU: 0.5, minV: 0.5, maxV: 0.5 };
    const makeEmpty = (view: PdfViewName): CapturedView => ({
      view,
      dataUrl: blankUrl,
      widthPx,
      heightPx,
      projectedBounds: { ...emptyBounds },
    });

    return {
      views: {
        isometric: makeEmpty('isometric'),
        front: makeEmpty('front'),
        side: makeEmpty('side'),
        top: makeEmpty('top'),
      },
      overallSize: { length: 0, width: 0, height: 0 },
    };
  }

  const size = worldBox.getSize(new THREE.Vector3());
  const center = worldBox.getCenter(new THREE.Vector3());
  const diag = Math.max(size.length(), 1);
  const cameraDistance = Math.max(diag * 2.5, 12);
  const depthPadding = Math.max(diag * 0.5, 2);

  const disposableGeometries: THREE.BufferGeometry[] = [];
  const disposableMaterials: THREE.Material[] = [];
  const disposableTextures: THREE.Texture[] = [];
  const isoPaintCache = new WoodPaintMaterialCache({
    shading: 'lambert',
    polygonOffsetFactor: 1.5,
    polygonOffsetUnits: 1.5,
  });
  const orthoPaintCache = new WoodPaintMaterialCache({
    shading: 'basic',
    polygonOffsetFactor: 1.5,
    polygonOffsetUnits: 1.5,
  });

  try {
    const birchTexture = createBirchPlywoodTexture({ repeatX: 0.05, repeatY: 0.05 });
    if (birchTexture) {
      disposableTextures.push(birchTexture);
    }

    const isoFillMaterial = new THREE.MeshLambertMaterial({
      color: ISO_FILL_COLOR,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 1.5,
    });
    const isoPlywoodFillMaterial = new THREE.MeshLambertMaterial({
      color: birchTexture ? 0xfaf3e6 : BIRCH_PLYWOOD_PDF_ISO_HEX,
      map: birchTexture ?? null,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 1.5,
    });
    const orthoFillMaterial = new THREE.MeshBasicMaterial({
      color: ORTHO_FILL_COLOR,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 1.5,
    });
    const lineMaterial = new LineMaterial({
      color: OUTLINE_COLOR,
      linewidth: OUTLINE_LINEWIDTH_PX,
      worldUnits: false,
      resolution: new THREE.Vector2(widthPx, heightPx),
      depthTest: true,
    });
    disposableMaterials.push(
      isoFillMaterial,
      isoPlywoodFillMaterial,
      orthoFillMaterial,
      lineMaterial,
    );

    // Soft bright workshop lighting for the isometric view
    const isoLights = new THREE.Group();
    const ambient = new THREE.AmbientLight(0xffffff, 0.72);
    const keyLight = new THREE.DirectionalLight(0xfff9f0, 0.72);
    keyLight.position.copy(center).add(new THREE.Vector3(1.4, 2.2, 1.6).multiplyScalar(diag));
    const fillLight = new THREE.DirectionalLight(0xeef4ff, 0.28);
    fillLight.position.copy(center).add(new THREE.Vector3(-1.2, 0.6, -1.4).multiplyScalar(diag));
    isoLights.add(ambient, keyLight, fillLight);
    scene.add(isoLights);

    // Cache unpainted mesh + edge geometries per partId within this capture pass
    const geometryCache = new Map<
      string,
      { meshGeo: THREE.BufferGeometry; lineGeo: LineSegmentsGeometry | null }
    >();

    const fillMeshes: Array<{
      mesh: THREE.Mesh;
      isoMaterial: THREE.Material | THREE.Material[];
      orthoMaterial: THREE.Material | THREE.Material[];
    }> = [];

    for (const { instance, part } of validInstances) {
      let cached = geometryCache.get(part.id);
      if (!cached) {
        const { geometry: meshGeo } = buildPartGeometry(part);
        disposableGeometries.push(meshGeo);

        const edgesGeo = buildPartEdgesGeometry(part, EDGE_THRESHOLD_DEG);
        let lineGeo: LineSegmentsGeometry | null = null;
        const posAttr = edgesGeo.getAttribute('position');
        if (posAttr && posAttr.count >= 2) {
          lineGeo = new LineSegmentsGeometry();
          lineGeo.setPositions(posAttr.array as Float32Array);
          disposableGeometries.push(lineGeo);
        }
        edgesGeo.dispose();

        cached = { meshGeo, lineGeo };
        geometryCache.set(part.id, cached);
      }

      const group = new THREE.Group();
      group.position.set(instance.position[0], instance.position[1], instance.position[2]);
      group.quaternion
        .set(
          instance.quaternion[0],
          instance.quaternion[1],
          instance.quaternion[2],
          instance.quaternion[3],
        )
        .normalize();

      const isPlywood = part.stockProfile.material === 'plywood';
      const baseKind = isPlywood ? 'plywood' : 'lumber';
      const baseIsoMat = isPlywood ? isoPlywoodFillMaterial : isoFillMaterial;

      const hasFacePaints =
        instance.facePaints !== undefined &&
        Object.keys(instance.facePaints).length > 0;

      let instanceMeshGeo = cached.meshGeo;
      let isoMaterial: THREE.Material | THREE.Material[] = baseIsoMat;
      let orthoMaterial: THREE.Material | THREE.Material[] = orthoFillMaterial;

      if (hasFacePaints) {
        const built = buildPartGeometryWithPaints(part, instance.facePaints);
        if (built.paintPalette.length > 0) {
          disposableGeometries.push(built.geometry);
          instanceMeshGeo = built.geometry;
          isoMaterial = [
            baseIsoMat,
            ...built.paintPalette.map((p) =>
              isoPaintCache.getMaterial(baseKind, p.color, p.translucency, false),
            ),
          ];
          orthoMaterial = [
            orthoFillMaterial,
            ...built.paintPalette.map((p) =>
              orthoPaintCache.getMaterial(
                baseKind,
                p.color,
                p.translucency,
                false,
              ),
            ),
          ];
        } else {
          built.geometry.dispose();
        }
      }

      const mesh = new THREE.Mesh(instanceMeshGeo, isoMaterial);
      group.add(mesh);
      fillMeshes.push({ mesh, isoMaterial, orthoMaterial });

      if (cached.lineGeo) {
        const outline = new LineSegments2(cached.lineGeo, lineMaterial);
        group.add(outline);
      }

      scene.add(group);
    }

    // Build all 4 cameras & compute exact 8-corner view-space extents
    const boxCorners = getBoxCorners(worldBox);
    const cameras = new Map<PdfViewName, THREE.OrthographicCamera>();
    const extentsMap = new Map<PdfViewName, ViewSpaceExtents>();

    for (const spec of VIEW_SPECS) {
      const cam = buildOrientedCamera(center, cameraDistance, spec);
      const ext = computeViewSpaceExtents(boxCorners, cam);
      cameras.set(spec.name, cam);
      extentsMap.set(spec.name, ext);
    }

    // Compute ONE unified orthographic scale across Front, Side, and Top (with 15% margin)
    const orthoViews: readonly PdfViewName[] = ['front', 'side', 'top'];
    let unifiedOrthoHeight = 1e-3;
    for (const viewName of orthoViews) {
      const ext = extentsMap.get(viewName)!;
      const reqHeight = Math.max(
        ext.spanV * FRAMING_MARGIN_FACTOR,
        (ext.spanU * FRAMING_MARGIN_FACTOR) / aspect,
      );
      if (reqHeight > unifiedOrthoHeight) {
        unifiedOrthoHeight = reqHeight;
      }
    }
    const unifiedOrthoWidth = unifiedOrthoHeight * aspect;

    // Frame Isometric view independently from its 8-corner extents (zero corner clipping)
    const isoExt = extentsMap.get('isometric')!;
    const isoHeight = Math.max(
      isoExt.spanV * FRAMING_MARGIN_FACTOR,
      (isoExt.spanU * FRAMING_MARGIN_FACTOR) / aspect,
      1e-3,
    );
    const isoWidth = isoHeight * aspect;
    const isoCam = cameras.get('isometric')!;
    applyOrthoFrustum(isoCam, isoExt, isoWidth, isoHeight, depthPadding);

    // Frame Front, Side, and Top at the exact same unified orthographic scale
    for (const viewName of orthoViews) {
      const cam = cameras.get(viewName)!;
      const ext = extentsMap.get(viewName)!;
      applyOrthoFrustum(cam, ext, unifiedOrthoWidth, unifiedOrthoHeight, depthPadding);
    }

    const renderView = (viewName: PdfViewName): CapturedView => {
      const cam = cameras.get(viewName)!;
      lineMaterial.resolution.set(widthPx, heightPx);
      renderer.render(scene, cam);
      return {
        view: viewName,
        dataUrl: renderer.domElement.toDataURL('image/png'),
        widthPx,
        heightPx,
        projectedBounds: computeProjectedBounds(worldPoints, cam),
      };
    };

    // Pass 1: Isometric view with warm pine / pale birch / painted wood fill + lights
    isoLights.visible = true;
    for (const entry of fillMeshes) {
      entry.mesh.material = entry.isoMaterial;
    }
    const isometric = renderView('isometric');

    // Pass 2: Orthographic views with clean architectural #FAF8F5 fill & painted faces
    isoLights.visible = false;
    for (const entry of fillMeshes) {
      entry.mesh.material = entry.orthoMaterial;
    }
    const front = renderView('front');
    const side = renderView('side');
    const top = renderView('top');

    return {
      views: {
        isometric,
        front,
        side,
        top,
      },
      overallSize: {
        length: size.x,
        width: size.z,
        height: size.y,
      },
    };
  } finally {
    scene.clear();
    for (const geo of disposableGeometries) {
      geo.dispose();
    }
    for (const mat of disposableMaterials) {
      mat.dispose();
    }
    for (const tex of disposableTextures) {
      tex.dispose();
    }
    isoPaintCache.dispose();
    orthoPaintCache.dispose();
  }
}
