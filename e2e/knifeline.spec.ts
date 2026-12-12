import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

const SCREENSHOT_DIR = process.env.KNIFELINE_SCREENSHOT_DIR;

const DEFAULT_SAWHORSE_PROJECT = JSON.parse(
  fs.readFileSync(
    path.resolve(process.cwd(), 'src/defaults/defaultSawhorse.knifeline.json'),
    'utf8',
  ),
) as { cutScript: string };

const DEFAULT_SAWHORSE_DSL = DEFAULT_SAWHORSE_PROJECT.cutScript;

// Deterministic instance IDs from src/defaults/defaultSawhorse.knifeline.json
const TOP_CROSSMEMBER_ID = '1be947f7-ef3b-472c-891a-d041a887c74e'; // crossmember #2 (top flange)
const LEG_B1_ID = 'aa610ae7-e49b-404c-8781-3c90478b8007'; // leg #3 (front-left 15°-splayed leg)
const LEG_B2_ID = '83793fbe-3dc3-48ad-88e3-f42aafb3bcec'; // leg #4 (front-right 15°-splayed leg)
const GUSSET_1_ID = 'd69ad918-903c-4d45-b2e3-e4ec07d6f5f9'; // gusset #1 (outer right)

test.use({ viewport: { width: 1280, height: 800 } });

interface ErrorTracker {
  pageErrors: string[];
  webglWarnings: string[];
  assertClean: (page: Page) => Promise<void>;
}

async function attachErrorTrackers(page: Page): Promise<ErrorTracker> {
  const pageErrors: string[] = [];
  const webglWarnings: string[] = [];

  await page.addInitScript(() => {
    const lostEvents: string[] = [];
    (window as unknown as { __knifelineWebglLost?: string[] }).__knifelineWebglLost =
      lostEvents;

    const origAddEventListener = EventTarget.prototype.addEventListener;
    // Capture webglcontextlost on any canvas added to the DOM
    window.addEventListener(
      'webglcontextlost',
      (e) => {
        lostEvents.push(`window:${e.type}`);
      },
      true,
    );
    // Also observe dynamically created canvases
    const origCreateElement = document.createElement.bind(document);
    document.createElement = function (
      tagName: string,
      options?: ElementCreationOptions,
    ) {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'canvas') {
        origAddEventListener.call(el, 'webglcontextlost', () => {
          lostEvents.push('canvas:webglcontextlost');
        });
      }
      return el;
    } as typeof document.createElement;
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message || String(err));
  });

  page.on('console', (msg) => {
    const text = msg.text();
    const lower = text.toLowerCase();
    if (
      lower.includes('webglcontextlost') ||
      lower.includes('context lost') ||
      (msg.type() === 'error' && lower.includes('webgl'))
    ) {
      webglWarnings.push(`[${msg.type()}] ${text}`);
    }
  });

  return {
    pageErrors,
    webglWarnings,
    async assertClean(p: Page) {
      const lost = await p.evaluate(
        () =>
          (window as unknown as { __knifelineWebglLost?: string[] })
            .__knifelineWebglLost ?? [],
      );
      expect(pageErrors, `Uncaught pageerrors: ${pageErrors.join('; ')}`).toEqual([]);
      expect(
        webglWarnings,
        `WebGL console errors/warnings: ${webglWarnings.join('; ')}`,
      ).toEqual([]);
      expect(lost, `webglcontextlost events: ${lost.join('; ')}`).toEqual([]);
    },
  };
}

/**
 * Verifies a WebGL canvas actually rendered non-blank geometry by taking a
 * compositor screenshot of the canvas element and counting pixels whose RGB
 * differs significantly from the studio background (#14171C).
 */
async function assertCanvasHasRenderedPixels(
  page: Page,
  canvasLocator: Locator,
): Promise<void> {
  await expect(canvasLocator).toBeVisible();
  // Wait a couple animation frames so Three.js finishes its initial render pass
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

  const pngBuffer = await canvasLocator.screenshot();
  const base64 = pngBuffer.toString('base64');

  const stats = await page.evaluate(async (b64: string) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let nonBgPixels = 0;
    let totalSampled = 0;
    // Studio background is #14171C = (20, 23, 28); sample every 4th pixel for speed
    for (let i = 0; i < data.length; i += 16) {
      totalSampled += 1;
      const dr = Math.abs(data[i] - 20);
      const dg = Math.abs(data[i + 1] - 23);
      const db = Math.abs(data[i + 2] - 28);
      if (dr + dg + db > 35) {
        nonBgPixels += 1;
      }
    }
    return { width: c.width, height: c.height, nonBgPixels, totalSampled };
  }, base64);

  expect(stats.width).toBeGreaterThan(100);
  expect(stats.height).toBeGreaterThan(100);
  expect(stats.nonBgPixels).toBeGreaterThan(100);
}

async function replaceCodeMirrorContent(page: Page, nextText: string): Promise<void> {
  const cmContent = page.locator('[data-testid="cut-dsl-editor"] .cm-content');
  await cmContent.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(nextText);
}

async function maybeCaptureScreenshot(
  page: Page,
  filename: string,
): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename) });
}

async function waitForCutCameraSettled(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__knifelineCutPreviewTest?.isCameraTransitioning() ?? false,
      ),
    )
    .toBe(false);
}

async function waitForAssemblyCameraSettled(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__knifelineAssemblyTest?.isCameraTransitioning() ?? false,
      ),
    )
    .toBe(false);
}

test.describe('Knifeline CAD End-to-End Journeys', () => {
  test('Journey 1: Cut Editor & Static Diagnostics', async ({ page }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // Resulting Parts tray shows the 3 kept I-beam Sawhorse parts (`leg`, `crossmember`, `gusset`) and hides `_`
    const tray = page.getByTestId('resulting-parts-tray');
    await expect(tray).toBeVisible();
    await expect(tray).toContainText('Resulting Parts (3)');
    await expect(page.getByTestId('part-chip-leg')).toBeVisible();
    await expect(page.getByTestId('part-chip-crossmember')).toBeVisible();
    await expect(page.getByTestId('part-chip-gusset')).toBeVisible();
    await expect(page.getByTestId('part-chip-_')).toHaveCount(0);
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);
    await expect(page.getByTestId('cut-warnings-bar')).toHaveCount(0);

    // Verify `New` button is rendered before `Open` in the top bar
    const newBtn = page.getByTestId('new-project-button');
    const openBtn = page.getByRole('button', { name: 'Open', exact: true });
    await expect(newBtn).toBeVisible();
    await expect(openBtn).toBeVisible();
    const newBox = await newBtn.boundingBox();
    const openBox = await openBtn.boundingBox();
    expect(newBox).not.toBeNull();
    expect(openBox).not.toBeNull();
    expect(newBox!.x).toBeLessThan(openBox!.x);

    // WebGL Cut Preview canvas renders non-blank lumber geometry in top-down Home view
    await page.waitForFunction(() => Boolean(window.__knifelineCutPreviewTest));
    const cutCanvas = page.locator('[data-testid="cut-preview-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, cutCanvas);

    const initialCam = await page.evaluate(() =>
      window.__knifelineCutPreviewTest!.getCameraState(),
    );
    expect(initialCam.direction.y).toBeLessThan(-0.99);
    expect(Math.abs(initialCam.direction.x)).toBeLessThan(0.02);

    // Capture clean 1280x800 screenshot of Cut Editor top-down Home view + New button
    await maybeCaptureScreenshot(page, 'cut-editor-topdown.png');
    await maybeCaptureScreenshot(page, 'knifeline-cut-editor.png');

    // Orbit away from top-down, then press 0 (outside CodeMirror) to restore top-down Home view
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      window.__knifelineCutPreviewTest!.orbitBy(0.5, 0.75);
    });
    const orbitedCam = await page.evaluate(() =>
      window.__knifelineCutPreviewTest!.getCameraState(),
    );
    expect(orbitedCam.direction.y).toBeGreaterThan(-0.85);

    await page.keyboard.press('0');
    await waitForCutCameraSettled(page);
    const resetCam = await page.evaluate(() =>
      window.__knifelineCutPreviewTest!.getCameraState(),
    );
    expect(resetCam.direction.y).toBeLessThan(-0.99);
    expect(Math.abs(resetCam.direction.x)).toBeLessThan(0.02);

    // Open DSL Syntax Reference modal via Cut Editor Help button, verify contents, and close with Escape
    await page.getByTestId('dsl-help-button').click();
    const helpDialog = page.getByRole('dialog', { name: 'Cut DSL Syntax Reference' });
    await expect(helpDialog).toBeVisible();
    await expect(helpDialog).toHaveAttribute('aria-modal', 'true');
    await expect(helpDialog).toContainText('stock');
    await expect(helpDialog).toContainText('select');
    await expect(helpDialog).toContainText('roll');
    await expect(helpDialog).toContainText('trim');
    await expect(helpDialog).toContainText('crosscut');
    await expect(helpDialog).toContainText('rip');
    await expect(helpDialog).toContainText('as <name>[, <remainder>]');
    await expect(helpDialog).toContainText('_');
    await expect(helpDialog).not.toContainText('@name');
    await expect(helpDialog).not.toContainText('@');
    await expect(helpDialog).not.toContainText('->');
    await maybeCaptureScreenshot(page, 'cut-editor-help.png');
    await page.keyboard.press('Escape');
    await expect(helpDialog).toHaveCount(0);

    // Verify 0-name (discard), 1-name (as leg), and 2-name (as a, rem) + select all evaluate cleanly
    const asSyntaxDsl = [
      "stock 2x4 8'",
      'crosscut 6"',
      'crosscut 24" as leg',
      'crosscut 18" as a, rem',
      'select a',
      'trim left 0" miter 15',
      'select rem',
      'trim right 0" miter 15',
    ].join('\n');
    await replaceCodeMirrorContent(page, asSyntaxDsl);
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);
    await expect(tray).toContainText('Resulting Parts (3)');
    await expect(page.getByTestId('part-chip-leg')).toBeVisible();
    await expect(page.getByTestId('part-chip-a')).toBeVisible();
    await expect(page.getByTestId('part-chip-rem')).toBeVisible();

    // Edit CodeMirror to issue a cut before declaring any stock -> static active-piece error
    const brokenDsl = `crosscut 10" as bad\n${DEFAULT_SAWHORSE_DSL}`;
    await replaceCodeMirrorContent(page, brokenDsl);

    // Verify static active-piece diagnostic banner appears
    const diagBanner = page.getByTestId('cut-diagnostics-banner');
    await expect(diagBanner).toBeVisible();
    await expect(diagBanner).toContainText(/active piece/i);

    // Restore valid Sawhorse DSL and verify diagnostics clear
    await replaceCodeMirrorContent(page, DEFAULT_SAWHORSE_DSL);
    await expect(diagBanner).toHaveCount(0);
    await expect(page.getByTestId('part-chip-crossmember')).toBeVisible();
    await expect(page.getByTestId('part-chip-gusset')).toBeVisible();

    await tracker.assertClean(page);
  });

  test('Journey 2: 3D Assembly Command-First UX, Dragging, Alignment, Ortho, Auto-Mate & Interference', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // Switch to Assembly tab
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();

    // Wait for deterministic Playwright projection helper and initial WebGL render
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    // Default Sawhorse starts in idle mode (`activeTool === null`), no idle hint box, perspective mode, and 0 interferences
    await expect(page.getByTestId('tool-move')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('tool-rotate')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('assembly-tool-hint')).toHaveCount(0);
    await expect(page.getByText('Click a part to select')).toHaveCount(0);
    await expect(page.getByTestId('projection-persp')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('projection-ortho')).toHaveAttribute('aria-pressed', 'false');
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getProjectionMode()),
    ).toBe('perspective');
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getInterferenceCount()),
    ).toBe(0);

    // Toggle Orthographic projection, verify mode + rendered pixels, capture clean Ortho Sawhorse screenshot, then return to Persp
    await page.getByTestId('projection-ortho').click();
    await expect(page.getByTestId('projection-ortho')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('projection-persp')).toHaveAttribute('aria-pressed', 'false');
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getProjectionMode()),
    ).toBe('orthographic');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await maybeCaptureScreenshot(page, 'assembly-ortho.png');

    await page.getByTestId('projection-persp').click();
    await expect(page.getByTestId('projection-persp')).toHaveAttribute('aria-pressed', 'true');
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getProjectionMode()),
    ).toBe('perspective');
    await maybeCaptureScreenshot(page, 'knifeline-assembly.png');

    // Helper to pick the most camera-facing unoccluded face of a known instance
    const pickVisibleFace = async (
      instanceId: string,
      prefer: 'top' | 'front' | 'right',
    ) => {
      const result = await page.evaluate(
        ({ id, pref }) => {
          const helper = window.__knifelineAssemblyTest;
          if (!helper) return null;
          const faces = helper.listFaces(id);
          let best = faces[0];
          let bestScore = -Infinity;
          for (const f of faces) {
            const score =
              pref === 'top'
                ? f.normal.y * 2 + f.normal.z * 0.2
                : pref === 'front'
                  ? f.normal.z * 2 + f.normal.y * 0.2
                  : f.normal.x * 2 + f.normal.z * 0.3;
            if (score > bestScore) {
              bestScore = score;
              best = f;
            }
          }
          if (!best) return null;
          const pt = helper.projectFaceToScreen(id, best.id);
          return pt ? { faceId: best.id, ...pt } : null;
        },
        { id: instanceId, pref: prefer },
      );
      expect(result).not.toBeNull();
      return result!;
    };

    const posXInput = page.getByLabel('Position X');
    const posYInput = page.getByLabel('Position Y');
    const posZInput = page.getByLabel('Position Z');

    // 1. Idle mode: clicking a part selects it, and dragging does NOT move it
    const beamTopIdle = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'top');
    await page.mouse.click(beamTopIdle.x, beamTopIdle.y);
    await expect(page.getByLabel('Instance label')).toHaveValue('crossmember #2 (top flange)');
    const idleX = await posXInput.inputValue();
    const idleY = await posYInput.inputValue();
    const idleZ = await posZInput.inputValue();

    await page.mouse.move(beamTopIdle.x, beamTopIdle.y);
    await page.mouse.down();
    await page.mouse.move(beamTopIdle.x + 50, beamTopIdle.y + 15, { steps: 5 });
    await page.mouse.up();
    expect(await posXInput.inputValue()).toBe(idleX);
    expect(await posYInput.inputValue()).toBe(idleY);
    expect(await posZInput.inputValue()).toBe(idleZ);

    // Reset camera back to clean framing after idle orbit
    await page.getByTestId('camera-view-home').click();
    await waitForAssemblyCameraSettled(page);

    // 2. Test command activation & cancellation: toolbar toggle off, Space, Escape, empty-canvas click (and orbit does NOT cancel)
    await page.getByTestId('tool-move').click();
    await expect(page.getByTestId('tool-move')).toHaveAttribute('aria-pressed', 'true');
    // Clicking the active button toggles it off to null
    await page.getByTestId('tool-move').click();
    await expect(page.getByTestId('tool-move')).toHaveAttribute('aria-pressed', 'false');

    // Press Space while tool-mate button is focused -> cancels Mate without re-triggering button
    await page.getByTestId('tool-mate').click();
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'false');

    // Press Escape to cancel active command
    await page.keyboard.press('f');
    await expect(page.getByTestId('tool-flush')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tool-flush')).toHaveAttribute('aria-pressed', 'false');

    // Orbiting on empty canvas (> 5px) does NOT cancel active command, while clicking empty canvas (< 5px) DOES cancel
    await page.keyboard.press('m');
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'true');
    const canvasBox = await assemblyCanvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    const emptyX = canvasBox!.x + 36;
    const emptyY = canvasBox!.y + 72;
    await page.mouse.move(emptyX, emptyY);
    await page.mouse.down();
    await page.mouse.move(emptyX + 32, emptyY + 18, { steps: 4 });
    await page.mouse.up();
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'true');

    await page.mouse.click(emptyX, emptyY);
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('camera-view-home').click();
    await waitForAssemblyCameraSettled(page);

    // 3. Spawn a new `gusset` part via Parts Library `+ Add`, verify clear floor spawn (0 interferences), then test Always-On Interference Overlay & Auto-Mate in Move mode
    const gussetCard = page.getByTestId('library-part-gusset');
    await expect(gussetCard).toContainText('×4');
    await page.getByTestId('add-part-gusset').click();
    await expect(gussetCard).toContainText('×5');
    await expect(posYInput).toHaveValue('3/4"');
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getInterferenceCount()),
    ).toBe(0);

    // Activate Move (G) -> Auto-Mate button appears in Inspector
    await page.getByTestId('tool-move').click();
    await expect(page.getByTestId('tool-move')).toHaveAttribute('aria-pressed', 'true');
    const autoMateBtn = page.getByTestId('auto-mate-button');
    await expect(autoMateBtn).toBeVisible();
    await expect(autoMateBtn).toBeEnabled();

    // Move `gusset #3` so it visibly intersects `crossmember #2` (partial overlap for unmistakable red crosshatch) -> interference count > 0
    await posXInput.click();
    await posXInput.fill('0"');
    await posXInput.press('Enter');
    await posYInput.click();
    await posYInput.fill(idleY);
    await posYInput.press('Enter');
    await posZInput.click();
    await posZInput.fill('1 1/4"');
    await posZInput.press('Enter');
    await expect
      .poll(() =>
        page.evaluate(() => window.__knifelineAssemblyTest!.getInterferenceCount()),
      )
      .toBeGreaterThan(0);

    // Wait two frames for Three.js crosshatch interference overlay to render, then capture screenshot
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-interference-automate.png');

    // Center `gusset #3` at Z = 0" and overlap the top face of `crossmember #2` by 3/16" (< 1/4") -> click Auto-Mate to snap flush onto crossmember #2 & clear interference!
    await posZInput.click();
    await posZInput.fill('0"');
    await posZInput.press('Enter');
    // Read crossmember #2 top face Y from test helper
    const beamTopY = await page.evaluate((id: string) => {
      const faces = window.__knifelineAssemblyTest!.listFaces(id);
      const top = faces.reduce((a, b) => (b.normal.y > a.normal.y ? b : a));
      return top.centroid.y;
    }, TOP_CROSSMEMBER_ID);
    const overlapY = (beamTopY + 0.75 - 0.1875).toFixed(4);
    await posYInput.click();
    await posYInput.fill(overlapY);
    await posYInput.press('Enter');
    await expect
      .poll(() =>
        page.evaluate(() => window.__knifelineAssemblyTest!.getInterferenceCount()),
      )
      .toBeGreaterThan(0);

    await autoMateBtn.click();
    await expect(page.getByTestId('auto-mate-feedback')).toContainText(/Snapped/i);
    await expect(page.getByTestId('auto-mate-feedback')).toContainText(/mate/i);
    await expect
      .poll(() =>
        page.evaluate(() => window.__knifelineAssemblyTest!.getInterferenceCount()),
      )
      .toBe(0);

    // Delete the extra test gusset so Sawhorse is clean for XZ/Y drag & Face Alignment tests
    await page.getByRole('button', { name: 'Delete Instance' }).click();
    await expect(gussetCard).toContainText('×4');

    // 4. Test XZ drag on `crossmember #2 (top flange)` in Move (G) mode
    const beamTopBefore = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'top');
    await page.mouse.click(beamTopBefore.x, beamTopBefore.y);
    await expect(page.getByLabel('Instance label')).toHaveValue('crossmember #2 (top flange)');

    const initialX = await posXInput.inputValue();
    const initialY = await posYInput.inputValue();
    const initialZ = await posZInput.inputValue();

    await page.mouse.move(beamTopBefore.x, beamTopBefore.y);
    await page.mouse.down();
    await page.mouse.move(beamTopBefore.x + 65, beamTopBefore.y + 22, { steps: 6 });
    await page.mouse.up();

    await expect
      .poll(async () => [await posXInput.inputValue(), await posZInput.inputValue()])
      .not.toEqual([initialX, initialZ]);
    const afterXzX = await posXInput.inputValue();
    const afterXzY = await posYInput.inputValue();
    const afterXzZ = await posZInput.inputValue();
    expect(afterXzY).toBe(initialY);

    // 5. Test Shift+drag vertical Y lift on `crossmember #2`
    const beamTopAfterXz = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'top');
    await page.keyboard.down('Shift');
    await page.mouse.move(beamTopAfterXz.x, beamTopAfterXz.y);
    await page.mouse.down();
    await page.mouse.move(beamTopAfterXz.x, beamTopAfterXz.y - 75, { steps: 6 });
    await expect(page.getByTestId('delta-y-badge')).toBeVisible();
    await page.mouse.up();
    await page.keyboard.up('Shift');

    await expect.poll(() => posYInput.inputValue()).not.toBe(afterXzY);
    const afterLiftY = await posYInput.inputValue();
    expect(await posXInput.inputValue()).toBe(afterXzX);
    expect(await posZInput.inputValue()).toBe(afterXzZ);

    // 6. Test Drop to Floor (Y=0) and scoped Ctrl+Z / Ctrl+Shift+Z undo/redo
    await page.getByRole('button', { name: 'Drop to Floor (Y=0)' }).click();
    await expect(posYInput).toHaveValue('3/4"');
    const afterDropY = await posYInput.inputValue();

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });

    await page.keyboard.press('Control+z');
    await expect(posYInput).toHaveValue(afterLiftY);

    await page.keyboard.press('Control+Shift+z');
    await expect(posYInput).toHaveValue(afterDropY);

    // Undo drop so crossmember #2 returns up above the legs, then re-frame Home view for unobstructed face picking
    await page.keyboard.press('Control+z');
    await expect(posYInput).toHaveValue(afterLiftY);
    await page.getByTestId('camera-view-home').click();
    await waitForAssemblyCameraSettled(page);

    // 7. Command-First Face Alignment: Mate (M) & Flush (F) auto-apply on 2nd face click & deselect command + faces
    const readTransform = async () => [
      await posXInput.inputValue(),
      await posYInput.inputValue(),
      await posZInput.inputValue(),
      await page.getByLabel('Rotation X').inputValue(),
      await page.getByLabel('Rotation Y').inputValue(),
      await page.getByLabel('Rotation Z').inputValue(),
    ];

    const preMateTransform = await readTransform();

    await page.getByTestId('tool-mate').click();
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'true');

    // Pick wide top face (32 1/2" × 3 1/2") of crossmember #2 so Mate picks the face (not a nearby edge)
    const faceA = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'top');
    await page.mouse.click(faceA.x, faceA.y);

    const faceB = await pickVisibleFace(LEG_B2_ID, 'front');
    await page.mouse.click(faceB.x, faceB.y);

    // Mate auto-applied immediately with NO waiting alignment popover, and deselected Mate!
    await expect(page.getByTestId('alignment-popover')).toHaveCount(0);
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(readTransform).not.toEqual(preMateTransform);
    const postMateTransform = await readTransform();
    const postMatePos = postMateTransform.slice(0, 3);

    // Now activate Flush (F) via shortcut, pick Face A & Face B -> auto-applies & deselects Flush!
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('f');
    await expect(page.getByTestId('tool-flush')).toHaveAttribute('aria-pressed', 'true');

    const faceAFlush = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'front');
    await page.mouse.click(faceAFlush.x, faceAFlush.y);
    const faceBFlush = await pickVisibleFace(LEG_B2_ID, 'front');
    await page.mouse.click(faceBFlush.x, faceBFlush.y);

    await expect(page.getByTestId('tool-flush')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(readTransform).not.toEqual(postMateTransform);

    // Verify scoped Ctrl+Z undoes Flush back to Mate state
    await page.keyboard.press('Control+z');
    await expect(posXInput).toHaveValue(postMatePos[0]);
    await expect(posYInput).toHaveValue(postMatePos[1]);
    await expect(posZInput).toHaveValue(postMatePos[2]);

    await tracker.assertClean(page);
  });

  test('Journey 3: Cut List, Native PDF Preview, Export & Repeated Tab Switching', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // Switch to Cut List & PDF tab
    await page.getByRole('button', { name: 'Cut List & PDF', exact: true }).click();

    // Verify Shopping List KPIs match default stackable 30" I-beam Sawhorse assembly (3 × 2x4 @ 8'-0", 11 parts)
    await expect(page.getByText("2x4 @ 8'-0\"")).toBeVisible();
    await expect(page.getByText(/11 cut parts/i)).toBeVisible();

    // Verify 1D SVG board diagrams render and match assembly counts (3 boards)
    const boardCards = page.locator('[data-testid^="board-diagram-"]');
    const boardCount = await boardCards.count();
    expect(boardCount).toBe(3);
    await expect(page.getByTestId('board-diagram-1').locator('svg')).toBeVisible();

    // Verify Parts Schedule table contains all 3 I-beam Sawhorse parts (`crossmember`, `leg`, `gusset`)
    const table = page.locator('table');
    await expect(table).toContainText('crossmember');
    await expect(table).toContainText('leg');
    await expect(table).toContainText('gusset');

    // Verify native browser PDF preview <iframe src="blob:..."> loads
    const pdfIframe = page.locator('iframe[title="Knifeline PDF Plan Preview"]');
    await expect(pdfIframe).toBeVisible({ timeout: 15_000 });
    const iframeSrc = await pdfIframe.getAttribute('src');
    expect(iframeSrc).toBeTruthy();
    expect(iframeSrc!.startsWith('blob:')).toBe(true);

    // Optionally capture clean 1280x800 screenshot of Cut List & PDF view
    await maybeCaptureScreenshot(page, 'knifeline-cut-list.png');

    // Click Export PDF Plan and verify downloaded file is a non-empty valid %PDF-
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export PDF Plan' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('sawhorse-plan.pdf');

    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const pdfBytes = fs.readFileSync(downloadedPath!);
    expect(pdfBytes.byteLength).toBeGreaterThan(2000);
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdfBytes.toString('latin1')).toContain('%%EOF');

    // Switch tabs Cut Editor -> Assembly -> Cut List twice and assert zero webglcontextlost warnings
    for (let cycle = 0; cycle < 2; cycle++) {
      await page.getByRole('button', { name: 'Cut Editor', exact: true }).click();
      await expect(page.getByTestId('cut-preview-viewport')).toBeVisible();

      await page.getByRole('button', { name: 'Assembly', exact: true }).click();
      await expect(page.getByTestId('assembly-viewport')).toBeVisible();
      await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

      await page.getByRole('button', { name: 'Cut List & PDF', exact: true }).click();
      await expect(pdfIframe).toBeVisible({ timeout: 15_000 });
    }

    await tracker.assertClean(page);
  });

  test('Journey 4A: Chrome File System Access API Save -> Edit -> Open', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);

    await page.addInitScript(() => {
      interface PickerOpt {
        suggestedName?: string;
        types?: Array<{ description?: string; accept: Record<string, string[]> }>;
      }
      const mockState = {
        saveCalls: [] as PickerOpt[],
        openCalls: [] as PickerOpt[],
        savedText: '',
        savedName: 'shop-sawhorse.knifeline.json',
      };
      (window as unknown as { __mockFs: typeof mockState }).__mockFs = mockState;

      const makeHandle = (name: string) => ({
        kind: 'file',
        name,
        async getFile() {
          return {
            name,
            async text() {
              return mockState.savedText;
            },
          };
        },
        async createWritable() {
          let buf = '';
          return {
            async write(chunk: string) {
              buf += chunk;
            },
            async close() {
              mockState.savedText = buf;
            },
            async abort() {},
          };
        },
      });

      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        writable: true,
        value: async (options: PickerOpt) => {
          mockState.saveCalls.push(options);
          const fileName = options?.suggestedName || 'project.knifeline.json';
          mockState.savedName = fileName;
          return makeHandle(fileName);
        },
      });

      Object.defineProperty(window, 'showOpenFilePicker', {
        configurable: true,
        writable: true,
        value: async (options: PickerOpt) => {
          mockState.openCalls.push(options);
          return [makeHandle(mockState.savedName)];
        },
      });
    });

    await page.goto('/');

    // Rename project so saved file has distinct identity
    await page.getByTitle('Click to rename project').click();
    const titleInput = page.getByLabel('Project title');
    await titleInput.fill('Shop Sawhorse');
    await titleInput.press('Enter');
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();

    // Save via mocked Chrome FS Access API
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    // Assert showSaveFilePicker accept passes ONLY ['.json'] (never '.knifeline.json')
    const afterSave = await page.evaluate(
      () =>
        (
          window as unknown as {
            __mockFs: {
              saveCalls: Array<{
                suggestedName?: string;
                types?: Array<{ accept: Record<string, string[]> }>;
              }>;
              savedText: string;
            };
          }
        ).__mockFs,
    );
    expect(afterSave.saveCalls).toHaveLength(1);
    const saveAccept = afterSave.saveCalls[0].types?.[0]?.accept['application/json'];
    expect(saveAccept).toEqual(['.json']);
    expect(JSON.stringify(afterSave.saveCalls[0].types)).not.toContain('.knifeline.json');
    expect(JSON.parse(afterSave.savedText).name).toBe('Shop Sawhorse');

    // Edit project title + DSL to diverge from saved state
    await page.getByTitle('Click to rename project').click();
    await page.getByLabel('Project title').fill('Unsaved Diverged');
    await page.getByLabel('Project title').press('Enter');
    await replaceCodeMirrorContent(
      page,
      DEFAULT_SAWHORSE_DSL.replace(
        'crosscut 32" as crossmember',
        'crosscut 28" as crossmember',
      ),
    );
    await expect(page.getByTestId('part-chip-crossmember')).toContainText('28"');
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();

    // Open saved file via mocked showOpenFilePicker and verify restoration
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.getByTitle('Click to rename project')).toContainText(
      'Shop Sawhorse',
    );
    await expect(page.getByTestId('part-chip-crossmember')).toContainText('32"');
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    const openCalls = await page.evaluate(
      () =>
        (
          window as unknown as {
            __mockFs: {
              openCalls: Array<{
                types?: Array<{ accept: Record<string, string[]> }>;
              }>;
            };
          }
        ).__mockFs.openCalls,
    );
    expect(openCalls).toHaveLength(1);
    const openAccept = openCalls[0].types?.[0]?.accept['application/json'];
    expect(openAccept).toEqual(['.json']);
    expect(JSON.stringify(openCalls[0].types)).not.toContain('.knifeline.json');

    await tracker.assertClean(page);
  });

  test('Journey 4B: Fallback Blob Download & <input type="file"> Open without FS Access API', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);

    await page.addInitScript(() => {
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      Object.defineProperty(window, 'showOpenFilePicker', {
        configurable: true,
        writable: true,
        value: undefined,
      });
    });

    await page.goto('/');

    // Rename project so saved JSON blob is distinguishable
    await page.getByTitle('Click to rename project').click();
    await page.getByLabel('Project title').fill('Fallback Bench');
    await page.getByLabel('Project title').press('Enter');
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();

    // Click Save and capture Blob JSON download
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('fallback-bench.knifeline.json');

    const savedFilePath = await download.path();
    expect(savedFilePath).toBeTruthy();
    const savedJson = JSON.parse(fs.readFileSync(savedFilePath!, 'utf8'));
    expect(savedJson.schemaVersion).toBe(1);
    expect(savedJson.name).toBe('Fallback Bench');
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    // Mutate title to verify Open actually restores the uploaded JSON file
    await page.getByTitle('Click to rename project').click();
    await page.getByLabel('Project title').fill('Temporary Title');
    await page.getByLabel('Project title').press('Enter');
    await expect(page.getByTitle('Click to rename project')).toContainText(
      'Temporary Title',
    );

    // Click Open -> fallback <input type="file"> triggers filechooser -> upload saved JSON
    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles({
      name: 'fallback-bench.knifeline.json',
      mimeType: 'application/json',
      buffer: fs.readFileSync(savedFilePath!),
    });

    await expect(page.getByTitle('Click to rename project')).toContainText(
      'Fallback Bench',
    );
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    await tracker.assertClean(page);
  });

  test('Journey 5: New Project Confirmation & Assembly Measure (D) Tool', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Switch to Assembly and activate Measure (D) via keyboard shortcut `D`
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('d');
    const measureBtn = page.getByTestId('tool-measure');
    await expect(measureBtn).toBeVisible();
    await expect(measureBtn).toHaveAttribute('aria-pressed', 'true');

    // Clicking Measure (D) when no faces are picked toggles it off, then clicking again re-activates
    await measureBtn.click();
    await expect(measureBtn).toHaveAttribute('aria-pressed', 'false');
    await measureBtn.click();
    await expect(measureBtn).toHaveAttribute('aria-pressed', 'true');

    const pickVisibleFace = async (
      instanceId: string,
      prefer: 'top' | 'front' | 'right',
    ) => {
      const result = await page.evaluate(
        ({ id, pref }) => {
          const helper = window.__knifelineAssemblyTest;
          if (!helper) return null;
          const faces = helper.listFaces(id);
          let best = faces[0];
          let bestScore = -Infinity;
          for (const f of faces) {
            const score =
              pref === 'top'
                ? f.normal.y * 2 + f.normal.z * 0.2
                : pref === 'front'
                  ? f.normal.z * 2 + f.normal.y * 0.2
                  : f.normal.x * 2 + f.normal.z * 0.3;
            if (score > bestScore) {
              bestScore = score;
              best = f;
            }
          }
          if (!best) return null;
          const pt = helper.projectFaceToScreen(id, best.id);
          return pt ? { faceId: best.id, ...pt } : null;
        },
        { id: instanceId, pref: prefer },
      );
      expect(result).not.toBeNull();
      return result!;
    };

    // 2. Same-instance measurement: crossmember #2 top face vs front face -> 0" (Touching) & 90.0°
    const beamTop = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'top');
    const beamFront = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'front');
    await page.mouse.click(beamTop.x, beamTop.y);
    await page.mouse.click(beamFront.x, beamFront.y);

    const popover = page.getByTestId('measurement-popover');
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('measurement-distance')).toContainText(
      '0" (Touching)',
    );
    await expect(page.getByTestId('measurement-angle')).toContainText(
      '90.0° (90.0° suppl.)',
    );

    // Clear resets measurement popover
    await popover.getByRole('button', { name: 'Clear' }).click();
    await expect(popover).toHaveCount(0);

    // 3. Parallel cross-instance measurement: leg_b #1 front face vs leg_b #2 front face (16 1/2" apart, co-directional)
    const leg2Front = await pickVisibleFace(LEG_B1_ID, 'front');
    const leg4Front = await pickVisibleFace(LEG_B2_ID, 'front');
    await page.mouse.click(leg2Front.x, leg2Front.y);
    await page.mouse.click(leg4Front.x, leg4Front.y);
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('measurement-distance')).toContainText('16 1/2"');
    await expect(page.getByTestId('measurement-distance')).toContainText(
      '(16.500")',
    );
    await expect(page.getByTestId('measurement-angle')).toContainText(
      '0° (Parallel · co-directional)',
    );

    // 4. Measure stays active after 2 faces, then clicking ANY piece cancels Measure & selects that piece!
    await expect(measureBtn).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(beamFront.x, beamFront.y);
    await expect(measureBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(popover).toHaveCount(0);
    await expect(page.getByLabel('Instance label')).toHaveValue('crossmember #2 (top flange)');

    // Re-activate Measure (D) for angled cross-instance measurement: crossmember #2 front face (+Z) vs leg_b #2 outer front face (15° angle)
    await page.keyboard.press('d');
    await expect(measureBtn).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(beamFront.x, beamFront.y);
    await page.mouse.click(leg4Front.x, leg4Front.y);
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('measurement-angle')).toContainText(
      '15.0° (165.0° suppl.)',
    );
    await expect(page.getByTestId('measurement-distance')).not.toContainText(
      'Touching',
    );

    // Verify 3D dashed measurement line + 2 witness dots persist across mouse hover changes
    const helperCountBeforeHover = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getMeasurementHelperCount(),
    );
    expect(helperCountBeforeHover).toBe(3);

    await page.mouse.move(leg2Front.x, leg2Front.y);
    const helperCountHoverFace = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getMeasurementHelperCount(),
    );
    expect(helperCountHoverFace).toBe(3);

    await page.mouse.move(260, 100);
    const helperCountHoverEmpty = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getMeasurementHelperCount(),
    );
    expect(helperCountHoverEmpty).toBe(3);

    // Wait two frames for Three.js dashed measurement line + endpoint dots to render cleanly
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-measure.png');

    // 4b. Pressing `D` while Measure results are displayed restarts Measure cleanly (keeps active, clears popover & 3D line)
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('d');
    await expect(measureBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(popover).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__knifelineAssemblyTest!.getMeasurementHelperCount(),
        ),
      )
      .toBe(0);

    // Immediately pick 2 new faces -> produces fresh measurement
    await page.mouse.click(leg2Front.x, leg2Front.y);
    await page.mouse.click(leg4Front.x, leg4Front.y);
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('measurement-distance')).toContainText('16 1/2"');
    await expect(page.getByTestId('measurement-angle')).toContainText(
      '0° (Parallel · co-directional)',
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__knifelineAssemblyTest!.getMeasurementHelperCount(),
        ),
      )
      .toBe(3);

    // 4c. Clicking `Measure (D)` toolbar button while Measure results are displayed ALSO restarts Measure cleanly
    await measureBtn.click();
    await expect(measureBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(popover).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__knifelineAssemblyTest!.getMeasurementHelperCount(),
        ),
      )
      .toBe(0);

    // Immediately pick 2 new faces -> produces fresh measurement
    await page.mouse.click(beamFront.x, beamFront.y);
    await page.mouse.click(leg4Front.x, leg4Front.y);
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('measurement-angle')).toContainText(
      '15.0° (165.0° suppl.)',
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__knifelineAssemblyTest!.getMeasurementHelperCount(),
        ),
      )
      .toBe(3);

    // 5. Make project dirty and verify `New` confirmation dialog (Cancel via Escape, then confirm)
    await page.getByTestId('add-part-gusset').click();
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();

    await page.getByTestId('new-project-button').click();
    const confirmDialog = page.getByTestId('new-project-confirm-dialog');
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText(
      'Unsaved changes will be lost. Create a new blank project?',
    );

    // Escape dismisses dialog without resetting or clearing active Measure tool/picks behind modal
    await page.keyboard.press('Escape');
    await expect(confirmDialog).toHaveCount(0);
    await expect(page.getByTitle('Click to rename project')).toContainText(
      'Sawhorse',
    );
    await expect(measureBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(popover).toBeVisible();

    // Re-open and confirm New Project -> resets to clean blank Untitled project in Cut Editor
    await page.getByTestId('new-project-button').click();
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByRole('button', { name: 'New Project' }).click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(page.getByTitle('Click to rename project')).toContainText(
      'Untitled',
    );
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
    await expect(page.getByTestId('resulting-parts-tray')).toContainText(
      'Resulting Parts (0)',
    );
    await expect(
      page.locator('[data-testid="cut-dsl-editor"] .cm-content'),
    ).toContainText("stock 2x4 8'");

    // Clicking `New` while clean (!isDirty) resets immediately without showing confirmation dialog
    await page.getByTestId('new-project-button').click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(page.getByTitle('Click to rename project')).toContainText(
      'Untitled',
    );

    await tracker.assertClean(page);
  });

  test('Journey 6: E/A/L Mode Shortcuts, Clean Idle Assembly & Edge-to-Edge Mate (M)', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // Top bar mode tabs show subtle E / A / L shortcut badges
    await expect(page.getByTestId('mode-tab-cut-editor')).toContainText('E');
    await expect(page.getByTestId('mode-tab-assembly')).toContainText('A');
    await expect(page.getByTestId('mode-tab-cut-list')).toContainText('L');

    // 1. Typing `e`, `a`, `l` inside CodeMirror 6 must NOT switch modes
    const cmContent = page.locator('[data-testid="cut-dsl-editor"] .cm-content');
    await cmContent.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' # eal');
    await expect(page.getByTestId('cut-preview-viewport')).toBeVisible();
    await expect(page.getByTestId('assembly-viewport')).toHaveCount(0);

    // Undo the comment edit and blur CodeMirror
    await page.keyboard.press('Control+z');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });

    // 2. Typing `a` / `l` inside an <input> (project title) must NOT switch modes
    await page.getByTitle('Click to rename project').click();
    const titleInput = page.getByLabel('Project title');
    await expect(titleInput).toBeVisible();
    await titleInput.type('al');
    await expect(page.getByTestId('cut-preview-viewport')).toBeVisible();
    await titleInput.press('Escape');

    // 3. Pressing `a` / `l` while an aria-modal="true" dialog is open must NOT switch modes
    await page.getByTestId('dsl-help-button').click();
    const helpDialog = page.getByRole('dialog', { name: 'Cut DSL Syntax Reference' });
    await expect(helpDialog).toBeVisible();
    await page.keyboard.press('a');
    await page.keyboard.press('l');
    await expect(helpDialog).toBeVisible();
    await expect(page.getByTestId('cut-preview-viewport')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(helpDialog).toHaveCount(0);

    // 4. Global `a`, `l`, `e` switch modes cleanly when focus is outside inputs/CodeMirror/modals
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

    await page.keyboard.press('l');
    await expect(page.getByTestId('board-diagram-1')).toBeVisible();

    await page.keyboard.press('e');
    await expect(page.getByTestId('cut-preview-viewport')).toBeVisible();

    // Switch back to Assembly via `a`
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    // 5. No idle hint box is rendered in Assembly when activeTool === null
    await expect(page.getByTestId('assembly-tool-hint')).toHaveCount(0);
    await expect(page.getByText('Click a part to select')).toHaveCount(0);

    // 6. Edge-to-Edge Coincident Mating (Zero Rotation) in Mate (M)
    // Spawn a fresh `crossmember #4` on the open floor in front of the Sawhorse and tilt it 15° around X
    // so its 32 1/2" +X edges remain parallel to `crossmember #2`'s +X edges while proving strictly ZERO rotation!
    await page.getByTestId('add-part-crossmember').click();
    await expect(page.getByLabel('Instance label')).toHaveValue('crossmember #4');

    const spawnedId = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getSelectedInstanceId(),
    );
    expect(spawnedId).toBeTruthy();

    const rotXInput = page.getByLabel('Rotation X');
    const rotYInput = page.getByLabel('Rotation Y');
    const rotZInput = page.getByLabel('Rotation Z');

    await rotXInput.click();
    await rotXInput.fill('15');
    await rotXInput.press('Enter');
    await expect(rotXInput).toHaveValue('15°');

    const preRot = [
      await rotXInput.inputValue(),
      await rotYInput.inputValue(),
      await rotZInput.inputValue(),
    ];

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });

    // Activate Mate (M) -> contextual active-tool hint pill appears mentioning Click 2 faces · Shift+Click 2 edges
    await page.keyboard.press('m');
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'true');
    const toolHint = page.getByTestId('assembly-tool-hint');
    await expect(toolHint).toBeVisible();
    await expect(toolHint).toContainText(/Click 2 faces · Shift\+Click 2 edges/i);

    // Find top-front X-aligned edge on `crossmember #4` (Edge A) and top-front X-aligned edge on `crossmember #2` (Edge B)
    const edgeTargets = await page.evaluate(
      ({ movingId, targetId }) => {
        const helper = window.__knifelineAssemblyTest!;
        const pickTopFrontXEdge = (id: string) => {
          const edges = helper.listEdges(id);
          const xEdges = edges.filter((e) => Math.abs(e.direction.x) > 0.99);
          xEdges.sort(
            (a, b) =>
              b.midpoint.y + b.midpoint.z * 0.5 - (a.midpoint.y + a.midpoint.z * 0.5),
          );
          const chosen = xEdges[0];
          if (!chosen) return null;
          const pt = helper.projectEdgeToScreen(id, chosen.id);
          return pt ? { edge: chosen, pt } : null;
        };
        return {
          a: pickTopFrontXEdge(movingId),
          b: pickTopFrontXEdge(targetId),
        };
      },
      { movingId: spawnedId!, targetId: TOP_CROSSMEMBER_ID },
    );
    expect(edgeTargets.a).not.toBeNull();
    expect(edgeTargets.b).not.toBeNull();

    // Without Shift: hovering & clicking directly on Edge A's screen point must NEVER pick an edge — it selects Face A!
    await page.mouse.move(edgeTargets.a!.pt.x, edgeTargets.a!.pt.y);
    await expect(page.getByTestId('edge-a-badge')).toHaveCount(0);
    await page.mouse.click(edgeTargets.a!.pt.x, edgeTargets.a!.pt.y);
    await expect(page.getByTestId('edge-pick-prompt')).toHaveCount(0);
    await expect(page.getByTestId('edge-a-badge')).toHaveCount(0);
    await expect(page.getByText(/Face A.*selected on/i)).toBeVisible();

    // Clear Face A pick so we can test Shift-gated edge hovering & selection
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(page.getByText(/Face A.*selected on/i)).toHaveCount(0);

    // Live Face ↔ Edge hover toggle on Shift press/release WITHOUT moving the mouse
    await page.mouse.move(edgeTargets.a!.pt.x, edgeTargets.a!.pt.y);
    await expect(page.getByTestId('edge-a-badge')).toHaveCount(0);
    await page.keyboard.down('Shift');
    await expect(page.getByTestId('edge-a-badge')).toBeVisible();
    await page.keyboard.up('Shift');
    await expect(page.getByTestId('edge-a-badge')).toHaveCount(0);

    // Shift+Click Edge A on `crossmember #4`
    await page.keyboard.down('Shift');
    await expect(page.getByTestId('edge-a-badge')).toBeVisible();
    await page.mouse.click(edgeTargets.a!.pt.x, edgeTargets.a!.pt.y);
    await page.keyboard.up('Shift');

    const edgePrompt = page.getByTestId('edge-pick-prompt');
    await expect(edgePrompt).toBeVisible();
    await expect(edgePrompt).toContainText(/hold Shift and click Edge B on another part/i);
    await expect(page.getByTestId('edge-a-badge')).toBeVisible();

    // Without Shift, hovering Edge B on `crossmember #2` must NOT highlight Edge B
    await page.mouse.move(edgeTargets.b!.pt.x, edgeTargets.b!.pt.y);
    await expect(page.getByTestId('edge-b-badge')).toHaveCount(0);

    // Holding Shift (without moving mouse) highlights Edge B in cyan cleanly
    await page.keyboard.down('Shift');
    await expect(page.getByTestId('edge-b-badge')).toBeVisible();

    // Wait two animation frames and capture 1280x800 screenshot showing Edge Mate highlights + E/A/L mode shortcuts
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-edge-mate.png');

    // Shift+Click Edge B -> immediately mates edges coincident without rotating and deselects Mate (M)!
    await page.mouse.click(edgeTargets.b!.pt.x, edgeTargets.b!.pt.y);
    await page.keyboard.up('Shift');

    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('assembly-tool-hint')).toHaveCount(0);
    await expect(page.getByTestId('edge-pick-prompt')).toHaveCount(0);

    // Strictly ZERO rotation!
    expect([
      await rotXInput.inputValue(),
      await rotYInput.inputValue(),
      await rotZInput.inputValue(),
    ]).toEqual(preRot);

    // Verify the two edges are now strictly collinear/coincident in world space (same Y and Z, zero X sliding)
    const postEdges = await page.evaluate(
      ({ movingId, targetId, edgeIdA, edgeIdB }) => {
        const helper = window.__knifelineAssemblyTest!;
        const edgeA = helper
          .listEdges(movingId)
          .find((e) => e.id === edgeIdA)!;
        const edgeB = helper
          .listEdges(targetId)
          .find((e) => e.id === edgeIdB)!;
        return { edgeA, edgeB };
      },
      {
        movingId: spawnedId!,
        targetId: TOP_CROSSMEMBER_ID,
        edgeIdA: edgeTargets.a!.edge.id,
        edgeIdB: edgeTargets.b!.edge.id,
      },
    );

    expect(postEdges.edgeA.midpoint.y).toBeCloseTo(postEdges.edgeB.midpoint.y, 4);
    expect(postEdges.edgeA.midpoint.z).toBeCloseTo(postEdges.edgeB.midpoint.z, 4);
    expect(postEdges.edgeA.midpoint.x).toBeCloseTo(edgeTargets.a!.edge.midpoint.x, 4);

    await tracker.assertClean(page);
  });

  test('Journey 7: Assembly Explode (X) Toggle, Hidden Face Picking, Measure & Mate', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // Switch to Assembly tab and wait for deterministic WebGL helper
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    const explodeBtn = page.getByTestId('assembly-explode-toggle');
    await expect(explodeBtn).toBeVisible();
    await expect(explodeBtn).toHaveAttribute('aria-pressed', 'false');
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.isExploded()),
    ).toBe(false);

    const pickVisibleFace = async (
      instanceId: string,
      prefer: 'top' | 'front' | 'right',
    ) => {
      const result = await page.evaluate(
        ({ id, pref }) => {
          const helper = window.__knifelineAssemblyTest;
          if (!helper) return null;
          const faces = helper.listFaces(id);
          let best = faces[0];
          let bestScore = -Infinity;
          for (const f of faces) {
            const score =
              pref === 'top'
                ? f.normal.y * 2 + f.normal.z * 0.2
                : pref === 'front'
                  ? f.normal.z * 2 + f.normal.y * 0.2
                  : f.normal.x * 2 + f.normal.z * 0.3;
            if (score > bestScore) {
              bestScore = score;
              best = f;
            }
          }
          if (!best) return null;
          const pt = helper.projectFaceToScreen(id, best.id);
          return pt ? { faceId: best.id, ...pt } : null;
        },
        { id: instanceId, pref: prefer },
      );
      expect(result).not.toBeNull();
      return result!;
    };

    // Select crossmember #2 (top flange) and record true Inspector coordinates & assembled displayed positions
    const beamTop = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'top');
    await page.mouse.click(beamTop.x, beamTop.y);
    await expect(page.getByLabel('Instance label')).toHaveValue('crossmember #2 (top flange)');

    const posXInput = page.getByLabel('Position X');
    const posYInput = page.getByLabel('Position Y');
    const posZInput = page.getByLabel('Position Z');
    const trueBeamPos = [
      await posXInput.inputValue(),
      await posYInput.inputValue(),
      await posZInput.inputValue(),
    ];

    const assembledPositions = await page.evaluate(
      ({ beamId, legId, gussetId }) => ({
        beam: window.__knifelineAssemblyTest!.getDisplayedPosition(beamId)!,
        leg4: window.__knifelineAssemblyTest!.getDisplayedPosition(legId)!,
        gusset2: window.__knifelineAssemblyTest!.getDisplayedPosition(gussetId)!,
      }),
      { beamId: TOP_CROSSMEMBER_ID, legId: LEG_B2_ID, gussetId: GUSSET_1_ID },
    );

    // 1. Click Explode (X) -> displayed positions separate while true Inspector coordinates stay identical
    await explodeBtn.click();
    await expect(explodeBtn).toHaveAttribute('aria-pressed', 'true');
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.isExploded()),
    ).toBe(true);

    const explodedPositions = await page.evaluate(
      ({ beamId, legId, gussetId }) => ({
        beam: window.__knifelineAssemblyTest!.getDisplayedPosition(beamId)!,
        leg4: window.__knifelineAssemblyTest!.getDisplayedPosition(legId)!,
        gusset2: window.__knifelineAssemblyTest!.getDisplayedPosition(gussetId)!,
      }),
      { beamId: TOP_CROSSMEMBER_ID, legId: LEG_B2_ID, gussetId: GUSSET_1_ID },
    );

    expect(explodedPositions.beam.y).toBeGreaterThan(assembledPositions.beam.y + 1);
    expect(
      Math.hypot(
        explodedPositions.leg4.x - assembledPositions.leg4.x,
        explodedPositions.leg4.y - assembledPositions.leg4.y,
        explodedPositions.leg4.z - assembledPositions.leg4.z,
      ),
    ).toBeGreaterThan(2);
    expect(
      Math.hypot(
        explodedPositions.gusset2.x - assembledPositions.gusset2.x,
        explodedPositions.gusset2.y - assembledPositions.gusset2.y,
        explodedPositions.gusset2.z - assembledPositions.gusset2.z,
      ),
    ).toBeGreaterThan(2);

    // True Inspector coordinates are untouched and project stays clean (not dirty)
    expect([
      await posXInput.inputValue(),
      await posYInput.inputValue(),
      await posZInput.inputValue(),
    ]).toEqual(trueBeamPos);
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    // Frame the exploded Sawhorse cleanly via Home (0) and capture crisp 1280x800 screenshot
    await page.getByTestId('camera-view-home').click();
    await waitForAssemblyCameraSettled(page);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('Escape');
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-exploded.png');

    // Typing `x` inside an Inspector input must NOT toggle Explode
    const beamTopExp = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'top');
    await page.mouse.click(beamTopExp.x, beamTopExp.y);
    const labelInput = page.getByLabel('Instance label');
    await labelInput.click();
    await page.keyboard.type('x');
    await expect(explodeBtn).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Backspace');
    await labelInput.press('Escape');

    // 2. Measure (D) while exploded: picks displayed faces, shows TRUE assembled distance (16 1/2") + (assembled) tag
    await page.keyboard.press('d');
    await expect(page.getByTestId('tool-measure')).toHaveAttribute('aria-pressed', 'true');

    const leg2FrontExp = await pickVisibleFace(LEG_B1_ID, 'front');
    const leg4FrontExp = await pickVisibleFace(LEG_B2_ID, 'front');
    await page.mouse.click(leg2FrontExp.x, leg2FrontExp.y);
    await page.mouse.click(leg4FrontExp.x, leg4FrontExp.y);

    const popover = page.getByTestId('measurement-popover');
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('measurement-assembled-tag')).toContainText(
      '(assembled)',
    );
    await expect(page.getByTestId('measurement-distance')).toContainText('16 1/2"');
    await expect(page.getByTestId('measurement-distance')).toContainText(
      '(16.500")',
    );
    await expect(page.getByTestId('measurement-angle')).toContainText(
      '0° (Parallel · co-directional)',
    );
    expect(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getMeasurementHelperCount(),
      ),
    ).toBe(3);

    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);

    // 3. Mate (M) while exploded: spawn gusset #5, mate its front face to crossmember #2's front face
    await page.getByTestId('add-part-gusset').click();
    await expect(page.getByLabel('Instance label')).toHaveValue('gusset #5');
    const gusset3Id = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getSelectedInstanceId(),
    );
    expect(gusset3Id).toBeTruthy();

    await page.getByTestId('camera-view-home').click();
    await waitForAssemblyCameraSettled(page);
    const gussetPosBeforeMate = [
      await posXInput.inputValue(),
      await posYInput.inputValue(),
      await posZInput.inputValue(),
    ];

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('m');
    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'true');

    const gussetFrontExp = await pickVisibleFace(gusset3Id!, 'front');
    const beamFrontExp = await pickVisibleFace(TOP_CROSSMEMBER_ID, 'front');
    await page.mouse.click(gussetFrontExp.x, gussetFrontExp.y);
    await page.mouse.click(beamFrontExp.x, beamFrontExp.y);

    await expect(page.getByTestId('tool-mate')).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(async () => [
        await posXInput.inputValue(),
        await posYInput.inputValue(),
        await posZInput.inputValue(),
      ])
      .not.toEqual(gussetPosBeforeMate);

    // Delete temporary gusset #3 so original Sawhorse coordinates can be verified cleanly
    await page.getByRole('button', { name: 'Delete Instance' }).click();

    // 4. Press `X` keyboard shortcut -> un-explodes and restores exact assembled displayed positions
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('x');
    await expect(explodeBtn).toHaveAttribute('aria-pressed', 'false');
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.isExploded()),
    ).toBe(false);

    const restoredPositions = await page.evaluate(
      ({ beamId, legId, gussetId }) => ({
        beam: window.__knifelineAssemblyTest!.getDisplayedPosition(beamId)!,
        leg4: window.__knifelineAssemblyTest!.getDisplayedPosition(legId)!,
        gusset2: window.__knifelineAssemblyTest!.getDisplayedPosition(gussetId)!,
      }),
      { beamId: TOP_CROSSMEMBER_ID, legId: LEG_B2_ID, gussetId: GUSSET_1_ID },
    );

    expect(restoredPositions.beam.x).toBeCloseTo(assembledPositions.beam.x, 5);
    expect(restoredPositions.beam.y).toBeCloseTo(assembledPositions.beam.y, 5);
    expect(restoredPositions.beam.z).toBeCloseTo(assembledPositions.beam.z, 5);
    expect(restoredPositions.leg4.x).toBeCloseTo(assembledPositions.leg4.x, 5);
    expect(restoredPositions.leg4.y).toBeCloseTo(assembledPositions.leg4.y, 5);
    expect(restoredPositions.leg4.z).toBeCloseTo(assembledPositions.leg4.z, 5);
    expect(restoredPositions.gusset2.x).toBeCloseTo(assembledPositions.gusset2.x, 5);
    expect(restoredPositions.gusset2.y).toBeCloseTo(assembledPositions.gusset2.y, 5);
    expect(restoredPositions.gusset2.z).toBeCloseTo(assembledPositions.gusset2.z, 5);

    await tracker.assertClean(page);
  });

  test('Journey 8: Home / Top / Front / Right Camera Views & 0/1/2/3 Shortcuts (Cut Editor & Assembly)', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    const assertAxis = (
      dir: { x: number; y: number; z: number },
      axis: 'x' | 'y' | 'z',
    ) => {
      const otherAxes = (['x', 'y', 'z'] as const).filter((a) => a !== axis);
      expect(dir[axis]).toBeGreaterThan(0.999);
      for (const other of otherAxes) {
        expect(Math.abs(dir[other])).toBeLessThan(0.01);
      }
    };

    const assertAssemblyHomeDir = (dir: { x: number; y: number; z: number }) => {
      const norm = Math.hypot(1.05, 0.72, 1.35);
      expect(dir.x).toBeCloseTo(1.05 / norm, 2);
      expect(dir.y).toBeCloseTo(0.72 / norm, 2);
      expect(dir.z).toBeCloseTo(1.35 / norm, 2);
    };

    const assertHomeImmediatelyBeforeTop = async (
      expectedLabels: string[] = ['Home', 'Top', 'Front', 'Right'],
    ) => {
      const group = page.getByRole('group', { name: 'Camera views' });
      const labels = await group.locator('button').allInnerTexts();
      expect(labels).toEqual(expectedLabels);

      const homeBox = await page.getByTestId('camera-view-home').boundingBox();
      const topBox = await page.getByTestId('camera-view-top').boundingBox();
      expect(homeBox).not.toBeNull();
      expect(topBox).not.toBeNull();
      expect(homeBox!.x + homeBox!.width).toBeLessThanOrEqual(topBox!.x + 2);
      await expect(page.getByRole('button', { name: /Reset View/i })).toHaveCount(0);
    };

    // --- 1. Cut Editor: Home | Top | Front | Right buttons, 0/1/2/3 shortcuts, CodeMirror & modal guards, and orbiting ---
    await page.waitForFunction(() => Boolean(window.__knifelineCutPreviewTest));
    const cutCanvas = page.locator('[data-testid="cut-preview-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, cutCanvas);

    const cutHomeBtn = page.getByTestId('camera-view-home');
    const cutTopBtn = page.getByTestId('camera-view-top');
    const cutFrontBtn = page.getByTestId('camera-view-front');
    const cutRightBtn = page.getByTestId('camera-view-right');
    await expect(cutHomeBtn).toHaveAttribute('title', 'Home view (0)');
    await expect(cutTopBtn).toHaveAttribute('title', 'Top view (1)');
    await expect(cutFrontBtn).toHaveAttribute('title', 'Front view (2)');
    await expect(cutRightBtn).toHaveAttribute('title', 'Right view (3)');
    await assertHomeImmediatelyBeforeTop(['Home', 'Top', 'Front', 'Right']);

    // Click Front (+Z), Right (+X), Top (+Y), then Front (+Z) -> smooth 300ms transitions settle accurately
    await cutFrontBtn.click();
    await waitForCutCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'z',
    );

    await cutRightBtn.click();
    await waitForCutCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'x',
    );

    await cutTopBtn.click();
    await waitForCutCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'y',
    );

    await cutFrontBtn.click();
    await waitForCutCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'z',
    );

    // Typing digits 0/1/2/3 inside CodeMirror must insert text and NOT reset or move the camera
    const cmContent = page.locator('[data-testid="cut-dsl-editor"] .cm-content');
    await cmContent.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' # 0231');
    await expect(cmContent).toContainText('# 0231');
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'z',
    );
    await page.keyboard.press('Control+z');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });

    // Pressing 0 or 1 while an aria-modal dialog is open must NOT reset or move the camera
    await page.getByTestId('dsl-help-button').click();
    await expect(
      page.getByRole('dialog', { name: 'Cut DSL Syntax Reference' }),
    ).toBeVisible();
    await page.keyboard.press('0');
    await page.keyboard.press('1');
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'z',
    );
    await page.keyboard.press('Escape');

    // Legacy `Home` key no longer resets the camera; clicking Home button or pressing `0` resets to top-down (+Y)
    await page.keyboard.press('Home');
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'z',
    );
    await cutHomeBtn.click();
    await waitForCutCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'y',
    );

    // Pressing 2, 3, 1, 0 outside CodeMirror smoothly transitions camera to +Z, +X, +Y, and Home (+Y)
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('2');
    await waitForCutCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'z',
    );
    await page.keyboard.press('0');
    await waitForCutCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'y',
    );
    await page.keyboard.press('3');
    await waitForCutCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'x',
    );
    await page.keyboard.press('1');
    await waitForCutCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineCutPreviewTest!.getCameraDirection(),
      ),
      'y',
    );

    // Orbiting upward with real mouse drag smoothly leaves Top view (no gimbal lock)
    const cutBox = await cutCanvas.boundingBox();
    expect(cutBox).not.toBeNull();
    const cutCx = cutBox!.x + cutBox!.width * 0.5;
    const cutCy = cutBox!.y + cutBox!.height * 0.65;
    await page.mouse.move(cutCx, cutCy);
    await page.mouse.down();
    await page.mouse.move(cutCx + 80, cutCy - 120, { steps: 6 });
    await page.mouse.up();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const cutAfterOrbit = await page.evaluate(() =>
      window.__knifelineCutPreviewTest!.getCameraDirection(),
    );
    expect(cutAfterOrbit.y).toBeLessThan(0.95);

    // Verify subtle orbit pivot sphere exists, is visible, has small positive radius, and tracks controls.target across pan & Home (0)
    const cutPivotBeforePan = await page.evaluate(() => ({
      pivot: window.__knifelineCutPreviewTest!.getOrbitPivotInfo(),
      target: window.__knifelineCutPreviewTest!.getCameraState().target,
    }));
    expect(cutPivotBeforePan.pivot.visible).toBe(true);
    expect(cutPivotBeforePan.pivot.radius).toBeGreaterThanOrEqual(0.08);
    expect(cutPivotBeforePan.pivot.radius).toBeLessThanOrEqual(3.0);
    expect(cutPivotBeforePan.pivot.position.x).toBeCloseTo(cutPivotBeforePan.target.x, 4);
    expect(cutPivotBeforePan.pivot.position.y).toBeCloseTo(cutPivotBeforePan.target.y, 4);
    expect(cutPivotBeforePan.pivot.position.z).toBeCloseTo(cutPivotBeforePan.target.z, 4);

    // Pan Cut Editor camera via Right-drag and verify orbit pivot sphere tracks the updated controls.target
    await page.mouse.move(cutCx, cutCy);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(cutCx + 95, cutCy + 65, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const cutPivotAfterPan = await page.evaluate(() => ({
      pivot: window.__knifelineCutPreviewTest!.getOrbitPivotInfo(),
      target: window.__knifelineCutPreviewTest!.getCameraState().target,
    }));
    const cutPanShift = Math.hypot(
      cutPivotAfterPan.target.x - cutPivotBeforePan.target.x,
      cutPivotAfterPan.target.y - cutPivotBeforePan.target.y,
      cutPivotAfterPan.target.z - cutPivotBeforePan.target.z,
    );
    expect(cutPanShift).toBeGreaterThan(1);
    expect(cutPivotAfterPan.pivot.position.x).toBeCloseTo(cutPivotAfterPan.target.x, 4);
    expect(cutPivotAfterPan.pivot.position.y).toBeCloseTo(cutPivotAfterPan.target.y, 4);
    expect(cutPivotAfterPan.pivot.position.z).toBeCloseTo(cutPivotAfterPan.target.z, 4);

    await page.keyboard.press('0');
    await waitForCutCameraSettled(page);
    const cutPivotAfterReset = await page.evaluate(() => ({
      pivot: window.__knifelineCutPreviewTest!.getOrbitPivotInfo(),
      target: window.__knifelineCutPreviewTest!.getCameraState().target,
    }));
    expect(cutPivotAfterReset.pivot.position.x).toBeCloseTo(cutPivotAfterReset.target.x, 4);
    expect(cutPivotAfterReset.pivot.position.y).toBeCloseTo(cutPivotAfterReset.target.y, 4);
    expect(cutPivotAfterReset.pivot.position.z).toBeCloseTo(cutPivotAfterReset.target.z, 4);
    expect(cutPivotAfterReset.pivot.position.x).toBeCloseTo(cutPivotBeforePan.target.x, 2);

    // --- 2. Assembly View: Perspective + Orthographic Home | Top | Front | Right | Normal buttons, 0/1/2/3 shortcuts, input guards, orbit pivot & orbiting ---
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    const assmHomeBtn = page.getByTestId('camera-view-home');
    const assmTopBtn = page.getByTestId('camera-view-top');
    const assmFrontBtn = page.getByTestId('camera-view-front');
    const assmRightBtn = page.getByTestId('camera-view-right');
    const assmNormalBtn = page.getByTestId('camera-view-normal');
    await expect(assmHomeBtn).toHaveAttribute('title', 'Home view (0)');
    await expect(assmTopBtn).toHaveAttribute('title', 'Top view (1)');
    await expect(assmFrontBtn).toHaveAttribute('title', 'Front view (2)');
    await expect(assmRightBtn).toHaveAttribute('title', 'Right view (3)');
    await expect(assmNormalBtn).toHaveAttribute('title', 'Look normal to face (N)');
    await assertHomeImmediatelyBeforeTop(['Home', 'Top', 'Front', 'Right', 'Normal']);

    // Verify subtle translucent orbit pivot sphere in Assembly Perspective Home view + capture crisp 1280x800 screenshot
    const assmPivotInitial = await page.evaluate(() => ({
      pivot: window.__knifelineAssemblyTest!.getOrbitPivotInfo(),
      target: window.__knifelineAssemblyTest!.getCameraTarget(),
    }));
    expect(assmPivotInitial.pivot.visible).toBe(true);
    expect(assmPivotInitial.pivot.radius).toBeGreaterThanOrEqual(0.08);
    expect(assmPivotInitial.pivot.radius).toBeLessThanOrEqual(3.0);
    expect(assmPivotInitial.pivot.position.x).toBeCloseTo(assmPivotInitial.target.x, 4);
    expect(assmPivotInitial.pivot.position.y).toBeCloseTo(assmPivotInitial.target.y, 4);
    expect(assmPivotInitial.pivot.position.z).toBeCloseTo(assmPivotInitial.target.z, 4);

    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-home0-pivot.png');

    // Middle-drag pan Assembly camera and verify orbit pivot sphere tracks controls.target, then press 0 to restore
    const assmInitBox = await assemblyCanvas.boundingBox();
    expect(assmInitBox).not.toBeNull();
    const panStartX = assmInitBox!.x + assmInitBox!.width * 0.5;
    const panStartY = assmInitBox!.y + assmInitBox!.height * 0.5;
    await page.mouse.move(panStartX, panStartY);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(panStartX + 90, panStartY - 60, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const assmPivotAfterPan = await page.evaluate(() => ({
      pivot: window.__knifelineAssemblyTest!.getOrbitPivotInfo(),
      target: window.__knifelineAssemblyTest!.getCameraTarget(),
    }));
    const assmPanShift = Math.hypot(
      assmPivotAfterPan.target.x - assmPivotInitial.target.x,
      assmPivotAfterPan.target.y - assmPivotInitial.target.y,
      assmPivotAfterPan.target.z - assmPivotInitial.target.z,
    );
    expect(assmPanShift).toBeGreaterThan(1);
    expect(assmPivotAfterPan.pivot.position.x).toBeCloseTo(assmPivotAfterPan.target.x, 4);
    expect(assmPivotAfterPan.pivot.position.y).toBeCloseTo(assmPivotAfterPan.target.y, 4);
    expect(assmPivotAfterPan.pivot.position.z).toBeCloseTo(assmPivotAfterPan.target.z, 4);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('0');
    await waitForAssemblyCameraSettled(page);
    const assmPivotAfterReset = await page.evaluate(() => ({
      pivot: window.__knifelineAssemblyTest!.getOrbitPivotInfo(),
      target: window.__knifelineAssemblyTest!.getCameraTarget(),
    }));
    expect(assmPivotAfterReset.pivot.position.x).toBeCloseTo(assmPivotInitial.target.x, 2);
    expect(assmPivotAfterReset.pivot.position.y).toBeCloseTo(assmPivotInitial.target.y, 2);
    expect(assmPivotAfterReset.pivot.position.z).toBeCloseTo(assmPivotInitial.target.z, 2);

    // Perspective mode: buttons Top (+Y), Front (+Z), Right (+X), Home (3/4 view)
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getProjectionMode()),
    ).toBe('perspective');

    await assmTopBtn.click();
    await waitForAssemblyCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'y',
    );

    // Verify smooth orbiting away from Top view in Perspective mode
    const assmBox = await assemblyCanvas.boundingBox();
    expect(assmBox).not.toBeNull();
    const orbitX = assmBox!.x + 48;
    const orbitY = assmBox!.y + assmBox!.height * 0.65;
    await page.mouse.move(orbitX, orbitY);
    await page.mouse.down();
    await page.mouse.move(orbitX + 90, orbitY - 120, { steps: 6 });
    await page.mouse.up();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const perspAfterOrbit = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraDirection(),
    );
    expect(perspAfterOrbit.y).toBeLessThan(0.95);

    await assmFrontBtn.click();
    await waitForAssemblyCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'z',
    );

    await assmRightBtn.click();
    await waitForAssemblyCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'x',
    );

    // Legacy `Home` key no longer resets the camera; Home button resets to 3/4 view
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('Home');
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'x',
    );
    await assmHomeBtn.click();
    await waitForAssemblyCameraSettled(page);
    assertAssemblyHomeDir(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
    );

    // Shortcuts 1, 2, 3, 0 in Perspective mode
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('1');
    await waitForAssemblyCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'y',
    );
    await page.keyboard.press('2');
    await waitForAssemblyCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'z',
    );
    await page.keyboard.press('0');
    await waitForAssemblyCameraSettled(page);
    assertAssemblyHomeDir(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
    );
    await page.keyboard.press('3');
    await waitForAssemblyCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'x',
    );

    // Typing digits `0`, `1`, `2` inside an <input> (project title) must NOT change Assembly camera
    await page.getByTitle('Click to rename project').click();
    const titleInput = page.getByLabel('Project title');
    await expect(titleInput).toBeVisible();
    await titleInput.type('012');
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'x',
    );
    await titleInput.press('Escape');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });

    // Typing `0` inside an Inspector input (Position X / Instance label) must NOT reset Assembly camera
    const beamCenterPt = await page.evaluate(
      (id: string) => window.__knifelineAssemblyTest!.projectInstanceToScreen(id),
      TOP_CROSSMEMBER_ID,
    );
    expect(beamCenterPt).not.toBeNull();
    await page.mouse.click(beamCenterPt!.x, beamCenterPt!.y);
    const labelInput = page.getByLabel('Instance label');
    await expect(labelInput).toBeVisible();
    await labelInput.click();
    await page.keyboard.type('0');
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'x',
    );
    await labelInput.press('Escape');
    const posXInput = page.getByLabel('Position X');
    await posXInput.click();
    await page.keyboard.type('0');
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'x',
    );
    await posXInput.press('Escape');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });

    // Orthographic mode: Top (+Y), Right (+X), Front (+Z), Home (0), orbit pivot, orbiting, and clean Front Ortho screenshot
    await page.getByTestId('projection-ortho').click();
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getProjectionMode()),
    ).toBe('orthographic');
    const orthoPivot = await page.evaluate(() => ({
      pivot: window.__knifelineAssemblyTest!.getOrbitPivotInfo(),
      target: window.__knifelineAssemblyTest!.getCameraTarget(),
    }));
    expect(orthoPivot.pivot.visible).toBe(true);
    expect(orthoPivot.pivot.radius).toBeGreaterThanOrEqual(0.08);
    expect(orthoPivot.pivot.radius).toBeLessThanOrEqual(3.0);
    expect(orthoPivot.pivot.position.x).toBeCloseTo(orthoPivot.target.x, 4);
    expect(orthoPivot.pivot.position.y).toBeCloseTo(orthoPivot.target.y, 4);
    expect(orthoPivot.pivot.position.z).toBeCloseTo(orthoPivot.target.z, 4);

    await assmTopBtn.click();
    await waitForAssemblyCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'y',
    );
    // Smooth orbiting away from Top view in Orthographic mode
    await page.mouse.move(orbitX, orbitY);
    await page.mouse.down();
    await page.mouse.move(orbitX + 85, orbitY - 120, { steps: 6 });
    await page.mouse.up();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const orthoAfterOrbit = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraDirection(),
    );
    expect(orthoAfterOrbit.y).toBeLessThan(0.95);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('0');
    await waitForAssemblyCameraSettled(page);
    assertAssemblyHomeDir(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
    );

    await page.keyboard.press('3');
    await waitForAssemblyCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'x',
    );

    await page.keyboard.press('2');
    await waitForAssemblyCameraSettled(page);
    assertAxis(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getCameraDirection(),
      ),
      'z',
    );
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await maybeCaptureScreenshot(page, 'assembly-front-view.png');

    await tracker.assertClean(page);
  });

  test('Journey 9: Move (G) Ctrl+Drag Camera Screen-Plane Movement (Front, Right, Top & Oblique)', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // Switch to Assembly tab and wait for WebGL helper
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    // Activate Move (G) and verify updated contextual hint pill
    await page.getByTestId('tool-move').click();
    await expect(page.getByTestId('tool-move')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('assembly-tool-hint')).toHaveText(
      'Move: Drag XZ · Shift+Drag Vertical (Y) · Ctrl+Drag Screen Plane · Esc/Space to cancel',
    );

    const pickFaceScreenPoint = async (
      instanceId: string,
      prefer: 'top' | 'front' | 'right',
    ) => {
      const pt = await page.evaluate(
        ({ id, pref }) => {
          const helper = window.__knifelineAssemblyTest!;
          const faces = helper.listFaces(id);
          let best = faces[0];
          let bestScore = -Infinity;
          for (const f of faces) {
            const score =
              pref === 'top'
                ? f.normal.y
                : pref === 'front'
                  ? f.normal.z
                  : f.normal.x;
            if (score > bestScore) {
              bestScore = score;
              best = f;
            }
          }
          return best ? helper.projectFaceToScreen(id, best.id) : null;
        },
        { id: instanceId, pref: prefer },
      );
      expect(pt).not.toBeNull();
      return pt!;
    };

    const getPos = async (instanceId: string) => {
      const pos = await page.evaluate(
        (id) => window.__knifelineAssemblyTest!.getDisplayedPosition(id),
        instanceId,
      );
      expect(pos).not.toBeNull();
      return pos!;
    };

    const expectOnGrid = (val: number, step = 0.125) => {
      const snapped = Math.round(val / step) * step;
      expect(Math.abs(val - snapped)).toBeLessThan(1e-5);
    };

    const screenBadge = page.getByTestId('screen-plane-badge');
    const targetId = TOP_CROSSMEMBER_ID;

    // 1. Front view (Perspective): Ctrl+Drag moves X & Y only (ΔZ === 0)
    await page.getByTestId('camera-view-front').click();
    await waitForAssemblyCameraSettled(page);
    const frontBefore = await getPos(targetId);
    const frontCamBefore = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraDirection(),
    );
    const frontStart = await pickFaceScreenPoint(targetId, 'front');

    await page.keyboard.down('Control');
    await page.mouse.move(frontStart.x, frontStart.y);
    await page.mouse.down();
    await expect(screenBadge).toBeVisible();
    await expect(screenBadge).toHaveText('Screen Plane (XY)');
    await page.mouse.move(frontStart.x + 85, frontStart.y - 70, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect(screenBadge).toHaveCount(0);

    const frontAfter = await getPos(targetId);
    const frontCamAfter = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraDirection(),
    );
    expect(Math.abs(frontAfter.x - frontBefore.x)).toBeGreaterThan(1);
    expect(Math.abs(frontAfter.y - frontBefore.y)).toBeGreaterThan(1);
    expect(frontAfter.z).toBe(frontBefore.z);
    expectOnGrid(frontAfter.x);
    expectOnGrid(frontAfter.y);
    // OrbitControls did not hijack Ctrl+LeftDrag
    expect(frontCamAfter.z).toBeCloseTo(frontCamBefore.z, 4);

    // 2. Right view (Orthographic): Ctrl+Drag moves Y & Z only (ΔX === 0)
    await page.getByTestId('projection-ortho').click();
    await page.getByTestId('camera-view-right').click();
    await waitForAssemblyCameraSettled(page);
    const rightBefore = await getPos(targetId);
    const rightStart = await pickFaceScreenPoint(targetId, 'right');

    await page.keyboard.down('Control');
    await page.mouse.move(rightStart.x, rightStart.y);
    await page.mouse.down();
    await expect(screenBadge).toBeVisible();
    await expect(screenBadge).toHaveText('Screen Plane (YZ)');
    await page.mouse.move(rightStart.x + 75, rightStart.y - 65, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect(screenBadge).toHaveCount(0);

    const rightAfter = await getPos(targetId);
    expect(rightAfter.x).toBe(rightBefore.x);
    expect(Math.abs(rightAfter.y - rightBefore.y)).toBeGreaterThan(1);
    expect(Math.abs(rightAfter.z - rightBefore.z)).toBeGreaterThan(1);
    expectOnGrid(rightAfter.y);
    expectOnGrid(rightAfter.z);

    // 3. Top view (includes +1e-3 Z gimbal offset): Ctrl+Drag moves X & Z only (ΔY === 0)
    await page.getByTestId('camera-view-top').click();
    await waitForAssemblyCameraSettled(page);
    const topBefore = await getPos(targetId);
    const topStart = await pickFaceScreenPoint(targetId, 'top');

    await page.keyboard.down('Control');
    await page.mouse.move(topStart.x, topStart.y);
    await page.mouse.down();
    await expect(screenBadge).toBeVisible();
    await expect(screenBadge).toHaveText('Screen Plane (XZ)');
    await page.mouse.move(topStart.x - 80, topStart.y + 65, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect(screenBadge).toHaveCount(0);

    const topAfter = await getPos(targetId);
    expect(Math.abs(topAfter.x - topBefore.x)).toBeGreaterThan(1);
    expect(topAfter.y).toBe(topBefore.y);
    expect(Math.abs(topAfter.z - topBefore.z)).toBeGreaterThan(1);
    expectOnGrid(topAfter.x);
    expectOnGrid(topAfter.z);

    // 4. Oblique isometric view (Perspective + Grid Snap): Ctrl+Drag updates all 3 axes parallel to screen
    await page.getByTestId('projection-persp').click();
    await page.getByTestId('camera-view-home').click();
    await waitForAssemblyCameraSettled(page);
    const isoBefore = await getPos(targetId);
    const isoCamDir = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraDirection(),
    );
    const isoStart = await pickFaceScreenPoint(targetId, 'top');

    await page.keyboard.down('Control');
    await page.mouse.move(isoStart.x, isoStart.y);
    await page.mouse.down();
    await expect(screenBadge).toBeVisible();
    await expect(screenBadge).toHaveText('Screen Plane (3D)');
    await page.mouse.move(isoStart.x + 80, isoStart.y - 85, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect(screenBadge).toHaveCount(0);

    const isoAfter = await getPos(targetId);
    const dx = isoAfter.x - isoBefore.x;
    const dy = isoAfter.y - isoBefore.y;
    const dz = isoAfter.z - isoBefore.z;
    expect(Math.abs(dx)).toBeGreaterThan(0.5);
    expect(Math.abs(dy)).toBeGreaterThan(0.5);
    expect(Math.abs(dz)).toBeGreaterThan(0.5);
    expectOnGrid(isoAfter.x);
    expectOnGrid(isoAfter.y);
    expectOnGrid(isoAfter.z);

    // Displacement lies parallel to the oblique screen plane (perpendicular to camera direction within grid quantization)
    const alongCam = Math.abs(
      dx * isoCamDir.x + dy * isoCamDir.y + dz * isoCamDir.z,
    );
    expect(alongCam).toBeLessThan(0.25);

    // 5. Mid-drag modifier toggling: XZ -> Ctrl (Screen Plane) -> Shift (Vertical ΔY) -> XZ
    const midStart = await pickFaceScreenPoint(targetId, 'top');
    await page.mouse.move(midStart.x, midStart.y);
    await page.mouse.down();
    await page.mouse.move(midStart.x + 25, midStart.y, { steps: 3 });
    await expect(screenBadge).toHaveCount(0);
    await expect(page.getByTestId('delta-y-badge')).toHaveCount(0);

    await page.keyboard.down('Control');
    await expect(screenBadge).toBeVisible();
    await page.mouse.move(midStart.x + 45, midStart.y - 25, { steps: 3 });

    // Shift takes precedence over Ctrl
    await page.keyboard.down('Shift');
    await expect(screenBadge).toHaveCount(0);
    await expect(page.getByTestId('delta-y-badge')).toBeVisible();
    await page.mouse.move(midStart.x + 45, midStart.y - 55, { steps: 3 });

    // Releasing Shift while Ctrl is still held returns smoothly to Screen Plane
    await page.keyboard.up('Shift');
    await expect(page.getByTestId('delta-y-badge')).toHaveCount(0);
    await expect(screenBadge).toBeVisible();

    await page.keyboard.up('Control');
    await expect(screenBadge).toHaveCount(0);
    await page.mouse.up();

    await tracker.assertClean(page);
  });

  test('Journey 10: Hybrid Autosave (Browser + Direct-to-Disk) & Automatic Reopen / Reconnect', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);

    // Install a sessionStorage-backed File System Access + IndexedDB mock that survives page.reload()
    await page.addInitScript(() => {
      interface MockFsLog {
        requestPermissionCalls: Array<{ mode?: string }>;
        writeCount: number;
      }
      const log: MockFsLog = {
        requestPermissionCalls: [],
        writeCount: 0,
      };
      (window as unknown as { __mockAutosaveFs: MockFsLog }).__mockAutosaveFs = log;

      const makeHandle = (name: string) => ({
        kind: 'file',
        name,
        async queryPermission() {
          return sessionStorage.getItem('__mockPermState') || 'granted';
        },
        async requestPermission(desc?: { mode?: string }) {
          log.requestPermissionCalls.push(desc ?? {});
          sessionStorage.setItem('__mockPermState', 'granted');
          return 'granted';
        },
        async getFile() {
          return {
            name,
            async text() {
              return sessionStorage.getItem('__mockDiskText') || '';
            },
          };
        },
        async createWritable() {
          let buf = '';
          return {
            async write(chunk: string) {
              buf += chunk;
            },
            async close() {
              sessionStorage.setItem('__mockDiskText', buf);
              log.writeCount += 1;
            },
            async abort() {},
          };
        },
      });

      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        writable: true,
        value: async (options?: { suggestedName?: string }) => {
          const fileName = options?.suggestedName || 'project.knifeline.json';
          sessionStorage.setItem('__mockHandleName', fileName);
          return makeHandle(fileName);
        },
      });

      Object.defineProperty(window, 'showOpenFilePicker', {
        configurable: true,
        writable: true,
        value: async () => {
          const fileName =
            sessionStorage.getItem('__mockHandleName') || 'project.knifeline.json';
          return [makeHandle(fileName)];
        },
      });

      // Minimal IndexedDB shim for knifeline-storage so mock handles persist cleanly across page.reload()
      const mockIndexedDB = {
        open() {
          const req: {
            result: unknown;
            error: unknown;
            onupgradeneeded: null | (() => void);
            onsuccess: null | (() => void);
            onerror: null | (() => void);
          } = {
            result: null,
            error: null,
            onupgradeneeded: null,
            onsuccess: null,
            onerror: null,
          };

          const db = {
            objectStoreNames: { contains: () => true },
            createObjectStore: () => ({}),
            transaction: () => {
              const tx: {
                oncomplete: null | (() => void);
                onerror: null | (() => void);
                onabort: null | (() => void);
                objectStore: () => {
                  put: (val: { name?: string }) => { onerror: null | (() => void) };
                  get: () => {
                    result: unknown;
                    onsuccess: null | (() => void);
                    onerror: null | (() => void);
                  };
                  delete: () => { onerror: null | (() => void) };
                };
              } = {
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore: () => ({
                  put: (val: { name?: string }) => {
                    if (val?.name) {
                      sessionStorage.setItem('__mockHandleName', val.name);
                    }
                    queueMicrotask(() => tx.oncomplete?.());
                    return { onerror: null };
                  },
                  get: () => {
                    const storedName = sessionStorage.getItem('__mockHandleName');
                    const getReq = {
                      result: storedName ? makeHandle(storedName) : undefined,
                      onsuccess: null as null | (() => void),
                      onerror: null as null | (() => void),
                    };
                    queueMicrotask(() => getReq.onsuccess?.());
                    return getReq;
                  },
                  delete: () => {
                    sessionStorage.removeItem('__mockHandleName');
                    queueMicrotask(() => tx.oncomplete?.());
                    return { onerror: null };
                  },
                }),
              };
              return tx;
            },
            close() {},
          };

          queueMicrotask(() => {
            req.result = db;
            req.onupgradeneeded?.();
            req.onsuccess?.();
          });
          return req;
        },
      };

      Object.defineProperty(window, 'indexedDB', {
        configurable: true,
        writable: true,
        value: mockIndexedDB,
      });
    });

    // 1. First-time visit loads default Sawhorse without writing browser autosave storage
    await page.goto('/');
    await expect(page.getByTitle('Click to rename project')).toContainText('Sawhorse');
    await expect(page.getByTestId('part-chip-crossmember')).toContainText('32"');
    const initialStored = await page.evaluate(() =>
      localStorage.getItem('knifeline:autosave:v1'),
    );
    expect(initialStored).toBeNull();

    // Edit title, Cut DSL, and Assembly WITHOUT clicking Save
    await page.getByTitle('Click to rename project').click();
    const titleInput = page.getByLabel('Project title');
    await titleInput.fill('Autosave Bench');
    await titleInput.press('Enter');

    await replaceCodeMirrorContent(
      page,
      DEFAULT_SAWHORSE_DSL.replace(
        'crosscut 32" as crossmember',
        'crosscut 28" as crossmember',
      ),
    );
    await expect(page.getByTestId('part-chip-crossmember')).toContainText('28"');

    await page.getByTestId('mode-tab-assembly').click();
    await expect(page.getByTestId('library-part-gusset')).toContainText('×4');
    await page.getByTestId('add-part-gusset').click();
    await expect(page.getByTestId('library-part-gusset')).toContainText('×5');

    // Reload WITHOUT clicking Save -> browser autosave restores title, script, and assembly automatically
    await page.reload();
    await expect(page.getByTitle('Click to rename project')).toContainText(
      'Autosave Bench',
    );
    await expect(page.getByTestId('part-chip-crossmember')).toContainText('28"');
    await page.getByTestId('mode-tab-assembly').click();
    await expect(page.getByTestId('library-part-gusset')).toContainText('×5');

    // 2. Save once to attach a mocked FileSystemFileHandle, then verify debounced direct-to-disk autosave
    await page.getByTestId('mode-tab-cut-editor').click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
    await expect(page.getByTestId('autosave-status')).toContainText('Saved');

    // Edit title & DSL WITHOUT clicking Save -> debounced 1500ms direct-to-disk autosave fires automatically
    await page.getByTitle('Click to rename project').click();
    await page.getByLabel('Project title').fill('Autosave Bench Synced');
    await page.getByLabel('Project title').press('Enter');
    await replaceCodeMirrorContent(
      page,
      DEFAULT_SAWHORSE_DSL.replace(
        'crosscut 32" as crossmember',
        'crosscut 24" as crossmember',
      ),
    );
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const raw = sessionStorage.getItem('__mockDiskText');
            if (!raw) return null;
            const parsed = JSON.parse(raw) as { name: string; cutScript: string };
            return {
              name: parsed.name,
              has24: parsed.cutScript.includes('24"'),
            };
          }),
        { timeout: 6000 },
      )
      .toEqual({ name: 'Autosave Bench Synced', has24: true });

    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
    await expect(page.getByTestId('autosave-status')).toContainText('Saved');

    // 3. Reload with persisted handle returning queryPermission() === 'prompt'
    await page.evaluate(() => {
      sessionStorage.setItem('__mockPermState', 'prompt');
    });
    await page.reload();

    // Restores browser snapshot immediately and shows compact one-click Reconnect pill
    await expect(page.getByTitle('Click to rename project')).toContainText(
      'Autosave Bench Synced',
    );
    await expect(page.getByTestId('part-chip-crossmember')).toContainText('24"');
    const reconnectBtn = page.getByTestId('reconnect-file-button');
    await expect(reconnectBtn).toBeVisible();
    await expect(reconnectBtn).toContainText(
      'Reconnect autosave-bench.knifeline.json',
    );

    // Clicking Reconnect calls requestPermission({ mode: 'readwrite' }) and clears the pill
    await reconnectBtn.click();
    await expect(reconnectBtn).toHaveCount(0);
    await expect(page.getByTestId('autosave-status')).toContainText('Saved');

    const requestCalls = await page.evaluate(
      () =>
        (
          window as unknown as {
            __mockAutosaveFs: {
              requestPermissionCalls: Array<{ mode?: string }>;
            };
          }
        ).__mockAutosaveFs.requestPermissionCalls,
    );
    expect(requestCalls).toEqual([{ mode: 'readwrite' }]);

    await tracker.assertClean(page);
  });

  test('Journey 11: Look Normal to Face (N) & 300ms Smooth Camera Transitions', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // Switch to Assembly tab
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    // Initial mount framing is instant (not transitioning)
    expect(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.isCameraTransitioning(),
      ),
    ).toBe(false);

    const normalBtn = page.getByTestId('camera-view-normal');
    await expect(normalBtn).toBeVisible();
    await expect(normalBtn).toHaveAttribute('title', 'Look normal to face (N)');
    await expect(normalBtn).toHaveAttribute('aria-pressed', 'false');

    // 1. Activate Look Normal via `N` shortcut, verify hint pill, and cancel via Escape / Space
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('n');
    await expect(normalBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('assembly-tool-hint')).toHaveText(
      'Normal View: Click a face to look straight at it (Esc/Space to cancel)',
    );
    await page.keyboard.press('Escape');
    await expect(normalBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('assembly-tool-hint')).toHaveCount(0);

    await normalBtn.click();
    await expect(normalBtn).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    await expect(normalBtn).toHaveAttribute('aria-pressed', 'false');

    // 2. Pick a 15°-splayed leg face (`sawhorse-leg-4` front outer face):
    //    target -> part center, direction -> face outward normal, exact distance retained, smooth 300ms transition, auto-deselects
    const pickBestFace = async (
      instanceId: string,
      prefer: 'top' | 'front' | 'right',
    ) => {
      const result = await page.evaluate(
        ({ id, pref }) => {
          const helper = window.__knifelineAssemblyTest!;
          const faces = helper.listFaces(id);
          let best = faces[0];
          let bestScore = -Infinity;
          for (const f of faces) {
            const score =
              pref === 'top'
                ? f.normal.y * 2 + f.normal.z * 0.2
                : pref === 'front'
                  ? f.normal.z * 2 + f.normal.y * 0.2
                  : f.normal.x * 2 + f.normal.z * 0.3;
            if (score > bestScore) {
              bestScore = score;
              best = f;
            }
          }
          const pt = best ? helper.projectFaceToScreen(id, best.id) : null;
          return best && pt ? { face: best, pt } : null;
        },
        { id: instanceId, pref: prefer },
      );
      expect(result).not.toBeNull();
      return result!;
    };

    const distBefore = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraDistance(),
    );
    const leg4Center = await page.evaluate(
      (id: string) => window.__knifelineAssemblyTest!.getDisplayedPosition(id)!,
      LEG_B2_ID,
    );
    const leg4Front = await pickBestFace(LEG_B2_ID, 'front');

    // Confirm face normal is genuinely angled (~15° splayed leg face)
    expect(Math.abs(leg4Front.face.normal.y)).toBeGreaterThan(0.15);
    expect(leg4Front.face.normal.z).toBeGreaterThan(0.9);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('n');
    await expect(normalBtn).toHaveAttribute('aria-pressed', 'true');

    // Hovering highlights face; clicking triggers smooth 300ms transition & deselects command
    await page.mouse.move(leg4Front.pt.x, leg4Front.pt.y);
    const startMs = Date.now();
    await page.mouse.click(leg4Front.pt.x, leg4Front.pt.y);

    // Immediately deselected
    await expect(normalBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('assembly-tool-hint')).toHaveCount(0);

    // Wait for smooth ~300ms transition to settle
    await waitForAssemblyCameraSettled(page);
    const elapsedMs = Date.now() - startMs;
    expect(elapsedMs).toBeGreaterThanOrEqual(200);

    const afterLegNormal = await page.evaluate(() => ({
      target: window.__knifelineAssemblyTest!.getCameraTarget(),
      dir: window.__knifelineAssemblyTest!.getCameraDirection(),
      dist: window.__knifelineAssemblyTest!.getCameraDistance(),
    }));

    expect(afterLegNormal.target.x).toBeCloseTo(leg4Center.x, 2);
    expect(afterLegNormal.target.y).toBeCloseTo(leg4Center.y, 2);
    expect(afterLegNormal.target.z).toBeCloseTo(leg4Center.z, 2);
    expect(afterLegNormal.dir.x).toBeCloseTo(leg4Front.face.normal.x, 2);
    expect(afterLegNormal.dir.y).toBeCloseTo(leg4Front.face.normal.y, 2);
    expect(afterLegNormal.dir.z).toBeCloseTo(leg4Front.face.normal.z, 2);
    expect(afterLegNormal.dist).toBeCloseTo(distBefore, 2);

    // 3. Click `Normal` button in Orthographic mode on a horizontal top face (`crossmember #2`)
    //    -> retains exact camera distance & guards gimbal (+Y with +Z tilt)
    await page.getByTestId('camera-view-home').click();
    await waitForAssemblyCameraSettled(page);
    await page.getByTestId('projection-ortho').click();
    const orthoDistBefore = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraDistance(),
    );
    const beamCenter = await page.evaluate(
      (id: string) => window.__knifelineAssemblyTest!.getDisplayedPosition(id)!,
      TOP_CROSSMEMBER_ID,
    );
    const beamTop = await pickBestFace(TOP_CROSSMEMBER_ID, 'top');

    await normalBtn.click();
    await expect(normalBtn).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(beamTop.pt.x, beamTop.pt.y);
    await expect(normalBtn).toHaveAttribute('aria-pressed', 'false');
    await waitForAssemblyCameraSettled(page);

    const afterBeamTop = await page.evaluate(() => ({
      target: window.__knifelineAssemblyTest!.getCameraTarget(),
      dir: window.__knifelineAssemblyTest!.getCameraDirection(),
      dist: window.__knifelineAssemblyTest!.getCameraDistance(),
    }));
    expect(afterBeamTop.target.x).toBeCloseTo(beamCenter.x, 2);
    expect(afterBeamTop.target.y).toBeCloseTo(beamCenter.y, 2);
    expect(afterBeamTop.target.z).toBeCloseTo(beamCenter.z, 2);
    expect(afterBeamTop.dir.y).toBeGreaterThan(0.999);
    expect(afterBeamTop.dir.z).toBeGreaterThan(0);
    expect(afterBeamTop.dist).toBeCloseTo(orthoDistBefore, 2);

    // 4. Explode (X) + Look Normal targets the part's EXPLODED displayed world center!
    await page.getByTestId('projection-persp').click();
    await page.getByTestId('assembly-explode-toggle').click();
    await page.getByTestId('camera-view-home').click();
    await waitForAssemblyCameraSettled(page);

    const explodedLeg4Center = await page.evaluate(
      (id: string) => window.__knifelineAssemblyTest!.getDisplayedPosition(id)!,
      LEG_B2_ID,
    );
    expect(
      Math.hypot(
        explodedLeg4Center.x - leg4Center.x,
        explodedLeg4Center.y - leg4Center.y,
        explodedLeg4Center.z - leg4Center.z,
      ),
    ).toBeGreaterThan(2);

    const leg4FrontExploded = await pickBestFace(LEG_B2_ID, 'front');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('n');
    await page.mouse.click(leg4FrontExploded.pt.x, leg4FrontExploded.pt.y);
    await waitForAssemblyCameraSettled(page);

    const afterExplodedNormal = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraTarget(),
    );
    expect(afterExplodedNormal.x).toBeCloseTo(explodedLeg4Center.x, 2);
    expect(afterExplodedNormal.y).toBeCloseTo(explodedLeg4Center.y, 2);
    expect(afterExplodedNormal.z).toBeCloseTo(explodedLeg4Center.z, 2);

    await tracker.assertClean(page);
  });

  test('Journey 12: ? Keyboard Shortcut & Assembly Keyboard Shortcuts Modal', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Cut Editor: typing `?` inside CodeMirror inserts text and does NOT open DslHelpModal
    const cmContent = page.locator('[data-testid="cut-dsl-editor"] .cm-content');
    const dslDialog = page.getByRole('dialog', {
      name: 'Cut DSL Syntax Reference',
    });
    await cmContent.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' # ?');
    await expect(cmContent).toContainText('# ?');
    await expect(dslDialog).toHaveCount(0);

    // Undo the comment edit and blur CodeMirror
    await page.keyboard.press('Control+z');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });

    // Pressing `?` outside CodeMirror opens DslHelpModal, and pressing `?` again closes it
    await page.keyboard.press('?');
    await expect(dslDialog).toBeVisible();
    await expect(dslDialog).toHaveAttribute('aria-modal', 'true');
    await page.keyboard.press('?');
    await expect(dslDialog).toHaveCount(0);

    // Re-open with `?` and close with Escape
    await page.keyboard.press('?');
    await expect(dslDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dslDialog).toHaveCount(0);

    // 2. Assembly View: `?` button and `?` shortcut toggle AssemblyHelpModal cleanly
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    const helpBtn = page.getByTestId('assembly-help-button');
    await expect(helpBtn).toBeVisible();
    await expect(helpBtn).toHaveAttribute('title', 'Keyboard shortcuts (?)');

    const assemblyHelpDialog = page.getByRole('dialog', {
      name: 'Assembly Keyboard Shortcuts',
    });

    // Click `?` button -> opens dialog with all 4 sections & key shortcuts
    await helpBtn.click();
    await expect(assemblyHelpDialog).toBeVisible();
    await expect(assemblyHelpDialog).toHaveAttribute('aria-modal', 'true');
    await expect(assemblyHelpDialog).toContainText('Tools & Alignment');
    await expect(assemblyHelpDialog).toContainText('Camera & View');
    await expect(assemblyHelpDialog).toContainText('Editing & History');
    await expect(assemblyHelpDialog).toContainText('Workspace & Files');
    await expect(assemblyHelpDialog).toContainText('Look Normal to Face');
    await expect(assemblyHelpDialog).toContainText('Ctrl+Drag Screen Plane');
    await expect(assemblyHelpDialog).toContainText('Ctrl+Shift+S');

    // Wait two animation frames so the 3D scene behind the backdrop is crisp, then capture 1280x800 screenshot
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-help-modal.png');

    // Close via Escape
    await page.keyboard.press('Escape');
    await expect(assemblyHelpDialog).toHaveCount(0);

    // Toggle open and closed via `?` keyboard shortcut
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('?');
    await expect(assemblyHelpDialog).toBeVisible();
    await page.keyboard.press('?');
    await expect(assemblyHelpDialog).toHaveCount(0);

    // Typing `?` inside an input (project title) must NOT open AssemblyHelpModal
    await page.getByTitle('Click to rename project').click();
    const titleInput = page.getByLabel('Project title');
    await expect(titleInput).toBeVisible();
    await titleInput.type('?');
    await expect(assemblyHelpDialog).toHaveCount(0);
    await titleInput.press('Escape');

    await tracker.assertClean(page);
  });

  test('Journey 13: Escape blurs Cut Editor CodeMirror so global shortcuts work immediately', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    const cmContent = page.locator('[data-testid="cut-dsl-editor"] .cm-content');
    await expect(cmContent).toBeVisible();
    const initialText = await cmContent.innerText();

    // 1. Focus CodeMirror, press Escape -> .cm-content blurs cleanly
    await cmContent.click();
    await expect(cmContent).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(cmContent).not.toBeFocused();

    // 2. Global `?` shortcut works immediately after Escape and modal Escape still closes it cleanly
    const dslDialog = page.getByRole('dialog', {
      name: 'Cut DSL Syntax Reference',
    });
    await page.keyboard.press('?');
    await expect(dslDialog).toBeVisible();
    await expect(dslDialog).toContainText('defocus it for global shortcuts');
    await page.keyboard.press('Escape');
    await expect(dslDialog).toHaveCount(0);

    // 3. Re-focus CodeMirror, press Escape, then press `a` -> switches immediately to Assembly without inserting `a`
    await cmContent.click();
    await expect(cmContent).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(cmContent).not.toBeFocused();

    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();

    // Return to Cut Editor via `e` and confirm the script text was not modified
    await page.keyboard.press('e');
    await expect(cmContent).toBeVisible();
    expect(await cmContent.innerText()).toBe(initialText);

    await tracker.assertClean(page);
  });

  test('Journey 14: 2D Parametric Drawing Mode, Solver, Measures, Bidirectional Hover & Autosave', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Verify `Drawing [W]` tab sits FIRST before `Cut Editor [E]`
    const drawingTab = page.getByTestId('mode-tab-drawing');
    const cutEditorTab = page.getByTestId('mode-tab-cut-editor');
    await expect(drawingTab).toBeVisible();
    await expect(drawingTab).toContainText('Drawing');
    await expect(drawingTab).toContainText('W');
    const drawingTabBox = await drawingTab.boundingBox();
    const cutEditorTabBox = await cutEditorTab.boundingBox();
    expect(drawingTabBox).not.toBeNull();
    expect(cutEditorTabBox).not.toBeNull();
    expect(drawingTabBox!.x).toBeLessThan(cutEditorTabBox!.x);

    // Press global `w` outside inputs/CodeMirror to switch to Drawing Mode
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await expect(page.getByTestId('drawing-canvas')).toBeVisible();
    await expect(page.getByTestId('drawing-solver-status')).toContainText('Solved');
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const toScreen = async (wx: number, wy: number) =>
      page.evaluate(
        ({ x, y }) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        { x: wx, y: wy },
      );

    // 2. Draw a parametric Rectangle (-14, -4) -> (4, 8) (18" × 12", adds 4 lines + 4 auto H/V constraints)
    await page.getByTestId('drawing-tool-rectangle').click();
    await expect(page.getByTestId('drawing-tool-rectangle')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const r1 = await toScreen(-14, -4);
    const r2 = await toScreen(4, 8);
    await page.mouse.click(r1.x, r1.y);
    await page.mouse.click(r2.x, r2.y);

    const afterRect = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(afterRect.points).toHaveLength(4);
    expect(afterRect.lines).toHaveLength(4);
    expect(afterRect.constraints).toHaveLength(4); // 2 horizontal + 2 vertical
    expect(afterRect.status).toBe('solved');

    const bottomLineId = afterRect.lines[0].id;
    const topLineId = afterRect.lines[2].id;

    // 3. Draw two angled brace lines using Line (S) tool
    await page.getByTestId('drawing-tool-line').click();
    const l1a = await toScreen(10, -4);
    const l1b = await toScreen(15, 8);
    await page.mouse.click(l1a.x, l1a.y);
    await page.mouse.click(l1b.x, l1b.y);
    await page.keyboard.press('Enter'); // end polyline chain (stays in Line tool)

    const l2a = await toScreen(14, -4);
    const l2b = await toScreen(17, 8);
    await page.mouse.click(l2a.x, l2a.y);
    await page.mouse.click(l2b.x, l2b.y);
    await page.keyboard.press('Escape'); // exit Line tool to Select

    // 4. Draw a Circle at (-5, 2) with radius 2.5" using Circle (C) tool
    await page.getByTestId('drawing-tool-circle').click();
    const cc = await toScreen(-5, 2);
    const cr = await toScreen(-2.5, 2);
    await page.mouse.click(cc.x, cc.y);
    await page.mouse.click(cr.x, cr.y);

    // 5. Add a Text annotation using Text (T) tool
    await page.getByTestId('drawing-tool-text').click();
    const txtPos = await toScreen(-14, 12.5);
    await page.mouse.click(txtPos.x, txtPos.y);
    const textInput = page.getByTestId('drawing-text-input');
    await expect(textInput).toBeVisible();
    await textInput.fill('Apron Frame Elevation · 2x4');
    await textInput.press('Enter');
    await expect(textInput).toHaveCount(0);

    // Switch to Select (V) and verify all created geometry
    await page.getByTestId('drawing-tool-select').click();
    const afterDraw = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(afterDraw.lines).toHaveLength(6);
    expect(afterDraw.circles).toHaveLength(1);
    expect(afterDraw.texts).toHaveLength(1);
    expect(afterDraw.texts[0].text).toBe('Apron Frame Elevation · 2x4');

    const braceLine1Id = afterDraw.lines[4].id;
    const braceLine2Id = afterDraw.lines[5].id;

    // 6. Add a non-driving cyan `Measure` on the rectangle's top horizontal line BEFORE changing bottom length
    //    Click Measure (M), click top line midpoint, then press Enter to place Length at default offset
    await page.getByTestId('drawing-tool-measure').click();
    const topMid = await toScreen(-5, 8);
    await page.mouse.click(topMid.x, topMid.y);
    await expect(page.getByTestId('drawing-smart-dim-preview')).toBeVisible();
    await page.keyboard.press('Enter');

    const afterMeasure = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    const measureCn = afterMeasure.constraints.find(
      (c) => c.kind === 'length' && c.driven && c.entityIds[0] === topLineId,
    );
    expect(measureCn).toBeDefined();
    await expect(
      page.getByTestId(`drawing-constraint-row-${measureCn!.id}`),
    ).toContainText('Measure');
    await expect(
      page.getByTestId(`drawing-constraint-value-${measureCn!.id}`),
    ).toContainText('18"');

    // 7. Apply driving `Length` constraint to bottom line via unified Dimension [D], then edit inline to `24"`!
    await page.getByTestId('drawing-tool-dimension').click();
    const botMid = await toScreen(-5, -4);
    await page.mouse.click(botMid.x, botMid.y);
    await page.keyboard.press('Enter');

    const canvasValInput = page.getByTestId('drawing-canvas-value-input');
    await expect(canvasValInput).toBeVisible();
    await canvasValInput.fill('24"');
    await canvasValInput.press('Enter');
    await expect(canvasValInput).toHaveCount(0);

    const afterLen = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    const lengthCn = afterLen.constraints.find(
      (c) => c.kind === 'length' && !c.driven && c.entityIds[0] === bottomLineId,
    );
    expect(lengthCn).toBeDefined();

    // Verify solver stretched bottom line to exact 24" AND non-driving Measure on top line updated live to 24" with Solved status!
    await expect(
      page.getByTestId(`drawing-constraint-value-${lengthCn!.id}`),
    ).toContainText('24"');
    await expect(
      page.getByTestId(`drawing-constraint-value-${measureCn!.id}`),
    ).toContainText('24"');
    await expect(page.getByTestId('drawing-solver-status')).toContainText('Solved');

    const solvedWidth = await page.evaluate((lnId: string) => {
      const st = window.__knifelineDrawingTest!.getState();
      const ln = st.lines.find((l) => l.id === lnId)!;
      const p1 = st.points.find((p) => p.id === ln.p1Id)!;
      const p2 = st.points.find((p) => p.id === ln.p2Id)!;
      return Math.hypot(p2.x - p1.x, p2.y - p1.y);
    }, bottomLineId);
    expect(solvedWidth).toBeCloseTo(24, 3);

    // 8. Apply `Parallel` constraint to the two brace lines via command-first picking
    const getLineMidScreen = async (lnId: string) =>
      page.evaluate((id: string) => {
        const helper = window.__knifelineDrawingTest!;
        const st = helper.getState();
        const ln = st.lines.find((l) => l.id === id)!;
        const p1 = st.points.find((p) => p.id === ln.p1Id)!;
        const p2 = st.points.find((p) => p.id === ln.p2Id)!;
        return helper.worldToScreen((p1.x + p2.x) * 0.5, (p1.y + p2.y) * 0.5);
      }, lnId);

    await page.getByTestId('drawing-tool-constraint').click();
    await page.getByTestId('drawing-tool-parallel').click();
    const b1Mid = await getLineMidScreen(braceLine1Id);
    const b2Mid = await getLineMidScreen(braceLine2Id);
    await page.mouse.click(b1Mid.x, b1Mid.y);
    await page.mouse.click(b2Mid.x, b2Mid.y);

    const parallelCross = await page.evaluate(
      ({ id1, id2 }) => {
        const st = window.__knifelineDrawingTest!.getState();
        const l1 = st.lines.find((l) => l.id === id1)!;
        const l2 = st.lines.find((l) => l.id === id2)!;
        const a1 = st.points.find((p) => p.id === l1.p1Id)!;
        const b1 = st.points.find((p) => p.id === l1.p2Id)!;
        const a2 = st.points.find((p) => p.id === l2.p1Id)!;
        const b2 = st.points.find((p) => p.id === l2.p2Id)!;
        const d1x = b1.x - a1.x;
        const d1y = b1.y - a1.y;
        const d2x = b2.x - a2.x;
        const d2y = b2.y - a2.y;
        return (
          Math.abs(d1x * d2y - d1y * d2x) /
          (Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y))
        );
      },
      { id1: braceLine1Id, id2: braceLine2Id },
    );
    expect(parallelCross).toBeLessThan(1e-3);

    // 9. Apply `Angle` constraint between bottom horizontal line and braceLine1 via Dimension [D], and set it to `75°`
    await page.getByTestId('drawing-tool-dimension').click();
    const botMidAfter = await getLineMidScreen(bottomLineId);
    const b1MidAfter = await getLineMidScreen(braceLine1Id);
    await page.mouse.click(botMidAfter.x, botMidAfter.y);
    await page.mouse.click(b1MidAfter.x, b1MidAfter.y);
    await page.keyboard.press('Enter');

    const angleCanvasInput = page.getByTestId('drawing-canvas-value-input');
    await expect(angleCanvasInput).toBeVisible();
    await angleCanvasInput.fill('75°');
    await angleCanvasInput.press('Enter');
    await expect(angleCanvasInput).toHaveCount(0);

    const afterAngle = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    const angleCn = afterAngle.constraints.find((c) => c.kind === 'angle');
    expect(angleCn).toBeDefined();
    await expect(
      page.getByTestId(`drawing-constraint-value-${angleCn!.id}`),
    ).toContainText('75.0°');
    await expect(page.getByTestId('drawing-solver-status')).toContainText('Solved');

    // Frame drawing cleanly via Home (0)
    await page.getByTestId('drawing-home-button').click();

    // 10. Bidirectional hover highlighting:
    //     A) Hover sidebar row -> highlights BOTH sidebar row AND canvas badge AND referenced line
    const lengthRow = page.getByTestId(`drawing-constraint-row-${lengthCn!.id}`);
    const lengthBadge = page.getByTestId(
      `drawing-constraint-badge-${lengthCn!.id}`,
    );
    const bottomLineSvg = page.getByTestId(`drawing-line-${bottomLineId}`);

    await lengthRow.hover();
    await expect(lengthRow).toHaveAttribute('data-highlighted', 'true');
    await expect(lengthBadge).toHaveAttribute('data-highlighted', 'true');
    await expect(bottomLineSvg).toHaveAttribute('data-highlighted', 'true');

    // Capture crisp 1280x800 screenshot showing Drawing mode with active bidirectional hover highlight
    await maybeCaptureScreenshot(page, 'drawing-mode.png');

    // Move mouse off sidebar to clear hover
    await page.mouse.move(10, 10);
    await expect(lengthRow).toHaveAttribute('data-highlighted', 'false');
    await expect(lengthBadge).toHaveAttribute('data-highlighted', 'false');

    //     B) Hover canvas badge -> highlights BOTH canvas badge AND sidebar row!
    await lengthBadge.hover();
    await expect(lengthBadge).toHaveAttribute('data-highlighted', 'true');
    await expect(lengthRow).toHaveAttribute('data-highlighted', 'true');
    await expect(bottomLineSvg).toHaveAttribute('data-highlighted', 'true');

    // 11. Scoped Ctrl+Z Drawing undo (add a point, verify count increases, Ctrl+Z undoes cleanly)
    const countBeforePoint = await page.evaluate(
      () => window.__knifelineDrawingTest!.getState().points.length,
    );
    await page.getByTestId('drawing-tool-point').click();
    const extraPt = await toScreen(0, -10);
    await page.mouse.click(extraPt.x, extraPt.y);
    expect(
      await page.evaluate(
        () => window.__knifelineDrawingTest!.getState().points.length,
      ),
    ).toBe(countBeforePoint + 1);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('Control+z');
    expect(
      await page.evaluate(
        () => window.__knifelineDrawingTest!.getState().points.length,
      ),
    ).toBe(countBeforePoint);

    // 12. `?` shortcut toggles DrawingHelpModal cleanly
    const helpDialog = page.getByRole('dialog', {
      name: 'Drawing Keyboard Shortcuts',
    });
    await page.keyboard.press('?');
    await expect(helpDialog).toBeVisible();
    await expect(helpDialog).toHaveAttribute('aria-modal', 'true');
    await expect(helpDialog).toContainText('Draw Tools');
    await expect(helpDialog).toContainText('Constraint Submode');
    await page.keyboard.press('?');
    await expect(helpDialog).toHaveCount(0);

    // 13. Hybrid autosave restores Drawing seamlessly across page.reload()
    await page.reload();
    await expect(page.getByTestId('mode-tab-drawing')).toBeVisible();
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const restored = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(restored.lines).toHaveLength(6);
    expect(restored.circles).toHaveLength(1);
    expect(restored.texts).toHaveLength(1);
    expect(restored.texts[0].text).toBe('Apron Frame Elevation · 2x4');
    expect(restored.constraints.length).toBeGreaterThanOrEqual(8);
    expect(restored.status).toBe('solved');
    await expect(
      page.getByTestId(`drawing-constraint-value-${lengthCn!.id}`),
    ).toContainText('24"');
    await expect(
      page.getByTestId(`drawing-constraint-value-${measureCn!.id}`),
    ).toContainText('24"');

    await tracker.assertClean(page);
  });

  test('Journey 15: Diagonal 2x4 brace between parallel beams — line snap, line-to-line distance, decimal readout, miter & length', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Switch to Drawing mode via global `W` shortcut
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await expect(page.getByTestId('drawing-canvas')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const toScreen = async (wx: number, wy: number) =>
      page.evaluate(
        ({ x, y }) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        { x: wx, y: wy },
      );

    const getPointScreen = async (ptId: string) =>
      page.evaluate((id: string) => {
        const helper = window.__knifelineDrawingTest!;
        const pt = helper.getState().points.find((p) => p.id === id)!;
        return helper.worldToScreen(pt.x, pt.y);
      }, ptId);

    const getLinePointScreen = async (lnId: string, t = 0.5) =>
      page.evaluate(
        ({ id, frac }) => {
          const helper = window.__knifelineDrawingTest!;
          const st = helper.getState();
          const ln = st.lines.find((l) => l.id === id)!;
          const p1 = st.points.find((p) => p.id === ln.p1Id)!;
          const p2 = st.points.find((p) => p.id === ln.p2Id)!;
          return helper.worldToScreen(
            p1.x + frac * (p2.x - p1.x),
            p1.y + frac * (p2.y - p1.y),
          );
        },
        { id: lnId, frac: t },
      );

    // 2. Draw the opening rectangle (`Rect (R)`), Fix bottom-left P_bl, set horizontal = 32", vertical = 20"
    await page.getByTestId('drawing-tool-rectangle').click();
    const r1 = await toScreen(-12, -8);
    const r2 = await toScreen(12, 8);
    await page.mouse.click(r1.x, r1.y);
    await page.mouse.click(r2.x, r2.y);

    const rectState = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(rectState.points).toHaveLength(4);
    expect(rectState.lines).toHaveLength(4);
    const [pBL, , pTR] = rectState.points;
    const [bottomLine, , topLine, leftLine] = rectState.lines;

    // Fix P_bl
    await page.getByTestId('drawing-tool-constraint').click();
    await page.getByTestId('drawing-tool-fix').click();
    const pBLScreen = await getPointScreen(pBL.id);
    await page.mouse.click(pBLScreen.x, pBLScreen.y);

    // Set horizontal length = 32" on bottom edge via unified Dimension [D]
    await page.getByTestId('drawing-tool-dimension').click();
    const botMid = await getLinePointScreen(bottomLine.id, 0.5);
    await page.mouse.click(botMid.x, botMid.y);
    await page.keyboard.press('Enter');
    let valInput = page.getByTestId('drawing-canvas-value-input');
    await expect(valInput).toBeVisible();
    await valInput.fill('32"');
    await valInput.press('Enter');
    await expect(valInput).toHaveCount(0);

    let st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const widthCn = st.constraints.find(
      (c) => c.kind === 'length' && c.entityIds[0] === bottomLine.id,
    )!;
    expect(widthCn).toBeDefined();

    // Set vertical length = 20" on left edge via unified Dimension [D]
    await page.getByTestId('drawing-tool-dimension').click();
    const leftMid = await getLinePointScreen(leftLine.id, 0.5);
    await page.mouse.click(leftMid.x, leftMid.y);
    await page.keyboard.press('Enter');
    valInput = page.getByTestId('drawing-canvas-value-input');
    await expect(valInput).toBeVisible();
    await valInput.fill('20"');
    await valInput.press('Enter');
    await expect(valInput).toHaveCount(0);

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const heightCn = st.constraints.find(
      (c) => c.kind === 'length' && c.entityIds[0] === leftLine.id,
    )!;
    expect(heightCn).toBeDefined();

    // Fit view so the entire 32" × 20" opening sits cleanly inside the canvas
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('0');

    // 3. Draw the 4-sided diagonal 2x4 parallelogram using Line (S) with real pointer clicks:
    //    P_bl (point snap) -> bottom edge (line snap -> auto point-on-line!) ->
    //    P_tr (point snap) -> top edge (line snap -> auto point-on-line!) -> P_bl
    await page.getByTestId('drawing-tool-line').click();

    const pBLNow = await getPointScreen(pBL.id);
    await page.mouse.click(pBLNow.x, pBLNow.y);

    // Hover & click on bottom edge (~20% along bottom edge from P_bl)
    const botSnapScreen = await getLinePointScreen(bottomLine.id, 0.2);
    await page.mouse.move(botSnapScreen.x, botSnapScreen.y);
    await expect(page.getByTestId('drawing-line-snap-indicator')).toBeVisible();
    await page.mouse.click(botSnapScreen.x, botSnapScreen.y);

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const polAfterBot = st.constraints.filter((c) => c.kind === 'point-on-line');
    expect(polAfterBot).toHaveLength(1);
    expect(polAfterBot[0].entityIds).toContain(bottomLine.id);

    // Click P_tr (point snap)
    const pTRNow = await getPointScreen(pTR.id);
    await page.mouse.click(pTRNow.x, pTRNow.y);

    // Hover & click on top edge (~80% along top edge from P_tl toward P_tr)
    const topSnapScreen = await getLinePointScreen(topLine.id, 0.8);
    await page.mouse.move(topSnapScreen.x, topSnapScreen.y);
    await expect(page.getByTestId('drawing-line-snap-indicator')).toBeVisible();
    await page.mouse.click(topSnapScreen.x, topSnapScreen.y);

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const polAfterTop = st.constraints.filter((c) => c.kind === 'point-on-line');
    expect(polAfterTop).toHaveLength(2);
    expect(
      polAfterTop.some((c) => c.entityIds.includes(topLine.id)),
    ).toBe(true);

    // Close back to P_bl and press Esc to end polyline chain
    await page.mouse.click(pBLNow.x, pBLNow.y);
    await page.keyboard.press('Escape');

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    expect(st.lines).toHaveLength(8);
    const rightLongEdge = st.lines[5]; // P_b1 -> P_tr
    const leftLongEdge = st.lines[7]; // P_t1 -> P_bl

    // 4. Apply line-to-line Distance between the two long edges via Dimension [D] (+ Tab if near-parallel) and set it to `3 1/2"`
    await page.getByTestId('drawing-tool-dimension').click();
    const leftLongMid = await getLinePointScreen(leftLongEdge.id, 0.5);
    const rightLongMid = await getLinePointScreen(rightLongEdge.id, 0.5);
    await page.mouse.click(leftLongMid.x, leftLongMid.y);
    await page.mouse.click(rightLongMid.x, rightLongMid.y);
    const bracePreviewKind = await page
      .getByTestId('drawing-smart-dim-preview')
      .getAttribute('data-preview-kind');
    if (bracePreviewKind !== 'distance') {
      await page.keyboard.press('Tab');
    }
    await page.keyboard.press('Enter');
    valInput = page.getByTestId('drawing-canvas-value-input');
    await expect(valInput).toBeVisible();
    await valInput.fill('3 1/2"');
    await valInput.press('Enter');
    await expect(valInput).toHaveCount(0);

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const braceWidthCn = st.constraints.find(
      (c) =>
        c.kind === 'distance' &&
        !c.driven &&
        c.entityIds.includes(leftLongEdge.id) &&
        c.entityIds.includes(rightLongEdge.id),
    )!;
    expect(braceWidthCn).toBeDefined();

    const braceCheck = await page.evaluate(
      ({ l1Id, l2Id }) => {
        const state = window.__knifelineDrawingTest!.getState();
        const l1 = state.lines.find((l) => l.id === l1Id)!;
        const l2 = state.lines.find((l) => l.id === l2Id)!;
        const a1 = state.points.find((p) => p.id === l1.p1Id)!;
        const b1 = state.points.find((p) => p.id === l1.p2Id)!;
        const a2 = state.points.find((p) => p.id === l2.p1Id)!;
        const b2 = state.points.find((p) => p.id === l2.p2Id)!;
        const d1x = b1.x - a1.x;
        const d1y = b1.y - a1.y;
        const d2x = b2.x - a2.x;
        const d2y = b2.y - a2.y;
        const len1 = Math.hypot(d1x, d1y);
        const len2 = Math.hypot(d2x, d2y);
        const crossNorm = Math.abs(d1x * d2y - d1y * d2x) / (len1 * len2);
        const mx = (a2.x + b2.x) * 0.5;
        const my = (a2.y + b2.y) * 0.5;
        const perpDist =
          Math.abs(d1x * (my - a1.y) - d1y * (mx - a1.x)) / len1;
        return {
          status: state.status,
          conflictedCount: state.conflictedIds.length,
          crossNorm,
          perpDist,
        };
      },
      { l1Id: leftLongEdge.id, l2Id: rightLongEdge.id },
    );
    expect(braceCheck.status).toBe('solved');
    expect(braceCheck.conflictedCount).toBe(0);
    expect(braceCheck.crossNorm).toBeLessThan(1e-4);
    expect(braceCheck.perpDist).toBeCloseTo(3.5, 4);

    // 5. Clear selection & toggle Construction (Q), draw perpendicular square-cut reference line from P_proj (past P_t1) to P_tr,
    //    apply Perpendicular to leftLongEdge and Point on Line putting P_proj on leftLongEdge
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('Escape'); // clear rectangle selection so Q toggles construction draw mode
    await page.keyboard.press('q');
    await expect(page.getByTestId('drawing-construction-toggle')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.getByTestId('drawing-tool-line').click();
    const pTRWorld = await page.evaluate((id: string) => {
      const pt = window.__knifelineDrawingTest!
        .getState()
        .points.find((p) => p.id === id)!;
      return { x: pt.x, y: pt.y };
    }, pTR.id);

    // Place P_proj roughly perpendicular above-left of P_tr, then snap end to P_tr
    // (directing P_proj -> P_tr aligns with topLine P_tl -> P_tr for the acute 52.67° miter wedge)
    const pProjGuessScreen = await toScreen(pTRWorld.x - 2.1, pTRWorld.y + 2.8);
    const pTRScreen2 = await getPointScreen(pTR.id);
    await page.mouse.click(pProjGuessScreen.x, pProjGuessScreen.y);
    await page.mouse.click(pTRScreen2.x, pTRScreen2.y);
    await page.keyboard.press('Escape');
    await page.keyboard.press('q'); // turn construction draw mode back off

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const sqCutLine = st.lines[st.lines.length - 1];
    expect(sqCutLine.construction).toBe(true);
    const pProjId = sqCutLine.p1Id;

    // Perpendicular: sqCutLine ⟂ leftLongEdge
    await page.getByTestId('drawing-tool-constraint').click();
    await page.getByTestId('drawing-tool-perpendicular').click();
    const sqMid = await getLinePointScreen(sqCutLine.id, 0.5);
    const leftLongMid2 = await getLinePointScreen(leftLongEdge.id, 0.45);
    await page.mouse.click(sqMid.x, sqMid.y);
    await page.mouse.click(leftLongMid2.x, leftLongMid2.y);

    // Point on Line (via unified Coincident [C]): P_proj on leftLongEdge
    await page.getByTestId('drawing-tool-constraint').click();
    await page.getByTestId('drawing-tool-coincident').click();
    const pProjScreen = await getPointScreen(pProjId);
    const leftLongMid3 = await getLinePointScreen(leftLongEdge.id, 0.45);
    await page.mouse.click(pProjScreen.x, pProjScreen.y);
    await page.mouse.click(leftLongMid3.x, leftLongMid3.y);

    await expect(page.getByTestId('drawing-solver-status')).toContainText('Solved');

    // 6. Add two driven Measurements (M):
    //    6a. Long-point-to-long-point length: P_bl to P_proj
    await page.getByTestId('drawing-tool-measure').click();
    const pBLScreen3 = await getPointScreen(pBL.id);
    const pProjScreen2 = await getPointScreen(pProjId);
    await page.mouse.click(pBLScreen3.x, pBLScreen3.y);
    await page.mouse.click(pProjScreen2.x, pProjScreen2.y);
    await page.keyboard.press('Enter');

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const expectedLen = Math.sqrt(32 * 32 + 20 * 20 - 3.5 * 3.5);
    const lenMeas = st.constraints.find(
      (c) =>
        c.kind === 'distance' &&
        c.driven &&
        c.entityIds.includes(pBL.id) &&
        c.entityIds.includes(pProjId),
    )!;
    expect(lenMeas).toBeDefined();
    expect(Math.abs((lenMeas.value ?? 0) - expectedLen)).toBeLessThan(0.005);

    const lenMeasValBtn = page.getByTestId(
      `drawing-constraint-value-${lenMeas.id}`,
    );
    await expect(lenMeasValBtn).toContainText('37 9/16"');
    await expect(lenMeasValBtn).toContainText('37.573"');

    //    6b. Miter saw angle: construction square-cut line & top beam's inner edge (topLine)
    await page.getByTestId('drawing-tool-measure').click();
    const sqMid2 = await getLinePointScreen(sqCutLine.id, 0.5);
    const topLeftSpan = await getLinePointScreen(topLine.id, 0.35);
    await page.mouse.click(sqMid2.x, sqMid2.y);
    await page.mouse.click(topLeftSpan.x, topLeftSpan.y);
    await page.keyboard.press('Enter');

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const expectedMiter =
      90 -
      ((Math.atan2(20, 32) + Math.asin(3.5 / Math.hypot(32, 20))) * 180) /
        Math.PI;
    const miterMeas = st.constraints.find(
      (c) =>
        c.kind === 'angle' &&
        c.driven &&
        c.entityIds.includes(sqCutLine.id) &&
        c.entityIds.includes(topLine.id),
    )!;
    expect(miterMeas).toBeDefined();
    expect(Math.abs((miterMeas.value ?? 0) - expectedMiter)).toBeLessThan(0.1);
    expect(st.status).toBe('solved');
    expect(st.conflictedIds).toEqual([]);

    const miterValBtn = page.getByTestId(
      `drawing-constraint-value-${miterMeas.id}`,
    );
    await expect(miterValBtn).toContainText('52.67°');
    await expect(
      page.getByTestId(`drawing-constraint-badge-${miterMeas.id}`),
    ).toContainText('52.67°');

    // 7. Fit view (`0`), clear selection & hover, scroll sidebar to show Measurements & decimal readout, and capture `diagonal-2x4-brace.png`
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      const list = document.querySelector('[data-testid="drawing-constraints-list"]');
      if (list) list.scrollTop = list.scrollHeight;
    });
    await page.mouse.move(10, 10);
    await page.keyboard.press('0');
    await page.keyboard.press('Escape');
    await maybeCaptureScreenshot(page, 'diagonal-2x4-brace.png');

    // Bonus verification: Measure (M) on 2 parallel lines (bottomLine & topLine) auto-creates a driven Distance (20") instead of Angle!
    await page.getByTestId('drawing-tool-measure').click();
    const botSpan = await getLinePointScreen(bottomLine.id, 0.65);
    const topSpan = await getLinePointScreen(topLine.id, 0.35);
    await page.mouse.click(botSpan.x, botSpan.y);
    await page.mouse.click(topSpan.x, topSpan.y);
    await page.keyboard.press('Enter');

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const parallelDistMeas = st.constraints.find(
      (c) =>
        c.kind === 'distance' &&
        c.driven &&
        c.entityIds.includes(bottomLine.id) &&
        c.entityIds.includes(topLine.id),
    )!;
    expect(parallelDistMeas).toBeDefined();
    expect(parallelDistMeas.value).toBeCloseTo(20, 3);

    await tracker.assertClean(page);
  });

  test('Journey 16: Export Drawing shape to Cut Editor — valid diagonal 2x4 export and unsupported shape error dialogs', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Switch to Drawing mode (`W`) and construct a valid diagonal 2x4 brace
    //    inside a 32" × 20" opening (same geometry as Journey 15)
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await expect(page.getByTestId('drawing-canvas')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const toScreen = async (wx: number, wy: number) =>
      page.evaluate(
        ({ x, y }) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        { x: wx, y: wy },
      );

    const getPointScreen = async (ptId: string) =>
      page.evaluate((id: string) => {
        const helper = window.__knifelineDrawingTest!;
        const pt = helper.getState().points.find((p) => p.id === id)!;
        return helper.worldToScreen(pt.x, pt.y);
      }, ptId);

    const getLinePointScreen = async (lnId: string, t = 0.5) =>
      page.evaluate(
        ({ id, frac }) => {
          const helper = window.__knifelineDrawingTest!;
          const st = helper.getState();
          const ln = st.lines.find((l) => l.id === id)!;
          const p1 = st.points.find((p) => p.id === ln.p1Id)!;
          const p2 = st.points.find((p) => p.id === ln.p2Id)!;
          return helper.worldToScreen(
            p1.x + frac * (p2.x - p1.x),
            p1.y + frac * (p2.y - p1.y),
          );
        },
        { id: lnId, frac: t },
      );

    // Draw opening rectangle and constrain to 32" × 20" with fixed P_bl
    await page.getByTestId('drawing-tool-rectangle').click();
    const r1 = await toScreen(-12, -8);
    const r2 = await toScreen(12, 8);
    await page.mouse.click(r1.x, r1.y);
    await page.mouse.click(r2.x, r2.y);

    const rectState = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    const [pBL, , pTR] = rectState.points;
    const [bottomLine, , topLine, leftLine] = rectState.lines;

    await page.getByTestId('drawing-tool-constraint').click();
    await page.getByTestId('drawing-tool-fix').click();
    const pBLScreen = await getPointScreen(pBL.id);
    await page.mouse.click(pBLScreen.x, pBLScreen.y);

    await page.getByTestId('drawing-tool-dimension').click();
    const botMid = await getLinePointScreen(bottomLine.id, 0.5);
    await page.mouse.click(botMid.x, botMid.y);
    await page.keyboard.press('Enter');
    let valInput = page.getByTestId('drawing-canvas-value-input');
    await expect(valInput).toBeVisible();
    await valInput.fill('32"');
    await valInput.press('Enter');
    await expect(valInput).toHaveCount(0);
    let st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const widthCn = st.constraints.find(
      (c) => c.kind === 'length' && c.entityIds[0] === bottomLine.id,
    )!;

    await page.getByTestId('drawing-tool-dimension').click();
    const leftMid = await getLinePointScreen(leftLine.id, 0.5);
    await page.mouse.click(leftMid.x, leftMid.y);
    await page.keyboard.press('Enter');
    valInput = page.getByTestId('drawing-canvas-value-input');
    await expect(valInput).toBeVisible();
    await valInput.fill('20"');
    await valInput.press('Enter');
    await expect(valInput).toHaveCount(0);
    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const heightCn = st.constraints.find(
      (c) => c.kind === 'length' && c.entityIds[0] === leftLine.id,
    )!;
    expect(heightCn).toBeDefined();

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('0');

    // Draw 4-sided diagonal 2x4 brace and constrain width to 3 1/2"
    await page.getByTestId('drawing-tool-line').click();
    const pBLNow = await getPointScreen(pBL.id);
    await page.mouse.click(pBLNow.x, pBLNow.y);
    const botSnapScreen = await getLinePointScreen(bottomLine.id, 0.2);
    await page.mouse.click(botSnapScreen.x, botSnapScreen.y);
    const pTRNow = await getPointScreen(pTR.id);
    await page.mouse.click(pTRNow.x, pTRNow.y);
    const topSnapScreen = await getLinePointScreen(topLine.id, 0.8);
    await page.mouse.click(topSnapScreen.x, topSnapScreen.y);
    await page.mouse.click(pBLNow.x, pBLNow.y);
    await page.keyboard.press('Escape');

    st = await page.evaluate(() => window.__knifelineDrawingTest!.getState());
    const rightLongEdge = st.lines[5];
    const leftLongEdge = st.lines[7];

    await page.getByTestId('drawing-tool-dimension').click();
    const leftLongMid = await getLinePointScreen(leftLongEdge.id, 0.5);
    const rightLongMid = await getLinePointScreen(rightLongEdge.id, 0.5);
    await page.mouse.click(leftLongMid.x, leftLongMid.y);
    await page.mouse.click(rightLongMid.x, rightLongMid.y);
    const bracePreviewKind16 = await page
      .getByTestId('drawing-smart-dim-preview')
      .getAttribute('data-preview-kind');
    if (bracePreviewKind16 !== 'distance') {
      await page.keyboard.press('Tab');
    }
    await page.keyboard.press('Enter');
    valInput = page.getByTestId('drawing-canvas-value-input');
    await expect(valInput).toBeVisible();
    await valInput.fill('3 1/2"');
    await valInput.press('Enter');
    await expect(valInput).toHaveCount(0);
    await expect(page.getByTestId('drawing-solver-status')).toContainText('Solved');

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('0');
    await page.keyboard.press('Escape');

    // 2. Activate Export (`X`), hover & click inside the diagonal 2x4 brace
    await page.keyboard.press('x');
    await expect(page.getByTestId('drawing-tool-export')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('drawing-tool-hint')).toContainText(
      'Click inside a closed shape to export to Cut Editor · Esc to cancel',
    );

    // Click empty space first to verify toast feedback
    const emptyPos = await toScreen(22, 0);
    await page.mouse.click(emptyPos.x, emptyPos.y);
    await expect(page.getByTestId('drawing-status-toast')).toContainText(
      'Click inside a closed shape to export',
    );

    // Compute exact midpoint of P_bl and P_tr (strictly inside the diagonal brace)
    const braceCenterScreen = await page.evaluate(
      ({ blId, trId }) => {
        const helper = window.__knifelineDrawingTest!;
        const pts = helper.getState().points;
        const a = pts.find((p) => p.id === blId)!;
        const b = pts.find((p) => p.id === trId)!;
        return helper.worldToScreen((a.x + b.x) * 0.5, (a.y + b.y) * 0.5);
      },
      { blId: pBL.id, trId: pTR.id },
    );

    await page.mouse.move(braceCenterScreen.x, braceCenterScreen.y);
    const hoverOverlay = page.getByTestId('drawing-export-hover-overlay');
    await expect(hoverOverlay).toBeVisible();
    await expect(hoverOverlay).toHaveAttribute('data-export-valid', 'true');
    await expect(hoverOverlay).toContainText('2x4');

    await page.mouse.click(braceCenterScreen.x, braceCenterScreen.y);

    const exportModal = page.getByRole('dialog', {
      name: 'Export to Cut Editor',
    });
    await expect(exportModal).toBeVisible();
    await expect(exportModal).toHaveAttribute('aria-modal', 'true');
    await expect(page.getByTestId('drawing-export-summary')).toContainText('2x4');
    await expect(page.getByTestId('drawing-export-summary')).toContainText(
      '37.573"',
    );
    const createdVarsBox = page.getByTestId('export-created-vars');
    await expect(createdVarsBox).toBeVisible();
    await expect(page.getByTestId('export-created-var-L1')).toContainText('L1');
    await expect(page.getByTestId('export-created-var-L1')).toContainText('37.573"');
    await expect(page.getByTestId('export-created-var-A1')).toContainText('A1');
    await expect(page.getByTestId('export-created-var-A1')).toContainText('52.67°');

    const dslPreview = page.getByTestId('drawing-export-dsl-preview');
    await expect(dslPreview).toContainText('stock 2x4');
    await expect(dslPreview).toContainText('trim left 0" miter A1');
    await expect(dslPreview).toContainText('crosscut L1 miter A1 as');

    // Verify duplicate/invalid name validation blocks export cleanly
    const partNameInput = page.getByTestId('drawing-export-part-name-input');
    const exportSubmitBtn = page.getByTestId('drawing-export-submit');
    await partNameInput.fill('crossmember');
    await expect(page.getByTestId('drawing-export-name-error')).toContainText(
      'already defined',
    );
    await expect(exportSubmitBtn).toBeDisabled();

    // 3. Type `diag_brace` (also confirms global `a`/`e` shortcuts are suppressed),
    //    capture export modal screenshot, and submit
    await partNameInput.fill('diag_brace');
    await expect(page.getByTestId('drawing-export-name-error')).toHaveCount(0);
    await expect(dslPreview).toContainText('# Exported from Drawing: diag_brace');
    await expect(dslPreview).toContainText('trim left 0" miter A1');
    await expect(dslPreview).toContainText(
      'crosscut L1 miter A1 as diag_brace',
    );
    await expect(dslPreview).not.toContainText('->');
    await expect(exportSubmitBtn).toBeEnabled();

    await maybeCaptureScreenshot(page, 'drawing-export-modal.png');

    await exportSubmitBtn.click();

    // 4. Assert app switches to Cut Editor with parametric L1/A1 DSL, Drawing Variables bar, and 0 diagnostics
    const cmContent = page.locator('[data-testid="cut-dsl-editor"] .cm-content');
    await expect(cmContent).toBeVisible();
    const fullCutScript = await cmContent.innerText();
    expect(fullCutScript).toContain('# Exported from Drawing: diag_brace');
    const exportedBlock = fullCutScript.slice(
      fullCutScript.indexOf('# Exported from Drawing: diag_brace'),
    );
    expect(exportedBlock).toContain('stock 2x4');
    expect(exportedBlock).toContain('trim left 0" miter A1');
    expect(exportedBlock).toContain('crosscut L1 miter A1 as diag_brace');
    expect(exportedBlock).not.toContain('->');
    expect(exportedBlock).not.toContain('@');
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);

    const drawingVarsBar = page.getByTestId('cut-editor-drawing-vars');
    await expect(drawingVarsBar).toBeVisible();
    await expect(page.getByTestId('drawing-var-pill-L1')).toContainText('37 9/16"');
    await expect(page.getByTestId('drawing-var-pill-L1')).toContainText('37.573"');
    await expect(page.getByTestId('drawing-var-pill-A1')).toContainText('52.67°');
    await expect(page.getByTestId('part-chip-diag_brace')).toBeVisible();
    await expect(page.getByTestId('part-chip-diag_brace')).toContainText('37 9/16"');

    // Switch to Assembly (`A`), verify `diag_brace` in Parts Library, and add an instance to Assembly
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const braceLibCard = page.getByTestId('library-part-diag_brace');
    await expect(braceLibCard).toBeVisible();
    await expect(braceLibCard).toContainText('37 9/16"');
    await page.getByTestId('add-part-diag_brace').click();
    await expect(braceLibCard).toContainText('×1');
    const overallDimsBefore =
      (await page.getByTestId('assembly-overall-dims').textContent()) ?? '';

    // 5. Live Parametric Propagation Test:
    //    Switch back to Drawing (`W`), edit the 32" opening length constraint to 40",
    //    and verify L1/A1, Cut Editor, and Assembly update live!
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    await page.getByTestId(`drawing-constraint-value-${widthCn.id}`).click();
    valInput = page.getByTestId('drawing-constraint-value-input');
    await valInput.fill('40"');
    await valInput.press('Enter');
    await expect(valInput).toHaveCount(0);
    await expect(page.getByTestId('drawing-solver-status')).toContainText('Solved');

    // Switch to Cut Editor (`E`) -> L1 auto-updated to 44 9/16" (44.584"), A1 to 58.95°, 0 diagnostics
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('e');
    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);
    await expect(page.getByTestId('drawing-var-pill-L1')).toContainText('44 9/16"');
    await expect(page.getByTestId('drawing-var-pill-L1')).toContainText('44.584"');
    await expect(page.getByTestId('drawing-var-pill-A1')).toContainText('58.95°');
    await expect(page.getByTestId('part-chip-diag_brace')).toContainText('44 9/16"');

    // Switch to Assembly (`A`) -> verify placed `diag_brace` and overall dimensions updated live!
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await expect(page.getByTestId('library-part-diag_brace')).toContainText(
      '44 9/16"',
    );
    await expect(page.getByTestId('library-part-diag_brace')).toContainText('×1');
    const overallDimsAfter =
      (await page.getByTestId('assembly-overall-dims').textContent()) ?? '';
    expect(overallDimsAfter).not.toEqual(overallDimsBefore);

    // 6. Manual Naming + Collision Error Test:
    //    Switch to Drawing (`W`), click the 40" length constraint row in the left sidebar,
    //    assign Variable Name `frame_w`, and capture `drawing-named-vars.png`.
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const widthRow = page.getByTestId(`drawing-constraint-row-${widthCn.id}`);
    await widthRow.click();
    await expect(widthRow).toHaveAttribute('data-selected', 'true');

    const varNameInput = page.getByTestId('drawing-constraint-name-input');
    await expect(varNameInput).toBeVisible();
    // Verify live validation rejects reserved keywords, and Escape cancels without saving/sticking error
    await varNameInput.fill('stock');
    await expect(page.getByTestId('drawing-constraint-name-error')).toContainText(
      /reserved/i,
    );
    await varNameInput.press('Escape');
    await expect(page.getByTestId('drawing-constraint-name-error')).toHaveCount(0);
    await expect(varNameInput).toHaveValue('');

    await varNameInput.fill('temp_cancel');
    await varNameInput.press('Escape');
    await expect(varNameInput).toHaveValue('');
    await expect(
      page.getByTestId(`drawing-constraint-var-badge-${widthCn.id}`),
    ).toHaveCount(0);

    await varNameInput.fill('frame_w');
    await expect(page.getByTestId('drawing-constraint-name-error')).toHaveCount(0);
    await varNameInput.press('Enter');

    await expect(
      page.getByTestId(`drawing-constraint-var-badge-${widthCn.id}`),
    ).toHaveText('frame_w');
    await expect(
      page.getByTestId(`drawing-constraint-badge-${widthCn.id}`),
    ).toContainText('frame_w: 40"');

    // Frame Drawing nicely and capture `drawing-named-vars.png`
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      const list = document.querySelector('[data-testid="drawing-constraints-list"]');
      if (list) list.scrollTop = list.scrollHeight;
    });
    await page.mouse.move(10, 10);
    await page.keyboard.press('0');
    await maybeCaptureScreenshot(page, 'drawing-named-vars.png');

    // Switch to Cut Editor (`E`), verify `frame_w` in Drawing Variables bar,
    // capture `cut-editor-drawing-vars.png`, test `frame_w - 2"`, and test collision diagnostic
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('e');
    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();
    await expect(page.getByTestId('drawing-var-pill-frame_w')).toBeVisible();
    await expect(page.getByTestId('drawing-var-pill-frame_w')).toContainText('40"');
    await maybeCaptureScreenshot(page, 'cut-editor-drawing-vars.png');

    // Verify clicking a Drawing Variable pill inserts its name into CodeMirror at cursor
    const scriptBeforeInsert = await cmContent.innerText();
    await replaceCodeMirrorContent(
      page,
      `${scriptBeforeInsert.trimEnd()}\n\nstock 2x4 8'\ncrosscut `,
    );
    await page.getByTestId('drawing-var-pill-frame_w').click();
    await page.keyboard.type(' - 2" as rail_check\n');
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);
    await expect(page.getByTestId('part-chip-rail_check')).toContainText('38"');

    const withFrameExpr = await cmContent.innerText();
    expect(withFrameExpr).toContain('crosscut frame_w - 2" as rail_check');

    // Append colliding local script variable `frame_w = 10"` -> verify collision diagnostic
    await replaceCodeMirrorContent(page, `${withFrameExpr.trimEnd()}\nframe_w = 10"\n`);
    const collisionBanner = page.getByTestId('cut-diagnostics-banner');
    await expect(collisionBanner).toBeVisible();
    await expect(collisionBanner).toContainText('collides with a Drawing variable');

    // Remove colliding line so diagnostics return to 0
    await replaceCodeMirrorContent(page, withFrameExpr);
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);

    // 7. Switch back to Drawing (`W`) and verify all 3 unsupported shape error dialogs
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    // Zoom out smoothly so we have generous room around the 40"×20" opening for 3 disjoint test shapes
    await page.keyboard.press('0');
    const canvasBox = await page.getByTestId('drawing-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    await page.mouse.move(
      canvasBox!.x + canvasBox!.width * 0.5,
      canvasBox!.y + canvasBox!.height * 0.5,
    );
    await page.mouse.wheel(0, 850);

    // 7a. Oversized rectangle (52" × 60", wider than both 2x12 lumber and 4'×8' plywood)
    await page.mouse.wheel(0, 1400);
    await page.getByTestId('drawing-tool-rectangle').click();
    const ov1 = await toScreen(34, -22);
    const ov2 = await toScreen(86, 38);
    await page.mouse.click(ov1.x, ov1.y);
    await page.mouse.click(ov2.x, ov2.y);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('x');
    const ovCenter = await toScreen(60, 8);
    await page.mouse.click(ovCenter.x, ovCenter.y);

    const errorDialog = page.getByRole('alertdialog');
    await expect(errorDialog).toBeVisible();
    await expect(errorDialog).toHaveAttribute('aria-modal', 'true');
    await expect(errorDialog).toContainText('2x12');
    await expect(errorDialog).toContainText('48"');
    // Confirm global mode-switch shortcuts are suppressed while error dialog is open
    await page.keyboard.press('a');
    await expect(errorDialog).toBeVisible();
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page.getByTestId('drawing-export-error-ok').click();
    await expect(errorDialog).toHaveCount(0);

    // Restore zoom so subsequent shapes remain well within viewport
    await page.mouse.move(
      canvasBox!.x + canvasBox!.width * 0.5,
      canvasBox!.y + canvasBox!.height * 0.5,
    );
    await page.mouse.wheel(0, -1400);

    // 7b. Non-orthogonal angled concave V-notch (7 connected lines with an angled reflex notch)
    await page.getByTestId('drawing-tool-line').click();
    const vNotchPts: Array<[number, number]> = [
      [-34, -8],
      [-18, -8],
      [-18, 4],
      [-24, 4],
      [-26, 0],
      [-28, 4],
      [-34, 4],
      [-34, -8],
    ];
    for (const [wx, wy] of vNotchPts) {
      const sp = await toScreen(wx, wy);
      await page.mouse.click(sp.x, sp.y);
    }
    await page.keyboard.press('Escape');

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('x');
    const vInside = await toScreen(-31, -2);
    await page.mouse.move(vInside.x, vInside.y);
    await expect(page.getByTestId('drawing-export-hover-overlay')).toHaveAttribute(
      'data-export-valid',
      'false',
    );
    await page.mouse.click(vInside.x, vInside.y);

    await expect(errorDialog).toBeVisible();
    await expect(errorDialog).toContainText(/concave|slots/i);
    await maybeCaptureScreenshot(page, 'drawing-export-error.png');
    await page.keyboard.press('Escape');
    await expect(errorDialog).toHaveCount(0);

    // 7c. Circle (`C`), click inside it with Export (`X`)
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('c');
    const circCenter = await toScreen(8, -18);
    const circRim = await toScreen(11, -18);
    await page.mouse.click(circCenter.x, circCenter.y);
    await page.mouse.click(circRim.x, circRim.y);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('x');
    const circClick = await toScreen(8, -18);
    await page.mouse.click(circClick.x, circClick.y);

    await expect(errorDialog).toBeVisible();
    await expect(errorDialog).toContainText(/curved|circle/i);
    await page.getByTestId('drawing-export-error-ok').click();
    await expect(errorDialog).toHaveCount(0);

    // Esc cancels Export mode back to Select
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('drawing-tool-select')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await tracker.assertClean(page);
  });

  test('Journey 17: Cut DSL variables & arithmetic + Overall Dimensions annotations (Assembly 3D, Cut List, PDF)', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // ------------------------------------------------------------------
    // Part A — Overall Dimensions on default Sawhorse
    // ------------------------------------------------------------------
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    // 1. Verify 3D projected L/W/H pills and HUD readout are visible with non-zero sawhorse dimensions
    const dimLength = page.getByTestId('assembly-dim-length');
    const dimWidth = page.getByTestId('assembly-dim-width');
    const dimHeight = page.getByTestId('assembly-dim-height');
    const overallHud = page.getByTestId('assembly-overall-dims');
    const dimsToggle = page.getByTestId('assembly-dims-toggle');

    await expect(dimLength).toBeVisible();
    await expect(dimWidth).toBeVisible();
    await expect(dimHeight).toBeVisible();
    await expect(overallHud).toBeVisible();
    await expect(dimsToggle).toHaveAttribute('aria-pressed', 'true');

    const lengthText = (await dimLength.textContent()) ?? '';
    const widthText = (await dimWidth.textContent()) ?? '';
    const heightText = (await dimHeight.textContent()) ?? '';
    const hudText = (await overallHud.textContent()) ?? '';

    expect(lengthText).toMatch(/^L\s*[1-9]\d*/);
    expect(widthText).toMatch(/^W\s*[1-9]\d*/);
    expect(heightText).toMatch(/^H\s*[1-9]\d*/);
    expect(hudText).toContain('L × W × H');
    expect(hudText).not.toContain('0" × 0" × 0"');

    // Extract fractional dimension strings from the L/W/H pills and verify HUD matches
    const extractFrac = (text: string, prefix: string): string => {
      const m = text.match(new RegExp(`^${prefix}\\s*([0-9\\s/]+")`));
      expect(m, `Expected ${prefix} fractional value in "${text}"`).not.toBeNull();
      return m![1].trim();
    };
    const expectedL = extractFrac(lengthText, 'L');
    const expectedW = extractFrac(widthText, 'W');
    const expectedH = extractFrac(heightText, 'H');
    const expectedCombined = `${expectedL} × ${expectedW} × ${expectedH}`;
    expect(hudText).toContain(expectedCombined);

    // 2. Capture Assembly overall dimensions screenshot when requested
    await maybeCaptureScreenshot(page, 'assembly-overall-dims.png');

    // 3. Press `B` -> verify 3D overall dimension pills hide; click `Dims (B)` -> verify they reappear
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('b');
    await expect(dimsToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(dimLength).toHaveCount(0);
    await expect(dimWidth).toHaveCount(0);
    await expect(dimHeight).toHaveCount(0);

    await dimsToggle.click();
    await expect(dimsToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(dimLength).toBeVisible();
    await expect(dimWidth).toBeVisible();
    await expect(dimHeight).toBeVisible();

    // 4. Press `?` -> verify Assembly Help modal documents `B` (Overall Dimensions), then press Escape
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('?');
    const assemblyHelp = page.getByTestId('assembly-help-modal');
    await expect(assemblyHelp).toBeVisible();
    await expect(assemblyHelp).toContainText('Overall Dimensions');
    await expect(assemblyHelp.locator('kbd', { hasText: /^B$/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(assemblyHelp).toHaveCount(0);

    // 5. Switch to Cut List & PDF (`L`) -> verify `cutlist-overall-dims` displays assembled L × W × H
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('l');
    const cutlistOverall = page.getByTestId('cutlist-overall-dims');
    await expect(cutlistOverall).toBeVisible();
    await expect(cutlistOverall).toContainText('Overall (L × W × H)');
    await expect(cutlistOverall).toContainText(expectedCombined);

    // Wait for native PDF preview iframe to finish rendering before screenshot
    const pdfIframe = page.locator('iframe[title="Knifeline PDF Plan Preview"]');
    await expect(pdfIframe).toBeVisible({ timeout: 15_000 });
    await maybeCaptureScreenshot(page, 'cutlist-overall-dims.png');

    // ------------------------------------------------------------------
    // Part B — Cut DSL Variables & Arithmetic
    // ------------------------------------------------------------------
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('e');
    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();

    // 1. Press `?` -> verify Syntax Help modal documents Variables & Arithmetic, close with Escape
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('?');
    const dslHelp = page.getByTestId('dsl-help-modal');
    await expect(dslHelp).toBeVisible();
    await expect(dslHelp).toContainText('Variables & Arithmetic');
    await expect(dslHelp).toContainText('<name> = <expr>');
    await page.keyboard.press('Escape');
    await expect(dslHelp).toHaveCount(0);

    // 2. Replace editor script with parametric variables & arithmetic script
    const parametricScript = [
      'table_w = 48"',
      'leg_w = 3 1/2"',
      'apron_len = table_w - 2 * leg_w',
      'cut_ang = 30 / 2',
      'stock 2x4 (table_w + 4\')',
      'crosscut apron_len miter cut_ang as apron',
    ].join('\n');
    await replaceCodeMirrorContent(page, parametricScript);

    // 3. Verify 0 diagnostics and `apron` part produced with exact evaluated length 41" and 15° miter
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);
    const apronChip = page.getByTestId('part-chip-apron');
    await expect(apronChip).toBeVisible();
    await expect(apronChip).toContainText('apron');
    await expect(apronChip).toContainText('41"');
    await expect(apronChip).toContainText('15°');

    // 4. Verify undefined variable produces inline diagnostic mentioning `Undefined variable`
    await replaceCodeMirrorContent(
      page,
      `${parametricScript}\ncrosscut unknown_len as bad_part`,
    );
    const diagBanner = page.getByTestId('cut-diagnostics-banner');
    await expect(diagBanner).toBeVisible();
    await expect(diagBanner).toContainText('Undefined variable');
    await expect(diagBanner).toContainText('unknown_len');

    await tracker.assertClean(page);
  });

  test('Journey 18: Drawing UX v2 — draggable badges, segment-oriented angles, Vim k-submode, Collinear, uniform dock, non-pickable badges', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Switch to Drawing (`W`). Verify normal dock buttons, uniform styling, and hidden constraints
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await expect(page.getByTestId('drawing-canvas')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const normalIds = [
      'drawing-tool-select',
      'drawing-tool-point',
      'drawing-tool-line',
      'drawing-tool-circle',
      'drawing-tool-rectangle',
      'drawing-tool-text',
      'drawing-tool-dimension',
      'drawing-tool-measure',
      'drawing-tool-constraint',
      'drawing-tool-export',
    ];
    for (const tid of normalIds) {
      await expect(page.getByTestId(tid)).toBeVisible();
    }

    // Verify uniform button styling: Dimension, Measure & Constraint match inactive Line button (no cyan tint, no divider)
    const lineBtnClass =
      (await page.getByTestId('drawing-tool-line').getAttribute('class')) ?? '';
    const dimensionBtnClass =
      (await page.getByTestId('drawing-tool-dimension').getAttribute('class')) ??
      '';
    const measureBtnClass =
      (await page.getByTestId('drawing-tool-measure').getAttribute('class')) ??
      '';
    const constraintBtnClass =
      (await page
        .getByTestId('drawing-tool-constraint')
        .getAttribute('class')) ?? '';
    expect(dimensionBtnClass).toBe(lineBtnClass);
    expect(measureBtnClass).toBe(lineBtnClass);
    expect(constraintBtnClass).toBe(lineBtnClass);
    expect(measureBtnClass).not.toContain('38BDF8');
    expect(measureBtnClass).not.toContain('112533');

    // No vertical divider in normal dock
    await expect(
      page.locator('[data-testid="drawing-normal-dock"] > span'),
    ).toHaveCount(0);

    // Constraint buttons are hidden in normal mode
    await expect(page.getByTestId('drawing-tool-vertical')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-collinear')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-length')).toHaveCount(0);

    // Construction toggle displays `Q`
    await expect(page.getByTestId('drawing-construction-toggle')).toContainText(
      'Q',
    );

    const toScreen = async (wx: number, wy: number) =>
      page.evaluate(
        ({ x, y }) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        { x: wx, y: wy },
      );

    const getLineMidScreen = async (lnId: string, frac = 0.5) =>
      page.evaluate(
        ({ id, t }) => {
          const helper = window.__knifelineDrawingTest!;
          const st = helper.getState();
          const ln = st.lines.find((l) => l.id === id)!;
          const p1 = st.points.find((p) => p.id === ln.p1Id)!;
          const p2 = st.points.find((p) => p.id === ln.p2Id)!;
          return helper.worldToScreen(
            p1.x + t * (p2.x - p1.x),
            p1.y + t * (p2.y - p1.y),
          );
        },
        { id: lnId, t: frac },
      );

    // 2. Press `k` -> normal buttons hidden, ONLY the 9 pure geometric constraint buttons visible; Space & Escape exit back to normal mode
    await page.keyboard.press('k');
    await expect(page.getByTestId('drawing-tool-select')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-line')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-dimension')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-measure')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-constraint')).toHaveCount(0);

    const constraintIds = [
      'drawing-tool-parallel',
      'drawing-tool-perpendicular',
      'drawing-tool-horizontal',
      'drawing-tool-vertical',
      'drawing-tool-collinear',
      'drawing-tool-coincident',
      'drawing-tool-midpoint',
      'drawing-tool-equal',
      'drawing-tool-fix',
    ];
    for (const tid of constraintIds) {
      await expect(page.getByTestId(tid)).toBeVisible();
    }
    await expect(page.getByTestId('drawing-tool-length')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-distance')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-angle')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-radius')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-diameter')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-point-on-line')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-point-on-circle')).toHaveCount(0);
    await expect(
      page.getByTestId('drawing-constraint-submode-exit'),
    ).toBeVisible();

    await maybeCaptureScreenshot(page, 'drawing-constraint-submode.png');

    // Space exits back to normal mode (without activating Space-pan)
    await page.keyboard.press('Space');
    await expect(page.getByTestId('drawing-tool-select')).toBeVisible();
    await expect(page.getByTestId('drawing-tool-collinear')).toHaveCount(0);

    // `k` then `Escape` exits back to normal mode
    await page.keyboard.press('k');
    await expect(page.getByTestId('drawing-tool-collinear')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('drawing-tool-select')).toBeVisible();
    await expect(page.getByTestId('drawing-tool-collinear')).toHaveCount(0);

    // 3. Draw two unaligned separate line segments, apply Collinear via `k` + `i`
    await page.keyboard.press('s'); // Line tool
    const c1a = await toScreen(-15, 7);
    const c1b = await toScreen(-7, 7);
    await page.mouse.click(c1a.x, c1a.y);
    await page.mouse.click(c1b.x, c1b.y);
    await page.keyboard.press('Enter'); // end chain, stay in Line tool

    const c2a = await toScreen(-2, 9);
    const c2b = await toScreen(6, 11);
    await page.mouse.click(c2a.x, c2a.y);
    await page.mouse.click(c2b.x, c2b.y);
    await page.keyboard.press('Escape'); // exit Line tool to Select

    const beforeCol = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(beforeCol.lines).toHaveLength(2);
    const colLine1Id = beforeCol.lines[0].id;
    const colLine2Id = beforeCol.lines[1].id;

    // Vim chord `k` + `i` (Collinear)
    await page.keyboard.press('k');
    await page.keyboard.press('i');
    await expect(page.getByTestId('drawing-tool-collinear')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const col1Mid = await getLineMidScreen(colLine1Id);
    const col2Mid = await getLineMidScreen(colLine2Id);
    await page.mouse.click(col1Mid.x, col1Mid.y);
    await page.mouse.click(col2Mid.x, col2Mid.y);

    // Dock returned to normal mode & Collinear solved cleanly
    await expect(page.getByTestId('drawing-tool-select')).toBeVisible();
    await expect(page.getByTestId('drawing-tool-collinear')).toHaveCount(0);

    const colCheck = await page.evaluate(
      ({ id1, id2 }) => {
        const st = window.__knifelineDrawingTest!.getState();
        const colCn = st.constraints.find((c) => c.kind === 'collinear');
        const l1 = st.lines.find((l) => l.id === id1)!;
        const l2 = st.lines.find((l) => l.id === id2)!;
        const a1 = st.points.find((p) => p.id === l1.p1Id)!;
        const b1 = st.points.find((p) => p.id === l1.p2Id)!;
        const a2 = st.points.find((p) => p.id === l2.p1Id)!;
        const b2 = st.points.find((p) => p.id === l2.p2Id)!;
        const dx = b1.x - a1.x;
        const dy = b1.y - a1.y;
        const len = Math.hypot(dx, dy);
        const distA2 = Math.abs(dx * (a2.y - a1.y) - dy * (a2.x - a1.x)) / len;
        const distB2 = Math.abs(dx * (b2.y - a1.y) - dy * (b2.x - a1.x)) / len;
        return {
          hasCollinear: Boolean(colCn),
          status: st.status,
          constraintSubmode: st.constraintSubmode,
          distA2,
          distB2,
        };
      },
      { id1: colLine1Id, id2: colLine2Id },
    );
    expect(colCheck.hasCollinear).toBe(true);
    expect(colCheck.status).toBe('solved');
    expect(colCheck.constraintSubmode).toBe(false);
    expect(colCheck.distA2).toBeLessThan(1e-3);
    expect(colCheck.distB2).toBeLessThan(1e-3);

    // 4. Verify Vim chord `k` + `e` (Equal) stays in Drawing mode (does NOT switch to Cut Editor!)
    //    and apply driving Length to colLine1 via Dimension (`D`) + Enter (will serve as our draggable badge!)
    await page.keyboard.press('k');
    await page.keyboard.press('e');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await expect(page.getByTestId('drawing-tool-equal')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.keyboard.press('Space');
    await expect(page.getByTestId('drawing-tool-select')).toBeVisible();

    await page.keyboard.press('d');
    await expect(page.getByTestId('drawing-tool-dimension')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const col1MidNow = await getLineMidScreen(colLine1Id);
    await page.mouse.click(col1MidNow.x, col1MidNow.y);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('drawing-canvas-value-input')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('drawing-tool-select')).toBeVisible();

    // 5. Segment-Oriented Angles:
    //    5a) 45° V-corner with reversed draw direction: (-14, -7) -> (-6, -7) and (-6, 1) -> (-14, -7)
    await page.keyboard.press('s');
    const v45o = await toScreen(-14, -7);
    const v45x = await toScreen(-6, -7);
    await page.mouse.click(v45o.x, v45o.y);
    await page.mouse.click(v45x.x, v45x.y);
    await page.keyboard.press('Enter'); // end chain, stay in Line tool

    const v45d = await toScreen(-6, 1);
    await page.mouse.click(v45d.x, v45d.y);
    await page.mouse.click(v45o.x, v45o.y); // reversed direction into shared corner!
    await page.keyboard.press('Escape');

    const stAfter45 = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    const seg45aId = stAfter45.lines[stAfter45.lines.length - 2].id;
    const seg45bId = stAfter45.lines[stAfter45.lines.length - 1].id;

    await page.keyboard.press('m'); // Measure
    const s45aMid = await getLineMidScreen(seg45aId);
    const s45bMid = await getLineMidScreen(seg45bId);
    await page.mouse.click(s45aMid.x, s45aMid.y);
    await page.mouse.click(s45bMid.x, s45bMid.y);
    await page.keyboard.press('Enter');

    const stAfter45Meas = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    const ang45Cn = stAfter45Meas.constraints.find(
      (c) =>
        c.kind === 'angle' &&
        c.entityIds.includes(seg45aId) &&
        c.entityIds.includes(seg45bId),
    )!;
    expect(ang45Cn).toBeDefined();
    expect(ang45Cn.value).toBeCloseTo(45, 1);
    await expect(
      page.getByTestId(`drawing-constraint-badge-${ang45Cn.id}`),
    ).toContainText('45.0°');

    //    5b) Obtuse 120° V-corner: disable Grid Snap briefly for exact 120° angle
    await page.getByTestId('drawing-grid-snap-toggle').click();
    await page.keyboard.press('s');
    const v120o = await toScreen(6, -7);
    const v120x = await toScreen(14, -7);
    await page.mouse.click(v120o.x, v120o.y);
    await page.mouse.click(v120x.x, v120x.y);
    await page.keyboard.press('Enter'); // end chain, stay in Line tool

    const v120d = await toScreen(2, -7 + 6.9282);
    await page.mouse.click(v120o.x, v120o.y);
    await page.mouse.click(v120d.x, v120d.y);
    await page.keyboard.press('Escape');
    await page.getByTestId('drawing-grid-snap-toggle').click(); // re-enable snap

    const stAfter120 = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    const seg120aId = stAfter120.lines[stAfter120.lines.length - 2].id;
    const seg120bId = stAfter120.lines[stAfter120.lines.length - 1].id;

    await page.keyboard.press('m');
    const s120aMid = await getLineMidScreen(seg120aId);
    const s120bMid = await getLineMidScreen(seg120bId);
    await page.mouse.click(s120aMid.x, s120aMid.y);
    await page.mouse.click(s120bMid.x, s120bMid.y);
    await page.keyboard.press('Enter');

    const stAfter120Meas = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    const ang120Cn = stAfter120Meas.constraints.find(
      (c) =>
        c.kind === 'angle' &&
        c.entityIds.includes(seg120aId) &&
        c.entityIds.includes(seg120bId),
    )!;
    expect(ang120Cn).toBeDefined();
    expect(Math.abs((ang120Cn.value ?? 0) - 120)).toBeLessThan(0.5);
    await expect(
      page.getByTestId(`drawing-constraint-badge-${ang120Cn.id}`),
    ).toContainText('120.0°');

    // 6. Non-pickable badges during Measure (`M`) and Constraint (`k` + `l`):
    //    Verify all badge `<g>` elements have `pointer-events: none` AND clicking directly over a badge hits the geometry underneath!
    const assertAllBadgesPointerEvents = async (expected: 'none' | 'auto') => {
      const results = await page.evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll('[data-testid^="drawing-constraint-badge-"]'),
        );
        return nodes.map((el) => getComputedStyle(el).pointerEvents);
      });
      expect(results.length).toBeGreaterThanOrEqual(4);
      for (const pe of results) {
        expect(pe).toBe(expected);
      }
    };

    // In Select mode, badges are pickable
    await assertAllBadgesPointerEvents('auto');

    // Activate Measure (`M`): all badges must have pointer-events: none
    await page.keyboard.press('m');
    await assertAllBadgesPointerEvents('none');
    await page.keyboard.press('Escape');

    // Drag the colLine1 Length badge temporarily right onto colLine2's midpoint, then use `k` + `l`
    // and click DIRECTLY on that badge's center to prove clicks pass right through to colLine2 underneath!
    const lenCn = stAfter120Meas.constraints.find(
      (c) => c.kind === 'length' && c.entityIds[0] === colLine1Id,
    )!;
    expect(lenCn).toBeDefined();
    const lenBadge = page.getByTestId(`drawing-constraint-badge-${lenCn.id}`);
    const lenBadgeBox0 = await lenBadge.boundingBox();
    expect(lenBadgeBox0).not.toBeNull();
    const col2Target = await getLineMidScreen(colLine2Id);

    await page.mouse.move(
      lenBadgeBox0!.x + lenBadgeBox0!.width * 0.5,
      lenBadgeBox0!.y + lenBadgeBox0!.height * 0.5,
    );
    await page.mouse.down();
    await page.mouse.move(col2Target.x, col2Target.y, { steps: 6 });
    await page.mouse.up();

    // Now activate `d` (Dimension), confirm pointer-events: none, and click directly on the badge sitting over colLine2!
    await page.keyboard.press('d');
    await assertAllBadgesPointerEvents('none');

    const overlappedBox = await lenBadge.boundingBox();
    expect(overlappedBox).not.toBeNull();
    await page.mouse.click(
      overlappedBox!.x + overlappedBox!.width * 0.5,
      overlappedBox!.y + overlappedBox!.height * 0.5,
    );
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('drawing-canvas-value-input')).toBeVisible();
    await page.keyboard.press('Escape');
    // Clicking over the badge hit colLine2 underneath and created a Length constraint on colLine2!
    const stAfterOverlapClick = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    const col2LenCn = stAfterOverlapClick.constraints.find(
      (c) => c.kind === 'length' && c.entityIds[0] === colLine2Id,
    );
    expect(col2LenCn).toBeDefined();

    // Undo the extra colLine2 length constraint and the temporary overlap drag so colLine1's badge is back at default
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');

    // 7. Draggable badges: in Select (`V`) mode, drag dimension badge by (+60px, -45px), verify labelOffset & 1-step Ctrl+Z undo!
    await assertAllBadgesPointerEvents('auto');
    const beforeDragState = await page.evaluate(
      (id: string) =>
        window.__knifelineDrawingTest!
          .getState()
          .constraints.find((c) => c.id === id)?.labelOffset,
      lenCn.id,
    );
    expect(beforeDragState).toBeUndefined();

    const dragBox = await lenBadge.boundingBox();
    expect(dragBox).not.toBeNull();
    const startX = dragBox!.x + dragBox!.width * 0.5;
    const startY = dragBox!.y + dragBox!.height * 0.5;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 60, startY - 45, { steps: 8 });
    await page.mouse.up();

    const afterDragOffset = await page.evaluate(
      (id: string) =>
        window.__knifelineDrawingTest!
          .getState()
          .constraints.find((c) => c.id === id)?.labelOffset,
      lenCn.id,
    );
    expect(afterDragOffset).toBeDefined();
    expect(Math.hypot(afterDragOffset!.dx, afterDragOffset!.dy)).toBeGreaterThan(
      1,
    );

    // Single Ctrl+Z undoes the entire badge drag cleanly in 1 step!
    await page.keyboard.press('Control+z');
    const afterUndoOffset = await page.evaluate(
      (id: string) =>
        window.__knifelineDrawingTest!
          .getState()
          .constraints.find((c) => c.id === id)?.labelOffset,
      lenCn.id,
    );
    expect(afterUndoOffset).toBeUndefined();

    // Re-drag slightly for a clean showcase screenshot (`drawing-ux-v2.png`)
    const reDragBox = await lenBadge.boundingBox();
    expect(reDragBox).not.toBeNull();
    const rx = reDragBox!.x + reDragBox!.width * 0.5;
    const ry = reDragBox!.y + reDragBox!.height * 0.5;
    await page.mouse.move(rx, ry);
    await page.mouse.down();
    await page.mouse.move(rx + 42, ry - 32, { steps: 6 });
    await page.mouse.up();

    // Frame nicely and capture `drawing-ux-v2.png`
    await page.mouse.move(10, 10);
    await page.keyboard.press('0');
    await page.keyboard.press('Escape');
    await maybeCaptureScreenshot(page, 'drawing-ux-v2.png');

    await tracker.assertClean(page);
  });

  test('Journey 19: Drawing UX polish & Project Gallery — symbol badges, unified Coincident, Midpoint, Line Esc/Enter/dblclick, Gallery', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Switch to Drawing (`W`). Assert `Measure Mode` button is NOT present in the HUD.
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await expect(page.getByTestId('drawing-canvas')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    await expect(page.getByTestId('drawing-measure-mode-toggle')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Measure Mode/i })).toHaveCount(0);

    const toScreen = async (wx: number, wy: number) =>
      page.evaluate(
        ({ x, y }) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        { x: wx, y: wy },
      );

    const getPointScreen = async (ptId: string) =>
      page.evaluate((id: string) => {
        const helper = window.__knifelineDrawingTest!;
        const pt = helper.getState().points.find((p) => p.id === id)!;
        return helper.worldToScreen(pt.x, pt.y);
      }, ptId);

    const getLinePointScreen = async (lnId: string, frac = 0.5) =>
      page.evaluate(
        ({ id, t }) => {
          const helper = window.__knifelineDrawingTest!;
          const st = helper.getState();
          const ln = st.lines.find((l) => l.id === id)!;
          const p1 = st.points.find((p) => p.id === ln.p1Id)!;
          const p2 = st.points.find((p) => p.id === ln.p2Id)!;
          return helper.worldToScreen(
            p1.x + t * (p2.x - p1.x),
            p1.y + t * (p2.y - p1.y),
          );
        },
        { id: lnId, t: frac },
      );

    // 2. Test Line (`S`) tool:
    //    2a) Draw a segment, press `Enter` -> lineChain ends and tool stays `'line'`
    await page.keyboard.press('s');
    await expect(page.getByTestId('drawing-tool-line')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const l1a = await toScreen(-14, 6);
    const l1b = await toScreen(-6, 6);
    await page.mouse.click(l1a.x, l1a.y);
    await page.mouse.click(l1b.x, l1b.y);
    await expect(page.getByTestId('drawing-tool-hint')).toContainText(
      'Click next point',
    );

    await page.keyboard.press('Enter');
    await expect(page.getByTestId('drawing-tool-hint')).toContainText(
      'Click start point',
    );
    const afterEnter = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(afterEnter.tool).toBe('line');
    expect(afterEnter.lines).toHaveLength(1);

    //    2b) Draw a segment and double-click the endpoint -> no zero-length extra line, chain ends, tool stays `'line'`
    const l2a = await toScreen(-14, 1);
    const l2b = await toScreen(-6, 1);
    await page.mouse.click(l2a.x, l2a.y);
    await page.mouse.dblclick(l2b.x, l2b.y);
    await expect(page.getByTestId('drawing-tool-hint')).toContainText(
      'Click start point',
    );
    const afterDblClick = await page.evaluate(() => {
      const st = window.__knifelineDrawingTest!.getState();
      const lengths = st.lines.map((l) => {
        const p1 = st.points.find((p) => p.id === l.p1Id)!;
        const p2 = st.points.find((p) => p.id === l.p2Id)!;
        return Math.hypot(p2.x - p1.x, p2.y - p1.y);
      });
      return { tool: st.tool, lineCount: st.lines.length, lengths };
    });
    expect(afterDblClick.tool).toBe('line');
    expect(afterDblClick.lineCount).toBe(2);
    for (const len of afterDblClick.lengths) {
      expect(len).toBeGreaterThan(1);
    }

    //    2c) Start a new chain and press `Escape` -> tool immediately exits to `'select'`
    const l3Start = await toScreen(-14, -4);
    await page.mouse.click(l3Start.x, l3Start.y);
    await expect(page.getByTestId('drawing-tool-hint')).toContainText(
      'Click next point',
    );
    await page.keyboard.press('Escape');
    const afterEsc = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(afterEsc.tool).toBe('select');
    expect(afterEsc.lines).toHaveLength(2);
    await expect(page.getByTestId('drawing-tool-select')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const line1Id = afterEsc.lines[0].id;
    const line2Id = afterEsc.lines[1].id;

    // 3. Select a line in Select (`V`) mode (`selectedIds.length === 1`), press `k`:
    //    -> selection cleared (`selectedIds.length === 0`), unified Coincident [C] & Midpoint [O] visible,
    //       separate On Line / On Circ buttons NOT rendered.
    const line1Mid = await getLinePointScreen(line1Id, 0.5);
    await page.mouse.click(line1Mid.x, line1Mid.y);
    const selectedBeforeK = await page.evaluate(
      () => window.__knifelineDrawingTest!.getState().selectedIds,
    );
    expect(selectedBeforeK).toHaveLength(1);
    expect(selectedBeforeK[0]).toBe(line1Id);

    await page.keyboard.press('k');
    const selectedAfterK = await page.evaluate(
      () => window.__knifelineDrawingTest!.getState().selectedIds,
    );
    expect(selectedAfterK).toHaveLength(0);

    const coincBtn = page.getByTestId('drawing-tool-coincident');
    const midBtn = page.getByTestId('drawing-tool-midpoint');
    await expect(coincBtn).toBeVisible();
    await expect(coincBtn).toContainText('Coincident');
    await expect(coincBtn).toContainText('C');
    await expect(midBtn).toBeVisible();
    await expect(midBtn).toContainText('Midpoint');
    await expect(midBtn).toContainText('O');
    await expect(page.getByTestId('drawing-tool-point-on-line')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-point-on-circle')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-length')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-distance')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-angle')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-radius')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-diameter')).toHaveCount(0);

    await page.keyboard.press('Escape'); // exit constraint submode

    // 4. Test unified Coincident [C] (point + line, point + circle) and Midpoint [O] (point + line)
    //    Create 3 standalone points and 1 circle
    await page.keyboard.press('p'); // Point tool
    const pOnLinePos = await toScreen(-10, 9);
    const pMidPos = await toScreen(-11, -2);
    const pOnCircPos = await toScreen(12, 5);
    await page.mouse.click(pOnLinePos.x, pOnLinePos.y);
    await page.mouse.click(pMidPos.x, pMidPos.y);
    await page.mouse.click(pOnCircPos.x, pOnCircPos.y);

    await page.keyboard.press('c'); // Circle tool
    const circCenterPos = await toScreen(6, 2);
    const circRimPos = await toScreen(10, 2);
    await page.mouse.click(circCenterPos.x, circCenterPos.y);
    await page.mouse.click(circRimPos.x, circRimPos.y);
    await page.keyboard.press('v'); // Select

    const geomState = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    // Points 0..3 belong to line1 & line2; points 4, 5, 6 are the 3 standalone points; point 7 is circle center
    const ptOnLineId = geomState.points[4].id;
    const ptMidId = geomState.points[5].id;
    const ptOnCircId = geomState.points[6].id;
    const circleId = geomState.circles[0].id;

    //    4a) Unified Coincident [C] on point + line -> creates `point-on-line`
    await page.keyboard.press('k');
    await page.keyboard.press('c');
    await expect(page.getByTestId('drawing-tool-coincident')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const ptOnLineScreen = await getPointScreen(ptOnLineId);
    const l1PickScreen = await getLinePointScreen(line1Id, 0.75);
    await page.mouse.click(ptOnLineScreen.x, ptOnLineScreen.y);
    await page.mouse.click(l1PickScreen.x, l1PickScreen.y);

    const polCheck = await page.evaluate(
      ({ ptId, lnId }) => {
        const st = window.__knifelineDrawingTest!.getState();
        const cn = st.constraints.find(
          (c) =>
            c.kind === 'point-on-line' &&
            c.entityIds.includes(ptId) &&
            c.entityIds.includes(lnId),
        );
        const pt = st.points.find((p) => p.id === ptId)!;
        const ln = st.lines.find((l) => l.id === lnId)!;
        const a = st.points.find((p) => p.id === ln.p1Id)!;
        const b = st.points.find((p) => p.id === ln.p2Id)!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.abs(dx * (pt.y - a.y) - dy * (pt.x - a.x)) / Math.hypot(dx, dy);
        return { found: Boolean(cn), status: st.status, dist };
      },
      { ptId: ptOnLineId, lnId: line1Id },
    );
    expect(polCheck.found).toBe(true);
    expect(polCheck.status).toBe('solved');
    expect(polCheck.dist).toBeLessThan(1e-3);

    //    4b) Unified Coincident [C] on point + circle -> creates `point-on-circle`
    await page.keyboard.press('k');
    await page.keyboard.press('c');
    const ptOnCircScreen = await getPointScreen(ptOnCircId);
    const circRimPickScreen = await page.evaluate((cId: string) => {
      const helper = window.__knifelineDrawingTest!;
      const st = helper.getState();
      const circ = st.circles.find((c) => c.id === cId)!;
      const center = st.points.find((p) => p.id === circ.centerId)!;
      return helper.worldToScreen(center.x + circ.radius, center.y);
    }, circleId);
    await page.mouse.click(ptOnCircScreen.x, ptOnCircScreen.y);
    await page.mouse.click(circRimPickScreen.x, circRimPickScreen.y);

    const pocCheck = await page.evaluate(
      ({ ptId, cId }) => {
        const st = window.__knifelineDrawingTest!.getState();
        const cn = st.constraints.find(
          (c) =>
            c.kind === 'point-on-circle' &&
            c.entityIds.includes(ptId) &&
            c.entityIds.includes(cId),
        );
        const pt = st.points.find((p) => p.id === ptId)!;
        const circ = st.circles.find((c) => c.id === cId)!;
        const center = st.points.find((p) => p.id === circ.centerId)!;
        const err = Math.abs(Math.hypot(pt.x - center.x, pt.y - center.y) - circ.radius);
        return { found: Boolean(cn), status: st.status, err };
      },
      { ptId: ptOnCircId, cId: circleId },
    );
    expect(pocCheck.found).toBe(true);
    expect(pocCheck.status).toBe('solved');
    expect(pocCheck.err).toBeLessThan(1e-3);

    //    4c) Midpoint [O] on point + line -> snaps point to exact midpoint `(p1 + p2) / 2` with status `'solved'`
    await page.keyboard.press('k');
    await page.keyboard.press('o');
    await expect(page.getByTestId('drawing-tool-midpoint')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const ptMidScreen = await getPointScreen(ptMidId);
    const l2PickScreen = await getLinePointScreen(line2Id, 0.75);
    await page.mouse.click(ptMidScreen.x, ptMidScreen.y);
    await page.mouse.click(l2PickScreen.x, l2PickScreen.y);

    const midCheck = await page.evaluate(
      ({ ptId, lnId }) => {
        const st = window.__knifelineDrawingTest!.getState();
        const cn = st.constraints.find(
          (c) =>
            c.kind === 'midpoint' &&
            c.entityIds.includes(ptId) &&
            c.entityIds.includes(lnId),
        );
        const pt = st.points.find((p) => p.id === ptId)!;
        const ln = st.lines.find((l) => l.id === lnId)!;
        const p1 = st.points.find((p) => p.id === ln.p1Id)!;
        const p2 = st.points.find((p) => p.id === ln.p2Id)!;
        const midX = (p1.x + p2.x) * 0.5;
        const midY = (p1.y + p2.y) * 0.5;
        return {
          found: Boolean(cn),
          status: st.status,
          errX: Math.abs(pt.x - midX),
          errY: Math.abs(pt.y - midY),
        };
      },
      { ptId: ptMidId, lnId: line2Id },
    );
    expect(midCheck.found).toBe(true);
    expect(midCheck.status).toBe('solved');
    expect(midCheck.errX).toBeLessThan(1e-3);
    expect(midCheck.errY).toBeLessThan(1e-3);

    // Also add Horizontal (`k`+`h`) on line1 and Fix (`k`+`f`) on line1's p1 to verify diverse symbol badges
    await page.keyboard.press('k');
    await page.keyboard.press('h');
    const l1PickH = await getLinePointScreen(line1Id, 0.3);
    await page.mouse.click(l1PickH.x, l1PickH.y);

    const line1P1Id = await page.evaluate(
      (id: string) =>
        window.__knifelineDrawingTest!.getState().lines.find((l) => l.id === id)!.p1Id,
      line1Id,
    );
    await page.keyboard.press('k');
    await page.keyboard.press('f');
    const l1P1Screen = await getPointScreen(line1P1Id);
    await page.mouse.click(l1P1Screen.x, l1P1Screen.y);

    // 5. Assert geometric constraint badges on SVG canvas render `<svg>` symbol icons (NOT letter text like PL, PC, T, H, V, Co, Fix)
    const geometricConstraints = await page.evaluate(() =>
      window.__knifelineDrawingTest!
        .getState()
        .constraints.map((c) => ({ id: c.id, kind: c.kind })),
    );
    expect(geometricConstraints.length).toBeGreaterThanOrEqual(5);
    for (const c of geometricConstraints) {
      const badge = page.getByTestId(`drawing-constraint-badge-${c.id}`);
      await expect(badge).toBeVisible();
      await expect(
        badge.locator(`[data-testid="drawing-constraint-glyph-${c.kind}"] svg`),
      ).toHaveCount(1);
      await expect(badge.locator('text')).toHaveCount(0);
    }

    // 6. Click `Gallery` button (`topbar-gallery-button`) right of `Save As`
    const saveAsBtn = page.getByRole('button', { name: 'Save As', exact: true });
    const galleryBtn = page.getByTestId('topbar-gallery-button');
    await expect(saveAsBtn).toBeVisible();
    await expect(galleryBtn).toBeVisible();
    const saveAsBox = await saveAsBtn.boundingBox();
    const galleryBox = await galleryBtn.boundingBox();
    expect(saveAsBox).not.toBeNull();
    expect(galleryBox).not.toBeNull();
    expect(galleryBox!.x).toBeGreaterThan(saveAsBox!.x);

    await galleryBtn.click();
    const galleryModal = page.getByTestId('gallery-modal');
    await expect(galleryModal).toBeVisible();
    await expect(galleryModal).toHaveAttribute('role', 'dialog');
    await expect(galleryModal).toHaveAttribute('aria-modal', 'true');
    await expect(page.getByTestId('gallery-card-sawhorse')).toBeVisible();
    await expect(page.getByTestId('gallery-card-shop-table')).toBeVisible();
    await expect(page.getByTestId('gallery-card-z-brace-gate')).toBeVisible();
    await expect(page.getByTestId('gallery-card-step-stool')).toBeVisible();

    await maybeCaptureScreenshot(page, 'gallery-modal.png');

    //    6a) Load Parametric Shop Table -> opens in Drawing mode (`Solved`, vars table_w, table_d, table_h)
    await page.getByTestId('gallery-card-shop-table').click();
    await expect(galleryModal).toHaveCount(0);
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await expect(page.getByTestId('drawing-solver-status')).toContainText('Solved');

    const shopTableState = await page.evaluate(() => {
      const st = window.__knifelineDrawingTest!.getState();
      return {
        status: st.status,
        conflictedCount: st.conflictedIds.length,
        varNames: st.constraints.map((c) => c.name).filter(Boolean),
      };
    });
    expect(shopTableState.status).toBe('solved');
    expect(shopTableState.conflictedCount).toBe(0);
    expect(shopTableState.varNames).toContain('table_w');
    expect(shopTableState.varNames).toContain('table_d');
    expect(shopTableState.varNames).toContain('table_h');

    // Wait for auto-fit animation frames and capture Shop Table Drawing screenshot
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.mouse.move(10, 10);
    await maybeCaptureScreenshot(page, 'gallery-shop-table-drawing.png');

    //    6b) Switch to Assembly (`A`) -> assert 48" × 24" × 34" overall dims & 0 interferences
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await waitForAssemblyCameraSettled(page);

    const shopDimsHud = page.getByTestId('assembly-overall-dims');
    await expect(shopDimsHud).toBeVisible();
    await expect(shopDimsHud).toContainText('48"');
    await expect(shopDimsHud).toContainText('24"');
    await expect(shopDimsHud).toContainText('34"');
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getInterferenceCount()),
    ).toBe(0);
    await maybeCaptureScreenshot(page, 'gallery-shop-table-assembly.png');

    //    6c) Open Gallery again, load Splayed Step Stool -> Drawing mode (`Solved`, midpoint & collinear symbol badges)
    await galleryBtn.click();
    await expect(galleryModal).toBeVisible();
    await page.getByTestId('gallery-card-step-stool').click();
    await expect(galleryModal).toHaveCount(0);
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await expect(page.getByTestId('drawing-solver-status')).toContainText('Solved');

    const stepStoolCheck = await page.evaluate(() => {
      const st = window.__knifelineDrawingTest!.getState();
      return {
        status: st.status,
        conflictedCount: st.conflictedIds.length,
        midpointIds: st.constraints.filter((c) => c.kind === 'midpoint').map((c) => c.id),
        collinearIds: st.constraints.filter((c) => c.kind === 'collinear').map((c) => c.id),
      };
    });
    expect(stepStoolCheck.status).toBe('solved');
    expect(stepStoolCheck.conflictedCount).toBe(0);
    expect(stepStoolCheck.midpointIds.length).toBeGreaterThanOrEqual(2);
    expect(stepStoolCheck.collinearIds.length).toBeGreaterThanOrEqual(2);

    // Verify midpoint & collinear constraints render symbol SVG badges (not letter text)
    for (const id of stepStoolCheck.midpointIds) {
      const badge = page.getByTestId(`drawing-constraint-badge-${id}`);
      await expect(badge).toBeVisible();
      await expect(
        badge.locator('[data-testid="drawing-constraint-glyph-midpoint"] svg'),
      ).toHaveCount(1);
      await expect(badge.locator('text')).toHaveCount(0);
    }
    for (const id of stepStoolCheck.collinearIds) {
      const badge = page.getByTestId(`drawing-constraint-badge-${id}`);
      await expect(badge).toBeVisible();
      await expect(
        badge.locator('[data-testid="drawing-constraint-glyph-collinear"] svg'),
      ).toHaveCount(1);
      await expect(badge.locator('text')).toHaveCount(0);
    }

    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.mouse.move(10, 10);
    await maybeCaptureScreenshot(page, 'gallery-step-stool-drawing.png');

    await tracker.assertClean(page);
  });

  test('Journey 20: Unified Smart Dimension (D), click-to-place Measure (M), and 9-constraint geometric submode (K)', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Switch to Drawing (`W`), verify normal dock has uniformly styled Dimension [D], Measure [M], Constraint [K]
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await expect(page.getByTestId('drawing-canvas')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const dimBtn = page.getByTestId('drawing-tool-dimension');
    const measBtn = page.getByTestId('drawing-tool-measure');
    const cnBtn = page.getByTestId('drawing-tool-constraint');
    const lineBtn = page.getByTestId('drawing-tool-line');

    await expect(dimBtn).toBeVisible();
    await expect(dimBtn).toContainText('Dimension');
    await expect(dimBtn).toContainText('D');
    await expect(measBtn).toBeVisible();
    await expect(cnBtn).toBeVisible();

    const lineClass = (await lineBtn.getAttribute('class')) ?? '';
    expect(await dimBtn.getAttribute('class')).toBe(lineClass);
    expect(await measBtn.getAttribute('class')).toBe(lineClass);
    expect(await cnBtn.getAttribute('class')).toBe(lineClass);

    // Press `k` -> verify ONLY the 9 pure geometric constraint buttons appear, capture `drawing-geometric-submode.png`, exit with `Space`
    await page.keyboard.press('k');
    const geometricButtons = [
      { id: 'drawing-tool-parallel', text: 'Parallel' },
      { id: 'drawing-tool-perpendicular', text: 'Perp' },
      { id: 'drawing-tool-horizontal', text: 'Horiz' },
      { id: 'drawing-tool-vertical', text: 'Vert' },
      { id: 'drawing-tool-collinear', text: 'Collinear' },
      { id: 'drawing-tool-coincident', text: 'Coincident' },
      { id: 'drawing-tool-midpoint', text: 'Midpoint' },
      { id: 'drawing-tool-equal', text: 'Equal' },
      { id: 'drawing-tool-fix', text: 'Fix' },
    ];
    for (const btn of geometricButtons) {
      await expect(page.getByTestId(btn.id)).toBeVisible();
      await expect(page.getByTestId(btn.id)).toContainText(btn.text);
    }
    // Exactly 9 constraint tool buttons + 1 Esc/Space exit button in the constraint dock
    await expect(
      page.locator('[data-testid="drawing-constraint-dock"] > button'),
    ).toHaveCount(10);
    await expect(page.getByTestId('drawing-tool-length')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-distance')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-angle')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-radius')).toHaveCount(0);
    await expect(page.getByTestId('drawing-tool-diameter')).toHaveCount(0);

    await maybeCaptureScreenshot(page, 'drawing-geometric-submode.png');

    await page.keyboard.press('Space');
    await expect(page.getByTestId('drawing-normal-dock')).toBeVisible();
    await expect(page.getByTestId('drawing-constraint-dock')).toHaveCount(0);

    const toScreen = async (wx: number, wy: number) =>
      page.evaluate(
        ({ x, y }) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        { x: wx, y: wy },
      );

    const getPointScreen = async (ptId: string) =>
      page.evaluate((id: string) => {
        const helper = window.__knifelineDrawingTest!;
        const pt = helper.getState().points.find((p) => p.id === id)!;
        return helper.worldToScreen(pt.x, pt.y);
      }, ptId);

    const getLineMidScreen = async (lnId: string, frac = 0.5) =>
      page.evaluate(
        ({ id, t }) => {
          const helper = window.__knifelineDrawingTest!;
          const st = helper.getState();
          const ln = st.lines.find((l) => l.id === id)!;
          const p1 = st.points.find((p) => p.id === ln.p1Id)!;
          const p2 = st.points.find((p) => p.id === ln.p2Id)!;
          return helper.worldToScreen(
            p1.x + t * (p2.x - p1.x),
            p1.y + t * (p2.y - p1.y),
          );
        },
        { id: lnId, t: frac },
      );

    // 2. Draw geometry across 4 clean quadrants:
    //    2a) Top-left line (-20, 8) -> (-4, 8) [16"]
    await page.keyboard.press('s');
    const topL1 = await toScreen(-20, 8);
    const topL2 = await toScreen(-4, 8);
    await page.mouse.click(topL1.x, topL1.y);
    await page.mouse.click(topL2.x, topL2.y);
    await page.keyboard.press('Enter');

    //    2b) Bottom-left angled V-corner: (-18, -9) -> (-8, -9) and (-18, -9) -> (-12, -1)
    const angO = await toScreen(-18, -9);
    const angA = await toScreen(-8, -9);
    const angB = await toScreen(-12, -1);
    await page.mouse.click(angO.x, angO.y);
    await page.mouse.click(angA.x, angA.y);
    await page.keyboard.press('Enter');
    await page.mouse.click(angO.x, angO.y);
    await page.mouse.click(angB.x, angB.y);
    await page.keyboard.press('Escape');

    //    2c) Bottom-right 2 slightly-angled lines (~3° apart): disable Grid Snap briefly so exact 3.07° angle holds
    await page.getByTestId('drawing-grid-snap-toggle').click();
    await page.keyboard.press('s');
    const np1a = await toScreen(4, -8);
    const np1b = await toScreen(18, -8);
    await page.mouse.click(np1a.x, np1a.y);
    await page.mouse.click(np1b.x, np1b.y);
    await page.keyboard.press('Enter');
    const np2a = await toScreen(4, -4);
    const np2b = await toScreen(18, -3.25); // ~3.07° tilt
    await page.mouse.click(np2a.x, np2a.y);
    await page.mouse.click(np2b.x, np2b.y);
    await page.keyboard.press('Escape');
    await page.getByTestId('drawing-grid-snap-toggle').click(); // re-enable snap

    //    2d) Top-right Circle centered at (14, 7) with radius 3"
    await page.keyboard.press('c');
    const circC = await toScreen(14, 7);
    const circR = await toScreen(17, 7);
    await page.mouse.click(circC.x, circC.y);
    await page.mouse.click(circR.x, circR.y);
    await page.keyboard.press('v');

    const geomState = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(geomState.lines).toHaveLength(5);
    expect(geomState.circles).toHaveLength(1);
    const topLineId = geomState.lines[0].id;
    const angLine1Id = geomState.lines[1].id;
    const angLine2Id = geomState.lines[2].id;
    const npLine1Id = geomState.lines[3].id;
    const npLine2Id = geomState.lines[4].id;
    const circleId = geomState.circles[0].id;
    const measPt1Id = geomState.lines[1].p1Id;
    const measPt2Id = geomState.lines[3].p1Id;

    // 3a) `D` + click line + click empty space offset -> places `length` with non-zero labelOffset AND auto-opens inline editor -> type `24"` + Enter!
    await page.keyboard.press('d');
    const topLineMid = await getLineMidScreen(topLineId);
    await page.mouse.click(topLineMid.x, topLineMid.y);
    const lenPlacePos = await toScreen(-12, 12.5);
    await page.mouse.move(lenPlacePos.x, lenPlacePos.y);
    await expect(page.getByTestId('drawing-smart-dim-preview')).toHaveAttribute(
      'data-preview-kind',
      'length',
    );
    await page.mouse.click(lenPlacePos.x, lenPlacePos.y);

    const inlineInput = page.getByTestId('drawing-canvas-value-input');
    await expect(inlineInput).toBeVisible();
    await page.keyboard.type('24"');
    await page.keyboard.press('Enter');
    await expect(inlineInput).toHaveCount(0);

    const lenCheck = await page.evaluate((lnId: string) => {
      const st = window.__knifelineDrawingTest!.getState();
      const cn = st.constraints.find(
        (c) => c.kind === 'length' && !c.driven && c.entityIds[0] === lnId,
      );
      const ln = st.lines.find((l) => l.id === lnId)!;
      const p1 = st.points.find((p) => p.id === ln.p1Id)!;
      const p2 = st.points.find((p) => p.id === ln.p2Id)!;
      return {
        found: Boolean(cn),
        labelOffset: cn?.labelOffset,
        len: Math.hypot(p2.x - p1.x, p2.y - p1.y),
        status: st.status,
      };
    }, topLineId);
    expect(lenCheck.found).toBe(true);
    expect(lenCheck.labelOffset).toBeDefined();
    expect(
      Math.hypot(lenCheck.labelOffset!.dx, lenCheck.labelOffset!.dy),
    ).toBeGreaterThan(0.5);
    expect(lenCheck.len).toBeCloseTo(24, 3);
    expect(lenCheck.status).toBe('solved');

    // 3b) `D` + click 2 angled lines + click empty space -> places `angle` -> type `60` + Enter -> verifies 60°!
    await page.keyboard.press('d');
    const ang1Mid = await getLineMidScreen(angLine1Id);
    const ang2Mid = await getLineMidScreen(angLine2Id);
    await page.mouse.click(ang1Mid.x, ang1Mid.y);
    await page.mouse.click(ang2Mid.x, ang2Mid.y);
    const angPlacePos = await toScreen(-11, -5.5);
    await page.mouse.move(angPlacePos.x, angPlacePos.y);
    await expect(page.getByTestId('drawing-smart-dim-preview')).toHaveAttribute(
      'data-preview-kind',
      'angle',
    );
    await page.mouse.click(angPlacePos.x, angPlacePos.y);

    await expect(inlineInput).toBeVisible();
    await page.keyboard.type('60');
    await page.keyboard.press('Enter');
    await expect(inlineInput).toHaveCount(0);

    const angCheck = await page.evaluate(
      ({ id1, id2 }) => {
        const st = window.__knifelineDrawingTest!.getState();
        const cn = st.constraints.find(
          (c) =>
            c.kind === 'angle' &&
            !c.driven &&
            c.entityIds.includes(id1) &&
            c.entityIds.includes(id2),
        );
        const l1 = st.lines.find((l) => l.id === id1)!;
        const l2 = st.lines.find((l) => l.id === id2)!;
        const a1 = st.points.find((p) => p.id === l1.p1Id)!;
        const b1 = st.points.find((p) => p.id === l1.p2Id)!;
        const a2 = st.points.find((p) => p.id === l2.p1Id)!;
        const b2 = st.points.find((p) => p.id === l2.p2Id)!;
        const d1x = b1.x - a1.x;
        const d1y = b1.y - a1.y;
        const d2x = b2.x - a2.x;
        const d2y = b2.y - a2.y;
        const dot =
          (d1x * d2x + d1y * d2y) / (Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y));
        const deg = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
        return { found: Boolean(cn), value: cn?.value, deg, status: st.status };
      },
      { id1: angLine1Id, id2: angLine2Id },
    );
    expect(angCheck.found).toBe(true);
    expect(angCheck.value).toBeCloseTo(60, 2);
    expect(angCheck.deg).toBeCloseTo(60, 2);
    expect(angCheck.status).toBe('solved');

    // 3c) `D` + click 2 slightly-angled lines (~3° apart) + press `Tab` + click empty space -> switches to `distance`, type `3 1/2"` + Enter -> lines solve parallel 3 1/2" apart!
    await page.keyboard.press('d');
    const np1Mid = await getLineMidScreen(npLine1Id);
    const np2Mid = await getLineMidScreen(npLine2Id);
    await page.mouse.click(np1Mid.x, np1Mid.y);
    await page.mouse.click(np2Mid.x, np2Mid.y);
    await expect(page.getByTestId('drawing-smart-dim-preview')).toHaveAttribute(
      'data-preview-kind',
      'angle',
    );
    await expect(page.getByTestId('drawing-tool-hint')).toContainText(
      'Tab for Distance',
    );
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('drawing-smart-dim-preview')).toHaveAttribute(
      'data-preview-kind',
      'distance',
    );
    const distPlacePos = await toScreen(20.5, -5.8);
    await page.mouse.move(distPlacePos.x, distPlacePos.y);
    await page.mouse.click(distPlacePos.x, distPlacePos.y);

    await expect(inlineInput).toBeVisible();
    await page.keyboard.type('3 1/2"');
    await page.keyboard.press('Enter');
    await expect(inlineInput).toHaveCount(0);

    const npDistCheck = await page.evaluate(
      ({ id1, id2 }) => {
        const st = window.__knifelineDrawingTest!.getState();
        const cn = st.constraints.find(
          (c) =>
            c.kind === 'distance' &&
            !c.driven &&
            c.entityIds.includes(id1) &&
            c.entityIds.includes(id2),
        );
        const l1 = st.lines.find((l) => l.id === id1)!;
        const l2 = st.lines.find((l) => l.id === id2)!;
        const a1 = st.points.find((p) => p.id === l1.p1Id)!;
        const b1 = st.points.find((p) => p.id === l1.p2Id)!;
        const a2 = st.points.find((p) => p.id === l2.p1Id)!;
        const b2 = st.points.find((p) => p.id === l2.p2Id)!;
        const d1x = b1.x - a1.x;
        const d1y = b1.y - a1.y;
        const d2x = b2.x - a2.x;
        const d2y = b2.y - a2.y;
        const len1 = Math.hypot(d1x, d1y);
        const len2 = Math.hypot(d2x, d2y);
        const crossNorm = Math.abs(d1x * d2y - d1y * d2x) / (len1 * len2);
        const mx = (a2.x + b2.x) * 0.5;
        const my = (a2.y + b2.y) * 0.5;
        const perpDist = Math.abs(d1x * (my - a1.y) - d1y * (mx - a1.x)) / len1;
        return {
          found: Boolean(cn),
          crossNorm,
          perpDist,
          status: st.status,
        };
      },
      { id1: npLine1Id, id2: npLine2Id },
    );
    expect(npDistCheck.found).toBe(true);
    expect(npDistCheck.crossNorm).toBeLessThan(1e-4);
    expect(npDistCheck.perpDist).toBeCloseTo(3.5, 3);
    expect(npDistCheck.status).toBe('solved');

    // 3d) `D` + click circle + press `R` + click empty space -> creates `radius` (toggled from default `diameter`), type `4"` + Enter -> verifies radius 4"!
    await page.keyboard.press('d');
    const circRimPick = await page.evaluate((cId: string) => {
      const helper = window.__knifelineDrawingTest!;
      const st = helper.getState();
      const circ = st.circles.find((c) => c.id === cId)!;
      const center = st.points.find((p) => p.id === circ.centerId)!;
      return helper.worldToScreen(center.x + circ.radius, center.y);
    }, circleId);
    await page.mouse.click(circRimPick.x, circRimPick.y);
    await expect(page.getByTestId('drawing-smart-dim-preview')).toHaveAttribute(
      'data-preview-kind',
      'diameter',
    );
    await expect(page.getByTestId('drawing-tool-hint')).toContainText(
      'Press R for Radius',
    );
    await page.keyboard.press('r');
    await expect(page.getByTestId('drawing-smart-dim-preview')).toHaveAttribute(
      'data-preview-kind',
      'radius',
    );
    const radPlacePos = await toScreen(20.5, 11);
    await page.mouse.move(radPlacePos.x, radPlacePos.y);
    await page.mouse.click(radPlacePos.x, radPlacePos.y);

    await expect(inlineInput).toBeVisible();
    await page.keyboard.type('4"');
    await page.keyboard.press('Enter');
    await expect(inlineInput).toHaveCount(0);

    const radCheck = await page.evaluate((cId: string) => {
      const st = window.__knifelineDrawingTest!.getState();
      const cn = st.constraints.find(
        (c) => c.kind === 'radius' && !c.driven && c.entityIds[0] === cId,
      );
      const circ = st.circles.find((c) => c.id === cId)!;
      return {
        found: Boolean(cn),
        value: cn?.value,
        radius: circ.radius,
        status: st.status,
      };
    }, circleId);
    expect(radCheck.found).toBe(true);
    expect(radCheck.value).toBeCloseTo(4, 3);
    expect(radCheck.radius).toBeCloseTo(4, 3);
    expect(radCheck.status).toBe('solved');

    // 3e) `M` + click 2 points + click empty space offset -> places driven cyan `distance` measurement with non-zero labelOffset!
    await page.keyboard.press('m');
    const pt1Screen = await getPointScreen(measPt1Id);
    const pt2Screen = await getPointScreen(measPt2Id);
    await page.mouse.click(pt1Screen.x, pt1Screen.y);
    await page.mouse.click(pt2Screen.x, pt2Screen.y);
    const measPlacePos = await toScreen(-7, -13);
    await page.mouse.move(measPlacePos.x, measPlacePos.y);
    await expect(page.getByTestId('drawing-smart-dim-preview')).toHaveAttribute(
      'data-preview-kind',
      'distance',
    );
    await page.mouse.click(measPlacePos.x, measPlacePos.y);
    // Driven Measure does NOT open inline editor
    await expect(inlineInput).toHaveCount(0);

    const measCheck = await page.evaluate(
      ({ p1Id, p2Id }) => {
        const st = window.__knifelineDrawingTest!.getState();
        const cn = st.constraints.find(
          (c) =>
            c.kind === 'distance' &&
            c.driven &&
            c.entityIds.includes(p1Id) &&
            c.entityIds.includes(p2Id),
        );
        return {
          found: Boolean(cn),
          id: cn?.id,
          labelOffset: cn?.labelOffset,
          status: st.status,
        };
      },
      { p1Id: measPt1Id, p2Id: measPt2Id },
    );
    expect(measCheck.found).toBe(true);
    expect(measCheck.labelOffset).toBeDefined();
    expect(
      Math.hypot(measCheck.labelOffset!.dx, measCheck.labelOffset!.dy),
    ).toBeGreaterThan(0.5);
    expect(measCheck.status).toBe('solved');
    await expect(
      page.getByTestId(`drawing-constraint-row-${measCheck.id}`),
    ).toContainText('Measure');

    // Frame nicely via Home (`0`), clear hover/selection, and capture `drawing-smart-dimension.png`
    await page.mouse.move(10, 10);
    await page.keyboard.press('0');
    await page.keyboard.press('Escape');
    await maybeCaptureScreenshot(page, 'drawing-smart-dimension.png');

    await tracker.assertClean(page);
  });

  test('Journey 21: Assembly Vim k-submode & opt-in permanent constraints with live Drawing parametric replay', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Switch to Assembly (`A`) on the default Sawhorse and verify Normal Mode CAD dock & empty Constraints panel
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator(
      '[data-testid="assembly-viewport"] canvas',
    );
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    // Normal Mode dock has uniform dark CAD buttons with lowered <kbd> badges including Constraint [K]
    const normalDock = page.getByTestId('assembly-normal-dock');
    await expect(normalDock).toBeVisible();
    for (const tid of [
      'tool-move',
      'tool-rotate',
      'tool-parallel',
      'tool-mate',
      'tool-flush',
      'tool-measure',
      'tool-constraint',
    ]) {
      const btn = page.getByTestId(tid);
      await expect(btn).toBeVisible();
      await expect(btn.locator('kbd')).toHaveCount(1);
    }
    await expect(page.getByTestId('tool-constraint')).toContainText('Constraint');
    await expect(page.getByTestId('tool-constraint').locator('kbd')).toHaveText('K');

    // Top HUD Explode & Dims buttons also use lowered <kbd> badges
    await expect(
      page.getByTestId('assembly-explode-toggle').locator('kbd'),
    ).toHaveText('X');
    await expect(
      page.getByTestId('assembly-dims-toggle').locator('kbd'),
    ).toHaveText('B');

    // Constraints sidebar starts empty
    const constraintsPanel = page.getByTestId('assembly-constraints-panel');
    await expect(constraintsPanel).toBeVisible();
    await expect(constraintsPanel).toContainText('CONSTRAINTS');
    await expect(constraintsPanel).toContainText(
      /Press\s*K\s*for permanent constraints/i,
    );
    await expect(page.getByTestId('assembly-constraint-row')).toHaveCount(0);

    // 2. Press `k` -> enter Vim-style Permanent Constraint Submode
    await page.keyboard.press('k');
    await expect(page.getByTestId('assembly-constraint-dock')).toBeVisible();
    await expect(page.getByTestId('assembly-normal-dock')).toHaveCount(0);
    for (const hiddenId of [
      'tool-move',
      'tool-rotate',
      'tool-measure',
      'tool-constraint',
    ]) {
      await expect(page.getByTestId(hiddenId)).toHaveCount(0);
    }
    await expect(page.getByTestId('tool-permanent-parallel')).toBeVisible();
    await expect(page.getByTestId('tool-permanent-mate')).toBeVisible();
    await expect(page.getByTestId('tool-permanent-flush')).toBeVisible();
    await expect(
      page.getByTestId('assembly-constraint-submode-exit'),
    ).toBeVisible();
    await expect(page.getByTestId('assembly-tool-hint')).toContainText(
      'Permanent Constraint Mode (K)',
    );

    // Global mode shortcuts (W/E/A/L) are suppressed while in Constraint Submode
    await page.keyboard.press('w');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await expect(page.getByTestId('assembly-constraint-dock')).toBeVisible();

    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-constraint-submode.png');

    // Space exits back to Normal Mode; k then Escape also exits back to Normal Mode
    await page.keyboard.press('Space');
    await expect(page.getByTestId('assembly-normal-dock')).toBeVisible();
    await expect(page.getByTestId('assembly-constraint-dock')).toHaveCount(0);
    await expect(page.getByTestId('assembly-tool-hint')).toHaveCount(0);

    await page.keyboard.press('k');
    await expect(page.getByTestId('assembly-constraint-dock')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('assembly-normal-dock')).toBeVisible();
    await expect(page.getByTestId('assembly-constraint-dock')).toHaveCount(0);

    // 3. Create a clean 2-part parametric Drawing (`span = 20"`) -> Cut Script -> Assembly (`beam #1`, `post #1`)
    await page.getByRole('button', { name: 'New', exact: true }).click();
    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();

    // Switch to Drawing (`W`), draw a horizontal line, dimension it `20"`, and name variable `span`
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const toScreen = async (wx: number, wy: number) =>
      page.evaluate(
        ({ x, y }) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        { x: wx, y: wy },
      );

    await page.keyboard.press('s'); // Line tool
    const pStart = await toScreen(-10, 0);
    const pEnd = await toScreen(10, 0);
    await page.mouse.click(pStart.x, pStart.y);
    await page.mouse.click(pEnd.x, pEnd.y);
    await page.keyboard.press('Escape');

    // Dimension the line to 20"
    await page.keyboard.press('d');
    const pMid = await toScreen(0, 0);
    const pDimOffset = await toScreen(0, 4);
    await page.mouse.click(pMid.x, pMid.y);
    await page.mouse.move(pDimOffset.x, pDimOffset.y);
    await page.mouse.click(pDimOffset.x, pDimOffset.y);

    const inlineDimInput = page.getByTestId('drawing-canvas-value-input');
    await expect(inlineDimInput).toBeVisible();
    await page.keyboard.type('20"');
    await page.keyboard.press('Enter');
    await expect(inlineDimInput).toHaveCount(0);

    const spanConstraintId = await page.evaluate(() => {
      const st = window.__knifelineDrawingTest!.getState();
      const cn = st.constraints.find((c) => c.kind === 'length' && !c.driven);
      return cn?.id ?? null;
    });
    expect(spanConstraintId).toBeTruthy();

    // Name the constraint variable `span`
    const spanRow = page.getByTestId(
      `drawing-constraint-row-${spanConstraintId}`,
    );
    await spanRow.click();
    const varNameInput = page.getByTestId('drawing-constraint-name-input');
    await expect(varNameInput).toBeVisible();
    await varNameInput.fill('span');
    await varNameInput.press('Enter');
    await expect(
      page.getByTestId(`drawing-constraint-var-badge-${spanConstraintId}`),
    ).toHaveText('span');

    // Switch to Cut Editor (`E`) and write a clean 2-part parametric script using `span`
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('e');
    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();
    const cmContent = page.locator(
      '[data-testid="cut-dsl-editor"] .cm-content',
    );
    await cmContent.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type(
      `stock 2x4 8'\ncrosscut span as beam\ncrosscut 6" as post`,
    );
    await expect(page.getByTestId('drawing-var-pill-span')).toBeVisible();
    await expect(page.getByTestId('part-chip-beam')).toBeVisible();
    await expect(page.getByTestId('part-chip-post')).toBeVisible();

    // Switch to Assembly (`A`) and spawn `beam #1` + `post #1`
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

    await page.getByTestId('add-part-beam').click();
    const beamId = await page.evaluate(
      () => window.__knifelineAssemblyTest!.getSelectedInstanceId()!,
    );
    expect(beamId).toBeTruthy();

    await page.getByTestId('add-part-post').click();
    const postId = await page.evaluate(
      () => window.__knifelineAssemblyTest!.getSelectedInstanceId()!,
    );
    expect(postId).toBeTruthy();

    // Frame Home view cleanly
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('0');
    await waitForAssemblyCameraSettled(page);

    const pickFaceScreen = async (
      instanceId: string,
      axis: '+x' | '+y' | '+z',
    ) => {
      const pt = await page.evaluate(
        ({ id, ax }) => {
          const helper = window.__knifelineAssemblyTest!;
          const faces = helper.listFaces(id);
          let best = faces[0];
          let bestScore = -Infinity;
          for (const f of faces) {
            const score =
              ax === '+x'
                ? f.normal.x
                : ax === '+y'
                  ? f.normal.y
                  : f.normal.z;
            if (score > bestScore) {
              bestScore = score;
              best = f;
            }
          }
          return best ? helper.projectFaceToScreen(id, best.id) : null;
        },
        { id: instanceId, ax: axis },
      );
      expect(pt, `Expected projected ${axis} face for ${instanceId}`).not.toBeNull();
      return pt!;
    };

    // 4. Perform a single-shot Mate (`m`) in Normal Mode -> moves `post #1`, constraint count MUST stay 0!
    const initialPostPos = await page.evaluate(
      (id) => window.__knifelineAssemblyTest!.getDisplayedPosition(id)!,
      postId,
    );
    await page.keyboard.press('m');
    await expect(page.getByTestId('tool-mate')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const singleShotPostFace = await pickFaceScreen(postId, '+x');
    await page.mouse.click(singleShotPostFace.x, singleShotPostFace.y);
    const singleShotBeamFace = await pickFaceScreen(beamId, '+x');
    await page.mouse.click(singleShotBeamFace.x, singleShotBeamFace.y);

    await expect(page.getByTestId('tool-mate')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(page.getByTestId('assembly-constraint-row')).toHaveCount(0);
    const afterSingleShotPos = await page.evaluate(
      (id) => window.__knifelineAssemblyTest!.getDisplayedPosition(id)!,
      postId,
    );
    expect(afterSingleShotPos.x).not.toBeCloseTo(initialPostPos.x, 1);

    // Undo single-shot Mate so `post #1` returns to its separated spawn position
    await page.keyboard.press('Control+z');
    await expect
      .poll(async () =>
        page.evaluate(
          (id) => window.__knifelineAssemblyTest!.getDisplayedPosition(id)!.x,
          postId,
        ),
      )
      .toBeCloseTo(initialPostPos.x, 2);

    // 5. Create Permanent Mate (`k` then `m`) mating `post #1` to `beam #1`'s right end face
    await page.keyboard.press('k');
    await expect(page.getByTestId('assembly-constraint-dock')).toBeVisible();
    await page.keyboard.press('m');
    await expect(page.getByTestId('tool-permanent-mate')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('assembly-tool-hint')).toContainText(
      'Permanent Mate: Click moving face (1/2)',
    );

    const mateFaceA = await pickFaceScreen(postId, '+x');
    await page.mouse.click(mateFaceA.x, mateFaceA.y);
    await expect(page.getByTestId('assembly-tool-hint')).toContainText(
      'Permanent Mate: Click anchor face (2/2)',
    );

    const mateFaceB = await pickFaceScreen(beamId, '+x');
    await page.mouse.click(mateFaceB.x, mateFaceB.y);

    // Exits Constraint Submode automatically and appends 1st permanent constraint!
    await expect(page.getByTestId('assembly-normal-dock')).toBeVisible();
    await expect(page.getByTestId('assembly-constraint-row')).toHaveCount(1);
    await expect(page.getByTestId('assembly-constraint-row').first()).toContainText(
      'Mate',
    );
    await expect(page.getByTestId('assembly-constraints-status')).toContainText(
      'Solved',
    );

    // 6. Create Permanent Flush (`k` then `f`) flushing `post #1` and `beam #1` front (`+Z`) faces
    await page.keyboard.press('k');
    await page.keyboard.press('f');
    await expect(page.getByTestId('tool-permanent-flush')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('assembly-tool-hint')).toContainText(
      'Permanent Flush: Click moving face (1/2)',
    );

    const flushFaceA = await pickFaceScreen(postId, '+z');
    await page.mouse.click(flushFaceA.x, flushFaceA.y);
    const flushFaceB = await pickFaceScreen(beamId, '+z');
    await page.mouse.click(flushFaceB.x, flushFaceB.y);

    await expect(page.getByTestId('assembly-normal-dock')).toBeVisible();
    const rows = page.getByTestId('assembly-constraint-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Mate');
    await expect(rows.nth(0)).toContainText('post #1');
    await expect(rows.nth(0)).toContainText('beam #1');
    await expect(rows.nth(1)).toContainText('Flush');
    await expect(page.getByTestId('assembly-constraints-status')).toContainText(
      'Solved',
    );

    // Re-frame Home so both parts are centered nicely
    await page.keyboard.press('0');
    await waitForAssemblyCameraSettled(page);

    // 7. Test Hover 3D Highlight, Reorder (↑/↓), Swap (⇄) + Undo, Delete + Undo
    expect(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getConstraintHighlightCount(),
      ),
    ).toBe(0);

    await rows.nth(0).hover();
    await expect(rows.nth(0)).toHaveAttribute('data-highlighted', 'true');
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__knifelineAssemblyTest!.getConstraintHighlightCount(),
        ),
      )
      .toBeGreaterThan(0);

    // Capture `assembly-permanent-constraints.png` with sidebar constraint hovered & 3D amber/cyan highlight visible!
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-permanent-constraints.png');

    // Move mouse away -> 3D highlight clears immediately
    await page.mouse.move(10, 10);
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__knifelineAssemblyTest!.getConstraintHighlightCount(),
        ),
      )
      .toBe(0);

    // Reorder: Move row 2 (`Flush`) Up -> becomes row 1; Move it Down -> back to row 2
    await rows.nth(1).getByRole('button', { name: 'Move constraint up' }).click();
    await expect(rows.nth(0)).toContainText('Flush');
    await expect(rows.nth(1)).toContainText('Mate');

    await rows.nth(0).getByRole('button', { name: 'Move constraint down' }).click();
    await expect(rows.nth(0)).toContainText('Mate');
    await expect(rows.nth(1)).toContainText('Flush');

    // Swap direction on row 1 (`post #1 -> beam #1` becomes `beam #1 -> post #1`), then Undo (`Ctrl+Z`)
    await rows
      .nth(0)
      .getByRole('button', { name: 'Swap constraint direction' })
      .click();
    await expect(rows.nth(0)).toContainText('beam #1→post #1');

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('Control+z');
    await expect(rows.nth(0)).toContainText('post #1→beam #1');

    // Delete row 2 (`Flush`), verify count 1, then Undo (`Ctrl+Z`) restores count 2
    await rows.nth(1).getByRole('button', { name: 'Delete constraint' }).click();
    await expect(rows).toHaveCount(1);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('Control+z');
    await expect(rows).toHaveCount(2);

    // Record `beam #1` and `post #1` world positions at `span = 20"`
    const beforeReplay = await page.evaluate(
      ({ bId, pId }) => ({
        beam: window.__knifelineAssemblyTest!.getDisplayedPosition(bId)!,
        post: window.__knifelineAssemblyTest!.getDisplayedPosition(pId)!,
        interferences: window.__knifelineAssemblyTest!.getInterferenceCount(),
      }),
      { bId: beamId, pId: postId },
    );
    expect(beforeReplay.interferences).toBe(0);
    // At span = 20" (half-length 10") and post = 6" (half-length 3"), center-to-center X delta is 13"
    expect(beforeReplay.post.x - beforeReplay.beam.x).toBeCloseTo(13, 2);
    expect(beforeReplay.post.z).toBeCloseTo(beforeReplay.beam.z, 2);

    // 8. Live Parametric Replay Test: Switch to Drawing (`W`), edit `span` from 20" to 32" (+12")
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page
      .getByTestId(`drawing-constraint-value-${spanConstraintId}`)
      .click();
    const sidebarValInput = page.getByTestId('drawing-constraint-value-input');
    await expect(sidebarValInput).toBeVisible();
    await sidebarValInput.fill('32"');
    await sidebarValInput.press('Enter');
    await expect(
      page.getByTestId(`drawing-constraint-value-${spanConstraintId}`),
    ).toContainText('32"');

    // Switch back to Assembly (`A`) -> assert `post #1` automatically slid to stay mated at `beam #1`'s new right end (16" + 3" = 19") with 0 interferences!
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

    const afterReplay = await page.evaluate(
      ({ bId, pId }) => ({
        beam: window.__knifelineAssemblyTest!.getDisplayedPosition(bId)!,
        post: window.__knifelineAssemblyTest!.getDisplayedPosition(pId)!,
        interferences: window.__knifelineAssemblyTest!.getInterferenceCount(),
      }),
      { bId: beamId, pId: postId },
    );
    expect(afterReplay.interferences).toBe(0);
    // Beam grew +12" (centered, so right end shifted +6" from +10" to +16"):
    // post #1 automatically slid +6" to stay mated at beam.x + 19", and overall assembly length grew +12" (26" -> 38")!
    expect(afterReplay.post.x - beforeReplay.post.x).toBeCloseTo(6, 2);
    expect(afterReplay.post.x - afterReplay.beam.x).toBeCloseTo(19, 2);
    expect(afterReplay.post.z).toBeCloseTo(afterReplay.beam.z, 2);
    await expect(page.getByTestId('assembly-overall-dims')).toContainText('38"');
    await expect(page.getByTestId('assembly-constraints-status')).toContainText(
      'Solved',
    );

    // 9. Reload page and verify permanent constraints persisted cleanly via hybrid autosave
    await page.waitForTimeout(550); // Allow debounced browser autosave to flush
    await page.reload();
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

    await expect(page.getByTestId('assembly-constraint-row')).toHaveCount(2);
    await expect(
      page.getByTestId('assembly-constraint-row').nth(0),
    ).toContainText('Mate');
    await expect(
      page.getByTestId('assembly-constraint-row').nth(1),
    ).toContainText('Flush');
    await expect(page.getByTestId('assembly-constraints-status')).toContainText(
      'Solved',
    );
    await expect(page.getByTestId('assembly-overall-dims')).toContainText('38"');

    await tracker.assertClean(page);
  });

  test('Journey 22: Joinery (dado, groove, cutout), Pocket Depth (U) & On-Edge 1x/2x export, dashed Cut List & 3 Joinery Gallery projects', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Switch to Drawing (`W`) and draw a 24" × 9 1/4" (1x10) board with a 3/4" vertical dado strip
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('w');
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const toScreen = async (wx: number, wy: number) =>
      page.evaluate(
        ({ x, y }) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        { x: wx, y: wy },
      );

    const getLineMidScreen = async (lineId: string) =>
      page.evaluate((id: string) => {
        const st = window.__knifelineDrawingTest!.getState();
        const ln = st.lines.find((l) => l.id === id)!;
        const p1 = st.points.find((p) => p.id === ln.p1Id)!;
        const p2 = st.points.find((p) => p.id === ln.p2Id)!;
        return window.__knifelineDrawingTest!.worldToScreen(
          (p1.x + p2.x) * 0.5,
          (p1.y + p2.y) * 0.5,
        );
      }, lineId);

    // Draw outer rectangle ~24" × 9 1/4" centered around origin
    await page.getByTestId('drawing-tool-rectangle').click();
    const rBL = await toScreen(-12, -4.5);
    const rTR = await toScreen(12, 4.75);
    await page.mouse.click(rBL.x, rBL.y);
    await page.mouse.click(rTR.x, rTR.y);

    const rectState = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(rectState.lines).toHaveLength(4);
    const [botLineId, , , leftLineId] = rectState.lines.map((l) => l.id);

    // Lock exact 24" × 9 1/4" board dimensions with Smart Dimension (`D`)
    await page.keyboard.press('d');
    const botMid = await getLineMidScreen(botLineId);
    await page.mouse.click(botMid.x, botMid.y);
    const botPlace = await toScreen(0, -6.5);
    await page.mouse.click(botPlace.x, botPlace.y);
    const dimInput = page.getByTestId('drawing-canvas-value-input');
    await expect(dimInput).toBeVisible();
    await dimInput.fill('24"');
    await dimInput.press('Enter');

    await page.keyboard.press('d');
    const leftMid = await getLineMidScreen(leftLineId);
    await page.mouse.click(leftMid.x, leftMid.y);
    const leftPlace = await toScreen(-13.8, 0.125);
    await page.mouse.click(leftPlace.x, leftPlace.y);
    await expect(dimInput).toBeVisible();
    await dimInput.fill('9 1/4"');
    await dimInput.press('Enter');
    await page.keyboard.press('Escape');

    // Read solved outer rectangle bounds so our vertical dado divider lines meet the edges cleanly
    const rectBounds = await page.evaluate(() => {
      const st = window.__knifelineDrawingTest!.getState();
      const xs = st.points.map((p) => p.x);
      const ys = st.points.map((p) => p.y);
      return {
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
      };
    });
    expect(rectBounds.maxX - rectBounds.minX).toBeCloseTo(24, 2);
    expect(rectBounds.maxY - rectBounds.minY).toBeCloseTo(9.25, 2);

    const dadoX1 = rectBounds.minX + 10;
    const dadoX2 = dadoX1 + 0.75;
    const midY = (rectBounds.minY + rectBounds.maxY) * 0.5;

    // Draw two vertical dado divider lines across full 9 1/4" width (3/4" dado strip)
    await page.getByTestId('drawing-tool-line').click();
    const d1b = await toScreen(dadoX1, rectBounds.minY);
    const d1t = await toScreen(dadoX1, rectBounds.maxY);
    await page.mouse.click(d1b.x, d1b.y);
    await page.mouse.click(d1t.x, d1t.y);
    await page.keyboard.press('Escape');

    await page.getByTestId('drawing-tool-line').click();
    const d2b = await toScreen(dadoX2, rectBounds.minY);
    const d2t = await toScreen(dadoX2, rectBounds.maxY);
    await page.mouse.click(d2b.x, d2b.y);
    await page.mouse.click(d2t.x, d2t.y);
    await page.keyboard.press('Escape');

    // Enforce exact 3/4" dado width between the two vertical divider lines via Smart Dimension (`D`)
    const dadoLineIds = await page.evaluate(() => {
      const st = window.__knifelineDrawingTest!.getState();
      return st.lines.slice(-2).map((l) => l.id);
    });
    expect(dadoLineIds).toHaveLength(2);
    await page.keyboard.press('d');
    const dl1Mid = await getLineMidScreen(dadoLineIds[0]);
    const dl2Mid = await getLineMidScreen(dadoLineIds[1]);
    await page.mouse.click(dl1Mid.x, dl1Mid.y);
    await page.mouse.click(dl2Mid.x, dl2Mid.y);
    const dadoDimPlace = await toScreen((dadoX1 + dadoX2) * 0.5, rectBounds.maxY + 2.0);
    await page.mouse.click(dadoDimPlace.x, dadoDimPlace.y);
    await expect(dimInput).toBeVisible();
    await dimInput.fill('3/4"');
    await dimInput.press('Enter');
    await page.keyboard.press('Escape');

    // Compute exact solved center of the dado strip
    const dadoStripCenter = await page.evaluate((ids: string[]) => {
      const st = window.__knifelineDrawingTest!.getState();
      const l1 = st.lines.find((l) => l.id === ids[0])!;
      const l2 = st.lines.find((l) => l.id === ids[1])!;
      const pts = [l1.p1Id, l1.p2Id, l2.p1Id, l2.p2Id].map(
        (pid) => st.points.find((p) => p.id === pid)!,
      );
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
      return { cx, cy };
    }, dadoLineIds);

    // Press `u` (`Pocket [U]`), click inside the dado strip, set Partial Depth `3/8"`
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('u');
    await expect(page.getByTestId('drawing-tool-pocket')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const dadoClick = await toScreen(dadoStripCenter.cx, dadoStripCenter.cy);
    await page.mouse.click(dadoClick.x, dadoClick.y);

    const pocketPopover = page.getByTestId('pocket-depth-popover');
    await expect(pocketPopover).toBeVisible();
    await expect(page.getByTestId('pocket-mode-partial')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const pocketInput = page.getByTestId('pocket-depth-input');
    await pocketInput.fill('3/8"');
    await page.getByTestId('pocket-depth-apply').click();
    await expect(pocketPopover).toHaveCount(0);

    // Verify hatched pocket polygon & `↓ 3/8"` centroid badge appear!
    const pocketPolys = page.locator('[data-testid="drawing-pocket-regions"] polygon');
    await expect(pocketPolys).toHaveCount(1);
    await expect(pocketPolys.first()).toHaveAttribute('fill', 'url(#pocket-hatch-partial)');
    await expect(page.getByTestId('drawing-pocket-badges')).toContainText('↓ 3/8"');

    // Frame Drawing nicely and capture `drawing-pocket-depth.png`
    await page.keyboard.press('Escape');
    await page.keyboard.press('0');
    await page.mouse.move(10, 10);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'drawing-pocket-depth.png');

    // Click `Export [X]` inside the board, select `1x (3/4")`, verify `stock 1x10` + `dado ... depth 3/8"`, export to Cut Editor -> 0 diagnostics
    await page.keyboard.press('x');
    const solidBoardPt = await toScreen(rectBounds.minX + 4, midY);
    await page.mouse.click(solidBoardPt.x, solidBoardPt.y);

    const exportModal = page.getByTestId('drawing-export-modal');
    await expect(exportModal).toBeVisible();
    await page.getByTestId('export-thickness-1x').click();
    await expect(page.getByTestId('export-thickness-1x')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const dslPreview = page.getByTestId('drawing-export-dsl-preview');
    await expect(dslPreview).toContainText('stock 1x10');
    await expect(dslPreview).toContainText('dado');
    await expect(dslPreview).toContainText('depth 3/8"');

    await page.getByTestId('drawing-export-submit').click();
    await expect(exportModal).toHaveCount(0);
    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);

    // 2. Open Project Gallery (`topbar-gallery-button`) -> assert all 7 project cards exist
    const galleryBtn = page.getByTestId('topbar-gallery-button');
    await galleryBtn.click();
    const galleryModal = page.getByTestId('gallery-modal');
    await expect(galleryModal).toBeVisible();

    for (const id of [
      'sawhorse',
      'shop-table',
      'z-brace-gate',
      'step-stool',
      'dado-bookshelf',
      'half-lap-frame',
      'bridle-joint-frame',
    ]) {
      await expect(page.getByTestId(`gallery-card-${id}`)).toBeAttached();
    }

    // 2a. Load `dado-bookshelf` -> verify Assembly renders with 0 interferences (`gallery-dado-bookshelf.png`)
    const dadoCard = page.getByTestId('gallery-card-dado-bookshelf');
    await dadoCard.scrollIntoViewIfNeeded();
    await dadoCard.click();
    await expect(galleryModal).toHaveCount(0);
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await waitForAssemblyCameraSettled(page);
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getInterferenceCount()),
    ).toBe(0);
    await maybeCaptureScreenshot(page, 'gallery-dado-bookshelf.png');

    // Switch to Cut List (`L`) -> verify SVG dashed joinery overlays & detailed PDF shop checklist (`End rabbet`, `Dado`, `Groove`)
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('l');
    const pdfIframe = page.locator('iframe[title="Knifeline PDF Plan Preview"]');
    await expect(pdfIframe).toBeVisible({ timeout: 15_000 });

    const joineryOverlays = page.locator('[data-testid="joinery-overlay"]');
    const overlayCount = await joineryOverlays.count();
    expect(overlayCount).toBeGreaterThanOrEqual(10);
    await expect(joineryOverlays.first()).toHaveAttribute('stroke-dasharray', '3 2');

    // Inspect live PDF blob to verify detailed WinAnsi shop checklist steps (`End rabbet`, `Dado`, `Groove`)
    const pdfText = await page.evaluate(async () => {
      const iframe = document.querySelector<HTMLIFrameElement>(
        'iframe[title="Knifeline PDF Plan Preview"]',
      );
      if (!iframe?.src) return '';
      const res = await fetch(iframe.src);
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let raw = '';
      for (let i = 0; i < bytes.length; i++) {
        raw += String.fromCharCode(bytes[i]);
      }
      return raw.replace(/\\\(/g, '(').replace(/\\\)/g, ')').replace(/\\\\/g, '\\');
    });
    expect(pdfText).toContain('End rabbet');
    expect(pdfText).toContain('Dado');
    expect(pdfText).toContain('Groove');

    await maybeCaptureScreenshot(page, 'cutlist-joinery-dashed.png');

    // 2b. Load `half-lap-frame` -> verify Drawing solves cleanly, test On-Edge export, then Assembly 0 interferences
    await galleryBtn.click();
    await expect(galleryModal).toBeVisible();
    const halfLapCard = page.getByTestId('gallery-card-half-lap-frame');
    await halfLapCard.scrollIntoViewIfNeeded();
    await halfLapCard.click();
    await expect(galleryModal).toHaveCount(0);
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));
    await expect(page.getByTestId('drawing-solver-status')).toContainText('Solved');

    const halfLapStatus = await page.evaluate(() => {
      const st = window.__knifelineDrawingTest!.getState();
      return { status: st.status, conflicts: st.conflictedIds.length };
    });
    expect(halfLapStatus.status).toBe('solved');
    expect(halfLapStatus.conflicts).toBe(0);

    // Wait for auto-fit frames, then test `Export [X]` with `On Edge` toggle on the 1 1/2" rail profile
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.keyboard.press('x');
    const railSolidPt = await toScreen(12, 0.75);
    await page.mouse.click(railSolidPt.x, railSolidPt.y);

    await expect(exportModal).toBeVisible();
    await page.getByTestId('export-orient-on-edge').click();
    await expect(page.getByTestId('export-orient-on-edge')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(dslPreview).toContainText('stock 2x4');
    await expect(dslPreview).toContainText('dado');
    await expect(dslPreview).toContainText('depth 3/4"');

    await page.getByTestId('drawing-export-cancel').click();
    await expect(exportModal).toHaveCount(0);

    // Switch to Assembly (`A`) -> verify 0 interferences (`gallery-half-lap-frame.png`)
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await waitForAssemblyCameraSettled(page);
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getInterferenceCount()),
    ).toBe(0);
    await maybeCaptureScreenshot(page, 'gallery-half-lap-frame.png');

    // 2c. Load `bridle-joint-frame` -> verify Assembly renders with 0 interferences (`gallery-bridle-frame.png`)
    await galleryBtn.click();
    await expect(galleryModal).toBeVisible();
    const bridleCard = page.getByTestId('gallery-card-bridle-joint-frame');
    await bridleCard.scrollIntoViewIfNeeded();
    await bridleCard.click();
    await expect(galleryModal).toHaveCount(0);
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await waitForAssemblyCameraSettled(page);
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getInterferenceCount()),
    ).toBe(0);
    await maybeCaptureScreenshot(page, 'gallery-bridle-frame.png');

    await tracker.assertClean(page);
  });

  test('Journey 23: Cut Editor safety & tool-capacity warnings (lintGutter, collapsible bar, Mute/Reset, # knifeline-ignore) + upgraded Gallery visual verification', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // ------------------------------------------------------------------
    // Part A — Cut Editor Safety, Tool-Capacity & Best-Practice Warnings UI
    // ------------------------------------------------------------------
    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();

    const warningScript = [
      "stock 1x10 8'",
      'dado 12" width 3/4" depth 1/2"',
      'crosscut 20" miter 55 as steep_panel',
      'rip 1/4" as sliver',
    ].join('\n');
    await replaceCodeMirrorContent(page, warningScript);

    // 1. Assert 0 red syntax/runtime errors (`cut-diagnostics-banner` hidden), and amber `cut-warnings-bar` visible!
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);
    const warningsBar = page.getByTestId('cut-warnings-bar');
    await expect(warningsBar).toBeVisible();
    await expect(warningsBar).toContainText(/Warnings/i);
    await expect(warningsBar).not.toContainText(/Shop Warnings/i);

    // Verify CodeMirror `lintGutter()` displays lint marker icons in the gutter
    const lintMarkers = page.locator('[data-testid="cut-dsl-editor"] .cm-gutter-lint .cm-lint-marker');
    await expect(lintMarkers.first()).toBeVisible();

    // 2. Click `Show` toggle to expand `cut-warnings-list` -> verify steep miter, deep dado, and thin rip sliver warnings + Fix suggestions
    const warningsToggle = page.getByTestId('cut-warnings-toggle');
    await expect(warningsToggle).toHaveAttribute('aria-expanded', 'false');
    await warningsToggle.click();
    await expect(warningsToggle).toHaveAttribute('aria-expanded', 'true');

    const warningsList = page.getByTestId('cut-warnings-list');
    await expect(warningsList).toBeVisible();
    const initialItems = warningsList.locator('li');
    const initialCount = await initialItems.count();
    expect(initialCount).toBeGreaterThanOrEqual(4);

    // Verify key warnings and Fix suggestions appear
    await expect(warningsList).toContainText('miter-exceeds-saw-stop');
    await expect(warningsList).toContainText('55°');
    await expect(warningsList).toContainText('joinery-exceeds-third-depth');
    await expect(warningsList).toContainText('1/2"');
    await expect(warningsList).toContainText('3/4"');
    await expect(warningsList).toContainText('thin-rip-sliver');
    await expect(warningsList).toContainText('1/4"');
    await expect(warningsList).toContainText('Fix:');

    // Wait a couple frames so 3D Cut Preview + lintGutter + expanded warnings bar settle, then capture `cut-editor-warnings.png`
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'cut-editor-warnings.png');

    // 3. Click `Mute` on `thin-rip-sliver` -> warning count drops and `Muted (1)` + `Reset` appear; click `Reset` -> warning returns!
    const muteThinRipBtn = page.getByTestId('mute-rule-thin-rip-sliver');
    await expect(muteThinRipBtn).toBeVisible();
    await muteThinRipBtn.click();

    await expect(initialItems).toHaveCount(initialCount - 1);
    await expect(warningsList).not.toContainText('thin-rip-sliver');
    await expect(warningsBar).toContainText('Muted (1)');
    const resetMutedBtn = page.getByTestId('cut-warnings-reset-muted');
    await expect(resetMutedBtn).toBeVisible();

    await resetMutedBtn.click();
    await expect(initialItems).toHaveCount(initialCount);
    await expect(warningsList).toContainText('thin-rip-sliver');
    await expect(resetMutedBtn).toHaveCount(0);

    // 4. Add `# knifeline-ignore miter-exceeds-saw-stop` to the steep miter line -> steep-miter warning clears!
    const ignoredScript = [
      "stock 1x10 8'",
      'dado 12" width 3/4" depth 1/2"',
      'crosscut 20" miter 55 as steep_panel # knifeline-ignore miter-exceeds-saw-stop',
      'rip 1/4" as sliver',
    ].join('\n');
    await replaceCodeMirrorContent(page, ignoredScript);

    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);
    await expect(warningsList).not.toContainText('miter-exceeds-saw-stop');
    await expect(warningsList).toContainText('joinery-exceeds-third-depth');
    await expect(warningsList).toContainText('thin-rip-sliver');

    // ------------------------------------------------------------------
    // Part B — Upgraded Gallery Showcase & Assembly Visual Verification
    // ------------------------------------------------------------------
    const galleryBtn = page.getByTestId('topbar-gallery-button');
    const galleryModal = page.getByTestId('gallery-modal');
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');

    const showcaseProjects: ReadonlyArray<{
      id: string;
      screenshot: string;
      expectedDims: readonly string[];
    }> = [
      { id: 'sawhorse', screenshot: 'upgraded-sawhorse.png', expectedDims: ['32"', '30"'] },
      { id: 'shop-table', screenshot: 'upgraded-shop-table.png', expectedDims: ['48"', '24"', '34"'] },
      { id: 'z-brace-gate', screenshot: 'upgraded-z-brace-gate.png', expectedDims: ['36"', '42"'] },
      { id: 'step-stool', screenshot: 'upgraded-step-stool.png', expectedDims: ['10"', '10 1/2"'] },
      { id: 'dado-bookshelf', screenshot: 'upgraded-bookshelf.png', expectedDims: ['24"', '9 1/4"', '36"'] },
      { id: 'half-lap-frame', screenshot: 'upgraded-half-lap-frame.png', expectedDims: ['47 1/2"', '23 1/2"', '31 3/4"'] },
      { id: 'bridle-joint-frame', screenshot: 'upgraded-bridle-frame.png', expectedDims: ['24"', '30"'] },
    ];

    for (const entry of showcaseProjects) {
      await galleryBtn.click();
      await expect(galleryModal).toBeVisible();
      const card = page.getByTestId(`gallery-card-${entry.id}`);
      await card.scrollIntoViewIfNeeded();
      await card.click();
      await expect(galleryModal).toHaveCount(0);

      // Verify 0 syntax/runtime errors in Cut Editor (`E`)
      await page.getByTestId('mode-tab-cut-editor').click();
      await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();
      await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);

      // Verify Assembly (`A`) renders cleanly with expected overall dims & 0 interferences
      await page.getByTestId('mode-tab-assembly').click();
      await expect(page.getByTestId('assembly-viewport')).toBeVisible();
      await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
      await assertCanvasHasRenderedPixels(page, assemblyCanvas);
      await waitForAssemblyCameraSettled(page);

      const dimsHud = page.getByTestId('assembly-overall-dims');
      await expect(dimsHud).toBeVisible();
      for (const dim of entry.expectedDims) {
        await expect(dimsHud).toContainText(dim);
      }

      const interferenceCount = await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getInterferenceCount(),
      );
      expect(
        interferenceCount,
        `Expected 0 interferences in upgraded "${entry.id}"`,
      ).toBe(0);

      // Wait two frames for crisp WebGL render, then capture upgraded Gallery screenshot
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await maybeCaptureScreenshot(page, entry.screenshot);
    }

    await tracker.assertClean(page);
  });

  test('Journey 24: Assembly Health Checks — clean Gallery projects, live warnings, popover, 3D hover overlays & click-to-select', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Navigate to Assembly view on default Stackable Sawhorse -> assert clean emerald Health ✓ pill
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('a');
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await waitForAssemblyCameraSettled(page);

    const healthToggle = page.getByTestId('assembly-health-toggle');
    await expect(healthToggle).toBeVisible();
    await expect(healthToggle).toHaveAttribute('data-health-status', 'ok');
    await expect(healthToggle).toHaveAttribute('data-error-count', '0');
    await expect(healthToggle).toHaveAttribute('data-warning-count', '0');
    await expect(healthToggle).toContainText('Health ✓');

    // Zero always-on 3D health clutter before hovering any issue
    expect(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getHealthHighlightCount(),
      ),
    ).toBe(0);

    // 2. Open Assembly Health popover via keyboard shortcut `H`, verify 0 errors/warnings, capture `assembly-health-clean.png`
    await page.keyboard.press('h');
    const healthPopover = page.getByTestId('assembly-health-popover');
    await expect(healthPopover).toBeVisible();
    await expect(healthToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(
      healthPopover.locator('[data-testid="assembly-health-issue"][data-severity="error"]'),
    ).toHaveCount(0);
    await expect(
      healthPopover.locator('[data-testid="assembly-health-issue"][data-severity="warning"]'),
    ).toHaveCount(0);

    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-health-clean.png');

    // Escape closes the popover cleanly when idle
    await page.keyboard.press('Escape');
    await expect(healthPopover).toHaveCount(0);
    await expect(healthToggle).toHaveAttribute('aria-expanded', 'false');

    // Verify Assembly Help Modal (`?`) documents `H` (Assembly Health diagnostics)
    await page.keyboard.press('?');
    const assemblyHelp = page.getByTestId('assembly-help-modal');
    await expect(assemblyHelp).toBeVisible();
    await expect(assemblyHelp).toContainText('Assembly Health diagnostics');
    await expect(assemblyHelp.locator('kbd', { hasText: /^H$/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(assemblyHelp).toHaveCount(0);

    // 3. Trigger real Interference (red) & Floating Part (amber) issues via Inspector edits on Sawhorse
    // 3a. Select `crossmember #2 (top flange)` and lift Y to 39" -> Floating Part warning!
    const topFlangeId = '1be947f7-ef3b-472c-891a-d041a887c74e';
    const topFlangeScreen = await page.evaluate(
      (id) => window.__knifelineAssemblyTest!.projectInstanceToScreen(id),
      topFlangeId,
    );
    expect(topFlangeScreen).not.toBeNull();
    await page.mouse.click(topFlangeScreen!.x, topFlangeScreen!.y);
    await expect(page.getByLabel('Instance label')).toHaveValue(
      'crossmember #2 (top flange)',
    );

    const posYInput = page.getByLabel('Position Y');
    await posYInput.click();
    await posYInput.fill('39"');
    await posYInput.press('Enter');

    // Verify Health pill flips immediately to Amber warning status
    await expect(healthToggle).toHaveAttribute('data-health-status', 'warning');
    expect(
      Number(await healthToggle.getAttribute('data-warning-count')),
    ).toBeGreaterThanOrEqual(1);

    // 3b. Select `crossmember #1 (bottom flange)` and raise Y from 24 1/4" to 26" -> Solid Interference with web!
    const botFlangeId = '0ae8815c-7148-45f3-b3f0-7147404ebc37';
    const botFlangeScreen = await page.evaluate(
      (id) => window.__knifelineAssemblyTest!.projectInstanceToScreen(id),
      botFlangeId,
    );
    expect(botFlangeScreen).not.toBeNull();
    await page.mouse.click(botFlangeScreen!.x, botFlangeScreen!.y);
    await expect(page.getByLabel('Instance label')).toHaveValue(
      'crossmember #1 (bottom flange)',
    );

    await posYInput.click();
    await posYInput.fill('26"');
    await posYInput.press('Enter');

    // Deselect before opening popover so click-to-select is cleanly verified
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('Escape');
    expect(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getSelectedInstanceId(),
      ),
    ).toBeNull();

    // Re-frame Home view (`0`) so both the floating top flange and red interference are crisp in frame
    await page.keyboard.press('0');
    await waitForAssemblyCameraSettled(page);

    // Health pill should now show Red error status with both errors & warnings
    await expect(healthToggle).toHaveAttribute('data-health-status', 'error');
    const errCount = Number(await healthToggle.getAttribute('data-error-count'));
    const warnCount = Number(
      await healthToggle.getAttribute('data-warning-count'),
    );
    expect(errCount).toBeGreaterThanOrEqual(1);
    expect(warnCount).toBeGreaterThanOrEqual(1);
    await expect(healthToggle).toContainText(`Health ${errCount + warnCount}`);

    // 4. Open popover via `H`, verify Interference & Geometry/Stability cards, hover for 3D overlay, screenshot, and click-to-select!
    await page.keyboard.press('h');
    await expect(healthPopover).toBeVisible();

    const interferenceCard = healthPopover
      .locator(
        '[data-testid="assembly-health-issue"][data-rule="interference"][data-severity="error"]',
      )
      .first();
    const floatingCard = healthPopover
      .locator(
        '[data-testid="assembly-health-issue"][data-rule="floating-part"][data-severity="warning"]',
      )
      .first();

    await expect(interferenceCard).toBeVisible();
    await expect(interferenceCard).toContainText('Solid Interference');
    await expect(interferenceCard).toContainText('Fix:');

    await expect(floatingCard).toBeVisible();
    await expect(floatingCard).toContainText('Floating Part');
    await expect(floatingCard).toContainText('Fix:');

    // Hover the Floating Part card -> triggers 3D health overlay (amber outline + drop segment)
    await floatingCard.hover();
    await page.waitForFunction(
      () => window.__knifelineAssemblyTest!.getHealthHighlightCount() > 0,
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-health-warnings.png');

    // Click the Floating Part card -> selects `crossmember #2 (top flange)` in Inspector!
    await floatingCard.click();
    expect(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getSelectedInstanceId(),
      ),
    ).toBe(topFlangeId);
    await expect(page.getByLabel('Instance label')).toHaveValue(
      'crossmember #2 (top flange)',
    );

    // Moving pointer away clears the 3D health overlay back to 0
    await page.mouse.move(10, 10);
    await page.waitForFunction(
      () => window.__knifelineAssemblyTest!.getHealthHighlightCount() === 0,
    );

    // Explode (`X`) displays `(assembled)` tag inside popover
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('x');
    await expect(
      page.getByTestId('assembly-health-assembled-tag'),
    ).toBeVisible();
    await page.keyboard.press('x');
    await expect(
      page.getByTestId('assembly-health-assembled-tag'),
    ).toHaveCount(0);

    // Close popover with `H`
    await page.keyboard.press('h');
    await expect(healthPopover).toHaveCount(0);

    // 5. Load upgraded Gallery projects: Parametric Shop Table (clean) & Z-Brace Barn Gate (clean + collapsed Joinery & Craft Tips)
    const galleryBtn = page.getByTestId('topbar-gallery-button');
    const galleryModal = page.getByTestId('gallery-modal');

    // 5a. Parametric Shop Table -> clean Health ✓
    await galleryBtn.click();
    await expect(galleryModal).toBeVisible();
    const shopTableCard = page.getByTestId('gallery-card-shop-table');
    await shopTableCard.scrollIntoViewIfNeeded();
    await shopTableCard.click();
    await expect(galleryModal).toHaveCount(0);

    await page.getByTestId('mode-tab-assembly').click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    await expect(healthToggle).toHaveAttribute('data-health-status', 'ok');
    await expect(healthToggle).toHaveAttribute('data-error-count', '0');
    await expect(healthToggle).toHaveAttribute('data-warning-count', '0');
    await expect(healthToggle).toContainText('Health ✓');

    // 5b. Z-Brace Barn Gate -> clean Health ✓ + collapsed-by-default Joinery & Craft Tips bucket
    await galleryBtn.click();
    await expect(galleryModal).toBeVisible();
    const zBraceCard = page.getByTestId('gallery-card-z-brace-gate');
    await zBraceCard.scrollIntoViewIfNeeded();
    await zBraceCard.click();
    await expect(galleryModal).toHaveCount(0);

    await page.getByTestId('mode-tab-assembly').click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    await expect(healthToggle).toHaveAttribute('data-health-status', 'ok');
    await expect(healthToggle).toHaveAttribute('data-error-count', '0');
    await expect(healthToggle).toHaveAttribute('data-warning-count', '0');
    expect(
      Number(await healthToggle.getAttribute('data-info-count')),
    ).toBeGreaterThanOrEqual(1);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('h');
    await expect(healthPopover).toBeVisible();

    const tipsToggle = page.getByTestId('assembly-health-tips-toggle');
    await expect(tipsToggle).toBeVisible();
    await expect(tipsToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(
      healthPopover.locator('[data-testid="assembly-health-issue"][data-severity="info"]'),
    ).toHaveCount(0);

    // Click to expand Joinery & Craft Tips -> tip card becomes visible!
    await tipsToggle.click();
    await expect(tipsToggle).toHaveAttribute('aria-expanded', 'true');
    const tipCards = healthPopover.locator(
      '[data-testid="assembly-health-issue"][data-severity="info"]',
    );
    expect(await tipCards.count()).toBeGreaterThanOrEqual(1);
    await expect(tipCards.first()).toBeVisible();

    await tracker.assertClean(page);
  });

  test('Journey 25: Preferences modal, Cut Editor cleanup, per-mode camera restoration, Drawing S1 labels & Delete constraint', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // ------------------------------------------------------------------
    // 1. Cut Editor UI Cleanup: no "Imperial" button, no "DSL" pill,
    //    no offcuts list below Resulting Parts, and "Warning"/"Warnings" label
    // ------------------------------------------------------------------
    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineCutPreviewTest));

    // Top bar replaces old Imperial/Kerf pill with Preferences gear button
    const header = page.locator('header');
    await expect(header.getByRole('button', { name: /Imperial/i })).toHaveCount(0);
    const prefsBtn = page.getByTestId('preferences-button');
    await expect(prefsBtn).toBeVisible();
    await expect(prefsBtn).toHaveAttribute('aria-label', 'Preferences');

    // No "DSL" badge next to the "Cut Script" heading
    const cutEditorSection = page.locator('section[aria-label="Cut Editor"]');
    await expect(
      cutEditorSection.locator('span', { hasText: /^DSL$/ }),
    ).toHaveCount(0);

    // Default Sawhorse has discarded trim/stock offcuts in 3D preview,
    // but the Resulting Parts tray shows ONLY the 3 kept parts (no offcuts list)
    const tray = page.getByTestId('resulting-parts-tray');
    await expect(tray).toContainText('Resulting Parts (3)');
    await expect(tray.locator('button')).toHaveCount(3);
    await expect(tray).not.toContainText(/offcut/i);

    // Load a script with a kerf-sensitive remainder and a single 50° miter warning
    const prefTestScript = [
      'stock 2x3 36"',
      'trim left 1/4"',
      'crosscut 12" as rail_a',
      'crosscut 12" as rail_b, tail_piece',
      'stock 2x3 36"',
      'trim left 1/4"',
      'crosscut 14" miter 50 as steep_rail, steep_rem',
    ].join('\n');
    await replaceCodeMirrorContent(page, prefTestScript);

    // tail_piece = 36 - 1/4 (trim) - 12 - 12 - 2 * kerf = 11 1/2" at 1/8" kerf
    await expect(page.getByTestId('part-chip-tail_piece')).toContainText(
      '11 1/2"',
    );
    const warningsBar = page.getByTestId('cut-warnings-bar');
    await expect(warningsBar).toBeVisible();
    await expect(warningsBar).toContainText('1 Warning');
    await expect(warningsBar).not.toContainText(/Shop Warning/i);

    // ------------------------------------------------------------------
    // 2. Preferences Modal: kerf update, Max Miter Angle live clear, Reset to Defaults
    // ------------------------------------------------------------------
    await prefsBtn.click();
    const prefsModal = page.getByTestId('preferences-modal');
    await expect(prefsModal).toBeVisible();
    await expect(prefsModal).toHaveAttribute('role', 'dialog');
    await expect(prefsModal).toHaveAttribute('aria-modal', 'true');
    await expect(prefsModal).toContainText('Project Settings');
    await expect(prefsModal).toContainText('Saved with this project');
    await expect(prefsModal).toContainText('Shop Tool Limits');
    await expect(prefsModal).toContainText(
      'Saved in this browser for all projects',
    );

    await maybeCaptureScreenshot(page, 'preferences-modal.png');

    // Change project kerf to 1/4" -> tail_piece immediately drops from 11 1/2" to 11 1/4"
    const kerfInput = page.getByTestId('pref-kerf-input');
    await kerfInput.fill('1/4"');
    await kerfInput.blur();
    await expect(page.getByTestId('part-chip-tail_piece')).toContainText(
      '11 1/4"',
    );

    // Restore 1/8" via preset pill inside Project Settings -> tail_piece returns to 11 1/2"
    await prefsModal
      .locator('section')
      .first()
      .getByRole('button', { name: '1/8"' })
      .click();
    await expect(page.getByTestId('part-chip-tail_piece')).toContainText(
      '11 1/2"',
    );

    // Raise Max Miter Angle from 45 to 60 -> 50° miter warning clears live!
    const miterMaxInput = page.getByTestId('pref-miter-max');
    await expect(miterMaxInput).toHaveValue('45');
    await miterMaxInput.fill('60');
    await expect(warningsBar).toHaveCount(0);

    // Click "Reset Shop Limits to Defaults" -> Max Miter Angle returns to 45 and 50° warning returns!
    await page.getByTestId('pref-reset-defaults').click();
    await expect(miterMaxInput).toHaveValue('45');
    await expect(warningsBar).toBeVisible();
    await expect(warningsBar).toContainText('1 Warning');

    // Close Preferences modal with Escape
    await page.keyboard.press('Escape');
    await expect(prefsModal).toHaveCount(0);

    // ------------------------------------------------------------------
    // 3. Per-Mode Camera Restoration across Cut Editor -> Assembly -> Drawing -> Back
    // ------------------------------------------------------------------
    // 3a. Cut Editor: orbit to a distinct camera angle and record exact pose
    await page.evaluate(() => {
      window.__knifelineCutPreviewTest!.orbitBy(0.75, 0.45);
    });
    const cutCamBefore = await page.evaluate(() =>
      window.__knifelineCutPreviewTest!.getCameraState(),
    );

    // 3b. Switch to Assembly: orbit to a distinct pose + switch to Orthographic projection
    await page.getByTestId('mode-tab-assembly').click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    await waitForAssemblyCameraSettled(page);

    await page.evaluate(() => {
      window.__knifelineAssemblyTest!.orbitBy(0.85, -0.2);
    });
    await page.getByTestId('projection-ortho').click();
    const asmCamBefore = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraState(),
    );
    expect(asmCamBefore.projection).toBe('orthographic');

    // 3c. Switch to Drawing: zoom & pan to a non-default view and record exact pan/zoom
    await page.getByTestId('mode-tab-drawing').click();
    await expect(page.getByTestId('drawing-canvas')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const drawingSvg = page.getByTestId('drawing-canvas');
    const svgBox = await drawingSvg.boundingBox();
    expect(svgBox).not.toBeNull();
    // Cursor-centered wheel zoom at an off-center point changes both pxPerInch and panX/panY
    await page.mouse.move(svgBox!.x + svgBox!.width * 0.72, svgBox!.y + svgBox!.height * 0.3);
    await page.mouse.wheel(0, -320);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const drawViewBefore = await page.evaluate(
      () => window.__knifelineDrawingTest!.getState().view,
    );
    expect(drawViewBefore.pxPerInch).toBeGreaterThan(22);
    expect(Math.abs(drawViewBefore.panX)).toBeGreaterThan(0.5);

    // 3d. Switch back to Cut Editor -> exact previous 3D camera restored!
    await page.getByTestId('mode-tab-cut-editor').click();
    await expect(page.getByTestId('cut-preview-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineCutPreviewTest));
    const cutCamAfter = await page.evaluate(() =>
      window.__knifelineCutPreviewTest!.getCameraState(),
    );
    expect(cutCamAfter.position.x).toBeCloseTo(cutCamBefore.position.x, 1);
    expect(cutCamAfter.position.y).toBeCloseTo(cutCamBefore.position.y, 1);
    expect(cutCamAfter.position.z).toBeCloseTo(cutCamBefore.position.z, 1);
    expect(cutCamAfter.target.x).toBeCloseTo(cutCamBefore.target.x, 1);
    expect(cutCamAfter.target.y).toBeCloseTo(cutCamBefore.target.y, 1);
    expect(cutCamAfter.target.z).toBeCloseTo(cutCamBefore.target.z, 1);

    // 3e. Switch back to Assembly -> exact previous 3D camera + Orthographic projection restored!
    await page.getByTestId('mode-tab-assembly').click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    await expect(page.getByTestId('projection-ortho')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const asmCamAfter = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraState(),
    );
    expect(asmCamAfter.projection).toBe('orthographic');
    expect(asmCamAfter.position[0]).toBeCloseTo(asmCamBefore.position[0], 1);
    expect(asmCamAfter.position[1]).toBeCloseTo(asmCamBefore.position[1], 1);
    expect(asmCamAfter.position[2]).toBeCloseTo(asmCamBefore.position[2], 1);
    expect(asmCamAfter.target[0]).toBeCloseTo(asmCamBefore.target[0], 1);
    expect(asmCamAfter.target[1]).toBeCloseTo(asmCamBefore.target[1], 1);
    expect(asmCamAfter.target[2]).toBeCloseTo(asmCamBefore.target[2], 1);

    // 3f. Switch back to Drawing -> exact previous pan/zoom restored!
    await page.getByTestId('mode-tab-drawing').click();
    await expect(page.getByTestId('drawing-canvas')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));
    const drawViewAfter = await page.evaluate(
      () => window.__knifelineDrawingTest!.getState().view,
    );
    expect(drawViewAfter.panX).toBeCloseTo(drawViewBefore.panX, 1);
    expect(drawViewAfter.panY).toBeCloseTo(drawViewBefore.panY, 1);
    expect(drawViewAfter.pxPerInch).toBeCloseTo(drawViewBefore.pxPerInch, 1);

    // ------------------------------------------------------------------
    // 4. Drawing Mode: S1/S2 line labels (never L1) + Delete/Backspace constraint deletion
    // ------------------------------------------------------------------
    // Reset Drawing view to Home so the rectangle sits cleanly in the canvas center
    await page.keyboard.press('0');
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    const toScreen = (wx: number, wy: number) =>
      page.evaluate(
        ({ x, y }) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        { x: wx, y: wy },
      );

    // Draw a rectangle (`R`) -> creates 4 lines S1..S4 with Horizontal/Vertical constraints
    await page.keyboard.press('r');
    const r1 = await toScreen(-8, -5);
    const r2 = await toScreen(8, 5);
    await page.mouse.click(r1.x, r1.y);
    await page.mouse.click(r2.x, r2.y);

    const drawState = await page.evaluate(() =>
      window.__knifelineDrawingTest!.getState(),
    );
    expect(drawState.lines.length).toBe(4);
    expect(drawState.constraints.length).toBeGreaterThanOrEqual(4);

    // Sidebar constraint rows label segments as S1, S2, S3, S4 — never L1
    const sidebar = page.locator('aside');
    await expect(sidebar).toContainText('S1');
    await expect(sidebar).toContainText('S2');
    await expect(sidebar).not.toContainText(/\bL1\b/);
    await expect(sidebar).not.toContainText(/\bL2\b/);

    // Clear the 4-line rectangle selection (`Escape`), then click S1 in Select mode
    // -> inspector displays "Line S1" (never "Line L1")
    await page.keyboard.press('v');
    await page.keyboard.press('Escape');
    const s1Pick = await page.evaluate(() => {
      const st = window.__knifelineDrawingTest!.getState();
      const ln = st.lines[0];
      const p1 = st.points.find((p) => p.id === ln.p1Id)!;
      const p2 = st.points.find((p) => p.id === ln.p2Id)!;
      return window.__knifelineDrawingTest!.worldToScreen(
        p1.x + (p2.x - p1.x) * 0.25,
        p1.y + (p2.y - p1.y) * 0.25,
      );
    });
    await page.mouse.click(s1Pick.x, s1Pick.y);
    await expect(sidebar).toContainText('Line S1');
    await expect(sidebar).not.toContainText('Line L1');

    await maybeCaptureScreenshot(page, 'drawing-s1-labels.png');

    // Select a constraint in the sidebar and press `Delete` -> deletes that constraint
    const countBeforeDelete = drawState.constraints.length;
    const firstConstraintId = drawState.constraints[0].id;
    const secondConstraintId = drawState.constraints[1].id;

    await page
      .getByTestId(`drawing-constraint-row-${firstConstraintId}`)
      .click();
    await expect(
      page.getByTestId(`drawing-constraint-row-${firstConstraintId}`),
    ).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('Delete');
    await expect(
      page.getByTestId(`drawing-constraint-row-${firstConstraintId}`),
    ).toHaveCount(0);

    const afterDeleteCount = await page.evaluate(
      () => window.__knifelineDrawingTest!.getState().constraints.length,
    );
    expect(afterDeleteCount).toBe(countBeforeDelete - 1);

    // Select another constraint and press `Backspace` -> deletes it too!
    await page
      .getByTestId(`drawing-constraint-row-${secondConstraintId}`)
      .click();
    await expect(
      page.getByTestId(`drawing-constraint-row-${secondConstraintId}`),
    ).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('Backspace');
    await expect(
      page.getByTestId(`drawing-constraint-row-${secondConstraintId}`),
    ).toHaveCount(0);

    const afterBackspaceCount = await page.evaluate(
      () => window.__knifelineDrawingTest!.getState().constraints.length,
    );
    expect(afterBackspaceCount).toBe(countBeforeDelete - 2);

    // ------------------------------------------------------------------
    // 5. Clean Coplanar Edge Merging: Dado & Rabbet Bookshelf flat outside
    //    side panels have ZERO phantom dado/groove cell-split lines
    // ------------------------------------------------------------------
    await page.getByTestId('topbar-gallery-button').click();
    const galleryModal = page.getByTestId('gallery-modal');
    await expect(galleryModal).toBeVisible();
    const dadoCard = page.getByTestId('gallery-card-dado-bookshelf');
    await dadoCard.scrollIntoViewIfNeeded();
    await dadoCard.click();
    await expect(galleryModal).toHaveCount(0);

    // Ensure Assembly View is open and ready
    if ((await page.getByTestId('assembly-viewport').count()) === 0) {
      await page.getByTestId('mode-tab-assembly').click();
    }
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    await waitForAssemblyCameraSettled(page);

    // Inspect the actual rendered LineSegments vertex buffer on both bookshelf side panels:
    // the flat outside faces sit at X = +12.0 (db-upright-right) and X = -12.0 (db-upright-left).
    // Each flat outside face must contain ONLY the 4 outer perimeter edges (0 interior seams!).
    const flatFaceEdgeAudit = await page.evaluate(() => {
      const helper = window.__knifelineAssemblyTest!;
      const rightSegs = helper.getRenderedEdgeSegments('db-upright-right');
      const leftSegs = helper.getRenderedEdgeSegments('db-upright-left');
      const onPlaneX = (
        segs: Array<{ start: { x: number; y: number; z: number }; end: { x: number; y: number; z: number } }>,
        targetX: number,
      ) =>
        segs.filter(
          (s) =>
            Math.abs(s.start.x - targetX) < 1e-2 &&
            Math.abs(s.end.x - targetX) < 1e-2,
        );
      return {
        rightTotal: rightSegs.length,
        leftTotal: leftSegs.length,
        rightFlatOutside: onPlaneX(rightSegs, 12.0),
        leftFlatOutside: onPlaneX(leftSegs, -12.0),
      };
    });

    expect(flatFaceEdgeAudit.rightTotal).toBeGreaterThan(20);
    expect(flatFaceEdgeAudit.leftTotal).toBeGreaterThan(20);
    expect(flatFaceEdgeAudit.rightFlatOutside).toHaveLength(4);
    expect(flatFaceEdgeAudit.leftFlatOutside).toHaveLength(4);

    // Orbit camera to a crisp 3/4 view looking directly at the flat outside face of the right side panel
    await page.keyboard.press('3'); // Right view (+X)
    await waitForAssemblyCameraSettled(page);
    await page.evaluate(() => {
      // Slight azimuth + elevation offset so the flat outside face of db-upright-right fills center frame
      window.__knifelineAssemblyTest!.orbitBy(0.32, -0.22);
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'bookshelf-clean-side.png');

    await tracker.assertClean(page);
  });

  test('Journey 26: Assembly Fix constraint & Right-Click Picking Menu with 3D normal arrow preview', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // Enter Assembly View on default Sawhorse
    await page.getByTestId('mode-tab-assembly').click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator(
      '[data-testid="assembly-viewport"] canvas',
    );
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await waitForAssemblyCameraSettled(page);

    const pickBestFace = async (
      instanceId: string,
      prefer: 'top' | 'front' | 'right',
    ) => {
      const result = await page.evaluate(
        ({ id, pref }) => {
          const helper = window.__knifelineAssemblyTest!;
          const faces = helper.listFaces(id);
          let best = faces[0];
          let bestScore = -Infinity;
          for (const f of faces) {
            const score =
              pref === 'top'
                ? f.normal.y * 2 + f.normal.z * 0.2
                : pref === 'front'
                  ? f.normal.z * 2 + f.normal.y * 0.2
                  : f.normal.x * 2 + f.normal.z * 0.3;
            if (score > bestScore) {
              bestScore = score;
              best = f;
            }
          }
          const pt = best ? helper.projectFaceToScreen(id, best.id) : null;
          return best && pt ? { face: best, pt } : null;
        },
        { id: instanceId, pref: prefer },
      );
      expect(result).not.toBeNull();
      return result!;
    };

    // ------------------------------------------------------------------
    // 1. Fix Constraint: Inspector toggle, K -> I tool, 3D hover highlight,
    //    and anchor replay semantics (stationary on constraint replay, yet
    //    manually movable with dependent constrained parts following!)
    // ------------------------------------------------------------------
    const beamTop = await pickBestFace(TOP_CROSSMEMBER_ID, 'top');
    await page.mouse.click(beamTop.pt.x, beamTop.pt.y);
    const selectedId = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getSelectedInstanceId(),
    );
    expect(selectedId).toBe(TOP_CROSSMEMBER_ID);

    const fixToggle = page.getByTestId('inspector-fix-toggle');
    await expect(fixToggle).toBeVisible();
    await expect(fixToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(fixToggle).toContainText('Fix Position');

    await fixToggle.click();
    await expect(fixToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(fixToggle).toHaveAttribute('data-fixed', 'true');
    await expect(fixToggle).toContainText('Fixed');

    // Constraints sidebar displays the Fix row without a Swap Direction button
    const constraintRows = page.getByTestId('assembly-constraint-row');
    await expect(constraintRows).toHaveCount(1);
    await expect(constraintRows.first()).toHaveAttribute(
      'data-constraint-kind',
      'fix',
    );
    await expect(constraintRows.first()).toContainText('Fix');
    await expect(
      constraintRows
        .first()
        .getByRole('button', { name: 'Swap constraint direction' }),
    ).toHaveCount(0);

    // Hovering the Fix row highlights the anchored part in 3D
    await constraintRows.first().hover();
    const fixHighlightCount = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getConstraintHighlightCount(),
    );
    expect(fixHighlightCount).toBeGreaterThan(0);
    await page.mouse.move(10, 10);

    // Test K -> I keyboard shortcut to toggle Fix on leg #4 and back off
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('k');
    const fixToolBtn = page.getByTestId('tool-fix');
    await expect(fixToolBtn).toBeVisible();
    await page.keyboard.press('i');
    await expect(fixToolBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('assembly-tool-hint')).toContainText(
      'Fix: click a part to toggle anchor lock',
    );

    const leg4Front = await pickBestFace(LEG_B2_ID, 'front');
    await page.mouse.click(leg4Front.pt.x, leg4Front.pt.y);
    await expect(constraintRows).toHaveCount(2);

    // Re-trigger K -> I and click leg #4 again to unfix it
    await page.keyboard.press('k');
    await page.keyboard.press('i');
    await page.mouse.click(leg4Front.pt.x, leg4Front.pt.y);
    await expect(constraintRows).toHaveCount(1);

    // Add a permanent Flush constraint picking FIXED crossmember #2 FIRST (source)
    // and unfixed crossmember #3 (web) SECOND (target): fixed part MUST remain stationary!
    const WEB_CROSSMEMBER_ID = '41786fce-ead8-4879-8a7c-bcf0b78103f3';
    const beamPosBefore = await page.evaluate(
      (id: string) =>
        window.__knifelineAssemblyTest!.getDisplayedPosition(id)!,
      TOP_CROSSMEMBER_ID,
    );

    const beamRight = await pickBestFace(TOP_CROSSMEMBER_ID, 'right');
    const webRight = await pickBestFace(WEB_CROSSMEMBER_ID, 'right');
    await page.keyboard.press('k');
    await page.keyboard.press('f');
    await page.mouse.click(beamRight.pt.x, beamRight.pt.y);
    await page.mouse.click(webRight.pt.x, webRight.pt.y);
    await expect(constraintRows).toHaveCount(2);

    const beamPosAfterConstraint = await page.evaluate(
      (id: string) =>
        window.__knifelineAssemblyTest!.getDisplayedPosition(id)!,
      TOP_CROSSMEMBER_ID,
    );
    const webPosAfterConstraint = await page.evaluate(
      (id: string) =>
        window.__knifelineAssemblyTest!.getDisplayedPosition(id)!,
      WEB_CROSSMEMBER_ID,
    );
    expect(beamPosAfterConstraint.x).toBeCloseTo(beamPosBefore.x, 3);
    expect(beamPosAfterConstraint.y).toBeCloseTo(beamPosBefore.y, 3);
    expect(beamPosAfterConstraint.z).toBeCloseTo(beamPosBefore.z, 3);

    // Re-select fixed crossmember #2 so Inspector displays Fixed state, then capture screenshot
    await page.mouse.click(beamTop.pt.x, beamTop.pt.y);
    await expect(fixToggle).toHaveAttribute('aria-pressed', 'true');
    await constraintRows.first().hover();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-fix-constraint.png');
    await page.mouse.move(10, 10);

    // Manually move fixed crossmember #2 by +3" in X in Inspector -> BOTH fixed anchor
    // AND dependent constrained crossmember #3 move by +3" in X on replay!
    const posXInput = page.getByLabel('Position X');
    const targetX = beamPosAfterConstraint.x + 3;
    await posXInput.click();
    await posXInput.fill(`${targetX.toFixed(3)}"`);
    await posXInput.press('Enter');

    const afterManualMove = await page.evaluate(
      ({ beamId, webId }) => ({
        beam: window.__knifelineAssemblyTest!.getDisplayedPosition(beamId)!,
        web: window.__knifelineAssemblyTest!.getDisplayedPosition(webId)!,
      }),
      { beamId: TOP_CROSSMEMBER_ID, webId: WEB_CROSSMEMBER_ID },
    );
    expect(afterManualMove.beam.x).toBeCloseTo(beamPosAfterConstraint.x + 3, 2);
    expect(afterManualMove.web.x).toBeCloseTo(webPosAfterConstraint.x + 3, 2);

    // Undo back to the initial clean Sawhorse assembly state
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    const undoBtn = page.getByRole('button', { name: 'Undo', exact: true });
    while (await undoBtn.isEnabled()) {
      await undoBtn.click();
    }
    await expect(constraintRows).toHaveCount(0);

    // ------------------------------------------------------------------
    // 2. Right-Click Picking Menu: Face Mode, Offset Position, 3D Normal
    //    Arrow Hover Preview, Right-Click Dismiss, Left-Click Pick,
    //    Shift+Right-Click Edge Mode, and Right-Drag Orbit Preservation
    // ------------------------------------------------------------------
    await page.getByTestId('camera-view-home').click();
    await waitForAssemblyCameraSettled(page);

    // Activate Mate [M] tool
    await page.getByTestId('tool-mate').click();
    await expect(page.getByTestId('tool-mate')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Pick a point on Sawhorse overlapping geometry (leg #4 front face pierces front + back + deeper geometry)
    const overlapTarget = await pickBestFace(LEG_B2_ID, 'front');
    const clickX = overlapTarget.pt.x;
    const clickY = overlapTarget.pt.y;

    // Clean right-click (no drag) opens assembly-pick-menu
    await page.mouse.click(clickX, clickY, { button: 'right' });
    const pickMenu = page.getByTestId('assembly-pick-menu');
    await expect(pickMenu).toBeVisible();
    await expect(pickMenu).toHaveAttribute('data-mode', 'face');

    // Menu must be visibly offset so it does NOT cover the clicked cursor point
    const menuBox = await pickMenu.boundingBox();
    expect(menuBox).not.toBeNull();
    const cursorInsideMenu =
      clickX >= menuBox!.x &&
      clickX <= menuBox!.x + menuBox!.width &&
      clickY >= menuBox!.y &&
      clickY <= menuBox!.y + menuBox!.height;
    expect(cursorInsideMenu).toBe(false);

    // Menu lists multiple faces including both front-facing and back/occluded faces
    const menuItems = pickMenu.getByTestId('assembly-pick-menu-item');
    const itemCount = await menuItems.count();
    expect(itemCount).toBeGreaterThanOrEqual(2);
    expect(
      await pickMenu
        .locator('[data-testid="assembly-pick-menu-item"][data-facing="front"]')
        .count(),
    ).toBeGreaterThanOrEqual(1);
    expect(
      await pickMenu
        .locator(
          '[data-testid="assembly-pick-menu-item"][data-occluded="true"]',
        )
        .count(),
    ).toBeGreaterThanOrEqual(1);

    // Hover an occluded/back face entry -> renders 3D x-ray highlight + outward normal arrow!
    const occludedItem = pickMenu
      .locator('[data-testid="assembly-pick-menu-item"][data-occluded="true"]')
      .first();
    await occludedItem.hover();
    const previewCountHover = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getPickMenuPreviewCount(),
    );
    expect(previewCountHover).toBeGreaterThan(0);

    // Wait two frames so WebGL renders the x-ray face + amber normal arrow, then capture screenshot
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-pick-menu.png');

    // Right-click ON assembly-pick-menu dismisses WITHOUT selecting any face and clears preview
    await pickMenu.click({ button: 'right' });
    await expect(pickMenu).toHaveCount(0);
    const previewAfterDismiss = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getPickMenuPreviewCount(),
    );
    expect(previewAfterDismiss).toBe(0);
    await expect(page.locator('text=Face A selected on')).toHaveCount(0);
    await expect(page.getByTestId('tool-mate')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Re-open menu with right-click and left-click a face entry -> picks Face A into Mate tool!
    await page.mouse.click(clickX, clickY, { button: 'right' });
    await expect(pickMenu).toBeVisible();
    await menuItems.first().click();
    await expect(pickMenu).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getPickMenuPreviewCount(),
      ),
    ).toBe(0);
    await expect(page.locator('text=Face A selected on')).toBeVisible();

    // Reset Mate tool for Shift+Right-Click edge mode test
    await page.keyboard.press('Escape');
    await page.getByTestId('tool-mate').click();
    await expect(page.getByTestId('tool-mate')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Project a visible crease edge on crossmember #2 and Shift+Right-click it
    const edgePoint = await page.evaluate((id: string) => {
      const helper = window.__knifelineAssemblyTest!;
      const edges = helper.listEdges(id);
      for (const e of edges) {
        const pt = helper.projectEdgeToScreen(id, e.id);
        if (pt) {
          const cands = helper.queryPickMenuCandidatesAtClient(pt.x, pt.y, true);
          if (cands.length > 0) return pt;
        }
      }
      return null;
    }, TOP_CROSSMEMBER_ID);
    expect(edgePoint).not.toBeNull();

    await page.keyboard.down('Shift');
    await page.mouse.click(edgePoint!.x, edgePoint!.y, { button: 'right' });
    await page.keyboard.up('Shift');

    await expect(pickMenu).toBeVisible();
    await expect(pickMenu).toHaveAttribute('data-mode', 'edge');
    const edgeItems = pickMenu.locator(
      '[data-testid="assembly-pick-menu-item"][data-kind="edge"]',
    );
    expect(await edgeItems.count()).toBeGreaterThanOrEqual(1);

    await edgeItems.first().hover();
    expect(
      await page.evaluate(() =>
        window.__knifelineAssemblyTest!.getPickMenuPreviewCount(),
      ),
    ).toBeGreaterThan(0);

    // Left-click edge item -> picks Edge A into Mate tool!
    await edgeItems.first().click();
    await expect(pickMenu).toHaveCount(0);
    await expect(page.getByTestId('edge-pick-prompt')).toBeVisible();

    // Cancel Mate tool, then verify right-click + drag (60px) orbits camera WITHOUT opening menu!
    await page.keyboard.press('Escape');
    const canvasBox = await assemblyCanvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    const dragStartX = canvasBox!.x + canvasBox!.width * 0.5;
    const dragStartY = canvasBox!.y + canvasBox!.height * 0.5;

    const camDirBefore = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraDirection(),
    );
    await page.mouse.move(dragStartX, dragStartY);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(dragStartX + 60, dragStartY + 25, { steps: 6 });
    await page.mouse.up({ button: 'right' });

    await expect(pickMenu).toHaveCount(0);
    const camDirAfter = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getCameraDirection(),
    );
    const dirDelta = Math.hypot(
      camDirAfter.x - camDirBefore.x,
      camDirAfter.y - camDirBefore.y,
      camDirAfter.z - camDirBefore.z,
    );
    expect(dirDelta).toBeGreaterThan(0.05);

    await tracker.assertClean(page);
  });

  test('Journey 27: Onshape-style Y / Shift+Y temporary part hiding in Assembly View', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // Switch to Assembly View on default Sawhorse
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator(
      '[data-testid="assembly-viewport"] canvas',
    );
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);

    // Zero UI clutter when 0 parts are hidden
    const hiddenPill = page.getByTestId('assembly-hidden-pill');
    await expect(hiddenPill).toHaveCount(0);

    const initialVisibleIds = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getVisibleInstanceIds(),
    );
    expect(initialVisibleIds.length).toBeGreaterThanOrEqual(6);

    const overallDimsTextBefore =
      (await page.getByTestId('assembly-overall-dims').textContent()) ?? '';

    // Find a screen point on overlapping Sawhorse geometry where ray pierces >= 2 distinct parts
    const overlapPoint = await page.evaluate((ids: string[]) => {
      const helper = window.__knifelineAssemblyTest!;
      for (const id of ids) {
        const faces = helper.listFaces(id);
        for (const f of faces) {
          const pt = helper.projectFaceToScreen(id, f.id);
          if (!pt) continue;
          const cands = helper.queryPickMenuCandidatesAtClient(
            pt.x,
            pt.y,
            false,
          );
          const exactInstances = new Set(
            cands
              .filter((c) => c.kind === 'face' && c.screenDistancePx === 0)
              .map((c) => c.instanceId),
          );
          if (exactInstances.size >= 2) {
            return pt;
          }
        }
      }
      return null;
    }, initialVisibleIds);
    expect(overlapPoint).not.toBeNull();

    // Blur any focused button, move pointer over overlapping geometry, verify hovered part resolves
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.mouse.move(overlapPoint!.x, overlapPoint!.y);

    const firstHoveredId = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getHoveredInstanceId(),
    );
    expect(firstHoveredId).not.toBeNull();

    // 1. Press `Y` -> hides hovered part as a 10% opacity click-through ghost, shows `Hidden 1`, and immediately re-raycasts to part behind it
    await page.keyboard.press('y');
    await expect(hiddenPill).toBeVisible();
    await expect(hiddenPill).toContainText('Hidden 1');
    await expect(hiddenPill).toHaveAttribute(
      'title',
      'Click to show all hidden parts (Shift+Y unhides one)',
    );

    const visibleAfterFirstY = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getVisibleInstanceIds(),
    );
    expect(visibleAfterFirstY.length).toBe(initialVisibleIds.length - 1);
    expect(visibleAfterFirstY).not.toContain(firstHoveredId);

    // Hidden part stays rendered as a 10% translucent ghost with depthWrite & shadows disabled
    const firstGhostState = await page.evaluate(
      (id) => window.__knifelineAssemblyTest!.getInstanceRenderState(id),
      firstHoveredId!,
    );
    expect(firstGhostState).toEqual({
      visible: true,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      castShadow: false,
      receiveShadow: false,
      edgeOpacity: 0.1,
    });

    // Overall Dimensions HUD readout stays completely unaltered
    await expect(page.getByTestId('assembly-overall-dims')).toHaveText(
      overallDimsTextBefore,
    );

    const secondHoveredId = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getHoveredInstanceId(),
    );
    expect(secondHoveredId).not.toBeNull();
    expect(secondHoveredId).not.toBe(firstHoveredId);

    // Clicking through the 10% ghost selects the solid board behind it (never the hidden ghost)
    await page.mouse.click(overlapPoint!.x, overlapPoint!.y);
    const selectedThroughGhost = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getSelectedInstanceId(),
    );
    expect(selectedThroughGhost).toBe(secondHoveredId);
    await page.keyboard.press('Escape');

    // 2. Without moving the mouse, press `Y` a second time -> peels away the part behind it (`Hidden 2`)
    await page.keyboard.press('y');
    await expect(hiddenPill).toContainText('Hidden 2');

    const visibleAfterSecondY = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getVisibleInstanceIds(),
    );
    expect(visibleAfterSecondY.length).toBe(initialVisibleIds.length - 2);
    expect(visibleAfterSecondY).not.toContain(firstHoveredId);
    expect(visibleAfterSecondY).not.toContain(secondHoveredId);

    const secondGhostState = await page.evaluate(
      (id) => window.__knifelineAssemblyTest!.getInstanceRenderState(id),
      secondHoveredId!,
    );
    expect(secondGhostState).toEqual({
      visible: true,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      castShadow: false,
      receiveShadow: false,
      edgeOpacity: 0.1,
    });

    // Hidden parts are also skipped by right-click pick menu candidate queries
    const pickCandsWhileHidden = await page.evaluate(
      ({ x, y }) =>
        window.__knifelineAssemblyTest!.queryPickMenuCandidatesAtClient(
          x,
          y,
          false,
        ),
      overlapPoint!,
    );
    const candInstanceIds = new Set(
      pickCandsWhileHidden.map((c) => c.instanceId),
    );
    expect(candInstanceIds.has(firstHoveredId!)).toBe(false);
    expect(candInstanceIds.has(secondHoveredId!)).toBe(false);

    // Wait two animation frames so WebGL renders the peeled-away view, then capture screenshot
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-hide-y.png');

    // 3. Activate Mate [M] -> `Shift+Y` restores LIFO (secondHoveredId first) WITHOUT cancelling Mate!
    await page.keyboard.press('m');
    await expect(page.getByTestId('tool-mate')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.keyboard.press('Shift+Y');
    await expect(page.getByTestId('tool-mate')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(hiddenPill).toContainText('Hidden 1');

    const visibleAfterFirstShiftY = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getVisibleInstanceIds(),
    );
    expect(visibleAfterFirstShiftY.length).toBe(initialVisibleIds.length - 1);
    expect(visibleAfterFirstShiftY).toContain(secondHoveredId);
    expect(visibleAfterFirstShiftY).not.toContain(firstHoveredId);

    // 4. Enter `K` permanent constraint submode (`K` -> `M`) -> `Shift+Y` and `Y` BOTH work
    //    WITHOUT cancelling `K` permanent constraint submode!
    await page.keyboard.press('Escape');
    await page.keyboard.press('k');
    await page.keyboard.press('m');
    const toolHint = page.getByTestId('assembly-tool-hint');
    await expect(toolHint).toContainText('Permanent Mate');

    // Second `Shift+Y` restores firstHoveredId -> pill disappears, all parts visible, K-submode intact
    await page.keyboard.press('Shift+Y');
    await expect(toolHint).toContainText('Permanent Mate');
    await expect(hiddenPill).toHaveCount(0);

    const visibleAfterAllRestored = await page.evaluate(() =>
      window.__knifelineAssemblyTest!.getVisibleInstanceIds(),
    );
    expect(visibleAfterAllRestored.length).toBe(initialVisibleIds.length);
    expect(visibleAfterAllRestored).toContain(firstHoveredId);
    expect(visibleAfterAllRestored).toContain(secondHoveredId);

    // Restored parts return to full solid opacity with shadow flags restored
    const firstRestoredState = await page.evaluate(
      (id) => window.__knifelineAssemblyTest!.getInstanceRenderState(id),
      firstHoveredId!,
    );
    expect(firstRestoredState).toMatchObject({
      visible: true,
      transparent: false,
      opacity: 1,
      depthWrite: true,
      castShadow: true,
      receiveShadow: true,
    });

    // Hide a part inside `K` permanent Mate submode via `Y`, then restore via `Shift+Y`
    await page.mouse.move(overlapPoint!.x, overlapPoint!.y);
    await page.keyboard.press('y');
    await expect(toolHint).toContainText('Permanent Mate');
    await expect(hiddenPill).toContainText('Hidden 1');
    await page.keyboard.press('Shift+Y');
    await expect(toolHint).toContainText('Permanent Mate');
    await expect(hiddenPill).toHaveCount(0);

    // Exit `K` submode
    await page.keyboard.press('Escape');
    await expect(toolHint).toHaveCount(0);

    // 5. Hide 2 parts again, then click `assembly-hidden-pill` -> all parts restored immediately!
    await page.mouse.move(overlapPoint!.x, overlapPoint!.y);
    await page.keyboard.press('y');
    await page.keyboard.press('y');
    await expect(hiddenPill).toContainText('Hidden 2');
    expect(
      await page.evaluate(
        () => window.__knifelineAssemblyTest!.getVisibleInstanceIds().length,
      ),
    ).toBe(initialVisibleIds.length - 2);

    await hiddenPill.click();
    await expect(hiddenPill).toHaveCount(0);
    expect(
      await page.evaluate(
        () => window.__knifelineAssemblyTest!.getVisibleInstanceIds().length,
      ),
    ).toBe(initialVisibleIds.length);

    // 6. Verify AssemblyHelpModal (`?`) documents `Y` and `Shift+Y`
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('?');
    const helpModal = page.getByTestId('assembly-help-modal');
    await expect(helpModal).toBeVisible();
    await expect(helpModal).toContainText('Hide hovered part temporarily');
    await expect(helpModal).toContainText('Unhide last hidden part');
    await page.keyboard.press('Escape');
    await expect(helpModal).toHaveCount(0);

    await tracker.assertClean(page);
  });

  test('Journey 28: Plywood support — stock plywood DSL, 3D birch look, 2D sheet diagram, 90° rotation toggle, Drawing plywood export & PDF', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Load Dado & Rabbet Bookshelf from Gallery -> verify birch plywood back panel in 3D & 1/4" 2'×4' sheet diagram in Cut List
    await page.getByRole('button', { name: 'Gallery', exact: true }).click();
    const galleryModal = page.getByTestId('gallery-modal');
    await expect(galleryModal).toBeVisible();
    await page.getByTestId('gallery-card-dado-bookshelf').click();
    await expect(galleryModal).toHaveCount(0);

    // Switch to Assembly View and capture screenshot showing paler birch plywood back panel alongside 1x10 lumber
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await waitForAssemblyCameraSettled(page);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'plywood-assembly-birch.png');

    // Switch to Cut List & PDF -> verify 1/4" Plywood 2'×4' sheet diagram and rotation toggle
    await page.getByRole('button', { name: 'Cut List & PDF', exact: true }).click();
    await expect(page.getByTestId('cutlist-sheet-diagrams')).toBeVisible();
    const bookshelfSheetCard = page.getByTestId('sheet-cut-plan').first();
    await expect(bookshelfSheetCard).toBeVisible();
    await expect(bookshelfSheetCard).toContainText('1/4" Plywood');
    await expect(bookshelfSheetCard).toContainText("2'×4'");
    await expect(page.getByTestId('cutlist-sheet-rotation-toggle')).toBeVisible();

    // 2. Write a multi-panel `stock plywood 3/4"` cabinet script, instantiate parts in Assembly, verify 2D sheet packing + rotation toggle + PDF
    await page.getByRole('button', { name: 'New', exact: true }).click();
    const confirmNewBtn = page.getByRole('button', { name: /Discard & Start New/i });
    if (await confirmNewBtn.isVisible().catch(() => false)) {
      await confirmNewBtn.click();
    }

    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();
    const cabinetScript = [
      '# Birch plywood 3/4" cabinet panels',
      'stock plywood 3/4"',
      'rip 22" as _side_strip',
      'select _side_strip',
      'crosscut 36" as side_panel',
      'crosscut 30" as shelf_panel',
      'select side_panel',
      'dado 12" width 3/4" depth 1/4"',
      '',
      'stock plywood 3/4"',
      'rip 20" as _top_strip',
      'select _top_strip',
      'crosscut 36" as top_panel',
    ].join('\n');
    await replaceCodeMirrorContent(page, cabinetScript);
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);
    await expect(page.getByTestId('part-chip-side_panel')).toBeVisible();
    await expect(page.getByTestId('part-chip-shelf_panel')).toBeVisible();
    await expect(page.getByTestId('part-chip-top_panel')).toBeVisible();

    // Verify DslHelpModal (`?`) documents `stock plywood`
    await page.keyboard.press('Escape');
    await page.keyboard.press('?');
    const dslHelp = page.getByTestId('dsl-help-modal');
    await expect(dslHelp).toBeVisible();
    await expect(dslHelp).toContainText('stock plywood');
    await page.keyboard.press('Escape');
    await expect(dslHelp).toHaveCount(0);

    // Instantiate 2× side_panel, 2× shelf_panel, 1× top_panel in Assembly
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));

    await page.getByTestId('add-part-side_panel').click();
    await page.getByTestId('add-part-side_panel').click();
    await page.getByTestId('add-part-shelf_panel').click();
    await page.getByTestId('add-part-shelf_panel').click();
    await page.getByTestId('add-part-top_panel').click();

    await expect(page.getByTestId('library-part-side_panel')).toContainText('×2');
    await expect(page.getByTestId('library-part-shelf_panel')).toContainText('×2');
    await expect(page.getByTestId('library-part-top_panel')).toContainText('×1');

    // Open Cut List & PDF -> verify 4'×8' sheet diagram renders placed parts, joinery overlay & checklist steps
    await page.getByRole('button', { name: 'Cut List & PDF', exact: true }).click();
    const sheetDiagrams = page.getByTestId('cutlist-sheet-diagrams');
    await expect(sheetDiagrams).toBeVisible();

    const sheetCards = page.getByTestId('sheet-cut-plan');
    const sheetCountLocked = await sheetCards.count();
    expect(sheetCountLocked).toBeGreaterThanOrEqual(1);

    const firstSheet = sheetCards.first();
    await expect(firstSheet).toContainText('3/4" Plywood');
    await expect(firstSheet).toContainText("4'×8' sheet");
    await expect(firstSheet.getByTestId('sheet-grain-badge')).toHaveText('Grain locked');
    await expect(firstSheet.locator('svg')).toBeVisible();
    expect(await sheetDiagrams.getByTestId('sheet-placed-part').count()).toBe(5);
    expect(await sheetDiagrams.getByTestId('sheet-joinery-overlay').count()).toBeGreaterThanOrEqual(2);

    const checklistText = (await sheetDiagrams.innerText()) ?? '';
    expect(checklistText).toMatch(/Rip /);
    expect(checklistText).toMatch(/Crosscut /);

    // Wait for native PDF preview to settle, then toggle 90° sheet rotation ON and verify live re-pack
    const pdfIframe = page.locator('iframe[title="Knifeline PDF Plan Preview"]');
    await expect(pdfIframe).toBeVisible({ timeout: 15_000 });

    const rotationToggle = page.getByTestId('cutlist-sheet-rotation-toggle');
    await expect(rotationToggle).not.toBeChecked();
    await rotationToggle.check();
    await expect(rotationToggle).toBeChecked();

    await expect(sheetCards.first().getByTestId('sheet-grain-badge')).toHaveText(
      '90° rotation allowed',
    );
    const sheetCountRotated = await sheetCards.count();
    expect(sheetCountRotated).toBeLessThanOrEqual(sheetCountLocked);
    expect(await sheetDiagrams.getByTestId('sheet-placed-part').count()).toBe(5);

    // Scroll sheet diagram neatly into view, wait for live PDF preview to settle, and capture screenshot
    await sheetCards.first().scrollIntoViewIfNeeded();
    await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 10_000 });
    await page.waitForTimeout(450);
    await maybeCaptureScreenshot(page, 'plywood-cutlist-sheet.png');

    // Trigger PDF export and assert clean valid %PDF- download
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export PDF Plan' }).click();
    const download = await downloadPromise;
    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const pdfBytes = fs.readFileSync(downloadedPath!);
    expect(pdfBytes.byteLength).toBeGreaterThan(2000);
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdfBytes.toString('latin1')).toContain('%%EOF');

    // 3. Drawing Mode: draw a wide 20" × 30" rectangle, Export [X] as Plywood (3/4"), verify `stock plywood 3/4"` evaluates with 0 errors
    await page.getByRole('button', { name: 'Drawing', exact: true }).click();
    await expect(page.getByTestId('drawing-workspace')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineDrawingTest));

    const toScreen = (wx: number, wy: number) =>
      page.evaluate(
        ([x, y]) => window.__knifelineDrawingTest!.worldToScreen(x, y),
        [wx, wy] as const,
      );

    // Zoom out slightly so a 30" × 20" rectangle fits comfortably in view
    const drawCanvasBox = await page.getByTestId('drawing-canvas').boundingBox();
    expect(drawCanvasBox).not.toBeNull();
    await page.mouse.move(
      drawCanvasBox!.x + drawCanvasBox!.width * 0.5,
      drawCanvasBox!.y + drawCanvasBox!.height * 0.5,
    );
    await page.mouse.wheel(0, 600);

    await page.getByTestId('drawing-tool-rectangle').click();
    const p1 = await toScreen(0, 0);
    const p2 = await toScreen(30, 20);
    await page.mouse.click(p1.x, p1.y);
    await page.mouse.click(p2.x, p2.y);

    // Activate Export [X] and click inside the 30" × 20" rectangle
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('x');
    const rectCenter = await toScreen(15, 10);
    await page.mouse.click(rectCenter.x, rectCenter.y);

    const exportModal = page.getByTestId('drawing-export-modal');
    await expect(exportModal).toBeVisible();
    await expect(page.getByTestId('export-thickness-plywood')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('export-plywood-thickness-row')).toBeVisible();
    await expect(page.getByTestId('export-orient-on-edge')).toHaveCount(0);

    // Verify preset switching works (1/2" then back to 3/4")
    await page.getByTestId('export-plywood-preset-12').click();
    await expect(page.getByTestId('drawing-export-dsl-preview')).toContainText(
      'stock plywood 1/2"',
    );
    await page.getByTestId('export-plywood-preset-34').click();
    await expect(page.getByTestId('drawing-export-dsl-preview')).toContainText(
      'stock plywood 3/4"',
    );

    await page.getByTestId('drawing-export-part-name-input').fill('ply_panel_20x30');
    await page.getByTestId('drawing-export-submit').click();
    await expect(exportModal).toHaveCount(0);

    // Cut Editor opens with `stock plywood 3/4"` appended and 0 errors
    await expect(page.getByTestId('cut-dsl-editor')).toBeVisible();
    const cmText = await page.locator('[data-testid="cut-dsl-editor"] .cm-content').innerText();
    expect(cmText).toContain('stock plywood 3/4"');
    expect(cmText).toContain('ply_panel_20x30');
    await expect(page.getByTestId('cut-diagnostics-banner')).toHaveCount(0);
    await expect(page.getByTestId('part-chip-ply_panel_20x30')).toBeVisible();

    await tracker.assertClean(page);
  });

  test('Journey 29: Assembly Face Painting (C) — multi-face paint & wood stain, project color reuse, Bare Wood clear, exit keys & PDF', async ({
    page,
  }) => {
    const tracker = await attachErrorTrackers(page);
    await page.goto('/');

    // 1. Switch to Assembly (`A`) on default Sawhorse project
    await page.getByRole('button', { name: 'Assembly', exact: true }).click();
    await expect(page.getByTestId('assembly-viewport')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__knifelineAssemblyTest));
    const assemblyCanvas = page.locator('[data-testid="assembly-viewport"] canvas');
    await assertCanvasHasRenderedPixels(page, assemblyCanvas);
    await waitForAssemblyCameraSettled(page);

    // Helper: pick the best camera-facing visible face on an instance and project its screen coords
    const findVisibleFacePoint = async (instanceId: string) =>
      page.evaluate((instId: string) => {
        const helper = window.__knifelineAssemblyTest!;
        const camDir = helper.getCameraDirection();
        const faces = helper.listFaces(instId);
        let best: { faceId: string; x: number; y: number; dot: number } | null = null;
        for (const f of faces) {
          const dot =
            f.normal.x * camDir.x +
            f.normal.y * camDir.y +
            f.normal.z * camDir.z;
          if (dot <= 0.25) continue;
          const pt = helper.projectFaceToScreen(instId, f.id);
          if (!pt) continue;
          if (!best || dot > best.dot) {
            best = { faceId: f.id, x: pt.x, y: pt.y, dot };
          }
        }
        return best;
      }, instanceId);

    // 2. Press `C` -> verify Paint button active and assembly-paint-panel opens
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('c');
    await expect(page.getByTestId('tool-paint')).toHaveAttribute('aria-pressed', 'true');
    const paintPanel = page.getByTestId('assembly-paint-panel');
    await expect(paintPanel).toBeVisible();
    const colorInput = page.getByTestId('paint-color-input');
    const translucencySlider = page.getByTestId('paint-translucency-slider');
    const clearSwatch = page.getByTestId('paint-clear-swatch');
    const projectColors = page.getByTestId('paint-project-colors');
    await expect(colorInput).toBeVisible();
    await expect(translucencySlider).toBeVisible();
    await expect(clearSwatch).toBeVisible();
    await expect(projectColors).toBeVisible();
    await expect(projectColors.getByTestId('paint-project-swatch')).toHaveCount(0);

    // 3. Set solid navy `#26466d` at `0%` translucency and click face 1 (top crossmember)
    await colorInput.fill('#26466d');
    await translucencySlider.fill('0');
    await expect(page.getByTestId('paint-translucency-label')).toContainText('Solid Paint');

    const face1 = await findVisibleFacePoint(TOP_CROSSMEMBER_ID);
    expect(face1).not.toBeNull();
    await page.mouse.click(face1!.x, face1!.y);

    // Verify face 1 painted AND Paint tool stays active
    const afterFace1 = await page.evaluate((id: string) => ({
      tool: window.__knifelineAssemblyTest!.getActiveTool(),
      paints: window.__knifelineAssemblyTest!.getInstanceFacePaints(id),
      matCount: window.__knifelineAssemblyTest!.getInstanceMaterialCount(id),
    }), TOP_CROSSMEMBER_ID);
    expect(afterFace1.tool).toBe('paint');
    expect(afterFace1.paints).toBeDefined();
    expect(Object.values(afterFace1.paints!)).toContainEqual({
      color: '#26466d',
      translucency: 0,
    });
    expect(afterFace1.matCount).toBeGreaterThan(1);
    await expect(paintPanel).toBeVisible();

    // 4. Click face 2 (gusset #1) -> verify painted AND Paint tool stays active!
    const face2 = await findVisibleFacePoint(GUSSET_1_ID);
    expect(face2).not.toBeNull();
    await page.mouse.click(face2!.x, face2!.y);

    const afterFace2 = await page.evaluate((id: string) => ({
      tool: window.__knifelineAssemblyTest!.getActiveTool(),
      paints: window.__knifelineAssemblyTest!.getInstanceFacePaints(id),
    }), GUSSET_1_ID);
    expect(afterFace2.tool).toBe('paint');
    expect(afterFace2.paints).toBeDefined();
    expect(Object.values(afterFace2.paints!)).toContainEqual({
      color: '#26466d',
      translucency: 0,
    });

    // 5. Switch to Walnut Stain `#5c3a21` at `50%` translucency, click face 3 (leg #3)
    await colorInput.fill('#5c3a21');
    await translucencySlider.fill('50');
    await expect(page.getByTestId('paint-translucency-label')).toContainText('Wood Stain');

    const face3 = await findVisibleFacePoint(LEG_B1_ID);
    expect(face3).not.toBeNull();
    await page.mouse.click(face3!.x, face3!.y);

    // Verify leg #3 is stained, leg #4 (other instance of same `leg` part) remains bare!
    const afterFace3 = await page.evaluate(
      ({ stainedId, bareId }) => ({
        tool: window.__knifelineAssemblyTest!.getActiveTool(),
        stainedPaints: window.__knifelineAssemblyTest!.getInstanceFacePaints(stainedId),
        barePaints: window.__knifelineAssemblyTest!.getInstanceFacePaints(bareId),
      }),
      { stainedId: LEG_B1_ID, bareId: LEG_B2_ID },
    );
    expect(afterFace3.tool).toBe('paint');
    expect(afterFace3.stainedPaints).toBeDefined();
    expect(Object.values(afterFace3.stainedPaints!)).toContainEqual({
      color: '#5c3a21',
      translucency: 0.5,
    });
    expect(afterFace3.barePaints).toBeUndefined();

    // Project Colors row now shows BOTH unique (color, translucency) finishes!
    const projectSwatches = projectColors.getByTestId('paint-project-swatch');
    await expect(projectSwatches).toHaveCount(2);

    // 6. Click the first swatch in Project Colors -> restores `#26466d` & `0%`
    await projectSwatches.first().click();
    await expect(colorInput).toHaveValue('#26466d');
    await expect(translucencySlider).toHaveValue('0');

    // Capture showcase screenshot with painted navy + walnut-stained wood grain faces & open Paint panel
    await page.mouse.move(10, 10);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await maybeCaptureScreenshot(page, 'assembly-face-paint.png');

    // 7. Test `Bare Wood` clear swatch on gusset #1 -> removes paint cleanly while keeping Paint active
    await clearSwatch.click();
    await expect(clearSwatch).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(face2!.x, face2!.y);

    const afterClear = await page.evaluate((id: string) => ({
      tool: window.__knifelineAssemblyTest!.getActiveTool(),
      paints: window.__knifelineAssemblyTest!.getInstanceFacePaints(id),
      matCount: window.__knifelineAssemblyTest!.getInstanceMaterialCount(id),
    }), GUSSET_1_ID);
    expect(afterClear.tool).toBe('paint');
    expect(afterClear.paints).toBeUndefined();
    expect(afterClear.matCount).toBe(1);

    // 8. Verify right-click picking menu paints a face while Paint tool is active
    await projectSwatches.nth(1).click(); // restore walnut 50% stain & exit clear mode
    const face4 = await findVisibleFacePoint(LEG_B2_ID);
    expect(face4).not.toBeNull();
    await page.mouse.click(face4!.x, face4!.y, { button: 'right' });
    const pickMenu = page.getByTestId('assembly-pick-menu');
    await expect(pickMenu).toBeVisible();
    await pickMenu.getByTestId('assembly-pick-menu-item').first().click();
    await expect(pickMenu).toHaveCount(0);
    const afterPickMenuPaint = await page.evaluate((id: string) => ({
      tool: window.__knifelineAssemblyTest!.getActiveTool(),
      paints: window.__knifelineAssemblyTest!.getInstanceFacePaints(id),
    }), LEG_B2_ID);
    expect(afterPickMenuPaint.tool).toBe('paint');
    expect(afterPickMenuPaint.paints).toBeDefined();

    // 9. Verify Enter, Space, and Escape all exit Paint mode cleanly
    await page.keyboard.press('Enter');
    await expect(paintPanel).toHaveCount(0);
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getActiveTool()),
    ).toBeNull();

    await page.keyboard.press('c');
    await expect(paintPanel).toBeVisible();
    await page.keyboard.press('Space');
    await expect(paintPanel).toHaveCount(0);
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getActiveTool()),
    ).toBeNull();

    await page.keyboard.press('c');
    await expect(paintPanel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(paintPanel).toHaveCount(0);
    expect(
      await page.evaluate(() => window.__knifelineAssemblyTest!.getActiveTool()),
    ).toBeNull();

    // 10. Switch to Cut List & PDF and verify PDF export succeeds cleanly with painted faces
    await page.getByRole('button', { name: 'Cut List & PDF', exact: true }).click();
    const pdfIframe = page.locator('iframe[title="Knifeline PDF Plan Preview"]');
    await expect(pdfIframe).toBeVisible({ timeout: 15_000 });
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export PDF Plan' }).click();
    const download = await downloadPromise;
    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const pdfBytes = fs.readFileSync(downloadedPath!);
    expect(pdfBytes.byteLength).toBeGreaterThan(2000);
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdfBytes.toString('latin1')).toContain('%%EOF');

    await tracker.assertClean(page);
  });
});
