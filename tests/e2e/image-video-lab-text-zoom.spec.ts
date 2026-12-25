import { test, expect, devices, type Page } from '@playwright/test';
import {
  expectAcademyDialogFits,
  expectPopulatedProjectsFit,
  expectResumeOverlayFits,
  mockAppApi,
  seedAuthenticatedSession,
} from './helpers';

/**
 * The Lab at 200% text zoom, with a clip selected and the FX Rack open.
 *
 * These checks exercise what jsdom cannot: the browser's text size override
 * doubles rem spacing and text, so the timeline title row, the clip label,
 * the selected-clip hint, every FX Rack dial hint, the Lab header's export
 * states, the Film Maker section rows, the AI VFX actions, the monitor
 * transport, populated project cards and the CGI stage controls must still
 * fit without overlap, horizontal overflow or clipped text. The CGI test also
 * covers an imported model, a selected keyframe and the no-selection state.
 */

const ingestStill = async (page: Page, name: string) => {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#10b981';
    ctx.fillRect(0, 0, 64, 36);
    return canvas.toDataURL('image/png');
  });

  await page.evaluate(
    ({ dataUrl, name }) => {
      const binary = atob(dataUrl.split(',')[1]);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const file = new File([bytes], name, { type: 'image/png' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const input = document.querySelector(
        'input[aria-label="Upload a video or image from this device"]'
      ) as HTMLInputElement | null;
      if (!input) throw new Error('no file input on the lab');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
    { dataUrl, name }
  );

  await expect(page.locator('.clip-block').first()).toBeVisible({
    timeout: 15_000,
  });
  await page.locator('.clip-block').first().click();
};

/** A minimal valid triangle GLB so the import path accepts the model. */
const minimalGlb = () => {
  const bin = new Uint8Array(
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer
  );
  const json = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: 'VEC3',
          min: [0, 0, 0],
          max: [1, 1, 0],
        },
      ],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
      buffers: [{ byteLength: bin.length }],
    })
  );
  const jsonLength = json.length + ((4 - (json.length % 4)) % 4);
  const total = 12 + 8 + jsonLength + 8 + bin.length;
  const glb = new Uint8Array(total);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  glb.set(json, 20);
  glb.fill(0x20, 20 + json.length, 20 + jsonLength);
  const binStart = 20 + jsonLength;
  view.setUint32(binStart, bin.length, true);
  view.setUint32(binStart + 4, 0x004e4942, true);
  glb.set(bin, binStart + 8);
  return Buffer.from(glb);
};

/** Audit the CGI panel's visible boxes in its current object/key state. */
const auditCgiPanel = (page: Page) =>
  page.evaluate(() => {
    const panel = document.querySelector('app-cgi-scene-panel');
    if (!panel) throw new Error('missing CGI panel');
    const card = panel.querySelector('.cgi-card') as HTMLElement;
    const shell = document.querySelector('.cinema-shell') as HTMLElement;
    const visible = (el: Element) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        style.opacity !== '0'
      );
    };
    const label = (el: Element) =>
      (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) ||
      el.tagName.toLowerCase();
    const escaped: string[] = [];
    for (const field of [...panel.querySelectorAll('.cgi-field')].filter(
      visible
    )) {
      const fieldRect = field.getBoundingClientRect();
      for (const control of [
        ...field.querySelectorAll('select, input'),
      ].filter(visible)) {
        const rect = control.getBoundingClientRect();
        if (
          rect.left < fieldRect.left - 1 ||
          rect.right > fieldRect.right + 1
        ) {
          escaped.push(
            `${label(field)}: ${label(control)} spills out of its field`
          );
        }
      }
    }
    const overlaps: string[] = [];
    const groups = [
      '.cgi-row',
      '.cgi-axis-grid',
      '.cgi-presets',
      '.cgi-toggles',
      '.cgi-key-actions',
      '.cgi-track-head',
      '.cgi-object',
      '.cgi-finish-all',
    ];
    for (const selector of groups) {
      for (const group of [...panel.querySelectorAll(selector)].filter(
        visible
      )) {
        const items = [...group.children].filter(visible);
        for (let i = 0; i < items.length; i += 1) {
          for (let j = i + 1; j < items.length; j += 1) {
            const a = items[i].getBoundingClientRect();
            const b = items[j].getBoundingClientRect();
            const overlapX =
              Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const overlapY =
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (overlapX > 1 && overlapY > 1) {
              overlaps.push(
                `${selector}: ${label(items[i])} overlaps ${label(items[j])}`
              );
            }
          }
        }
      }
    }
    const clipped: string[] = [];
    for (const el of [card, ...card.querySelectorAll('*')]) {
      if (!visible(el)) continue;
      const style = getComputedStyle(el);
      const hasText = [...el.childNodes].some(
        (node) => node.nodeType === 3 && (node.textContent ?? '').trim()
      );
      if (
        el.scrollWidth > el.clientWidth + 1 &&
        /(hidden|clip)/.test(style.overflowX) &&
        hasText &&
        !el.closest('.material-symbols-outlined')
      ) {
        clipped.push(`${label(el)} sw=${el.scrollWidth} cw=${el.clientWidth}`);
      }
    }
    const offscreen = [...panel.querySelectorAll('button, select, input')]
      .filter(visible)
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left < -1 || rect.right > window.innerWidth + 1;
      })
      .map(label);
    const helper = [...panel.querySelectorAll('.cgi-copy')]
      .filter(visible)
      .find((el) => (el.textContent ?? '').includes('Select an object above'));
    return {
      objectCount: panel.querySelectorAll('.cgi-object').length,
      modelCount: panel.querySelectorAll('.cgi-object-kind').length,
      editor: panel.querySelectorAll('.cgi-object-editor').length > 0,
      editorLegend: (
        panel.querySelector('.cgi-object-editor legend')?.textContent ?? ''
      ).trim(),
      keyCount: panel.querySelectorAll('.cgi-key').length,
      keyActions: panel.querySelectorAll('.cgi-key-actions').length > 0,
      helperVisible: !!helper,
      escaped,
      overlaps,
      clipped,
      offscreen,
      cardScrollWidth: card.scrollWidth,
      cardClientWidth: card.clientWidth,
      shellScrollWidth: shell.scrollWidth,
      shellClientWidth: shell.clientWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    };
  });

// `defaultBrowserType` belongs at file/config scope, not inside a describe.
const pixel7: Partial<typeof devices['Pixel 7']> = { ...devices['Pixel 7'] };
delete pixel7.defaultBrowserType;

const zoomProfiles = [
  {
    name: '1024×768',
    options: { viewport: { width: 1024, height: 768 }, hasTouch: true },
  },
  {
    name: '1280×800',
    options: { viewport: { width: 1280, height: 800 }, hasTouch: true },
  },
  {
    name: 'Pixel 7',
    options: pixel7,
  },
  {
    name: '360×800',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
  },
];

test.beforeEach(async ({ page }) => {
  await seedAuthenticatedSession(page);
  await mockAppApi(page);
  await page.route('**/api/ai/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
  );
});

for (const profile of zoomProfiles) {
  test.describe(`200% text zoom on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps hints, timeline and shell inside the viewport', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });

      // Normal text keeps the phone header grid and the tablet flex row.
      const normalLayout = await page.evaluate(() => {
        const shell = document.querySelector('.cinema-shell')!;
        const actions = document.querySelector('.header-actions')!;
        return {
          phoneWidth: matchMedia('(max-width: 767.98px)').matches,
          zoomMedia: matchMedia('(max-width: 20em)').matches,
          actionsDisplay: getComputedStyle(actions).display,
          shellScrollWidth: shell.scrollWidth,
          shellClientWidth: shell.clientWidth,
        };
      });
      expect(normalLayout.zoomMedia).toBe(false);
      expect(normalLayout.actionsDisplay).toBe(
        normalLayout.phoneWidth ? 'grid' : 'flex'
      );
      expect(normalLayout.shellScrollWidth).toBeLessThanOrEqual(
        normalLayout.shellClientWidth + 1
      );

      // The FX Matrix starts folded on narrow layouts.
      const expandFx = page.getByRole('button', {
        name: 'Expand the FX matrix',
        exact: true,
      });
      if ((await expandFx.count()) > 0) {
        await expandFx.first().tap();
        await expect(expandFx).toHaveCount(0);
      }
      await expect(page.locator('#fx-rack-title')).toBeVisible();

      await ingestStill(page, 'zoom-clip.png');

      // Focus a terse tool so the clip hint shows a full explanation.
      const clipHint = page.locator('#clip-tool-hint');
      const drawPath = page.getByRole('button', {
        name: 'DRAW PATH',
        exact: true,
      });
      await drawPath.focus();
      await expect(drawPath).toHaveAttribute(
        'aria-describedby',
        'clip-tool-hint'
      );

      // Apply the browser's 200% text size setting, then wait for layout.
      const client = await page.context().newCDPSession(page);
      await client.send('Page.setFontSizes', {
        fontSizes: { standard: 32, fixed: 26 },
      });
      await expect
        .poll(() =>
          page.evaluate(
            () => getComputedStyle(document.documentElement).fontSize
          )
        )
        .toBe('32px');
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );

      await expect(clipHint).toBeVisible();
      await expect(clipHint).toContainText(
        'DRAW PATH: click the monitor to drop Bezier anchors, then choose DONE PATH.'
      );
      const dialHints = page.locator('.fx-dial-hint');
      await expect(dialHints).toHaveCount(7);

      // Each dial keeps its accessible hint link after the zoom reflow.
      const dialInputs = page.locator(
        '.fx-rack input[type="range"][aria-describedby]'
      );
      await expect(dialInputs).toHaveCount(7);
      for (let index = 0; index < 7; index += 1) {
        const describedBy = await dialInputs
          .nth(index)
          .getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        const hint = page.locator(`[id="${describedBy}"]`);
        await expect(hint).toBeVisible();
        await expect(hint).not.toHaveText('');
      }

      const layout = await page.evaluate(() => {
        const inspect = (el: Element, label: string) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return {
            label,
            text: (el.textContent ?? '').trim().replace(/\s+/g, ' '),
            left: rect.left,
            right: rect.right,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            visible:
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== 'none' &&
              style.visibility !== 'hidden' &&
              style.opacity !== '0',
          };
        };

        const hints = [
          document.querySelector('#clip-tool-hint'),
          ...document.querySelectorAll('.fx-dial-hint'),
        ].map((el, index) => {
          if (!el) {
            throw new Error(
              index === 0 ? 'missing clip hint' : `missing dial hint ${index}`
            );
          }
          return inspect(el, index === 0 ? 'clip hint' : `dial hint ${index}`);
        });
        const head = document.querySelector('.timeline-head');
        const clipName = document.querySelector('.clip-block > .clip-name');
        const shell = document.querySelector('.cinema-shell');
        const headerActions = document.querySelector('.header-actions');
        if (!head || !clipName || !shell || !headerActions) {
          throw new Error('missing layout element');
        }
        return {
          viewportWidth: window.innerWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          shell: {
            scrollWidth: shell.scrollWidth,
            clientWidth: shell.clientWidth,
          },
          headerActions: {
            scrollWidth: headerActions.scrollWidth,
            clientWidth: headerActions.clientWidth,
          },
          timelineHead: {
            scrollWidth: head.scrollWidth,
            clientWidth: head.clientWidth,
          },
          clipName: {
            scrollWidth: clipName.scrollWidth,
            clientWidth: clipName.clientWidth,
            scrollHeight: clipName.scrollHeight,
            clientHeight: clipName.clientHeight,
          },
          hints,
        };
      });

      // The page, the timeline head and the clip label must stay in their boxes.
      expect(layout.docScrollWidth).toBeLessThanOrEqual(
        layout.viewportWidth + 1
      );
      expect(layout.shell.scrollWidth).toBeLessThanOrEqual(
        layout.shell.clientWidth + 1
      );
      expect(layout.headerActions.scrollWidth).toBeLessThanOrEqual(
        layout.headerActions.clientWidth + 1
      );
      expect(layout.timelineHead.scrollWidth).toBeLessThanOrEqual(
        layout.timelineHead.clientWidth + 1
      );
      expect(layout.clipName.scrollWidth).toBeLessThanOrEqual(
        layout.clipName.clientWidth + 1
      );
      expect(layout.clipName.scrollHeight).toBeLessThanOrEqual(
        layout.clipName.clientHeight + 1
      );

      expect(layout.hints).toHaveLength(8);
      expect(layout.hints[0].text).toContain('DRAW PATH:');
      expect(layout.hints[1].text).toBe('Darkens the frame edges');
      expect(layout.hints[7].text).toBe(
        'Fires a hard frontal flash over the frame'
      );
      for (const hint of layout.hints) {
        expect(hint.text, hint.label).not.toBe('');
        expect(hint.visible, hint.label).toBe(true);
        expect(hint.left, hint.label).toBeGreaterThanOrEqual(-1);
        expect(hint.right, hint.label).toBeLessThanOrEqual(
          layout.viewportWidth + 1
        );
        expect(hint.scrollWidth, hint.label).toBeLessThanOrEqual(
          hint.clientWidth + 1
        );
        expect(hint.scrollHeight, hint.label).toBeLessThanOrEqual(
          hint.clientHeight + 1
        );
      }

      expect(pageErrors).toEqual([]);
    });

    test('keeps export states and Film Maker sections inside the viewport', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });

      const client = await page.context().newCDPSession(page);
      await client.send('Page.setFontSizes', {
        fontSizes: { standard: 32, fixed: 26 },
      });
      await expect
        .poll(() =>
          page.evaluate(
            () => getComputedStyle(document.documentElement).fontSize
          )
        )
        .toBe('32px');
      const settle = () =>
        page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
        );
      await settle();

      // Signal state drives the header's export branches without recording.
      const setExportState = async (state: Record<string, unknown>) => {
        await page.evaluate((next) => {
          const host = document.querySelector('app-image-video-lab');
          const component = (window as any).ng?.getComponent?.(host);
          if (!component) throw new Error('Lab component not found');
          for (const [key, value] of Object.entries(next)) {
            const signal = component[key];
            if (!signal || typeof signal.set !== 'function') {
              throw new Error(`Lab signal ${key} cannot be set`);
            }
            signal.set(value);
          }
        }, state);
        await settle();
      };

      const measureHeader = () =>
        page.evaluate(() => {
          const shell = document.querySelector('.cinema-shell')!;
          const actions = document.querySelector('.header-actions')!;
          const visible = (el: Element) => {
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== 'none' &&
              style.visibility !== 'hidden' &&
              style.opacity !== '0'
            );
          };
          const boxes = [
            ...actions.querySelectorAll(
              'button, .export-window, .export-alpha-toggle, .export-summary, .export-alpha-note'
            ),
          ]
            .filter(visible)
            .map((el) => {
              const rect = el.getBoundingClientRect();
              return {
                label: (el.className || el.tagName).toString(),
                text: (el.textContent ?? '').trim().replace(/\s+/g, ' '),
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
              };
            });
          const overlaps: string[] = [];
          for (let i = 0; i < boxes.length; i += 1) {
            for (let j = i + 1; j < boxes.length; j += 1) {
              const a = boxes[i];
              const b = boxes[j];
              const overlapX =
                Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const overlapY =
                Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (overlapX > 1 && overlapY > 1) {
                overlaps.push(
                  `${a.text || a.label} overlaps ${b.text || b.label}`
                );
              }
            }
          }
          const alphaInput = actions.querySelector(
            '.export-alpha-toggle input'
          ) as HTMLInputElement | null;
          const buttons = [...actions.querySelectorAll('button')].filter(
            visible
          );
          return {
            viewportWidth: window.innerWidth,
            shellScrollWidth: shell.scrollWidth,
            shellClientWidth: shell.clientWidth,
            actionsScrollWidth: actions.scrollWidth,
            actionsClientWidth: actions.clientWidth,
            exportLabel: (
              actions.querySelector('.export-primary')?.textContent ?? ''
            )
              .trim()
              .replace(/\s+/g, ' '),
            cancelVisible: buttons.some(
              (button) => (button.textContent ?? '').trim() === 'CANCEL'
            ),
            stopVisible: buttons.some(
              (button) => (button.textContent ?? '').trim() === 'STOP'
            ),
            alphaNote: (
              actions.querySelector('.export-alpha-note')?.textContent ?? ''
            ).trim(),
            alphaDisabled: !!alphaInput?.disabled,
            boxes: boxes.map((box) => ({
              ...box,
              clipped: box.scrollWidth > box.clientWidth + 1,
            })),
            overlaps,
          };
        });

      const exportStates = [
        {
          name: 'exporting',
          values: {
            isExporting: true,
            isQueueing: false,
            exportProgress: 42,
          },
          exportLabel: 'RENDERING 42%',
          cancelVisible: true,
          stopVisible: false,
          alphaNote: '',
          alphaDisabled: true,
        },
        {
          name: 'queueing',
          values: {
            isExporting: false,
            isQueueing: true,
            queueCompleted: 1,
            queueTotal: 3,
          },
          exportLabel: 'EXPORT VIDEO',
          cancelVisible: false,
          stopVisible: true,
          alphaNote: '',
          alphaDisabled: true,
        },
        {
          name: 'alpha unsupported',
          values: {
            isExporting: false,
            isQueueing: false,
            alphaExportSupport: 'unsupported',
            transparentExport: false,
          },
          exportLabel: 'EXPORT VIDEO',
          cancelVisible: false,
          stopVisible: false,
          alphaNote:
            'ALPHA WEBM IS UNAVAILABLE HERE. SAFARI DROPS WEBM ALPHA; USE CHROME OR FIREFOX.',
          alphaDisabled: true,
        },
      ];

      for (const state of exportStates) {
        await setExportState(state.values);
        const header = await measureHeader();
        expect(header.exportLabel, state.name).toBe(state.exportLabel);
        expect(header.cancelVisible, state.name).toBe(state.cancelVisible);
        expect(header.stopVisible, state.name).toBe(state.stopVisible);
        expect(header.alphaNote, state.name).toBe(state.alphaNote);
        expect(header.alphaDisabled, state.name).toBe(state.alphaDisabled);
        expect(header.shellScrollWidth, state.name).toBeLessThanOrEqual(
          header.shellClientWidth + 1
        );
        expect(header.actionsScrollWidth, state.name).toBeLessThanOrEqual(
          header.actionsClientWidth + 1
        );
        expect(header.overlaps, state.name).toEqual([]);
        for (const box of header.boxes) {
          const label = `${state.name}: ${box.text || box.label}`;
          expect(box.clipped, label).toBe(false);
          expect(box.left, label).toBeGreaterThanOrEqual(-1);
          expect(box.right, label).toBeLessThanOrEqual(
            header.viewportWidth + 1
          );
        }
      }

      await setExportState({
        isExporting: false,
        isQueueing: false,
        exportProgress: 0,
        alphaExportSupport: 'real-time',
        transparentExport: false,
      });
      const resetHeader = await measureHeader();
      expect(resetHeader.alphaNote).toBe('');
      expect(resetHeader.alphaDisabled).toBe(false);

      await page.locator('.film-maker-launch').tap();
      await expect(page.locator('.film-maker')).toBeVisible();
      await expect(page.locator('.film-maker-row').first()).toBeVisible();

      const filmMaker = await page.evaluate(() => {
        const shell = document.querySelector('.cinema-shell')!;
        const panel = document.querySelector('.film-maker')!;
        const list = document.querySelector('.film-maker-list') as HTMLElement;
        const visible = (el: Element) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            style.opacity !== '0'
          );
        };
        const rows = [...list.querySelectorAll('.film-maker-row')].map(
          (row) => {
            const rowRect = row.getBoundingClientRect();
            const children = [...row.children].filter(visible).map((el) => {
              const rect = el.getBoundingClientRect();
              return {
                label:
                  el.className ||
                  `${el.tagName.toLowerCase()} (${(el.textContent ?? '').trim()})`,
                text: (el.textContent ?? '').trim().replace(/\s+/g, ' '),
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
                width: rect.width,
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
                scrollHeight: el.scrollHeight,
                clientHeight: el.clientHeight,
              };
            });
            const overlaps: string[] = [];
            for (let i = 0; i < children.length; i += 1) {
              for (let j = i + 1; j < children.length; j += 1) {
                const a = children[i];
                const b = children[j];
                const overlapX =
                  Math.min(a.right, b.right) - Math.max(a.left, b.left);
                const overlapY =
                  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                if (overlapX > 1 && overlapY > 1) {
                  overlaps.push(
                    `${a.text || a.label} overlaps ${b.text || b.label}`
                  );
                }
              }
            }
            return {
              rowScrollWidth: row.scrollWidth,
              rowClientWidth: row.clientWidth,
              rowText: children.map((child) => child.text).join(' | '),
              children,
              outside: children.filter(
                (child) =>
                  child.left < rowRect.left - 1 ||
                  child.right > rowRect.right + 1
              ),
              overlaps,
            };
          }
        );
        return {
          viewportWidth: window.innerWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          shellScrollWidth: shell.scrollWidth,
          shellClientWidth: shell.clientWidth,
          panelScrollWidth: panel.scrollWidth,
          panelClientWidth: panel.clientWidth,
          listScrollWidth: list.scrollWidth,
          listClientWidth: list.clientWidth,
          rows,
        };
      });

      expect(filmMaker.rows.length).toBeGreaterThan(0);
      expect(filmMaker.docScrollWidth).toBeLessThanOrEqual(
        filmMaker.viewportWidth + 1
      );
      expect(filmMaker.shellScrollWidth).toBeLessThanOrEqual(
        filmMaker.shellClientWidth + 1
      );
      expect(filmMaker.panelScrollWidth).toBeLessThanOrEqual(
        filmMaker.panelClientWidth + 1
      );
      expect(filmMaker.listScrollWidth).toBeLessThanOrEqual(
        filmMaker.listClientWidth + 1
      );
      for (const row of filmMaker.rows) {
        expect(row.rowScrollWidth, row.rowText).toBeLessThanOrEqual(
          row.rowClientWidth + 1
        );
        expect(row.children, row.rowText).toHaveLength(4);
        expect(row.outside, row.rowText).toEqual([]);
        expect(row.overlaps, row.rowText).toEqual([]);
        const time = row.children.find((child) =>
          child.label.includes('film-maker-time')
        );
        expect(time, row.rowText).toBeDefined();
        expect(time!.text, row.rowText).toMatch(
          /^\d+:\d{2}(?::\d{2})?–\d+:\d{2}(?::\d{2})?$/
        );
        for (const child of row.children) {
          const label = `${child.label} in ${row.rowText}`;
          expect(child.width, label).toBeGreaterThan(0);
          expect(child.scrollWidth, label).toBeLessThanOrEqual(
            child.clientWidth + 1
          );
          expect(child.scrollHeight, label).toBeLessThanOrEqual(
            child.clientHeight + 1
          );
        }
      }

      expect(pageErrors).toEqual([]);
    });

    test('keeps CGI stage, model, keyframe and no-selection states separate at 200% text zoom', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });

      const expandFx = page.getByRole('button', {
        name: 'Expand the FX matrix',
        exact: true,
      });
      if ((await expandFx.count()) > 0) {
        await expandFx.first().tap();
        await expect(expandFx).toHaveCount(0);
      }
      await expect(page.locator('#fx-rack-title')).toBeVisible();

      await ingestStill(page, 'cgi-zoom-clip.png');

      await page.getByRole('button', { name: 'ADD CGI LAYER' }).tap();
      const addObject = page.getByRole('button', { name: 'ADD OBJECT' });
      await expect(addObject).toBeVisible();
      const objects = page.locator('app-cgi-scene-panel .cgi-object');
      await addObject.tap();
      await expect(objects).toHaveCount(2);
      await addObject.tap();
      await expect(objects).toHaveCount(3);

      const client = await page.context().newCDPSession(page);
      await client.send('Page.setFontSizes', {
        fontSizes: { standard: 32, fixed: 26 },
      });
      await expect
        .poll(() =>
          page.evaluate(
            () => getComputedStyle(document.documentElement).fontSize
          )
        )
        .toBe('32px');
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );

      const cgi = await page.evaluate(() => {
        const panel = document.querySelector('app-cgi-scene-panel')!;
        const card = panel.querySelector('.cgi-card') as HTMLElement;
        const shell = document.querySelector('.cinema-shell')!;
        const visible = (el: Element) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            style.opacity !== '0'
          );
        };
        const label = (el: Element) =>
          (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) ||
          el.tagName.toLowerCase();
        const escaped: string[] = [];
        for (const field of [...panel.querySelectorAll('.cgi-field')].filter(
          visible
        )) {
          const fieldRect = field.getBoundingClientRect();
          for (const control of [
            ...field.querySelectorAll('select, input'),
          ].filter(visible)) {
            const rect = control.getBoundingClientRect();
            if (
              rect.left < fieldRect.left - 1 ||
              rect.right > fieldRect.right + 1
            ) {
              escaped.push(
                `${label(field)}: ${label(control)} spills out of its field`
              );
            }
          }
        }
        const overlaps: string[] = [];
        const rows = [...panel.querySelectorAll('.cgi-row')].filter(visible);
        for (const row of rows) {
          const items = [...row.children].filter(visible);
          for (let i = 0; i < items.length; i += 1) {
            for (let j = i + 1; j < items.length; j += 1) {
              const a = items[i].getBoundingClientRect();
              const b = items[j].getBoundingClientRect();
              const overlapX =
                Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const overlapY =
                Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (overlapX > 1 && overlapY > 1) {
                overlaps.push(
                  `${label(items[i])} overlaps ${label(items[j])}`
                );
              }
            }
          }
        }
        const offscreen = [...panel.querySelectorAll('button, select, input')]
          .filter(visible)
          .filter((el) => {
            const rect = el.getBoundingClientRect();
            return rect.left < -1 || rect.right > window.innerWidth + 1;
          })
          .map(label);
        return {
          objectCount: panel.querySelectorAll('.cgi-object').length,
          rowCount: rows.length,
          escaped,
          overlaps,
          offscreen,
          cardScrollWidth: card.scrollWidth,
          cardClientWidth: card.clientWidth,
          shellScrollWidth: shell.scrollWidth,
          shellClientWidth: shell.clientWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth,
        };
      });

      expect(cgi.objectCount).toBe(3);
      expect(cgi.rowCount).toBeGreaterThanOrEqual(3);
      expect(cgi.escaped).toEqual([]);
      expect(cgi.overlaps).toEqual([]);
      expect(cgi.offscreen).toEqual([]);
      expect(cgi.cardScrollWidth).toBeLessThanOrEqual(cgi.cardClientWidth + 1);
      expect(cgi.shellScrollWidth).toBeLessThanOrEqual(
        cgi.shellClientWidth + 1
      );
      expect(cgi.docScrollWidth).toBeLessThanOrEqual(cgi.viewportWidth + 1);

      // Model-kind objects keep the editor without primitive-only controls.
      await page
        .locator('app-cgi-scene-panel .cgi-import input[type="file"]')
        .setInputFiles({
          name: 'edge-model.glb',
          mimeType: 'model/gltf-binary',
          buffer: minimalGlb(),
        });
      await expect(
        page.locator('app-cgi-scene-panel .cgi-object-kind')
      ).toHaveText('MODEL');
      await expect(
        page.locator('app-cgi-scene-panel .cgi-object-pick', {
          hasText: 'edge-model.glb',
        })
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(
        page.locator('app-cgi-scene-panel .cgi-object-editor legend')
      ).toContainText('edge-model.glb');
      // The model editor keeps its own finish branch, not primitive material
      // sliders such as metalness.
      await expect(
        page.locator('app-cgi-scene-panel .cgi-object-editor .cgi-copy', {
          hasText: 'Imported models keep their own materials',
        })
      ).toBeVisible();
      await expect(
        page.locator(
          'app-cgi-scene-panel .cgi-presets[aria-label="CGI model finishes"]'
        )
      ).toContainText('Own');
      await expect(
        page.locator(
          'app-cgi-scene-panel .cgi-object-editor input[aria-label="CGI object metalness"]'
        )
      ).toHaveCount(0);

      // One authored key, selected, adds the edit/delete action row.
      const addKey = page
        .locator('app-cgi-scene-panel button')
        .filter({ hasText: '+ KEY @' })
        .first();
      await expect(addKey).toBeEnabled();
      await addKey.tap();
      const keys = page.locator('app-cgi-scene-panel .cgi-key');
      await expect(keys).toHaveCount(1);
      await keys.first().tap();
      await expect(
        page.locator('app-cgi-scene-panel .cgi-key-actions')
      ).toBeVisible();

      const modelState = await auditCgiPanel(page);
      expect(modelState.objectCount).toBe(4);
      expect(modelState.modelCount).toBe(1);
      expect(modelState.editor).toBe(true);
      expect(modelState.editorLegend).toContain('edge-model.glb');
      expect(modelState.keyCount).toBe(1);
      expect(modelState.keyActions).toBe(true);
      expect(modelState.helperVisible).toBe(false);
      expect(modelState.escaped).toEqual([]);
      expect(modelState.overlaps).toEqual([]);
      expect(modelState.clipped).toEqual([]);
      expect(modelState.offscreen).toEqual([]);
      expect(modelState.cardScrollWidth).toBeLessThanOrEqual(
        modelState.cardClientWidth + 1
      );
      expect(modelState.shellScrollWidth).toBeLessThanOrEqual(
        modelState.shellClientWidth + 1
      );
      expect(modelState.docScrollWidth).toBeLessThanOrEqual(
        modelState.viewportWidth + 1
      );

      // Clearing the selection closes the editor and shows the helper copy.
      await page.evaluate(() => {
        const host = document.querySelector('app-cgi-scene-panel');
        const component = (window as any).ng?.getComponent?.(host);
        if (!component) throw new Error('CGI panel component not found');
        component.selectedObjectId.set(null);
      });
      await expect(
        page.locator('app-cgi-scene-panel .cgi-object-editor')
      ).toHaveCount(0);
      await expect(
        page.locator('app-cgi-scene-panel .cgi-copy', {
          hasText: 'Select an object above',
        })
      ).toBeVisible();

      const noSelection = await auditCgiPanel(page);
      expect(noSelection.objectCount).toBe(4);
      expect(noSelection.editor).toBe(false);
      expect(noSelection.keyCount).toBe(1);
      expect(noSelection.helperVisible).toBe(true);
      expect(noSelection.escaped).toEqual([]);
      expect(noSelection.overlaps).toEqual([]);
      expect(noSelection.clipped).toEqual([]);
      expect(noSelection.offscreen).toEqual([]);
      expect(noSelection.cardScrollWidth).toBeLessThanOrEqual(
        noSelection.cardClientWidth + 1
      );
      expect(noSelection.shellScrollWidth).toBeLessThanOrEqual(
        noSelection.shellClientWidth + 1
      );
      expect(noSelection.docScrollWidth).toBeLessThanOrEqual(
        noSelection.viewportWidth + 1
      );
      expect(pageErrors).toEqual([]);
    });

    test('keeps action rows and populated project cards inside their columns', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });

      // Stacked layouts fold the director panels; open every section so the
      // AI VFX action row is rendered for measurement.
      for (let index = 0; index < 20; index += 1) {
        const collapsed = page.locator(
          '.cinema-shell button.section-toggle[aria-expanded="false"]'
        );
        if ((await collapsed.count()) === 0) break;
        await collapsed.first().evaluate((el: HTMLElement) => el.click());
        await page.waitForTimeout(80);
      }

      await ingestStill(page, 'row-zoom-clip.png');

      const client = await page.context().newCDPSession(page);
      await client.send('Page.setFontSizes', {
        fontSizes: { standard: 32, fixed: 26 },
      });
      await expect
        .poll(() =>
          page.evaluate(
            () => getComputedStyle(document.documentElement).fontSize
          )
        )
        .toBe('32px');
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );

      const rows = await page.evaluate(() => {
        const visible = (el: Element) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            style.opacity !== '0'
          );
        };
        const label = (el: Element) =>
          (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) ||
          el.tagName.toLowerCase();
        const measure = (group: Element, name: string) => {
          const groupRect = group.getBoundingClientRect();
          const kids = [...group.children].filter(visible);
          const escaped: string[] = [];
          const overlaps: string[] = [];
          for (const kid of kids) {
            const rect = kid.getBoundingClientRect();
            if (
              rect.left < groupRect.left - 1 ||
              rect.right > groupRect.right + 1
            ) {
              escaped.push(label(kid));
            }
          }
          for (let i = 0; i < kids.length; i += 1) {
            for (let j = i + 1; j < kids.length; j += 1) {
              const a = kids[i].getBoundingClientRect();
              const b = kids[j].getBoundingClientRect();
              const overlapX =
                Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const overlapY =
                Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (overlapX > 1 && overlapY > 1) {
                overlaps.push(`${label(kids[i])} overlaps ${label(kids[j])}`);
              }
            }
          }
          return {
            name,
            kidCount: kids.length,
            escaped,
            overlaps,
            scrollWidth: (group as HTMLElement).scrollWidth,
            clientWidth: (group as HTMLElement).clientWidth,
          };
        };
        const actions = document.querySelector('.ai-vfx-actions');
        const transport = document.querySelector('.monitor-transport-bar');
        const aside = document.querySelector('.cinema-aside');
        const shell = document.querySelector('.cinema-shell');
        if (!actions || !transport || !aside || !shell) {
          throw new Error('missing action or transport row');
        }
        const barRect = transport.getBoundingClientRect();
        const asideRect = aside.getBoundingClientRect();
        const transportOverAside =
          Math.min(barRect.right, asideRect.right) -
            Math.max(barRect.left, asideRect.left) >
            1 &&
          Math.min(barRect.bottom, asideRect.bottom) -
            Math.max(barRect.top, asideRect.top) >
            1;
        return {
          actions: measure(actions, 'AI VFX actions'),
          transport: measure(transport, 'monitor transport'),
          transportOverAside,
          shellScrollWidth: shell.scrollWidth,
          shellClientWidth: shell.clientWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth,
        };
      });

      expect(rows.actions.kidCount).toBe(3);
      expect(rows.actions.escaped).toEqual([]);
      expect(rows.actions.overlaps).toEqual([]);
      expect(rows.actions.scrollWidth).toBeLessThanOrEqual(
        rows.actions.clientWidth + 1
      );
      expect(rows.transport.kidCount).toBeGreaterThanOrEqual(5);
      expect(rows.transport.escaped).toEqual([]);
      expect(rows.transport.overlaps).toEqual([]);
      expect(rows.transport.scrollWidth).toBeLessThanOrEqual(
        rows.transport.clientWidth + 1
      );
      expect(rows.transportOverAside).toBe(false);
      expect(rows.docScrollWidth).toBeLessThanOrEqual(rows.viewportWidth + 1);
      expect(rows.shellScrollWidth).toBeLessThanOrEqual(
        rows.shellClientWidth + 1
      );

      // Returning users see saved projects, not the empty-state copy. Long
      // names and media warnings must stay inside the sidebar cards.
      await expectPopulatedProjectsFit(page);
      expect(pageErrors).toEqual([]);
    });

    test('keeps the resume overlay and Academy lesson dialog inside the viewport', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.learn-launch')).toBeVisible({
        timeout: 60_000,
      });
      const client = await page.context().newCDPSession(page);
      await client.send('Page.setFontSizes', {
        fontSizes: { standard: 32, fixed: 26 },
      });
      await expect
        .poll(() =>
          page.evaluate(
            () => getComputedStyle(document.documentElement).fontSize
          )
        )
        .toBe('32px');

      await expectResumeOverlayFits(page);
      await expectAcademyDialogFits(page);
      expect(pageErrors).toEqual([]);
    });
  });
}

test.describe('200% text zoom on 320×800', () => {
  test.use({ ...pixel7, viewport: { width: 320, height: 800 } });

  test('keeps populated project cards and the heading inside the aside', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto('/image-video-lab');
    await expect(page.locator('.project-console')).toBeVisible({
      timeout: 60_000,
    });
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');

    await expectPopulatedProjectsFit(page);
    expect(pageErrors).toEqual([]);
  });

  test('keeps the resume overlay and Academy lesson dialog inside the viewport', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto('/image-video-lab');
    await expect(page.locator('.learn-launch')).toBeVisible({
      timeout: 60_000,
    });
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');

    await expectResumeOverlayFits(page);
    await expectAcademyDialogFits(page);
    expect(pageErrors).toEqual([]);
  });

  test('keeps the resume gate viewport-fixed while the route enters', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expectResumeOverlayFits(page, { duringEntry: true });
    expect(pageErrors).toEqual([]);
  });
});
