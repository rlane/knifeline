import * as THREE from 'three';

export const PINE_LUMBER_HEX = 0xd9b07e;
export const BIRCH_PLYWOOD_HEX = 0xe8d5b5;
export const BIRCH_PLYWOOD_TINT_HEX = 0xfaf2e4;
export const BIRCH_PLYWOOD_PDF_ISO_HEX = 0xf3e6cc;

export interface WoodTextureOptions {
  repeatX?: number;
  repeatY?: number;
}

export type WoodBaseKind = 'lumber' | 'plywood';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normalizePaintHex(colorHex: string): string {
  const trimmed = colorHex.trim().toLowerCase();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : '#26466d';
}

function clampPaintTranslucency(translucency: number): number {
  if (!Number.isFinite(translucency)) return 0;
  return Math.max(0, Math.min(1, translucency));
}

function parseHexRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function blendBaseHexWithPaint(
  baseKind: WoodBaseKind,
  colorHex: string,
  translucency: number,
): number {
  const baseHex = baseKind === 'plywood' ? BIRCH_PLYWOOD_HEX : PINE_LUMBER_HEX;
  const br = (baseHex >> 16) & 255;
  const bg = (baseHex >> 8) & 255;
  const bb = baseHex & 255;
  const [pr, pg, pb] = parseHexRgb(colorHex);
  const coverage = 1 - clampPaintTranslucency(translucency);
  const r = Math.round(br * (1 - coverage) + pr * coverage);
  const g = Math.round(bg * (1 - coverage) + pg * coverage);
  const b = Math.round(bb * (1 - coverage) + pb * coverage);
  return (r << 16) | (g << 8) | b;
}

function drawPineWoodCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  // Warm medium pine/oak base tone
  ctx.fillStyle = '#D9B07E';
  ctx.fillRect(0, 0, width, height);

  // Subtle horizontal grain bands (deterministic PRNG so renders are stable)
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 42; i++) {
    const y = nextRand() * height;
    const h = 0.8 + nextRand() * 2.6;
    const darker = nextRand() > 0.42;
    const alpha = 0.04 + nextRand() * 0.075;
    ctx.fillStyle = darker
      ? `rgba(148, 98, 48, ${alpha.toFixed(3)})`
      : `rgba(242, 214, 174, ${alpha.toFixed(3)})`;
    ctx.fillRect(0, y, width, h);
  }

  // Soft wavy cathedral grain lines
  ctx.lineWidth = 1;
  for (let i = 0; i < 14; i++) {
    const baseY = (i / 14) * height;
    const amp = 1.5 + nextRand() * 3.5;
    const freq = 0.008 + nextRand() * 0.01;
    const phase = nextRand() * Math.PI * 2;
    ctx.strokeStyle = `rgba(138, 90, 44, ${(0.05 + nextRand() * 0.06).toFixed(3)})`;
    ctx.beginPath();
    for (let x = 0; x <= width; x += 16) {
      const y = baseY + Math.sin(x * freq + phase) * amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function drawBirchPlywoodCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  // Warm pale cream-birch base
  ctx.fillStyle = '#E8D5B5';
  ctx.fillRect(0, 0, width, height);

  // Deterministic PRNG for stable visual snapshots
  let seed = 4207;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Broad, very soft rotary-cut veneer figure bands
  for (let i = 0; i < 28; i++) {
    const y = nextRand() * height;
    const h = 4 + nextRand() * 14;
    const lighter = nextRand() > 0.45;
    const alpha = 0.03 + nextRand() * 0.055;
    ctx.fillStyle = lighter
      ? `rgba(255, 248, 234, ${alpha.toFixed(3)})`
      : `rgba(184, 150, 108, ${alpha.toFixed(3)})`;
    ctx.fillRect(0, y, width, h);
  }

  // Fine straight birch veneer fibers along face grain (+X)
  for (let y = 0; y < height; y += 3) {
    const wave =
      Math.sin(y * 0.19) * 0.5 +
      Math.sin(y * 0.53 + 1.1) * 0.35 +
      Math.sin(y * 1.13 + 0.4) * 0.15;
    const alpha = 0.018 + Math.abs(wave) * 0.032;
    ctx.fillStyle =
      wave >= 0
        ? `rgba(170, 136, 94, ${alpha.toFixed(3)})`
        : `rgba(255, 250, 240, ${(alpha * 0.9).toFixed(3)})`;
    ctx.fillRect(0, y, width, 1.5);
  }

  // Delicate elongated wavy rotary-cut birch swirls
  ctx.lineWidth = 1;
  for (let i = 0; i < 16; i++) {
    const baseY = (i / 16) * height + 6;
    const amp = 2 + nextRand() * 5;
    const freq = 0.006 + nextRand() * 0.008;
    const phase = nextRand() * Math.PI * 2;
    ctx.strokeStyle = `rgba(168, 134, 92, ${(0.035 + nextRand() * 0.045).toFixed(3)})`;
    ctx.beginPath();
    for (let x = 0; x <= width; x += 16) {
      const y = baseY + Math.sin(x * freq + phase) * amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Subtle fine pale birch mineral flecks
  for (let i = 0; i < 36; i++) {
    const x = nextRand() * width;
    const y = nextRand() * height;
    const len = 6 + nextRand() * 18;
    ctx.fillStyle = `rgba(162, 128, 86, ${(0.03 + nextRand() * 0.04).toFixed(3)})`;
    ctx.fillRect(x, y, len, 1);
  }
}

/**
 * Generates a subtle warm pine wood grain CanvasTexture so dimensional lumber
 * boards read clearly without overpowering edge outlines.
 */
export function createPineWoodTexture(
  options?: WoodTextureOptions,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  drawPineWoodCanvas(ctx, canvas.width, canvas.height);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(options?.repeatX ?? 0.06, options?.repeatY ?? 0.14);
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates a warm pale Baltic birch plywood procedural CanvasTexture
 * (base #E8D5B5 with delicate rotary-cut birch veneer grain and soft sheen),
 * cleanly distinct from warmer medium pine/oak dimensional lumber.
 */
export function createBirchPlywoodTexture(
  options?: WoodTextureOptions,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  drawBirchPlywoodCanvas(ctx, canvas.width, canvas.height);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(options?.repeatX ?? 0.04, options?.repeatY ?? 0.06);
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates an opaque painted or stained wood CanvasTexture by blending `colorHex`
 * over the procedural lumber or Baltic birch plywood wood grain texture.
 *
 * - `translucency = 0` (`coverage = 1`): solid opaque paint with subtle micro-finish
 *   and zero wood grain bleed-through.
 * - `0 < translucency < 1`: realistic multiply stain + source-over wash so dark stains
 *   (Walnut, Espresso, Navy) and light washes (Chalk White, Sage) both keep crisp wood grain.
 * - `translucency = 1` (`coverage = 0`): bare wood.
 */
export function createPaintedWoodTexture(
  baseKind: WoodBaseKind,
  colorHex: string,
  translucency: number,
  options?: WoodTextureOptions,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = baseKind === 'plywood' ? 256 : 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const normHex = normalizePaintHex(colorHex);
  const clampedTrans = clampPaintTranslucency(translucency);
  const coverage = 1 - clampedTrans;

  if (coverage >= 0.995) {
    // Solid opaque painted finish with subtle satin micro-texture (zero wood grain bleed-through)
    ctx.fillStyle = normHex;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    let seed = 7919;
    const nextRand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 36; i++) {
      const y = nextRand() * canvas.height;
      const h = 1 + nextRand() * 2.5;
      const lighter = nextRand() > 0.5;
      ctx.fillStyle = lighter
        ? 'rgba(255, 255, 255, 0.018)'
        : 'rgba(0, 0, 0, 0.018)';
      ctx.fillRect(0, y, canvas.width, h);
    }
  } else {
    if (baseKind === 'plywood') {
      drawBirchPlywoodCanvas(ctx, canvas.width, canvas.height);
    } else {
      drawPineWoodCanvas(ctx, canvas.width, canvas.height);
    }

    if (coverage > 0.005) {
      const [r, g, b] = parseHexRgb(normHex);
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

      // Multiply pass keeps wood grain dark fibers rich under medium/dark stains
      const smoothWash = Math.pow(coverage, 1.35);
      const multiplyAlpha = Math.max(
        0,
        Math.min(1, coverage * (1 - smoothWash * 0.45) * (1.05 - 0.52 * lum)),
      );
      if (multiplyAlpha > 0.001) {
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = multiplyAlpha;
        ctx.fillStyle = normHex;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.restore();
      }

      // Source-over wash pass allows light whitewashes & smooth transition into opaque paint
      const washAlpha = Math.max(
        0,
        Math.min(
          0.98,
          coverage * (0.36 + 0.48 * lum) +
            Math.pow(coverage, 2.3) * (0.64 - 0.48 * lum),
        ),
      );
      if (washAlpha > 0.001) {
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = washAlpha;
        ctx.fillStyle = normHex;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.restore();
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    options?.repeatX ?? (baseKind === 'plywood' ? 0.045 : 0.06),
    options?.repeatY ?? (baseKind === 'plywood' ? 0.045 : 0.14),
  );
  texture.needsUpdate = true;
  return texture;
}

export type WoodPaintShadingMode = 'standard' | 'lambert' | 'basic';

export interface WoodPaintMaterialCacheOptions {
  shading?: WoodPaintShadingMode;
  polygonOffsetFactor?: number;
  polygonOffsetUnits?: number;
}

/**
 * Shared GPU texture & material cache for painted/stained wood faces,
 * used by both AssemblyScene (`standard`) and PdfRenderer (`lambert` / `basic`).
 */
export class WoodPaintMaterialCache {
  private readonly shading: WoodPaintShadingMode;
  private readonly polygonOffsetFactor: number;
  private readonly polygonOffsetUnits: number;
  private readonly textures = new Map<string, THREE.CanvasTexture | null>();
  private readonly materials = new Map<string, THREE.Material>();

  constructor(options?: WoodPaintMaterialCacheOptions) {
    this.shading = options?.shading ?? 'standard';
    this.polygonOffsetFactor = options?.polygonOffsetFactor ?? 1;
    this.polygonOffsetUnits = options?.polygonOffsetUnits ?? 1;
  }

  public getMaterial(
    baseKind: WoodBaseKind,
    colorHex: string,
    translucency: number,
    selected = false,
  ): THREE.Material {
    const normHex = normalizePaintHex(colorHex);
    const clampedTrans = Math.round(clampPaintTranslucency(translucency) * 1000) / 1000;
    const texKey = `${baseKind}|${normHex}|${clampedTrans.toFixed(3)}`;
    const matKey = `${texKey}|${selected ? '1' : '0'}`;

    const cachedMat = this.materials.get(matKey);
    if (cachedMat) {
      return cachedMat;
    }

    let texture = this.textures.get(texKey);
    if (texture === undefined) {
      texture = createPaintedWoodTexture(baseKind, normHex, clampedTrans);
      this.textures.set(texKey, texture);
    }

    const fallbackColor = blendBaseHexWithPaint(baseKind, normHex, clampedTrans);
    const color = texture ? 0xffffff : fallbackColor;
    const coverage = 1 - clampedTrans;

    let material: THREE.Material;
    if (this.shading === 'lambert') {
      material = new THREE.MeshLambertMaterial({
        color,
        map: texture ?? null,
        polygonOffset: true,
        polygonOffsetFactor: this.polygonOffsetFactor,
        polygonOffsetUnits: this.polygonOffsetUnits,
      });
    } else if (this.shading === 'basic') {
      material = new THREE.MeshBasicMaterial({
        color,
        map: texture ?? null,
        polygonOffset: true,
        polygonOffsetFactor: this.polygonOffsetFactor,
        polygonOffsetUnits: this.polygonOffsetUnits,
      });
    } else {
      // Solid painted surfaces have a slightly smoother satin sheen than raw wood
      const baseRoughness = baseKind === 'plywood' ? 0.62 : 0.72;
      const roughness = baseRoughness * (1 - coverage * 0.28);
      material = new THREE.MeshStandardMaterial({
        color,
        map: texture ?? null,
        roughness,
        metalness: 0.04,
        emissive: selected ? 0x4a290a : 0x000000,
        emissiveIntensity: selected ? 0.25 : 0,
        polygonOffset: true,
        polygonOffsetFactor: this.polygonOffsetFactor,
        polygonOffsetUnits: this.polygonOffsetUnits,
      });
    }

    this.materials.set(matKey, material);
    return material;
  }

  public dispose(): void {
    for (const mat of this.materials.values()) {
      mat.dispose();
    }
    this.materials.clear();

    for (const tex of this.textures.values()) {
      if (tex) {
        tex.dispose();
      }
    }
    this.textures.clear();
  }
}
