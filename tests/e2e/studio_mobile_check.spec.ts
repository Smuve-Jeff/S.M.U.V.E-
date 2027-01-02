import { expect, test } from '@playwright/test';
import { seedAuthenticatedSession } from './helpers';

type ProductionView = {
  route: string;
  selector: string;
};

const productionViews: ProductionView[] = [
  {
    route: 'arrangement',
    selector: 'app-beginner-wizard, app-arrangement-view',
  },
  { route: 'session', selector: 'app-session-view' },
  { route: 'piano-roll', selector: 'app-piano-roll' },
  { route: 'mixer', selector: 'app-mixer' },
  { route: 'performance', selector: 'app-performance-mode' },
  { route: 'performer', selector: 'app-performer' },
  { route: 'mastering', selector: 'app-mastering-suite' },
  { route: 'drum-machine', selector: 'app-drum-machine' },
  { route: 'channel-rack', selector: 'app-channel-rack' },
  { route: 'effects-rack', selector: 'app-effects-rack-ui' },
  { route: 'vocal-suite', selector: 'app-vocal-suite' },
  { route: 'dj', selector: 'app-dj-deck' },
  { route: 'audio-recorder', selector: 'app-audio-recorder-view' },
  { route: 'sampler', selector: 'app-sampler' },
  { route: 'score', selector: 'app-score-view' },
  { route: 'plugins', selector: 'app-plugin-store' },
  { route: 'sample-library', selector: 'app-sample-library' },
  { route: 'sound-browser', selector: 'app-sound-browser' },
  { route: 'sound-pad', selector: 'app-sound-pad-grid' },
  { route: 'synthesizer', selector: 'app-synthesizer' },
  { route: 'chord-editor', selector: 'app-chord-editor' },
  { route: 'ai-produce', selector: 'app-ai-produce' },
];

const desktopWorkspaces = [
  { name: 'landscape', width: 1440, height: 900 },
  { name: 'portrait', width: 1080, height: 1920 },
  { name: 'short landscape', width: 1366, height: 768 },
];

// One boot per desktop size: switching views in place keeps the exact layout
// checks without paying the full app boot for all 22 views again. Deep-link
// boot for every view is covered by studio-quality-sweep.spec.ts.
for (const viewport of desktopWorkspaces) {
  test.describe(`Studio production views · desktop ${viewport.name}`, () => {
    test('every view stays inside the production canvas', async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await seedAuthenticatedSession(page);
      await page.goto('/studio-classic?view=arrangement');

      const workspace = page.locator('[data-studio-workspace]');
      const canvas = page.locator('.comp-canvas.studio-primary-canvas');
      await expect(workspace).toHaveAttribute('data-studio-workspace', 'arrangement');
      await expect(canvas).toBeVisible();

      let activeRoute = 'arrangement';
      const pageErrors: string[] = [];
      page.on('pageerror', (error) =>
        pageErrors.push(`${activeRoute}: ${error.message}`),
      );

      for (const view of productionViews) {
        activeRoute = view.route;
        await page.evaluate((target) => {
          const studio = (window as any).ng.getComponent(
            document.querySelector('app-studio'),
          );
          studio.setActiveView(target);
        }, view.route);
        await expect(workspace).toHaveAttribute('data-studio-workspace', view.route);
        const surface = page.locator(view.selector).first();
        await expect(canvas).toBeVisible();
        await expect(surface).toBeVisible();
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );

        const layout = await page.evaluate((surfaceSelector) => {
          const root = document.documentElement;
          const workspaceElement = document.querySelector<HTMLElement>(
            '[data-studio-workspace]',
          );
          const canvasElement = document.querySelector<HTMLElement>(
            '.comp-canvas.studio-primary-canvas',
          );
          const surfaceElement = document.querySelector<HTMLElement>(
            surfaceSelector,
          );
          const workspaceRect = workspaceElement?.getBoundingClientRect();
          const canvasRect = canvasElement?.getBoundingClientRect();
          const surfaceRect = surfaceElement?.getBoundingClientRect();

          return {
            viewportWidth: root.clientWidth,
            documentWidth: root.scrollWidth,
            bodyWidth: document.body.scrollWidth,
            workspaceWidth: workspaceRect?.width ?? 0,
            workspaceHeight: workspaceRect?.height ?? 0,
            canvasWidth: canvasRect?.width ?? 0,
            canvasHeight: canvasRect?.height ?? 0,
            canvasLeft: canvasRect?.left ?? 0,
            canvasTop: canvasRect?.top ?? 0,
            canvasRight: canvasRect?.right ?? 0,
            canvasBottom: canvasRect?.bottom ?? 0,
            surfaceLeft: surfaceRect?.left ?? 0,
            surfaceTop: surfaceRect?.top ?? 0,
            surfaceRight: surfaceRect?.right ?? 0,
            surfaceBottom: surfaceRect?.bottom ?? 0,
          };
        }, view.selector);

        const horizontalOverflow =
          Math.max(layout.documentWidth, layout.bodyWidth) -
          layout.viewportWidth;
        expect.soft(
          horizontalOverflow,
          `${view.route} must not create page-level horizontal overflow`,
        ).toBeLessThanOrEqual(1);
        expect.soft(layout.workspaceWidth, `${view.route} workspace width`).toBeGreaterThan(0);
        expect.soft(layout.workspaceHeight, `${view.route} workspace height`).toBeGreaterThan(0);
        expect.soft(layout.canvasWidth, `${view.route} canvas width`).toBeGreaterThan(320);
        expect.soft(layout.canvasHeight, `${view.route} canvas height`).toBeGreaterThan(180);
        expect.soft(layout.surfaceLeft, `${view.route} surface left`).toBeGreaterThanOrEqual(layout.canvasLeft - 1);
        expect.soft(layout.surfaceTop, `${view.route} surface top`).toBeGreaterThanOrEqual(layout.canvasTop - 1);
        expect.soft(layout.surfaceRight, `${view.route} surface right`).toBeLessThanOrEqual(layout.canvasRight + 1);
        expect.soft(layout.surfaceBottom, `${view.route} surface bottom`).toBeLessThanOrEqual(layout.canvasBottom + 1);
      }
      expect(pageErrors, 'views should not emit uncaught browser errors').toEqual([]);
    });
  });
}
