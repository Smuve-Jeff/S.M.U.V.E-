import { test, expect, devices, type Page } from '@playwright/test';
import {
  expectAcademyDialogFits,
  expectCameraOfflineAndRecovery,
  expectCameraRetryLiveInView,
  expectFlipFocusKeepsMonitorInView,
  expectIdleProgramInView,
  expectLiveCameraRotationInView,
  expectLiveViewfinderFits,
  expectProgramMonitorAfterLiveInView,
  expectPopulatedProjectsFit,
  expectResumeOverlayFits,
  installLayoutScanner,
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
 * transport, the Capture Deck, populated project cards and the CGI stage
 * controls must still fit without overlap, horizontal overflow or clipped
 * text. At 320px the Title Cards and Voice Overlay action grids and the
 * Director, Broadcast Kit and CGI cards are measured with every section open.
 * The CGI test also covers an imported model, a selected keyframe and the
 * no-selection state.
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
    const scan = (window as any).__labLayoutScanner;
    if (!scan) throw new Error('layout scanner not installed');
    const panel = document.querySelector('app-cgi-scene-panel');
    if (!panel) throw new Error('missing CGI panel');
    const card = panel.querySelector('.cgi-card') as HTMLElement;
    const shell = document.querySelector('.cinema-shell') as HTMLElement;
    const visible = scan.visible;
    const label = (el: Element) => scan.label(el, 40);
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
            if (scan.overlaps(scan.box(items[i]), scan.box(items[j]))) {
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

/**
 * Audit the Capture Deck at normal or 200% text zoom.
 *
 * At 200% text zoom the three-column deck must stack. It used to size its row
 * to the 440px shutter group, squeezing Settings and Session Captures to 0px
 * and spilling into the AI Director. At normal desktop width it keeps three
 * columns. Every shutter, setting and tray stays inside the deck.
 */
const expectCaptureDeckFits = async (
  page: Page,
  expected: { columns: 1 | 3; wrap: 'wrap' | 'nowrap' }
) => {
  const deck = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    if (!scan) throw new Error('layout scanner not installed');
    const visible = scan.visible;
    const rectOf = scan.box;
    const deckEl = document.querySelector('.capture-deck') as HTMLElement | null;
    const main = document.querySelector('.cinema-main') as HTMLElement | null;
    const aside = document.querySelector('.cinema-aside') as HTMLElement | null;
    const row = document.querySelector('.capture-deck-row') as HTMLElement | null;
    const shutters = document.querySelector('.capture-shutters') as HTMLElement | null;
    const settings = document.querySelector('.capture-settings') as HTMLElement | null;
    const tray = document.querySelector('.capture-tray') as HTMLElement | null;
    const rail = document.querySelector('.capture-angle-rail') as HTMLElement | null;
    if (!deckEl || !main || !aside || !row || !shutters || !settings || !tray || !rail) {
      throw new Error('missing Capture Deck element');
    }
    const deckRect = rectOf(deckEl);
    const asideRect = rectOf(aside);
    const overlapAside =
      Math.min(deckRect.right, asideRect.right) -
        Math.max(deckRect.left, asideRect.left) >
        1 &&
      Math.min(deckRect.bottom, asideRect.bottom) -
        Math.max(deckRect.top, asideRect.top) >
        1;
    const controls = [
      ...deckEl.querySelectorAll('button, select, input'),
    ]
      .filter(
        (el) =>
          visible(el) &&
          !el.closest('.capture-angle-rail') &&
          !el.closest('.capture-tray-list') &&
          !el.matches('input[type="file"]')
      )
      .map((el) => ({
        label:
          (el.getAttribute('aria-label') || el.textContent || '')
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 40) || el.tagName.toLowerCase(),
        ...rectOf(el),
      }));
    const shutterItems = [...shutters.querySelectorAll('.capture-shutter')]
      .filter(visible)
      .map((el) => {
        const label = el.querySelector('.capture-shutter-label');
        return {
          name:
            (el.getAttribute('aria-label') || el.textContent || '')
              .trim()
              .replace(/\s+/g, ' ') || 'shutter',
          ...rectOf(el),
          scrollWidth: (el as HTMLElement).scrollWidth,
          clientWidth: (el as HTMLElement).clientWidth,
          label: label
            ? {
                text: (label.textContent || '').trim(),
                ...rectOf(label),
                scrollWidth: (label as HTMLElement).scrollWidth,
                clientWidth: (label as HTMLElement).clientWidth,
              }
            : null,
        };
      });
    return {
      viewportWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      main: {
        ...rectOf(main),
        scrollWidth: main.scrollWidth,
        clientWidth: main.clientWidth,
      },
      deck: {
        ...deckRect,
        scrollWidth: deckEl.scrollWidth,
        clientWidth: deckEl.clientWidth,
      },
      row: {
        ...rectOf(row),
        scrollWidth: row.scrollWidth,
        clientWidth: row.clientWidth,
        columns: getComputedStyle(row)
          .gridTemplateColumns.trim()
          .split(/\s+/)
          .filter(Boolean).length,
      },
      shutters: {
        ...rectOf(shutters),
        scrollWidth: shutters.scrollWidth,
        clientWidth: shutters.clientWidth,
        flexWrap: getComputedStyle(shutters).flexWrap,
        items: shutterItems,
      },
      settings: {
        ...rectOf(settings),
        scrollWidth: settings.scrollWidth,
        clientWidth: settings.clientWidth,
      },
      tray: {
        ...rectOf(tray),
        scrollWidth: tray.scrollWidth,
        clientWidth: tray.clientWidth,
      },
      rail: rectOf(rail),
      overlapAside,
      controls,
    };
  });

  expect(deck.docScrollWidth, 'page horizontal overflow').toBeLessThanOrEqual(
    deck.viewportWidth + 1
  );
  expect(deck.overlapAside, 'Capture Deck overlaps the AI Director').toBe(
    false
  );
  expect(deck.main.scrollWidth, 'main column overflow').toBeLessThanOrEqual(
    deck.main.clientWidth + 1
  );
  expect(deck.deck.scrollWidth, 'Capture Deck overflow').toBeLessThanOrEqual(
    deck.deck.clientWidth + 1
  );
  expect(
    deck.row.scrollWidth,
    'Capture Deck row overflow'
  ).toBeLessThanOrEqual(deck.row.clientWidth + 1);
  expect(deck.row.columns, 'Capture Deck columns').toBe(expected.columns);
  expect(deck.shutters.flexWrap, 'Capture Deck shutter wrap').toBe(
    expected.wrap
  );
  expect(
    deck.shutters.scrollWidth,
    'shutter row overflow'
  ).toBeLessThanOrEqual(deck.shutters.clientWidth + 1);
  expect(deck.settings.width, 'settings column collapsed').toBeGreaterThan(
    100
  );
  expect(deck.tray.width, 'capture tray collapsed').toBeGreaterThan(100);
  for (const pane of [deck.settings, deck.tray]) {
    expect(pane.scrollWidth, 'Capture Deck pane overflow').toBeLessThanOrEqual(
      pane.clientWidth + 2
    );
    expect(pane.left, 'Capture Deck pane left').toBeGreaterThanOrEqual(
      deck.deck.left - 1
    );
    expect(pane.right, 'Capture Deck pane right').toBeLessThanOrEqual(
      deck.deck.right + 1
    );
  }
  expect(deck.rail.left, 'angle rail left').toBeGreaterThanOrEqual(
    deck.settings.left - 1
  );
  expect(deck.rail.right, 'angle rail right').toBeLessThanOrEqual(
    deck.settings.right + 1
  );
  expect(deck.shutters.items, 'shutter count').toHaveLength(3);
  for (const item of deck.shutters.items) {
    const label = `shutter ${item.name}`;
    expect(item.width, `${label} width`).toBeGreaterThanOrEqual(43.5);
    expect(item.height, `${label} height`).toBeGreaterThanOrEqual(43.5);
    expect(item.left, `${label} left`).toBeGreaterThanOrEqual(
      deck.shutters.left - 1
    );
    expect(item.right, `${label} right`).toBeLessThanOrEqual(
      deck.shutters.right + 1
    );
    expect(item.scrollWidth, `${label} overflow`).toBeLessThanOrEqual(
      item.clientWidth + 1
    );
    expect(item.label, `${label} label`).not.toBeNull();
    expect(item.label!.text, `${label} text`).not.toBe('');
    expect(
      item.label!.scrollWidth,
      `${label} label overflow`
    ).toBeLessThanOrEqual(item.label!.clientWidth + 1);
  }
  for (const control of deck.controls) {
    expect(control.left, `${control.label} left`).toBeGreaterThanOrEqual(
      deck.deck.left - 1
    );
    expect(control.right, `${control.label} right`).toBeLessThanOrEqual(
      deck.deck.right + 1
    );
  }
};

const FX_APPLY_BUTTON_LABELS = [
  'APPLY FX TO ACTIVE CLIPS',
  'GRADE WHOLE TIMELINE',
  'APPLY FX RACK',
  'APPLY TO SELECTED CLIP',
  'LOAD SELECTED CARD',
  'CUT LANE INTO SCENES',
];

/**
 * Audit the six full-width FX apply buttons at 200% text zoom.
 *
 * On phone widths their labels wrap to two or three lines. Inside the 16em
 * block they must grow past the fixed h-10 / 88px height so the text stays
 * inside each button and never overlaps the controls around it.
 */
const expectFxApplyButtonsFit = async (page: Page) => {
  const buttons = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    if (!scan) throw new Error('layout scanner not installed');
    return [...document.querySelectorAll('.fx-apply-button')]
      .filter(scan.visible)
      .map((el) => {
        const box = el.getBoundingClientRect();
        const parent = el.parentElement as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect();
        return {
          label: (el.textContent ?? '').trim().replace(/\s+/g, ' '),
          box: {
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
            height: box.height,
          },
          parent: {
            left: parent.getBoundingClientRect().left,
            right: parent.getBoundingClientRect().right,
            scrollWidth: parent.scrollWidth,
            clientWidth: parent.clientWidth,
          },
          scrollWidth: (el as HTMLElement).scrollWidth,
          clientWidth: (el as HTMLElement).clientWidth,
          scrollHeight: (el as HTMLElement).scrollHeight,
          clientHeight: (el as HTMLElement).clientHeight,
          text: {
            left: text.left,
            right: text.right,
            top: text.top,
            bottom: text.bottom,
          },
        };
      });
  });

  expect(buttons.map((button) => button.label)).toEqual(
    FX_APPLY_BUTTON_LABELS
  );
  for (const button of buttons) {
    const label = button.label;
    expect(button.box.height, `${label} height`).toBeGreaterThanOrEqual(
      43.5
    );
    expect(button.box.left, `${label} parent left`).toBeGreaterThanOrEqual(
      button.parent.left - 1
    );
    expect(button.box.right, `${label} parent right`).toBeLessThanOrEqual(
      button.parent.right + 1
    );
    expect(
      button.parent.scrollWidth,
      `${label} parent overflow`
    ).toBeLessThanOrEqual(button.parent.clientWidth + 1);
    expect(
      button.scrollWidth,
      `${label} horizontal overflow`
    ).toBeLessThanOrEqual(button.clientWidth + 1);
    expect(
      button.scrollHeight,
      `${label} vertical overflow`
    ).toBeLessThanOrEqual(button.clientHeight + 1);
    expect(button.text.left, `${label} text left`).toBeGreaterThanOrEqual(
      button.box.left - 1.5
    );
    expect(button.text.right, `${label} text right`).toBeLessThanOrEqual(
      button.box.right + 1.5
    );
    expect(button.text.top, `${label} text top`).toBeGreaterThanOrEqual(
      button.box.top - 1.5
    );
    expect(button.text.bottom, `${label} text bottom`).toBeLessThanOrEqual(
      button.box.bottom + 1.5
    );
  }
  const overlaps: string[] = [];
  for (let first = 0; first < buttons.length; first += 1) {
    for (let second = first + 1; second < buttons.length; second += 1) {
      const a = buttons[first].box;
      const b = buttons[second].box;
      const overlapX =
        Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY =
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (overlapX > 1 && overlapY > 1) {
        overlaps.push(
          `${buttons[first].label} overlaps ${buttons[second].label}`
        );
      }
    }
  }
  expect(overlaps).toEqual([]);
};

/**
 * Generate the local shot plan and section effects, run two directions, and
 * measure the Director Console at 200% text. The plan cards, shot rows, action
 * buttons and command history must stay inside the console instead of spilling
 * into the phone edge or the sidebar padding.
 */
const expectDirectorPlanFits = async (page: Page) => {
  for (let index = 0; index < 20; index += 1) {
    const collapsed = page.locator(
      'app-image-video-lab button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed.first().evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(80);
  }

  const client = await page.context().newCDPSession(page);
  await client.send('Page.setFontSizes', {
    fontSizes: { standard: 32, fixed: 26 },
  });
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
    )
    .toBe('32px');
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );

  const host = page.locator('app-image-video-lab');
  const generate = host
    .getByRole('button', { name: /GENERATE SHOT PLAN/i })
    .first();
  await expect(generate).toBeVisible();
  await generate.evaluate((el: HTMLButtonElement) => el.click());
  await expect(
    host.locator('.director-console > .director-plan-card')
  ).toBeVisible({ timeout: 15_000 });
  const sectionEffects = host
    .getByRole('button', { name: /ASSIGN SECTION EFFECTS/i })
    .first();
  await sectionEffects.evaluate((el: HTMLButtonElement) => el.click());
  await expect(
    host.locator('.director-section-vfx .director-plan-card')
  ).toBeVisible({ timeout: 15_000 });

  // Style the first shot so a generated still is measured inside its row too.
  await page.route('**/api/ai/concept-art', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        type: 'image',
        url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      }),
    })
  );
  const concept = host
    .locator('.director-plan-shot')
    .first()
    .getByRole('button', { name: 'CONCEPT', exact: true });
  await concept.evaluate((el: HTMLButtonElement) => el.click());
  await expect(host.locator('.director-plan-shot-still').first()).toBeVisible({
    timeout: 15_000,
  });

  // A real direction plus a long unmatched one: the recall chip must wrap
  // inside the console instead of pushing past the card edge.
  const command = host.locator('input[aria-label="Cinema command"]');
  await command.fill('roll');
  await command.press('Enter');
  await command.fill('slow push in on the final chorus');
  await command.press('Enter');
  await expect(host.locator('.command-history-chip')).toHaveCount(2);
  await expect(host.locator('.command-exchange')).toBeVisible();

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    if (!scan) throw new Error('layout scanner not installed');
    const host = document.querySelector('app-image-video-lab') as HTMLElement;
    const visible = scan.visible;
    const label = (el: Element) =>
      `${el.tagName.toLowerCase()}.${
        typeof el.className === 'string'
          ? el.className.trim().split(/\s+/).slice(0, 3).join('.')
          : ''
      } "${(el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30)}"`;
    const issues: string[] = [];
    const coarse = scan.coarse();

    const consoleEl = host.querySelector('.director-console') as HTMLElement;
    if (consoleEl.scrollWidth > consoleEl.clientWidth + 1) {
      issues.push(
        `console sw=${consoleEl.scrollWidth} cw=${consoleEl.clientWidth}`
      );
    }

    const cards = [
      ...host.querySelectorAll('.director-plan-card'),
    ].filter(visible);
    if (cards.length !== 2) {
      issues.push(`expected 2 plan cards, got ${cards.length}`);
    }
    for (const card of cards) {
      if (card.scrollWidth > card.clientWidth + 1) {
        issues.push(`card overflow sw=${card.scrollWidth} cw=${card.clientWidth}`);
      }
      const cardRect = card.getBoundingClientRect();
      for (const el of [...card.querySelectorAll('*')].filter(visible)) {
        const rect = el.getBoundingClientRect();
        if (rect.left < cardRect.left - 1 || rect.right > cardRect.right + 1) {
          issues.push(`escapes card: ${label(el)}`);
        }
      }
    }

    const narrowText = matchMedia('(max-width: 16em)').matches;
    if (narrowText) {
      for (const title of [
        ...host.querySelectorAll('.director-plan-shot-title'),
      ].filter(visible)) {
        if (
          getComputedStyle(title).whiteSpace === 'nowrap' ||
          title.scrollWidth > title.clientWidth + 1 ||
          title.scrollHeight > title.clientHeight + 1
        ) {
          issues.push(`shot title clipped: ${label(title)}`);
        }
      }
    }

    const shots = [...host.querySelectorAll('.director-plan-shot')].filter(
      visible
    );
    for (const row of shots) {
      if (row.scrollWidth > row.clientWidth + 1) {
        issues.push(
          `shot row overflow sw=${row.scrollWidth} cw=${row.clientWidth} ${label(row)}`
        );
      }
      const rowRect = row.getBoundingClientRect();
      const kids = [...row.children].filter(visible);
      for (const kid of kids) {
        const rect = kid.getBoundingClientRect();
        if (rect.left < rowRect.left - 1 || rect.right > rowRect.right + 1) {
          issues.push(`shot child escapes row: ${label(kid)}`);
        }
      }
      for (let i = 0; i < kids.length; i += 1) {
        for (let j = i + 1; j < kids.length; j += 1) {
          if (scan.overlaps(scan.box(kids[i]), scan.box(kids[j]))) {
            issues.push(
              `shot overlap: ${label(kids[i])} vs ${label(kids[j])}`
            );
          }
        }
      }
    }

    for (const button of [
      ...host.querySelectorAll('.director-plan-shot-actions button'),
    ].filter(visible)) {
      if (button.scrollWidth > button.clientWidth + 1) {
        issues.push(
          `shot button text overflow sw=${button.scrollWidth} cw=${button.clientWidth} ${label(button)}`
        );
      }
      if (coarse) {
        const rect = button.getBoundingClientRect();
        if (rect.width < 43.5 || rect.height < 43.5) {
          issues.push(
            `small shot button ${Math.round(rect.width)}x${Math.round(rect.height)} ${label(button)}`
          );
        }
      }
    }

    const commandEl = host.querySelector('.command-console') as HTMLElement | null;
    if (!commandEl) {
      issues.push('missing command console');
    } else {
      if (commandEl.scrollWidth > commandEl.clientWidth + 1) {
        issues.push(
          `command sw=${commandEl.scrollWidth} cw=${commandEl.clientWidth}`
        );
      }
      const commandRect = commandEl.getBoundingClientRect();
      for (const el of [...commandEl.querySelectorAll('*')].filter(visible)) {
        const rect = el.getBoundingClientRect();
        if (
          rect.left < commandRect.left - 1 ||
          rect.right > commandRect.right + 1
        ) {
          issues.push(`command child escapes: ${label(el)}`);
        }
      }
    }
    for (const chip of [
      ...host.querySelectorAll('.command-history-chip'),
    ].filter(visible)) {
      if (chip.scrollWidth > chip.clientWidth + 1) {
        issues.push(
          `history chip overflow sw=${chip.scrollWidth} cw=${chip.clientWidth} ${label(chip)}`
        );
      }
    }

    return {
      issues: [...new Set(issues)].slice(0, 25),
      shotCount: shots.length,
      ...scan.pageOverflow(),
    };
  });

  expect(layout.shotCount).toBeGreaterThan(0);
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const TINY_CAPTURE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const WIDE_CAPTURE_SVG =
  'data:image/svg+xml;charset=UTF-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#0f172a"/></svg>'
  );

/**
 * Audit a populated Capture Deck tray and relink report at 200% text.
 *
 * Before the 16em fix, a 9.5rem capture card grew to 304px inside a 209px
 * tray on a 320px phone, and the 173px relink picker overflowed the 190px
 * report box and squeezed the filename to 0px. At 16em the card must fit the
 * tray, the filename and "Choose file" must wrap, and the picker must sit
 * under the filename at full width.
 */
const expectPopulatedDeckAndRelinkFit = async (page: Page) => {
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
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  await settle();

  for (let index = 0; index < 24; index += 1) {
    const collapsed = page.locator(
      '.cinema-shell button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed.first().evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(60);
  }
  await expect(page.locator('.capture-tray')).toBeVisible();
  await expect(page.locator('.director-console')).toBeVisible();

  const captureName =
    'capture_with_a_really_long_descriptive_filename_2026.png';
  await page.evaluate(
    ({ url, name }) => {
      const host = document.querySelector('app-image-video-lab');
      const component = (window as any).ng?.getComponent?.(host);
      if (!component) throw new Error('Lab component not found');
      component.captures.set([
        {
          id: 'audit-capture-1',
          kind: 'photo',
          name,
          fileName: name,
          url,
          blob: null,
          width: 4032,
          height: 3024,
          seconds: 0,
          sizeLabel: '4.2 MB',
          capturedAt: 0,
          ingested: false,
        },
      ]);
      const track = component.videoEngine.tracks()[0];
      component.videoEngine.addClip(track.id, {
        name: 'very_long_missing_camera_original_filename_that_needs_relinking_2026.mov',
        type: 'video',
        url: '',
        startTime: 0,
        duration: 5,
      });
    },
    { url: TINY_CAPTURE_PNG, name: captureName }
  );
  await expect(page.locator('.capture-card')).toHaveCount(1);
  await expect(page.locator('.project-relink')).toBeVisible();
  await settle();

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    if (!scan) throw new Error('layout scanner not installed');
    const rectOf = scan.box;
    const issues: string[] = [];
    const narrowText = matchMedia('(max-width: 16em)').matches;

    const list = document.querySelector(
      '.capture-tray-list'
    ) as HTMLElement | null;
    const tray = document.querySelector('.capture-tray') as HTMLElement | null;
    const card = document.querySelector('.capture-card') as HTMLElement | null;
    if (!list || !tray || !card) {
      issues.push('missing capture tray');
    } else {
      const listRect = rectOf(list);
      const cardRect = rectOf(card);
      if (tray.scrollWidth > tray.clientWidth + 1) {
        issues.push(
          `capture tray overflow sw=${tray.scrollWidth} cw=${tray.clientWidth}`
        );
      }
      if (card.scrollWidth > card.clientWidth + 1) {
        issues.push(
          `capture card overflow sw=${card.scrollWidth} cw=${card.clientWidth}`
        );
      }
      if (
        cardRect.left < listRect.left - 1 ||
        cardRect.right > listRect.right + 1
      ) {
        issues.push(
          `capture card escapes tray list right=${cardRect.right.toFixed(1)} listRight=${listRect.right.toFixed(1)}`
        );
      }
      if (cardRect.width > list.clientWidth + 1) {
        issues.push(
          `capture card wider than tray list ${cardRect.width.toFixed(1)} > ${list.clientWidth}`
        );
      }
      for (const button of [
        ...card.querySelectorAll('.capture-card-actions button'),
      ]) {
        const buttonRect = rectOf(button);
        if (
          buttonRect.left < listRect.left - 1 ||
          buttonRect.right > listRect.right + 1 ||
          buttonRect.left < cardRect.left - 1 ||
          buttonRect.right > cardRect.right + 1
        ) {
          issues.push(
            `capture action escapes: ${button.getAttribute('aria-label')}`
          );
        }
        if (buttonRect.width < 43.5 || buttonRect.height < 43.5) {
          issues.push(
            `capture action too small: ${buttonRect.width.toFixed(1)}x${buttonRect.height.toFixed(1)}`
          );
        }
      }
      if (narrowText) {
        for (const text of [
          ...card.querySelectorAll('.capture-name, .capture-sub'),
        ] as HTMLElement[]) {
          if (
            getComputedStyle(text).whiteSpace === 'nowrap' ||
            text.scrollWidth > text.clientWidth + 1 ||
            text.scrollHeight > text.clientHeight + 1
          ) {
            issues.push(
              `capture text clips: ${text.className} sw=${text.scrollWidth} cw=${text.clientWidth} sh=${text.scrollHeight} ch=${text.clientHeight}`
            );
          }
        }
      }
    }

    const box = document.querySelector('.project-relink') as HTMLElement | null;
    const panel = box?.parentElement as HTMLElement | null;
    if (!box || !panel) {
      issues.push('missing relink report');
    } else {
      if (panel.scrollWidth > panel.clientWidth + 1) {
        issues.push(
          `Director panel overflow sw=${panel.scrollWidth} cw=${panel.clientWidth}`
        );
      }
      if (box.scrollWidth > box.clientWidth + 1) {
        issues.push(
          `relink box overflow sw=${box.scrollWidth} cw=${box.clientWidth}`
        );
      }
      const boxRect = rectOf(box);
      for (const row of [
        ...box.querySelectorAll('.project-relink-row'),
      ] as HTMLElement[]) {
        const rowRect = rectOf(row);
        if (row.scrollWidth > row.clientWidth + 1) {
          issues.push(
            `relink row overflow sw=${row.scrollWidth} cw=${row.clientWidth}`
          );
        }
        const name = row.querySelector(
          '.project-relink-name'
        ) as HTMLElement | null;
        const pick = row.querySelector(
          '.project-relink-pick'
        ) as HTMLElement | null;
        if (!name || !pick) {
          issues.push('missing relink row parts');
          continue;
        }
        if (rectOf(name).width <= 0) {
          issues.push('relink filename has zero width');
        }
        for (const child of [name, pick]) {
          const childRect = rectOf(child);
          if (
            childRect.left < rowRect.left - 1 ||
            childRect.right > rowRect.right + 1 ||
            childRect.left < boxRect.left - 1 ||
            childRect.right > boxRect.right + 1
          ) {
            issues.push(
              `relink ${child === name ? 'filename' : 'picker'} escapes right=${childRect.right.toFixed(1)} boxRight=${boxRect.right.toFixed(1)}`
            );
          }
        }
        if (rectOf(pick).height < 43.5) {
          issues.push(`relink picker too small: ${rectOf(pick).height}`);
        }
        if (narrowText) {
          for (const child of [name, pick]) {
            if (
              child.scrollWidth > child.clientWidth + 1 ||
              child.scrollHeight > child.clientHeight + 1
            ) {
              issues.push(
                `relink text clips: ${child.className} sw=${child.scrollWidth} cw=${child.clientWidth} sh=${child.scrollHeight} ch=${child.clientHeight}`
              );
            }
          }
          if (getComputedStyle(name).whiteSpace === 'nowrap') {
            issues.push('relink filename stays nowrap at 16em');
          }
        }
      }
    }

    return {
      issues: [...new Set(issues)].slice(0, 25),
      ...scan.pageOverflow(),
    };
  });

  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const CAPTURE_DEVICE_LABEL =
  'USB_CAMERA_UNBROKEN_DEVICE_LABEL_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_2026';
const CAPTURE_ERROR_NAME =
  'UNBROKEN_CAMERA_FAILURE_TOKEN_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/**
 * Audit the Capture Deck with real camera labels that have no spaces and a
 * camera start failure whose error name is also unbroken.
 *
 * Before this fix the Input and Angle labels, the nowrap angle buttons and the
 * camera error line widened the deck to ~1097px on phones and the Settings
 * pane to 533px inside a 237px desktop column. The fixture mocks mediaDevices
 * before boot, so both states run through the real component path in
 * production and development builds.
 */
const expectCaptureDeckDeviceLabelsFit = async (
  page: Page,
  options: { zoom: boolean; coarse: boolean; columns: 1 | 3; live?: boolean }
) => {
  await page.addInitScript(
    ({ label, errorName, live }) => {
      const md = navigator.mediaDevices as any;
      if (!md) return;
      md.enumerateDevices = async () =>
        [1, 2, 3].map((n) => ({
          deviceId: `cam-${n}`,
          kind: 'videoinput',
          label: `${n}_${label}`,
          groupId: 'g1',
          toJSON() {
            return this;
          },
        }));
      md.getUserMedia = async () => {
        if (!live) throw new DOMException('probe denial', errorName);
        // A real canvas stream gives the viewfinder decodable frames, and the
        // track reports the geometry a 1080p60 camera returns.
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#10b981';
          ctx.fillRect(0, 0, 320, 180);
        }
        const stream = canvas.captureStream(5);
        const track = stream.getVideoTracks()[0];
        track.getSettings = () =>
          ({
            deviceId: 'cam-1',
            width: 1920,
            height: 1080,
            frameRate: 60,
          }) as any;
        return stream;
      };
      md.addEventListener = () => {};
      md.removeEventListener = () => {};
    },
    { label: CAPTURE_DEVICE_LABEL, errorName: CAPTURE_ERROR_NAME, live: !!options.live }
  );

  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  if (options.zoom) {
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');
  }
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  await settle();
  for (let index = 0; index < 24; index += 1) {
    const collapsed = page.locator(
      '.cinema-shell button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed.first().evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(50);
  }
  await expect(page.locator('.capture-deck')).toBeVisible();
  await expect(
    page.locator('.capture-field-label').filter({ hasText: 'Input ·' })
  ).toContainText(CAPTURE_DEVICE_LABEL);
  await expect(page.locator('.capture-angle')).toHaveCount(3);

  const measure = (phase: string) =>
    page.evaluate(
      ({ stage, label, errorName }) => {
        const scan = (window as any).__labLayoutScanner;
        if (!scan) throw new Error('layout scanner not installed');
        const rectOf = scan.box;
        const labelOf = (el: Element) => scan.label(el, 44);
        const issues: string[] = [];
        const deck = document.querySelector('.capture-deck') as HTMLElement;
        const main = document.querySelector('.cinema-main') as HTMLElement;
        const row = deck.querySelector('.capture-deck-row') as HTMLElement;
        const settings = deck.querySelector('.capture-settings') as HTMLElement;
        const rail = deck.querySelector('.capture-angle-rail') as HTMLElement;
        const deckBox = rectOf(deck);
        const settingsBox = rectOf(settings);
        const rowColumns = getComputedStyle(row)
          .gridTemplateColumns.trim()
          .split(/\s+/)
          .filter(Boolean).length;
        if (deck.scrollWidth > deck.clientWidth + 1) {
          issues.push(
            `deck overflow sw=${deck.scrollWidth} cw=${deck.clientWidth}`
          );
        }
        if (main.scrollWidth > main.clientWidth + 1) {
          issues.push(
            `main overflow sw=${main.scrollWidth} cw=${main.clientWidth}`
          );
        }
        for (const [name, node] of [
          ['settings', settings],
          ['deck row', row],
        ] as Array<[string, HTMLElement]>) {
          if (node.scrollWidth > node.clientWidth + 1) {
            issues.push(
              `${name} overflow sw=${node.scrollWidth} cw=${node.clientWidth}`
            );
          }
          const box = rectOf(node);
          if (box.left < deckBox.left - 1 || box.right > deckBox.right + 1) {
            issues.push(`${name} escapes deck`);
          }
        }
        for (const selector of [
          '.capture-field',
          '.capture-field-label',
          '.capture-detail',
          '.capture-angle-rail',
          '.capture-angles',
          '.capture-toggles',
          '.capture-tray',
          '.camera-error',
          '.camera-warning',
        ]) {
          for (const el of [...deck.querySelectorAll(selector)]) {
            const node = el as HTMLElement;
            // The angle rail scrolls sideways between cameras by design; each
            // button inside it must fit the rail width on its own.
            const scrollable =
              getComputedStyle(node).overflowX === 'auto' ||
              getComputedStyle(node).overflowX === 'scroll';
            if (
              !scrollable &&
              !el.matches('input, select') &&
              node.scrollWidth > node.clientWidth + 1
            ) {
              issues.push(
                `${selector} overflow sw=${node.scrollWidth} cw=${node.clientWidth} ${labelOf(el)}`
              );
            }
            const box = rectOf(el);
            if (box.left < deckBox.left - 2 || box.right > deckBox.right + 2) {
              issues.push(
                `${selector} escapes deck left=${box.left.toFixed(1)} right=${box.right.toFixed(1)} deck=${deckBox.left.toFixed(1)}-${deckBox.right.toFixed(1)} ${labelOf(el)}`
              );
            }
          }
        }
        for (const field of [...deck.querySelectorAll('.capture-field')]) {
          const fieldBox = rectOf(field);
          if (
            fieldBox.left < settingsBox.left - 1 ||
            fieldBox.right > settingsBox.right + 1
          ) {
            issues.push(`capture field escapes settings ${labelOf(field)}`);
          }
        }
        const fieldLabels = [
          ...deck.querySelectorAll('.capture-field-label'),
        ].map((el) => {
          const node = el as HTMLElement;
          const box = rectOf(el);
          const text = (node.textContent ?? '').trim();
          if (getComputedStyle(node).whiteSpace === 'nowrap') {
            issues.push(`capture label is nowrap ${labelOf(el)}`);
          }
          if (
            box.left < settingsBox.left - 1 ||
            box.right > settingsBox.right + 1
          ) {
            issues.push(`capture label escapes settings ${labelOf(el)}`);
          }
          // A long unbroken camera name used to fill 7 rows (161px) here at
          // 320px / 200% text. The label must stay within two rows and keep the
          // full name in its title.
          const style = getComputedStyle(node);
          const lineHeight = parseFloat(style.lineHeight);
          const lines =
            Number.isFinite(lineHeight) && lineHeight > 0
              ? Math.round(box.height / lineHeight)
              : 0;
          if (lines < 1 || lines > 2) {
            issues.push(
              `capture label lines=${lines} expected 1..2 ${labelOf(el)}`
            );
          }
          if (node.scrollWidth > node.clientWidth + 1) {
            issues.push(
              `capture label overflow sw=${node.scrollWidth} cw=${node.clientWidth} ${labelOf(el)}`
            );
          }
          if (node.getAttribute('title') !== text) {
            issues.push(`capture label title mismatch ${labelOf(el)}`);
          }
          if (
            (text.startsWith('Input ·') || text.startsWith('Angle ·')) &&
            !(node.getAttribute('title') ?? '').includes(label)
          ) {
            issues.push(`capture label title missing device name ${labelOf(el)}`);
          }
          return { text };
        });
        const angles = [...deck.querySelectorAll('.capture-angle')].map(
          (el) => {
            const node = el as HTMLElement;
            const box = rectOf(node);
            if (box.width > rail.clientWidth + 1) {
              issues.push(
                `angle button wider than rail w=${box.width.toFixed(1)} rail=${rail.clientWidth} ${labelOf(el)}`
              );
            }
            if (
              node.scrollWidth > node.clientWidth + 1 ||
              node.scrollHeight > node.clientHeight + 1
            ) {
              issues.push(
                `angle button clips text sw=${node.scrollWidth} cw=${node.clientWidth} sh=${node.scrollHeight} ch=${node.clientHeight} ${labelOf(el)}`
              );
            }
            if (box.height < 43.5) {
              issues.push(
                `angle button too short h=${box.height.toFixed(1)}`
              );
            }
            if (getComputedStyle(node).whiteSpace === 'nowrap') {
              issues.push(`angle button is nowrap ${labelOf(el)}`);
            }
            // A full rail-width button wraps the label in a few lines. Flex
            // shrink once collapsed three cameras into one-character-wide
            // lines ~1700px tall on a 320px phone and ~236px tall on desktop.
            const textSpan = node.querySelector(
              'span:last-child'
            ) as HTMLElement | null;
            const lineHeight = textSpan
              ? parseFloat(getComputedStyle(textSpan).lineHeight)
              : NaN;
            const lines =
              textSpan && Number.isFinite(lineHeight) && lineHeight > 0
                ? Math.round(textSpan.clientHeight / lineHeight)
                : 0;
            if (lines < 1 || lines > 8) {
              issues.push(
                `angle button lines=${lines} expected 1..8 ${labelOf(el)}`
              );
            }
            return {
              text: (node.textContent ?? '').trim(),
            };
          }
        );
        const inputLabel = fieldLabels.find((entry) =>
          entry.text.startsWith('Input ·')
        );
        if (!inputLabel || !inputLabel.text.includes(label)) {
          issues.push('missing input device label');
        }
        const angleLabel = fieldLabels.find((entry) =>
          entry.text.startsWith('Angle ·')
        );
        if (!angleLabel || !angleLabel.text.includes(label)) {
          issues.push('missing angle device label');
        }
        if (angles.length !== 3) {
          issues.push(`angle buttons=${angles.length}`);
        }
        for (const [index, angle] of angles.entries()) {
          if (!angle.text.includes(`${index + 1}_${label}`)) {
            issues.push(`angle ${index + 1} label missing device name`);
          }
        }
        const section = deck.closest('section') as HTMLElement | null;
        const status = [...(section?.children ?? [])].find((el) =>
          el.classList.contains('capture-detail')
        ) as HTMLElement | undefined;
        if (stage !== 'live') {
          if (status?.classList.contains('capture-detail-live')) {
            issues.push('non-live status uses the live clamp');
          }
          if (status && status.scrollHeight > status.clientHeight + 1) {
            issues.push(
              `non-live status clipped sh=${status.scrollHeight} ch=${status.clientHeight}`
            );
          }
        }
        if (stage === 'live') {
          const statusText = (status?.textContent ?? '').trim();
          if (
            !status ||
            !statusText.includes(label) ||
            !statusText.includes('1920×1080 @ 60fps')
          ) {
            issues.push(`missing live status text ${statusText.slice(0, 40)}`);
          } else {
            const style = getComputedStyle(status);
            const lineHeight = parseFloat(style.lineHeight);
            const lines =
              Number.isFinite(lineHeight) && lineHeight > 0
                ? Math.round(status.clientHeight / lineHeight)
                : 0;
            if (lines < 1 || lines > 2) {
              issues.push(`live status lines=${lines} expected 1..2`);
            }
            if (status.scrollWidth > status.clientWidth + 1) {
              issues.push(
                `live status overflow sw=${status.scrollWidth} cw=${status.clientWidth}`
              );
            }
            if (!(status.getAttribute('title') ?? '').includes(label)) {
              issues.push('live status title missing full device name');
            }
          }
          const head = document.querySelector('.monitor-head') as HTMLElement;
          const headBox = rectOf(head);
          for (const badge of [
            ...document.querySelectorAll('.monitor-head .monitor-badge'),
          ]) {
            const node = badge as HTMLElement;
            const box = rectOf(node);
            if (box.left < headBox.left - 1 || box.right > headBox.right + 1) {
              issues.push(
                `monitor badge escapes head l=${box.left.toFixed(1)} r=${box.right.toFixed(1)} head=${headBox.left.toFixed(1)}-${headBox.right.toFixed(1)} ${labelOf(node, 24)}`
              );
            }
            if (node.scrollWidth > node.clientWidth + 1) {
              issues.push(
                `monitor badge overflow sw=${node.scrollWidth} cw=${node.clientWidth}`
              );
            }
          }
          const badges = document.querySelector(
            '.monitor-badges'
          ) as HTMLElement | null;
          if (badges && badges.scrollWidth > badges.clientWidth + 1) {
            issues.push(
              `monitor badges overflow sw=${badges.scrollWidth} cw=${badges.clientWidth}`
            );
          }
        }
        const error = deck.querySelector('.camera-error') as HTMLElement | null;
        if (stage === 'failed') {
          if (!error?.textContent?.includes(errorName)) {
            issues.push('missing camera error text');
          }
        } else if (error && (error.textContent ?? '').includes(errorName)) {
          issues.push('camera error shown before start');
        }
        return {
          issues: [...new Set(issues)].slice(0, 30),
          rowColumns,
          coarse: scan.coarse(),
          ...scan.pageOverflow(),
        };
      },
      { stage: phase, label: CAPTURE_DEVICE_LABEL, errorName: CAPTURE_ERROR_NAME }
    );

  const idle = await measure('idle');
  expect(idle.issues).toEqual([]);
  expect(idle.rowColumns, 'idle Capture Deck columns').toBe(options.columns);
  expect(idle.coarse).toBe(options.coarse);
  expect(idle.shellScrollWidth).toBeLessThanOrEqual(idle.shellClientWidth + 1);
  expect(idle.docScrollWidth).toBeLessThanOrEqual(idle.viewportWidth + 1);

  const start = page.locator('.capture-shutter[aria-label="Start camera"]');
  await expect(start).toBeEnabled();
  await start.evaluate((el: HTMLButtonElement) => el.click());

  if (options.live) {
    await expect(
      page.locator('.capture-shutter[aria-label="Stop camera"]')
    ).toHaveCount(1);
    await expect(
      page.locator('p.capture-detail', { hasText: '1920×1080 @ 60fps' })
    ).toContainText(CAPTURE_DEVICE_LABEL);
    await settle();

    const live = await measure('live');
    expect(live.issues).toEqual([]);
    expect(live.rowColumns, 'live Capture Deck columns').toBe(options.columns);
    expect(live.shellScrollWidth).toBeLessThanOrEqual(
      live.shellClientWidth + 1
    );
    expect(live.docScrollWidth).toBeLessThanOrEqual(live.viewportWidth + 1);
    return;
  }

  await expect(page.locator('.capture-deck .camera-error')).toContainText(
    `Camera could not start (${CAPTURE_ERROR_NAME}).`
  );
  await settle();

  const failed = await measure('failed');
  expect(failed.issues).toEqual([]);
  expect(failed.rowColumns, 'failed Capture Deck columns').toBe(
    options.columns
  );
  expect(failed.shellScrollWidth).toBeLessThanOrEqual(
    failed.shellClientWidth + 1
  );
  expect(failed.docScrollWidth).toBeLessThanOrEqual(failed.viewportWidth + 1);
};

/**
 * Audit populated Photo Studio, Director's Coach, Audio Overlay and failed
 * concept prompt cards at normal or 200% text.
 *
 * A long audio-bed filename with no spaces used to grow the Photo Studio grid
 * to 410px inside a 224px phone card and a 254px normal desktop card; the
 * Audio Overlay bed name also clipped behind an ellipsis. Both names must wrap
 * inside their cards, the Photo Studio action grid must stack at 16em, busy
 * labels must stay inside their buttons, and every card must stay in the shell.
 */
const expectPopulatedMediaCardsFit = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  if (options.zoom) {
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');
  }
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  await settle();

  for (let index = 0; index < 24; index += 1) {
    const collapsed = page.locator(
      '.cinema-shell button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed.first().evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(60);
  }
  await expect(page.locator('.photo-studio')).toBeVisible();

  await page.evaluate(({ url, wide }) => {
    const host = document.querySelector('app-image-video-lab');
    const component = (window as any).ng?.getComponent?.(host);
    if (!component) throw new Error('Lab component not found');
    component.photoSource.set(url);
    component.enhancedPhotoUrl.set(url);
    component.cutoutPhotoUrl.set(url);
    component.imagePrompt.set(
      'A_very_long_unbroken_concept_prompt_token_without_spaces_that_must_not_widen_the_Neural_Assets_card_2026'
    );
    component.generatedImageUrl.set(wide);
    component.failedImagePrompt.set(
      'A very long failed concept prompt describing a rainy neon skyline with reflections on wet asphalt, anamorphic lens flares, drifting smoke and a slow crane move over the harbour at midnight https://smuve.live/generated/very_long_unbroken_failed_prompt_token_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    );
    component.coachReport.set({
      headline: 'Tighten the middle act before export',
      narration:
        'The cut opens well, but the middle act now has more than twice as many shots as the opening, which slows the chorus. Move the harbour wide earlier, trim the two repeated close-ups and keep the bridge for the final lift so the story lands on the beat.',
      nextAction:
        'Set the beach wide as the act-two opener, cut the lane into scenes, then export part one.',
      steps: [],
    });
    component.aiQuota.set({
      image: { used: 12, limit: 20, remaining: 8, resetsAt: null },
      video: { used: 3, limit: 5, remaining: 2, resetsAt: null },
    });
    component.videoEngine.audioOverlay.set({
      name: 'a_very_long_music_bed_filename_that_runs_on_and_on_2026.wav',
      url: 'blob:probe',
      duration: 183,
      buffer: null,
    });
    component.audioOverlayError.set(
      'The browser could not decode this audio file. Choose an MP3, WAV or M4A file under 30 MB.'
    );
  }, { url: TINY_CAPTURE_PNG, wide: WIDE_CAPTURE_SVG });
  await settle();

  const measure = () =>
    page.evaluate(() => {
      const scan = (window as any).__labLayoutScanner;
      if (!scan) throw new Error('layout scanner not installed');
      const titles = [
        'Photo Studio',
        "Director's Coach",
        'Audio Overlay',
        'Concept Prompt',
      ];
      const rectOf = scan.box;
      const narrowText = matchMedia('(max-width: 16em)').matches;
      const issues: string[] = [];
      const findCard = (title: string) => {
        const label = [...document.querySelectorAll('span')].find(
          (el) => (el.textContent ?? '').trim() === title
        );
        return label?.closest('.rounded-xl') as HTMLElement | null;
      };
      for (const title of titles) {
        const card = findCard(title);
        if (!card) {
          issues.push(`missing card ${title}`);
          continue;
        }
        const box = rectOf(card);
        if (card.scrollWidth > card.clientWidth + 1) {
          issues.push(
            `${title} overflow sw=${card.scrollWidth} cw=${card.clientWidth}`
          );
        }
        issues.push(
          ...scan.scanChildren(card, {
            name: title,
            boundary: card,
            vertical: true,
            overflow: false,
            nowrap: false,
            targets:
              'button, select, input[type="text"], input[type="range"], input[type="file"], label',
          })
        );
      }

      const photoStudio = findCard('Photo Studio');
      const photoActions = photoStudio?.querySelector('.photo-actions');
      const photoImages = [...(photoStudio?.querySelectorAll('img') ?? [])];
      const talkingHead = photoStudio?.querySelector('.photo-talking-head-name');
      const audioName = document.querySelector(
        '.audio-overlay-name'
      ) as HTMLElement | null;
      if (!photoStudio || !photoActions || !talkingHead || !audioName) {
        issues.push('missing photo or audio state');
      } else {
        if (photoImages.length !== 3) {
          issues.push(`photo images=${photoImages.length}`);
        }
        const columns = getComputedStyle(photoActions)
          .gridTemplateColumns.trim()
          .split(/\s+/)
          .filter(Boolean).length;
        const expectedColumns = narrowText ? 1 : 2;
        if (columns !== expectedColumns) {
          issues.push(
            `photo action columns=${columns} expected=${expectedColumns}`
          );
        }
        for (const [label, el] of [
          ['talking head name', talkingHead],
          ['audio overlay name', audioName],
        ] as Array<[string, Element]>) {
          const node = el as HTMLElement;
          if (
            getComputedStyle(node).whiteSpace === 'nowrap' ||
            node.scrollWidth > node.clientWidth + 1 ||
            node.scrollHeight > node.clientHeight + 1
          ) {
            issues.push(
              `${label} clips sw=${node.scrollWidth} cw=${node.clientWidth} sh=${node.scrollHeight} ch=${node.clientHeight}`
            );
          }
        }
        if (!(talkingHead.textContent ?? '').includes('2026.wav')) {
          issues.push('talking head name missing');
        }
      }

      const pageText = document.body.textContent ?? '';
      for (const [label, text] of [
        ['coach report', 'Tighten the middle act before export'],
        ['coach narration', 'Move the harbour wide earlier'],
        ['AI budget', 'AI budget today'],
        ['failed prompt', 'rainy neon skyline'],
        ['audio error', 'could not decode this audio file'],
      ] as Array<[string, string]>) {
        if (!pageText.includes(text)) issues.push(`missing rendered ${label}`);
      }

      return {
        issues: [...new Set(issues)].slice(0, 30),
        ...scan.pageOverflow(),
      };
    });

  const normal = await measure();
  expect(normal.issues).toEqual([]);
  expect(normal.shellScrollWidth).toBeLessThanOrEqual(
    normal.shellClientWidth + 1
  );
  expect(normal.docScrollWidth).toBeLessThanOrEqual(normal.viewportWidth + 1);

  for (const busy of ['enhance', 'cutout', 'lip'] as const) {
    await page.evaluate((state) => {
      const component = (window as any).ng.getComponent(
        document.querySelector('app-image-video-lab')
      );
      component.photoBusy.set(state);
    }, busy);
    await settle();
    const busyLayout = await measure();
    expect(busyLayout.issues, `Photo Studio busy=${busy}`).toEqual([]);
  }
};

/**
 * Audit a live Broadcast Kit at 200% text and on a touch phone.
 *
 * Before this fix, the on-air relay strip spilled 35px past the Broadcast
 * console at 320px/200% text, the live chat input squeezed to 40.4px beside
 * SEND, long viewer chips hid their health metrics and POOR flag behind an
 * ellipsis, and the chat controls stayed 37.6px tall on a coarse pointer.
 * The live state needs the dev bundle because it seeds component signals with
 * window.ng.getComponent; it is not part of the production smoke run.
 */
const expectPopulatedLiveBroadcastFits = async (
  page: Page,
  options: { zoom: boolean; coarse: boolean }
) => {
  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  if (options.zoom) {
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');
  }
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  const openSections = async () => {
    for (let index = 0; index < 24; index += 1) {
      const collapsed = page.locator(
        '.cinema-shell button.section-toggle[aria-expanded="false"]'
      );
      if ((await collapsed.count()) === 0) break;
      await collapsed.first().evaluate((el: HTMLElement) => el.click());
      await page.waitForTimeout(60);
    }
  };
  await settle();
  await openSections();
  await page.evaluate(() => {
    const component = (window as any).ng?.getComponent?.(
      document.querySelector('app-image-video-lab')
    );
    if (!component) throw new Error('Lab component not found');
    component.selectProductionMode('stream');
  });
  await page.waitForTimeout(150);
  await openSections();
  await page.evaluate(() => {
    const component = (window as any).ng.getComponent(
      document.querySelector('app-image-video-lab')
    );
    (component.liveStream as any).hostingToken.set('tok-live-1');
    component.liveStream.currentStream.set({
      id: 1,
      shareToken: 'tok-live-1',
      hostId: 'host-1',
      hostDisplayName: 'Host',
      platform: 'smuve',
      gameId: null,
      lobbyId: null,
      payload: null,
      active: true,
      startedAt: '2026-12-27T09:00:00.000Z',
      endedAt: null,
      viewerJoins: 42,
      shareUrl:
        'https://smuve.live/watch/tok-live-1-very-long-broadcast-share-link-with-extra-parameters?source=lab&destination=relay',
    });
  });
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    const component = (window as any).ng.getComponent(
      document.querySelector('app-image-video-lab')
    );
    component.liveVideo.turnHealth.set({
      configured: true,
      managed: true,
      available: true,
      source: 'cloudflare',
    });
    component.liveVideo.viewerConnections.set([
      {
        socketId: 's1',
        name: 'Viewer With A Very Long Display Name From The Chat',
        state: 'relay',
        rttMs: 450,
        kbps: 320,
      },
      {
        socketId: 's2',
        name: 'Direct Fan',
        state: 'direct',
        rttMs: 84,
        kbps: 1800,
      },
    ]);
    component.liveVideo.viewerTransportUp.set(true);
    (component.liveVideo as any).chatRoleActive.set(true);
    component.liveVideo.chatMessages.set([
      {
        id: 'msg-1',
        fromUserId: 'u1',
        fromUserName: 'HostWithAnExtremelyLongDisplayName',
        message:
          'Welcome everyone to the live harbour broadcast — drop your questions in chat and we will answer them on the next beat.',
        timestamp: 0,
      },
      {
        id: 'msg-2',
        fromUserId: 'u2',
        fromUserName: 'Direct Fan',
        message:
          'https://smuve.live/watch/tok_live_stream_2026_very_long_unbroken_share_token_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789?source=lab',
        timestamp: 1,
      },
    ]);
  });
  await page.waitForTimeout(120);
  await openSections();
  await settle();

  await expect(page.locator('.broadcast-console')).toContainText('ON AIR');
  const hostAlert = page.locator('.broadcast-console p[role="alert"]');
  await expect(hostAlert).toContainText('NO CAMERA OR MIC');
  await expect(hostAlert).toContainText('Retry Camera');
  await expect(page.locator('app-live-relay-strip .relay-chip')).toHaveCount(2);
  await expect(page.locator('.live-chat-line')).toHaveCount(2);
  await expect(page.locator('.live-chat input')).toBeEnabled();

  const layout = await page.evaluate((expectZoom) => {
    const scan = (window as any).__labLayoutScanner;
    if (!scan) throw new Error('layout scanner not installed');
    const issues: string[] = [];
    const consoleEl = document.querySelector(
      '.broadcast-console'
    ) as HTMLElement | null;
    if (!consoleEl) {
      return { issues: ['missing Broadcast Kit'], coarse: false };
    }
    const rectOf = scan.box;
    const labelOf = (el: Element) => scan.label(el, 34);
    const coarse = scan.coarse();
    const consoleBox = rectOf(consoleEl);
    if (consoleEl.scrollWidth > consoleEl.clientWidth + 1) {
      issues.push(
        `Broadcast Kit overflow sw=${consoleEl.scrollWidth} cw=${consoleEl.clientWidth}`
      );
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1) {
      issues.push('page horizontal overflow');
    }

    issues.push(
      ...scan.scanChildren(consoleEl, {
        boundary: consoleEl,
        overflow: false,
        targets: 'button, a[href], input, select, textarea',
        buttonText: false,
      })
    );

    const strip = consoleEl.querySelector(
      'app-live-relay-strip .relay-strip'
    ) as HTMLElement | null;
    if (!strip) {
      issues.push('missing relay strip');
    } else {
      const stripBox = rectOf(strip);
      if (strip.scrollWidth > strip.clientWidth + 1) {
        issues.push(
          `relay strip overflow sw=${strip.scrollWidth} cw=${strip.clientWidth}`
        );
      }
      const rows = [...strip.querySelectorAll('.relay-row')];
      if (rows.length !== 4) issues.push(`relay rows=${rows.length}`);
      for (const row of rows) {
        const rect = rectOf(row);
        const node = row as HTMLElement;
        if (
          rect.left < stripBox.left - 1 ||
          rect.right > stripBox.right + 1
        ) {
          issues.push(
            `relay row escapes left=${rect.left.toFixed(1)} right=${rect.right.toFixed(1)} strip=${stripBox.left.toFixed(1)}-${stripBox.right.toFixed(1)}`
          );
        }
        if (node.scrollWidth > node.clientWidth + 1) {
          issues.push(
            `relay row overflow sw=${node.scrollWidth} cw=${node.clientWidth}`
          );
        }
      }
      const chips = [...strip.querySelectorAll('.relay-chip')] as HTMLElement[];
      if (chips.length !== 2) issues.push(`relay chips=${chips.length}`);
      for (const chip of chips) {
        const rect = rectOf(chip);
        if (rect.left < stripBox.left - 1 || rect.right > stripBox.right + 1) {
          issues.push(
            `relay chip escapes left=${rect.left.toFixed(1)} right=${rect.right.toFixed(1)}`
          );
        }
        if (chip.scrollWidth > chip.clientWidth + 1) {
          issues.push(
            `relay chip overflow sw=${chip.scrollWidth} cw=${chip.clientWidth}`
          );
        }
        for (const part of [
          ...chip.querySelectorAll('.relay-metric, .relay-flag'),
        ]) {
          const partRect = rectOf(part);
          if (
            partRect.left < rect.left - 1 ||
            partRect.right > rect.right + 1
          ) {
            issues.push(
              `${String(part.className).split(' ')[0]} escapes chip right=${partRect.right.toFixed(1)} chip=${rect.right.toFixed(1)}`
            );
          }
        }
      }
      const relayText = strip.innerText.replace(/\s+/g, ' ').toUpperCase();
      for (const expectedText of [
        '1 DIRECT',
        '1 RELAY',
        '1 POOR',
        '450 MS · 320 KBPS',
        'VIEWER WITH A VERY LONG DISPLAY NAME',
      ]) {
        if (!relayText.includes(expectedText)) {
          issues.push(`relay text missing ${expectedText}`);
        }
      }
    }

    const chat = consoleEl.querySelector('.live-chat') as HTMLElement | null;
    if (!chat) {
      issues.push('missing live chat');
    } else {
      const chatBox = rectOf(chat);
      if (chat.scrollWidth > chat.clientWidth + 1) {
        issues.push(
          `live chat overflow sw=${chat.scrollWidth} cw=${chat.clientWidth}`
        );
      }
      const input = chat.querySelector('input') as HTMLInputElement | null;
      const button = chat.querySelector('button') as HTMLButtonElement | null;
      if (!input || !button) {
        issues.push('missing live chat composer');
      } else {
        const inputRect = rectOf(input);
        const buttonRect = rectOf(button);
        if (inputRect.width < 80) {
          issues.push(`live chat input squeezed to ${inputRect.width.toFixed(1)}`);
        }
        for (const [label, rect] of [
          ['live chat input', inputRect],
          ['live chat button', buttonRect],
        ] as Array<[string, DOMRect]>) {
          if (
            rect.left < chatBox.left - 1 ||
            rect.right > chatBox.right + 1
          ) {
            issues.push(
              `${label} escapes left=${rect.left.toFixed(1)} right=${rect.right.toFixed(1)} chat=${chatBox.left.toFixed(1)}-${chatBox.right.toFixed(1)}`
            );
          }
        }
        if (coarse) {
          const fontSize = parseFloat(getComputedStyle(input).fontSize);
          const minFont = expectZoom ? 22 : 16;
          if (fontSize < minFont - 0.5) {
            issues.push(
              `live chat input font=${fontSize}px expected>=${minFont}px`
            );
          }
        }
      }
      const lines = [...chat.querySelectorAll('.live-chat-line')];
      if (lines.length !== 2) issues.push(`live chat lines=${lines.length}`);
      for (const line of lines) {
        const lineRect = rectOf(line);
        const lineNode = line as HTMLElement;
        if (lineNode.scrollWidth > lineNode.clientWidth + 1) {
          issues.push(
            `live chat line overflow sw=${lineNode.scrollWidth} cw=${lineNode.clientWidth}`
          );
        }
        if (
          lineRect.left < chatBox.left - 1 ||
          lineRect.right > chatBox.right + 1
        ) {
          issues.push('live chat line escapes chat');
        }
        const strong = line.querySelector('strong') as HTMLElement;
        const message = line.querySelector('span') as HTMLElement;
        if (!strong || !message) {
          issues.push('missing live chat name or message');
          continue;
        }
        for (const [label, el] of [
          ['live chat name', strong],
          ['live chat message', message],
        ] as Array<[string, HTMLElement]>) {
          const rect = rectOf(el);
          if (rect.left < chatBox.left - 1 || rect.right > chatBox.right + 1) {
            issues.push(`${label} escapes chat`);
          }
          if (el.scrollWidth > el.clientWidth + 1) {
            issues.push(
              `${label} clips sw=${el.scrollWidth} cw=${el.clientWidth}`
            );
          }
          if (getComputedStyle(el).whiteSpace === 'nowrap') {
            issues.push(`${label} is nowrap`);
          }
        }
        if (rectOf(message).width < 80) {
          issues.push(
            `live chat message squeezed to ${rectOf(message).width.toFixed(1)}`
          );
        }
      }
      const chatText = chat.innerText;
      for (const expectedText of [
        'HostWithAnExtremelyLongDisplayName',
        'Welcome everyone to the live harbour broadcast',
        'https://smuve.live/watch/tok_live_stream_2026_very_long_unbroken',
      ]) {
        if (!chatText.includes(expectedText)) {
          issues.push(`chat text missing ${expectedText}`);
        }
      }
    }
    return { issues: [...new Set(issues)].slice(0, 30), coarse };
  }, options.zoom);
  expect(layout.coarse).toBe(options.coarse);
  expect(layout.issues).toEqual([]);

  const measurePlaceholder = () =>
    page.evaluate(() => {
      const input = document.querySelector(
        '.live-chat input'
      ) as HTMLInputElement | null;
      const chat = document.querySelector('.live-chat') as HTMLElement | null;
      if (!input || !chat) {
        return { text: '', width: 0, contentWidth: 0, disabled: false };
      }
      const style = getComputedStyle(input);
      const hint = document.createElement('span');
      hint.textContent = input.placeholder;
      hint.style.position = 'absolute';
      hint.style.visibility = 'hidden';
      hint.style.whiteSpace = 'pre';
      hint.style.fontFamily = style.fontFamily;
      hint.style.fontSize = style.fontSize;
      hint.style.fontWeight = style.fontWeight;
      hint.style.fontStyle = style.fontStyle;
      hint.style.letterSpacing = style.letterSpacing;
      hint.style.wordSpacing = style.wordSpacing;
      hint.style.textTransform = style.textTransform;
      chat.appendChild(hint);
      const width = hint.getBoundingClientRect().width;
      hint.remove();
      return {
        text: input.placeholder,
        width,
        contentWidth:
          input.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
        disabled: input.disabled,
      };
    });

  const enabledHint = await measurePlaceholder();
  expect(enabledHint.disabled).toBe(false);
  expect(enabledHint.text).toBe('Message');
  expect(enabledHint.width).toBeLessThanOrEqual(enabledHint.contentWidth + 0.5);

  await page.evaluate(() => {
    const component = (window as any).ng.getComponent(
      document.querySelector('app-image-video-lab')
    );
    component.liveVideo.viewerTransportUp.set(false);
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  const offlineHint = await measurePlaceholder();
  expect(offlineHint.disabled).toBe(true);
  expect(offlineHint.text).toBe('Offline');
  expect(offlineHint.width).toBeLessThanOrEqual(
    offlineHint.contentWidth + 0.5
  );
};

/**
 * Audit the Director Console with long unbroken direction text.
 *
 * Before this fix, a long unbroken typed command widened the command exchange
 * and console to 659px inside the 254px desktop sidebar, auto-direct progress
 * and a voice transcript spilled out of their rows, and the STRUCTURE ACTS
 * button let its label escape the button border at 320px/200% text.
 */
const expectDirectorLongTextFits = async (
  page: Page,
  options: { zoom: boolean; coarse: boolean }
) => {
  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  if (options.zoom) {
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');
  }
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  await settle();
  for (let index = 0; index < 24; index += 1) {
    const collapsed = page.locator(
      '.cinema-shell button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed.first().evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(60);
  }
  await page.evaluate(() => {
    const component = (window as any).ng?.getComponent?.(
      document.querySelector('app-image-video-lab')
    );
    if (!component) throw new Error('Lab component not found');
    component.autoDirectProgress.set({
      label:
        'RENDERING SHOT 12 OF 24 WITH A VERY LONG UNBROKEN PROGRESS_LABEL_WITHOUT_SPACES_2026',
      done: 12,
      total: 24,
    });
    component.voiceTranscript.set(
      'Heard a very long unbroken transcript token: SUPERLONGUNBROKENVOICETRANSCRIPTWITHOUTSPACES2026ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    );
  });
  await settle();

  const consoleEl = page.locator('.director-console');
  const command = consoleEl.locator('input[aria-label="Cinema command"]');
  await command.fill(
    'https://smuve.live/watch/tok_live_stream_2026_very_long_unbroken_command_without_spaces_ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  );
  await command.press('Enter');
  await expect(consoleEl).toContainText('END AFTER THIS SHOT');
  await expect(consoleEl.locator('.command-exchange')).toContainText('Heard');
  await expect(consoleEl.locator('.command-exchange')).toContainText(
    'tok_live_stream_2026_very_long_unbroken_command_without_spaces'
  );
  await expect(consoleEl).toContainText('Heard ·');

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    if (!scan) throw new Error('layout scanner not installed');
    const issues: string[] = [];
    const root = document.querySelector(
      '.director-console'
    ) as HTMLElement | null;
    if (!root) return { issues: ['missing Director Console'], coarse: false };
    if (root.scrollWidth > root.clientWidth + 1) {
      issues.push(`root overflow sw=${root.scrollWidth} cw=${root.clientWidth}`);
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1) {
      issues.push('page horizontal overflow');
    }
    issues.push(
      ...scan.scanChildren(root, {
        targets: 'button, select, input, textarea',
      })
    );
    return { issues: [...new Set(issues)].slice(0, 30), coarse: scan.coarse() };
  });
  expect(layout.coarse).toBe(options.coarse);
  expect(layout.issues).toEqual([]);
};

/**
 * Audit the Director Console with a long unbroken directed plan and section
 * effects at normal or 200% text.
 *
 * The model answer used to widen the plan cards and console to ~1200-2500px
 * on 360px touch, 1024px/200% text and desktop because only the 16em block
 * wrapped titles, loglines, editorial notes and plan attribution. The real
 * GENERATE SHOT PLAN and ASSIGN SECTION EFFECTS buttons are pressed against a
 * mocked provider so both cards are filled through their live paths.
 */
const expectDirectorLongPlanFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const planTitle = `PLAN_${'W'.repeat(74)}`;
  const planLogline = `https://smuve.live/plan/${'Q'.repeat(120)}`;
  const editorial = `NOTE_${'N'.repeat(95)}`;
  const shotTitle = `SHOT_${'W'.repeat(66)}`;
  const modelName = `model_${'W'.repeat(65)}`;
  const vfxTitle = `VFX_${'W'.repeat(70)}`;

  await page.route('**/api/ai/**', async (route) => {
    const request = route.request();
    const reply = (payload: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    if (request.method() !== 'POST') return reply({ ok: true });
    let prompt = '';
    try {
      prompt = String(
        (JSON.parse(request.postData() ?? '{}') as { prompt?: string })
          .prompt ?? ''
      );
    } catch {
      return reply({});
    }
    if (prompt.includes('Deliver a shootable shot list')) {
      return reply({
        text: JSON.stringify({
          title: planTitle,
          logline: planLogline,
          editorial: [
            editorial,
            `Second note https://smuve.live/notes/${'E'.repeat(90)}`,
          ],
          shots: [
            {
              title: shotTitle,
              description: `DESC_${'D'.repeat(100)}`,
              size: 'wide',
              bars: 4,
            },
            {
              title: 'Close up',
              description: 'Normal description',
              size: 'close',
              bars: 2,
            },
          ],
        }),
        meta: { model: modelName, attempts: 2, latencyMs: 1234 },
      });
    }
    if (prompt.includes('Assign one special-effects look to each section')) {
      const sections = [...prompt.matchAll(/^\d+\. "([^"]+)" \(/gm)].map(
        (match) => ({
          section: match[1],
          preset: 'neon-pulse',
          intensity: 0.8,
        })
      );
      return reply({ text: JSON.stringify({ title: vfxTitle, sections }) });
    }
    return reply({ ok: true });
  });

  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  if (options.zoom) {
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
  }
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  await settle();
  for (let index = 0; index < 24; index += 1) {
    const collapsed = page.locator(
      '.cinema-shell button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed
      .first()
      .evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(50);
  }

  const host = page.locator('app-image-video-lab');
  const generate = host
    .getByRole('button', { name: /GENERATE SHOT PLAN/i })
    .first();
  await expect(generate).toBeVisible();
  await generate.evaluate((el: HTMLButtonElement) => el.click());
  const planCard = host.locator('.director-console > .director-plan-card');
  await expect(planCard).toBeVisible({ timeout: 15_000 });
  await expect(planCard).toContainText('PLAN_WWWW');
  await expect(planCard).toContainText(modelName);
  const sectionEffects = host
    .getByRole('button', { name: /ASSIGN SECTION EFFECTS/i })
    .first();
  await sectionEffects.evaluate((el: HTMLButtonElement) => el.click());
  const vfxCard = host.locator('.director-section-vfx .director-plan-card');
  await expect(vfxCard).toBeVisible({ timeout: 15_000 });
  await expect(vfxCard).toContainText('VFX_WWWW');
  await settle();

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    if (!scan) throw new Error('layout scanner not installed');
    const issues: string[] = [];
    const consoleEl = document.querySelector(
      '.director-console'
    ) as HTMLElement;
    const consoleBox = scan.box(consoleEl);
    const narrowText = matchMedia('(max-width: 16em)').matches;
    if (consoleEl.scrollWidth > consoleEl.clientWidth + 1) {
      issues.push(
        `console overflow sw=${consoleEl.scrollWidth} cw=${consoleEl.clientWidth}`
      );
    }
    issues.push(
      ...scan.scanChildren(consoleEl, {
        name: 'director',
        boundary: consoleEl,
        overflow: false,
        nowrap: false,
        targets: 'button, select, input, textarea',
      })
    );
    for (const selector of [
      '.director-plan-title',
      '.director-plan-card p',
      '.director-plan-editorial li',
      '.director-plan-meta > *',
    ]) {
      for (const el of [...consoleEl.querySelectorAll(selector)].filter(
        scan.visible
      )) {
        const node = el as HTMLElement;
        if (node.scrollWidth > node.clientWidth + 1) {
          issues.push(
            `${selector} text overflow pw=${node.parentElement?.scrollWidth}/${node.parentElement?.clientWidth} sw=${node.scrollWidth} cw=${node.clientWidth} ${scan.label(node, 30)}`
          );
        }
        const box = scan.box(node);
        if (box.left < consoleBox.left - 1 || box.right > consoleBox.right + 1) {
          issues.push(
            `${selector} escapes console ${scan.label(node, 30)}`
          );
        }
      }
    }
    if (narrowText) {
      for (const el of [
        ...consoleEl.querySelectorAll('.director-plan-shot-title'),
      ].filter(scan.visible)) {
        if (scan.textClipped(el)) {
          issues.push(`shot title clipped ${scan.label(el, 30)}`);
        }
      }
    }
    for (const card of [
      ...consoleEl.querySelectorAll('.director-plan-card'),
    ].filter(scan.visible)) {
      const node = card as HTMLElement;
      if (node.scrollWidth > node.clientWidth + 1) {
        issues.push(
          `card overflow sw=${node.scrollWidth} cw=${node.clientWidth} ${scan.label(node, 30)}`
        );
      }
    }
    return {
      issues: [...new Set(issues)].slice(0, 30),
      planCards: consoleEl.querySelectorAll('.director-plan-card').length,
      ...scan.pageOverflow(),
    };
  });

  expect(layout.issues).toEqual([]);
  expect(layout.planCards).toBe(2);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

/**
 * Audit the provider-answer sidebar surfaces: the AI feedback quote and the
 * AI Special Effects, Vision and Director's Coach cards.
 *
 * An unbroken provider recipe name (60 chars) or description (180 chars), a
 * long coach report, a long frame answer and the full-size canvas frame grab
 * used to widen each card to 840-1076px and push the sidebar past the phone
 * and desktop shell. The real buttons are pressed against a mocked provider
 * so all three cards are tested through their live paths: success replies,
 * a provider outage, malformed 200 replies and a rejected AI VFX call that
 * each take a different fallback branch.
 */
const expectProviderCardsFit = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const recipeName = `Recipe_${'G'.repeat(53)}`;
  const recipeDescription = `Description_${'H'.repeat(168)}`;
  const coach = {
    headline: `Headline_${'D'.repeat(81)}`,
    narration: `Narration_${'E'.repeat(690)}`,
    nextAction: `Next_${'F'.repeat(215)}`,
  };
  const visionAnswer = `Vision answer with an unbroken frame URL https://smuve.live/frames/${'J'.repeat(160)}`;
  const visionError = `VISION_PROVIDER_ERROR_${'K'.repeat(180)}`;
  let providerMode: 'success' | 'outage' | 'malformed' = 'success';
  let malformedCoachReply = 'Coach prose reply without a JSON object.';
  let malformedVfxReply =
    '{"name":"Broken","description":"bad","passes":[{"id":"halftone"';
  let coachReplies = 0;
  let vfxReplies = 0;

  await page.route('**/api/ai/**', async (route) => {
    const request = route.request();
    const reply = (payload: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    if (request.method() !== 'POST') return reply({ ok: true });
    if (providerMode === 'outage') {
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: visionError }),
      });
    }
    const body = request.postData() ?? '';
    if (providerMode === 'malformed') {
      if (request.url().endsWith('/ai/vision')) return reply({});
      if (body.includes('director-teacher')) {
        coachReplies += 1;
        return reply({ text: malformedCoachReply });
      }
      if (body.includes('Design a special-effects recipe')) {
        vfxReplies += 1;
        return reply({ text: malformedVfxReply });
      }
      return reply({});
    }
    if (request.url().endsWith('/ai/vision')) {
      return reply({ text: visionAnswer });
    }
    if (body.includes('director-teacher')) {
      return reply({ text: JSON.stringify(coach) });
    }
    if (body.includes('Design a special-effects recipe')) {
      return reply({
        text: JSON.stringify({
          name: recipeName,
          description: recipeDescription,
          grade: 'none',
          pulseBpm: 120,
          passes: [{ id: 'halftone', intensity: 0.8 }],
        }),
      });
    }
    return reply({ ok: true });
  });

  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  if (options.zoom) {
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');
  }
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  await settle();

  for (let index = 0; index < 24; index += 1) {
    const collapsed = page.locator(
      '.cinema-shell button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed.first().evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(50);
  }
  await expect(page.locator('.ai-vfx-card')).toBeVisible();
  await expect(page.locator('.vision-card')).toBeVisible();
  await expect(page.locator('.coach-card')).toBeVisible();
  const visionAsk = page
    .locator('.vision-card')
    .getByRole('button', { name: 'Ask the Director', exact: true });
  const coachAsk = page
    .locator('.coach-card')
    .getByRole('button', { name: 'Ask the Director', exact: true });
  const generateVfx = page
    .locator('.ai-vfx-card')
    .getByRole('button', { name: 'Generate AI VFX', exact: true });

  // A still on the timeline sizes the monitor canvas so Vision can grab it.
  await ingestStill(page, 'provider-answer-frame.png');
  await settle();

  await visionAsk.click();
  await expect(page.locator('.vision-card')).toContainText(
    'Vision answer with an unbroken frame URL'
  );
  await expect(page.locator('.vision-card img')).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator('.vision-card img')
        .evaluate(
          (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
        )
    )
    .toBe(true);

  await coachAsk.click();
  await expect(page.locator('.coach-card')).toContainText(/Headline_/i);
  await expect(page.locator('.coach-card')).toContainText(/Narration_/i);
  await expect(page.locator('.coach-card')).toContainText(/Next_/i);
  await expect(page.locator('.ai-feedback-card')).toContainText(
    /COACHED — HEADLINE_/i
  );

  await generateVfx.click();
  await expect(page.locator('.ai-vfx-card')).toContainText(
    `RECIPE_${'G'.repeat(53)}`
  );
  await expect(page.locator('.ai-vfx-card')).toContainText(
    'Description_'
  );
  await expect(page.locator('.ai-vfx-card')).toContainText('Halftone 80%');
  await settle();

  const measureCards = () =>
    page.evaluate(() => {
      const scan = (window as any).__labLayoutScanner;
      if (!scan) throw new Error('layout scanner not installed');
      const rectOf = scan.box;
      const issues: string[] = [];
      const aside = document.querySelector('.cinema-aside') as HTMLElement;
      const asideBox = rectOf(aside);
      const cards: Array<{
        name: string;
        scrollWidth: number;
        clientWidth: number;
      }> = [];
      for (const [name, selector] of [
        ['AI feedback', '.ai-feedback-card'],
        ["AI Special Effects", '.ai-vfx-card'],
        ['Vision', '.vision-card'],
        ["Director's Coach", '.coach-card'],
      ] as const) {
        const card = document.querySelector(selector) as HTMLElement | null;
        if (!card) {
          issues.push(`missing ${name} card`);
          continue;
        }
        const box = rectOf(card);
        cards.push({
          name,
          scrollWidth: card.scrollWidth,
          clientWidth: card.clientWidth,
        });
        if (card.scrollWidth > card.clientWidth + 1) {
          issues.push(
            `${name} overflow sw=${card.scrollWidth} cw=${card.clientWidth}`
          );
        }
        if (
          box.left < asideBox.left - 1 ||
          box.right > asideBox.right + 1 ||
          box.left < -1 ||
          box.right > window.innerWidth + 1
        ) {
          issues.push(
            `${name} escapes aside left=${box.left.toFixed(1)} right=${box.right.toFixed(1)} aside=${asideBox.left.toFixed(1)}-${asideBox.right.toFixed(1)}`
          );
        }
        issues.push(
          ...scan.scanChildren(card, {
            name,
            boundary: card,
            escapeTolerance: 2,
            overflowTolerance: 2,
          })
        );
      }
      const image = document.querySelector(
        '.vision-card img'
      ) as HTMLImageElement | null;
      return {
        issues: [...new Set(issues)].slice(0, 30),
        cards,
        image: image
          ? {
              naturalWidth: image.naturalWidth,
              naturalHeight: image.naturalHeight,
              ...rectOf(image),
            }
          : null,
        ...scan.pageOverflow(),
      };
    });

  const expectMeasuredCards = async (label: string) => {
    const layout = await measureCards();
    expect(layout.issues, label).toEqual([]);
    expect(layout.cards, label).toHaveLength(4);
    for (const card of layout.cards) {
      expect(card.scrollWidth, `${label}: ${card.name} card`).toBeLessThanOrEqual(
        card.clientWidth + 1
      );
    }
    expect(layout.image?.naturalWidth, label).toBeGreaterThan(0);
    expect(layout.image?.width, label).toBeGreaterThan(0);
    expect(layout.image?.height, label).toBeGreaterThan(0);
    expect(layout.shellScrollWidth, label).toBeLessThanOrEqual(
      layout.shellClientWidth + 1
    );
    expect(layout.docScrollWidth, label).toBeLessThanOrEqual(
      layout.viewportWidth + 1
    );
  };

  await expectMeasuredCards('provider replies');

  // A provider outage shows the Vision error and falls back to the local
  // Coach report and AI VFX shelf recipe inside the same cards.
  providerMode = 'outage';
  await expect(visionAsk).toBeEnabled();
  await visionAsk.click();
  await expect(page.locator('.vision-card')).toContainText(
    `VISION FAILED: ${visionError}`
  );
  await expect(coachAsk).toBeEnabled();
  await coachAsk.click();
  await expect(page.locator('.coach-card')).toContainText(
    'You are at "Load the audio bed"'
  );
  await expect(page.locator('.ai-feedback-card')).toContainText(
    /COACHED — LOAD THE AUDIO BED/i
  );
  await expect(generateVfx).toBeEnabled();
  await generateVfx.click();
  await expect(page.locator('.ai-vfx-card')).toContainText(
    'PROVIDER OUT OF REACH'
  );
  await expect(page.locator('.ai-vfx-card')).toContainText(
    'LOADED THE LOCAL'
  );
  await expect(page.locator('.ai-vfx-card')).not.toContainText('Description_');
  await settle();
  await expectMeasuredCards('provider error replies');

  // A malformed 200 reply exercises the parse fallback branches: an empty
  // Vision answer becomes a Vision error, prose or broken-JSON Coach text
  // loads the deterministic report, and a broken, non-array-pass or
  // no-usable-pass AI VFX recipe loads the shelf look named by the brief.
  const briefInput = page.locator(
    'input[aria-label="AI special effects brief"]'
  );
  providerMode = 'malformed';
  await expect(visionAsk).toBeEnabled();
  await visionAsk.click();
  await expect(page.locator('.vision-card')).toContainText(
    'VISION FAILED: AI vision returned no answer about the frame.'
  );
  await expect(page.locator('.vision-card')).not.toContainText(visionError);
  await expect(coachAsk).toBeEnabled();
  await coachAsk.click();
  await expect(page.locator('.coach-card')).toContainText(
    'You are at "Load the audio bed"'
  );
  await expect(page.locator('.ai-feedback-card')).toContainText(
    /COACHED — LOAD THE AUDIO BED/i
  );
  await expect.poll(() => coachReplies).toBe(1);
  // Broken JSON inside braces takes the JSON.parse failure branch too.
  malformedCoachReply = '{"headline":"Broken","narration":}';
  await expect(coachAsk).toBeEnabled();
  await coachAsk.click();
  await expect(page.locator('.coach-card')).toContainText(
    'You are at "Load the audio bed"'
  );
  await expect(page.locator('.coach-card')).not.toContainText('Broken');
  await expect.poll(() => coachReplies).toBe(2);
  await briefInput.fill('vhs tape glitch');
  await expect(generateVfx).toBeEnabled();
  await generateVfx.click();
  await expect(page.locator('.ai-vfx-card')).toContainText(
    'PROVIDER OUT OF REACH'
  );
  await expect(page.locator('.ai-vfx-card')).toContainText('"VHS GLITCH"');
  await expect(page.locator('.ai-vfx-card')).not.toContainText('Description_');
  await expect.poll(() => vfxReplies).toBe(1);
  // A well-formed recipe with non-array passes must also fall back.
  malformedVfxReply = JSON.stringify({
    name: 'StringPasses',
    description: 'No array here',
    passes: 'halftone',
  });
  await briefInput.fill('chrome leak flare');
  await expect(generateVfx).toBeEnabled();
  await generateVfx.click();
  await expect(page.locator('.ai-vfx-card')).toContainText('"CHROME LEAK"');
  await expect(page.locator('.ai-vfx-card')).not.toContainText('"VHS GLITCH"');
  await expect(page.locator('.ai-vfx-card')).not.toContainText('StringPasses');
  await expect.poll(() => vfxReplies).toBe(2);
  // A well-formed recipe with no usable pass must also fall back.
  malformedVfxReply = JSON.stringify({
    name: 'Unusable',
    description: 'No passes here',
    passes: [{ id: 'not-a-pass', intensity: 0.5 }],
  });
  await briefInput.fill('strobe burst hard edit');
  await expect(generateVfx).toBeEnabled();
  await generateVfx.click();
  await expect(page.locator('.ai-vfx-card')).toContainText('"STROBE BURST"');
  await expect(page.locator('.ai-vfx-card')).not.toContainText('Unusable');
  await expect(page.locator('.ai-vfx-card')).not.toContainText('"CHROME LEAK"');
  await expect.poll(() => vfxReplies).toBe(3);
  await settle();
  await expectMeasuredCards('provider malformed replies');

  // A rejected provider call (the brief pushes the request past the proxy
  // limit, so getAIResponse rejects before the network) takes the component
  // catch branch and loads the shelf recipe with an AI DIRECTION FAILED note.
  await briefInput.fill('X'.repeat(4000));
  await expect(generateVfx).toBeEnabled();
  await generateVfx.click();
  await expect(page.locator('.ai-vfx-card')).toContainText(
    'AI DIRECTION FAILED'
  );
  await expect(page.locator('.ai-vfx-card')).toContainText('LOADED THE LOCAL');
  await expect(page.locator('.ai-vfx-card')).not.toContainText(
    'PROVIDER OUT OF REACH'
  );
  await expect.poll(() => vfxReplies).toBe(3);
  await briefInput.fill('');
  await settle();
  await expectMeasuredCards('provider rejected call fallback');
};

/**
 * Audit populated Film Maker states: a blocked manifest with a long unbroken
 * section filename, a stitch error message with a long URL, the real file
 * input's long filenames and the paused notice.
 *
 * Before this fix, the readiness line and stitch status widened the panels to
 * ~1434-1453px and the outer Film Maker panel clipped them on phones and
 * desktop. The real file input is driven, then persisted section/status state
 * is seeded because browser stitching and section capture cannot run in CI.
 */
const expectFilmMakerStatesFit = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const longFile =
    'smuve_film_section_UNBROKEN_FILENAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.mp4';
  const stitchError =
    'FFMPEG FAILED: https://smuve.live/stitch/error/UNBROKEN_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  if (options.zoom) {
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');
  }
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  await settle();

  await page.locator('.film-maker-launch').click();
  await expect(page.locator('.film-maker')).toBeVisible();
  await expect(page.locator('.film-maker-row').first()).toBeVisible();

  await page.evaluate(
    ({ name, status }) => {
      const input = document.querySelector(
        '.film-maker-file input[type="file"]'
      ) as HTMLInputElement;
      const transfer = new DataTransfer();
      transfer.items.add(new File(['aaa'], name, { type: 'video/mp4' }));
      transfer.items.add(
        new File(['bbb'], `second_${name}`, { type: 'video/mp4' })
      );
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const component = (window as any).ng.getComponent(
        document.querySelector('app-image-video-lab')
      );
      component.exportSections.set([
        {
          index: 0,
          start: 0,
          seconds: 120,
          end: 120,
          fileName: name,
          status: 'rendered',
        },
        {
          index: 1,
          start: 120,
          seconds: 5,
          end: 125,
          fileName: name,
          status: 'rendered',
        },
      ]);
      component.stitchStatus.set(status);
      component.exportPaused.set(true);
    },
    { name: longFile, status: stitchError }
  );
  await expect(page.locator('.film-maker-file-list li')).toHaveCount(2);
  await expect(page.locator('.film-maker-file-list li').first()).toContainText(
    'UNBROKEN_FILENAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  );
  await expect(page.locator('.film-maker-readiness')).toContainText(
    'MANIFEST BLOCKED'
  );
  await expect(page.locator('.film-maker-readiness')).toContainText(
    'UNBROKEN_FILENAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  );
  await expect(
    page.locator('.film-maker-meta span[role="status"]')
  ).toContainText('UNBROKEN_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  await expect(page.locator('.film-maker-paused')).toContainText(
    'Export paused'
  );
  await settle();

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    if (!scan) throw new Error('layout scanner not installed');
    const rectOf = scan.box;
    const labelOf = (el: Element) => scan.label(el, 44);
    const visible = scan.visible;
    const issues: string[] = [];
    const film = document.querySelector('.film-maker') as HTMLElement;
    const filmBox = rectOf(film);
    if (film.scrollWidth > film.clientWidth + 1) {
      issues.push(`film-maker sw=${film.scrollWidth} cw=${film.clientWidth}`);
    }
    for (const selector of [
      '.film-maker-panel',
      '.film-maker-readiness',
      '.film-maker-meta',
      '.film-maker-meta span[role="status"]',
      '.film-maker-file-list',
      '.film-maker-list',
    ]) {
      for (const el of [...film.querySelectorAll(selector)].filter(visible)) {
        const element = el as HTMLElement;
        if (element.scrollWidth > element.clientWidth + 1) {
          issues.push(
            `${selector} sw=${element.scrollWidth} cw=${element.clientWidth} ${labelOf(element)}`
          );
        }
      }
    }
    for (const panel of [...film.querySelectorAll('.film-maker-panel')].filter(
      visible
    )) {
      issues.push(
        ...scan.scanChildren(panel, {
          name: 'panel',
          boundary: panel,
          escapeTolerance: 2,
          overflow: false,
          nowrap: false,
          buttonText: false,
        })
      );
      for (const child of [...panel.querySelectorAll('*')].filter(visible)) {
        if (!child.matches('li span')) continue;
        const box = rectOf(child);
        const row = child.closest('li')!;
        const rowBox = rectOf(row);
        if (box.left < rowBox.left - 2 || box.right > rowBox.right + 2) {
          issues.push(`file row child escapes: ${labelOf(child)}`);
        }
      }
    }
    issues.push(
      ...scan.scanChildren(film, {
        name: 'film maker',
        boundary: film,
        escapeTolerance: 2,
        overflow: false,
        nowrap: false,
        buttonText: false,
      })
    );
    const readiness = film.querySelector(
      '.film-maker-readiness'
    ) as HTMLElement | null;
    const status = film.querySelector(
      '.film-maker-meta span[role="status"]'
    ) as HTMLElement | null;
    const fileRows = [
      ...film.querySelectorAll('.film-maker-file-list li'),
    ].map((row) => ({
      scrollWidth: (row as HTMLElement).scrollWidth,
      clientWidth: (row as HTMLElement).clientWidth,
    }));
    return {
      issues: [...new Set(issues)].slice(0, 30),
      fileRows,
      readiness: {
        scrollWidth: readiness?.scrollWidth ?? 0,
        clientWidth: readiness?.clientWidth ?? 0,
      },
      status: {
        scrollWidth: status?.scrollWidth ?? 0,
        clientWidth: status?.clientWidth ?? 0,
      },
      filmScrollWidth: film.scrollWidth,
      filmClientWidth: film.clientWidth,
      ...scan.pageOverflow(),
    };
  });

  expect(layout.issues).toEqual([]);
  expect(layout.fileRows).toHaveLength(2);
  for (const row of layout.fileRows) {
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
  }
  expect(layout.readiness.scrollWidth).toBeLessThanOrEqual(
    layout.readiness.clientWidth + 1
  );
  expect(layout.status.scrollWidth).toBeLessThanOrEqual(
    layout.status.clientWidth + 1
  );
  expect(layout.filmScrollWidth).toBeLessThanOrEqual(
    layout.filmClientWidth + 1
  );
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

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
  await installLayoutScanner(page);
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

      await expectCaptureDeckFits(page, { columns: 1, wrap: 'wrap' });
      await expectFxApplyButtonsFit(page);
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
          const scan = (window as any).__labLayoutScanner;
          if (!scan) throw new Error('layout scanner not installed');
          const shell = document.querySelector('.cinema-shell')!;
          const actions = document.querySelector('.header-actions')!;
          const visible = scan.visible;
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
              if (scan.overlaps(a, b)) {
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
        const scan = (window as any).__labLayoutScanner;
        if (!scan) throw new Error('layout scanner not installed');
        const shell = document.querySelector('.cinema-shell')!;
        const panel = document.querySelector('.film-maker')!;
        const list = document.querySelector('.film-maker-list') as HTMLElement;
        const visible = scan.visible;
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
                if (scan.overlaps(a, b)) {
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

      // A long unbroken active project name must wrap in the Film Maker
      // header instead of widening the header past the panel at 200% text.
      await page.evaluate(() => {
        const component = (window as any).ng.getComponent(
          document.querySelector('app-image-video-lab')
        );
        component.cinemaProjects.projects.set([
          {
            id: 'film-maker-long-project',
            name: 'SUPER_LONG_UNBROKEN_PROJECT_NAME_WITHOUT_SPACES_2026_FINAL_CUT_WITH_EXTRA_WORDS',
            createdAt: 0,
            updatedAt: 1,
            productionMode: 'movie',
            presetName: 'YouTube 1080p',
            clipCount: 2,
            markerCount: 1,
            musicBarsPerPart: 8,
            needsMediaCount: 0,
          },
        ]);
        component.cinemaProjects.activeProjectId.set('film-maker-long-project');
      });
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
      const filmHeader = await page.evaluate(() => {
        const panel = document.querySelector('.film-maker') as HTMLElement;
        const head = panel.querySelector('.film-maker-head') as HTMLElement;
        const copy = panel.querySelector('.film-maker-copy') as HTMLElement;
        const close = panel.querySelector('.film-maker-close') as HTMLElement;
        return {
          panelScrollWidth: panel.scrollWidth,
          panelClientWidth: panel.clientWidth,
          headScrollWidth: head.scrollWidth,
          headClientWidth: head.clientWidth,
          copyScrollWidth: copy.scrollWidth,
          copyClientWidth: copy.clientWidth,
          copyText: copy.textContent ?? '',
          closeRight: close.getBoundingClientRect().right,
          panelRight: panel.getBoundingClientRect().right,
        };
      });
      expect(filmHeader.copyText).toContain(
        'SUPER_LONG_UNBROKEN_PROJECT_NAME_WITHOUT_SPACES_2026_FINAL_CUT'
      );
      expect(filmHeader.panelScrollWidth).toBeLessThanOrEqual(
        filmHeader.panelClientWidth + 1
      );
      expect(filmHeader.headScrollWidth).toBeLessThanOrEqual(
        filmHeader.headClientWidth + 1
      );
      expect(filmHeader.copyScrollWidth).toBeLessThanOrEqual(
        filmHeader.copyClientWidth + 1
      );
      expect(filmHeader.closeRight).toBeLessThanOrEqual(
        filmHeader.panelRight + 1
      );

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
        const scan = (window as any).__labLayoutScanner;
        if (!scan) throw new Error('layout scanner not installed');
        const panel = document.querySelector('app-cgi-scene-panel')!;
        const card = panel.querySelector('.cgi-card') as HTMLElement;
        const shell = document.querySelector('.cinema-shell')!;
        const visible = scan.visible;
        const label = (el: Element) => scan.label(el, 40);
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
              if (scan.overlaps(scan.box(items[i]), scan.box(items[j]))) {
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
        const scan = (window as any).__labLayoutScanner;
        if (!scan) throw new Error('layout scanner not installed');
        const visible = scan.visible;
        const label = (el: Element) => scan.label(el, 40);
        const measure = (group: Element, name: string) => {
          const groupBox = scan.box(group);
          const kids = [...group.children].filter(visible);
          const escaped: string[] = [];
          const overlaps: string[] = [];
          for (const kid of kids) {
            const rect = scan.box(kid);
            if (
              rect.left < groupBox.left - 1 ||
              rect.right > groupBox.right + 1
            ) {
              escaped.push(label(kid));
            }
          }
          for (let i = 0; i < kids.length; i += 1) {
            for (let j = i + 1; j < kids.length; j += 1) {
              if (scan.overlaps(scan.box(kids[i]), scan.box(kids[j]))) {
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

    test('keeps the generated Director plan and command history inside the console', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });

      await expectDirectorPlanFits(page);
      expect(pageErrors).toEqual([]);
    });

    test('keeps a populated capture card and relink picker inside the Lab at 200% text', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectPopulatedDeckAndRelinkFit(page);
      expect(pageErrors).toEqual([]);
    });

    test('keeps populated Photo Studio and Audio Overlay cards inside the Lab at 200% text', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectPopulatedMediaCardsFit(page, { zoom: true });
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

    test('keeps the offline viewfinder action and recovery inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectCameraOfflineAndRecovery(page, { zoom: true });
    });

    test('keeps the live viewfinder overlays clear inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveViewfinderFits(page, { zoom: true });
    });
  });
}

const mouseDesktopZoomProfiles = [
  {
    name: '1024×768',
    options: { viewport: { width: 1024, height: 768 } },
  },
  {
    name: '1280×800',
    options: { viewport: { width: 1280, height: 800 } },
  },
];

for (const profile of mouseDesktopZoomProfiles) {
  test.describe(`200% text zoom on ${profile.name} mouse desktop`, () => {
    test.use(profile.options);

    test('stacks the Capture Deck inside the main column', async ({ page }) => {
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
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );

      await expectCaptureDeckFits(page, { columns: 1, wrap: 'wrap' });
      expect(pageErrors).toEqual([]);
    });
  });
}

const normalDesktopProfiles = [
  {
    name: '1024×768',
    options: { viewport: { width: 1024, height: 768 } },
  },
  {
    name: '1280×800',
    options: { viewport: { width: 1280, height: 800 } },
  },
];

for (const profile of normalDesktopProfiles) {
  test.describe(`normal mouse desktop ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps the three-column Capture Deck inside the main column', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });

      await expectCaptureDeckFits(page, { columns: 3, wrap: 'nowrap' });
      expect(pageErrors).toEqual([]);
    });

    test('keeps populated Photo Studio and Audio Overlay cards on the desktop', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectPopulatedMediaCardsFit(page, { zoom: false });
      expect(pageErrors).toEqual([]);
    });
  });
}

const deckBoundaryProfiles = [
  {
    name: '2047×900',
    options: { viewport: { width: 2047, height: 900 } },
    columns: 1 as const,
    wrap: 'wrap' as const,
  },
  {
    name: '2048×900',
    options: { viewport: { width: 2048, height: 900 } },
    columns: 3 as const,
    wrap: 'nowrap' as const,
  },
];

for (const profile of deckBoundaryProfiles) {
  test.describe(`200% text zoom on ${profile.name} mouse desktop`, () => {
    test.use(profile.options);

    test('switches the Capture Deck to three columns only when its selects fit', async ({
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
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );

      await expectCaptureDeckFits(page, {
        columns: profile.columns,
        wrap: profile.wrap,
      });
      if (profile.columns === 3) {
        const selects = await page.evaluate(() =>
          Array.from(
            document.querySelectorAll<HTMLSelectElement>(
              '.capture-settings select'
            )
          ).map((select) => ({
            label: select.getAttribute('aria-label') || 'select',
            scrollWidth: select.scrollWidth,
            clientWidth: select.clientWidth,
          }))
        );
        expect(selects.length).toBeGreaterThan(0);
        for (const select of selects) {
          expect(
            select.scrollWidth,
            `${select.label} text overflow`
          ).toBeLessThanOrEqual(select.clientWidth + 1);
        }
      }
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

  test('keeps the generated Director plan and command history inside the console', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto('/image-video-lab');
    await expect(page.locator('.project-console')).toBeVisible({
      timeout: 60_000,
    });

    await expectDirectorPlanFits(page);
    expect(pageErrors).toEqual([]);
  });

  test('keeps a populated capture card and relink picker inside the Lab at 200% text', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await expectPopulatedDeckAndRelinkFit(page);
    expect(pageErrors).toEqual([]);
  });

  test('keeps populated Photo Studio and Audio Overlay cards inside the Lab at 200% text', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await expectPopulatedMediaCardsFit(page, { zoom: true });
    expect(pageErrors).toEqual([]);
  });

  test('keeps a populated live Broadcast Kit, relay chips and chat inside the phone at 200% text', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await expectPopulatedLiveBroadcastFits(page, { zoom: true, coarse: true });
    expect(pageErrors).toEqual([]);
  });

  test('keeps the Capture Deck, FX actions, Director panels and CGI card inside the phone', async ({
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
    const settle = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
    await settle();

    // Stacked phone sections start folded; open them so the FX racks, Director
    // console, Capture Deck and CGI card all render for measurement.
    for (let index = 0; index < 24; index += 1) {
      const collapsed = page.locator(
        '.cinema-shell button.section-toggle[aria-expanded="false"]'
      );
      if ((await collapsed.count()) === 0) break;
      await collapsed.first().evaluate((el: HTMLElement) => el.click());
      await page.waitForTimeout(60);
    }
    await expect(page.locator('#title-editor-title')).toBeVisible();
    await expect(page.locator('#narration-title')).toBeVisible();
    await expect(page.locator('app-cgi-scene-panel .cgi-card')).toBeVisible();

    await expectCaptureDeckFits(page, { columns: 1, wrap: 'wrap' });
    await expectFxApplyButtonsFit(page);

    const panelLayout = await page.evaluate(() => {
      const scan = (window as any).__labLayoutScanner;
      if (!scan) throw new Error('layout scanner not installed');
      const rectOf = scan.box;
      const measureGrid = (title: string) => {
        const racks = [...document.querySelectorAll('.fx-rack')];
        const rack = racks.find((candidate) =>
          (candidate.querySelector('.fx-rack-title')?.textContent ?? '')
            .trim()
            .toLowerCase()
            .includes(title)
        );
        const grid = rack?.querySelector('.fx-action-grid') as HTMLElement | null;
        if (!grid) throw new Error(`missing ${title} action grid`);
        return {
          box: rectOf(grid),
          scrollWidth: grid.scrollWidth,
          clientWidth: grid.clientWidth,
          columns: getComputedStyle(grid)
            .gridTemplateColumns.trim()
            .split(/\s+/)
            .filter(Boolean).length,
          buttons: [...grid.querySelectorAll('button')].map((button) => {
            const box = rectOf(button);
            const range = document.createRange();
            range.selectNodeContents(button);
            const text = range.getBoundingClientRect();
            return {
              label: (button.textContent ?? '').trim().replace(/\s+/g, ' '),
              box,
              scrollWidth: button.scrollWidth,
              clientWidth: button.clientWidth,
              scrollHeight: button.scrollHeight,
              clientHeight: button.clientHeight,
              text: {
                left: text.left,
                right: text.right,
                top: text.top,
                bottom: text.bottom,
              },
            };
          }),
        };
      };
      const cgiCard = document.querySelector(
        'app-cgi-scene-panel .cgi-card'
      ) as HTMLElement | null;
      const cgiHead = cgiCard?.querySelector('.cgi-head') as HTMLElement | null;
      if (!cgiCard || !cgiHead) throw new Error('missing CGI card');
      const cgi = {
        box: rectOf(cgiCard),
        scrollWidth: cgiCard.scrollWidth,
        clientWidth: cgiCard.clientWidth,
        nodes: [...cgiCard.children, ...cgiHead.children].map((el) => ({
          label: String(
            (el as HTMLElement).className || el.tagName.toLowerCase()
          )
            .split(/\s+/)
            .slice(0, 2)
            .join('.'),
          ...rectOf(el),
          scrollWidth: (el as HTMLElement).scrollWidth,
          clientWidth: (el as HTMLElement).clientWidth,
        })),
      };
      const director = document.querySelector(
        '.director-console'
      ) as HTMLElement | null;
      const planMeta = director?.querySelector(
        '.director-plan-meta'
      ) as HTMLElement | null;
      const sectionState = planMeta?.querySelector(
        '.director-state'
      ) as HTMLElement | null;
      const directives = document.querySelector(
        '.production-directives-panel'
      ) as HTMLElement | null;
      if (!director || !planMeta || !sectionState || !directives) {
        throw new Error('missing Director panel');
      }
      return {
        viewportWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        titleGrid: measureGrid('title cards'),
        voiceGrid: measureGrid('voice overlay'),
        cgi,
        director: {
          box: rectOf(director),
          scrollWidth: director.scrollWidth,
          clientWidth: director.clientWidth,
          meta: {
            box: rectOf(planMeta),
            scrollWidth: planMeta.scrollWidth,
            clientWidth: planMeta.clientWidth,
            children: [...planMeta.children].map((el) => ({
              label: (el.textContent ?? '').trim().replace(/\s+/g, ' '),
              ...rectOf(el),
              scrollWidth: (el as HTMLElement).scrollWidth,
              clientWidth: (el as HTMLElement).clientWidth,
            })),
          },
          state: {
            label: (sectionState.textContent ?? '')
              .trim()
              .replace(/\s+/g, ' '),
            ...rectOf(sectionState),
            scrollWidth: sectionState.scrollWidth,
            clientWidth: sectionState.clientWidth,
            overflowX: getComputedStyle(sectionState).overflowX,
            whiteSpace: getComputedStyle(sectionState).whiteSpace,
          },
        },
        directives: {
          ...rectOf(directives),
          scrollWidth: directives.scrollWidth,
          clientWidth: directives.clientWidth,
          rows: [
            ...directives.querySelectorAll('.production-directive-row'),
          ].map((el) => ({
            label: (el.textContent ?? '')
              .trim()
              .replace(/\s+/g, ' ')
              .slice(0, 40),
            ...rectOf(el),
            scrollWidth: (el as HTMLElement).scrollWidth,
            clientWidth: (el as HTMLElement).clientWidth,
          })),
        },
      };
    });

    expect(panelLayout.docScrollWidth).toBeLessThanOrEqual(
      panelLayout.viewportWidth + 1
    );

    const expectedButtons: Record<string, string[]> = {
      'Title Cards': ['CUT TITLE IN', 'UPDATE SELECTED'],
      'Voice Overlay': ['CUT NARRATION IN', 'SPEAK SELECTED'],
    };
    for (const [name, grid] of [
      ['Title Cards', panelLayout.titleGrid],
      ['Voice Overlay', panelLayout.voiceGrid],
    ] as const) {
      expect(grid.columns, `${name} columns`).toBe(1);
      expect(grid.scrollWidth, `${name} grid overflow`).toBeLessThanOrEqual(
        grid.clientWidth + 1
      );
      expect(grid.buttons.map((button) => button.label), name).toEqual(
        expectedButtons[name]
      );
      for (const button of grid.buttons) {
        const label = `${name}: ${button.label}`;
        expect(button.box.left, `${label} left`).toBeGreaterThanOrEqual(
          grid.box.left - 1
        );
        expect(button.box.right, `${label} right`).toBeLessThanOrEqual(
          grid.box.right + 1
        );
        expect(button.box.height, `${label} height`).toBeGreaterThanOrEqual(
          43.5
        );
        expect(
          button.scrollWidth,
          `${label} horizontal overflow`
        ).toBeLessThanOrEqual(button.clientWidth + 1);
        expect(
          button.scrollHeight,
          `${label} vertical overflow`
        ).toBeLessThanOrEqual(button.clientHeight + 1);
        expect(button.text.left, `${label} text left`).toBeGreaterThanOrEqual(
          button.box.left - 1
        );
        expect(button.text.right, `${label} text right`).toBeLessThanOrEqual(
          button.box.right + 1
        );
        expect(button.text.top, `${label} text top`).toBeGreaterThanOrEqual(
          button.box.top - 1
        );
        expect(
          button.text.bottom,
          `${label} text bottom`
        ).toBeLessThanOrEqual(button.box.bottom + 1);
      }
      const [first, second] = grid.buttons;
      expect(
        Math.min(first.box.right, second.box.right) -
          Math.max(first.box.left, second.box.left) >
          1 &&
          Math.min(first.box.bottom, second.box.bottom) -
            Math.max(first.box.top, second.box.top) >
            1,
        `${name} buttons overlap`
      ).toBe(false);
    }

    expect(
      panelLayout.cgi.scrollWidth,
      'CGI card overflow'
    ).toBeLessThanOrEqual(panelLayout.cgi.clientWidth + 1);
    for (const node of panelLayout.cgi.nodes) {
      expect(node.left, `${node.label} left`).toBeGreaterThanOrEqual(
        panelLayout.cgi.box.left - 1
      );
      expect(node.right, `${node.label} right`).toBeLessThanOrEqual(
        panelLayout.cgi.box.right + 1
      );
      expect(node.scrollWidth, `${node.label} overflow`).toBeLessThanOrEqual(
        node.clientWidth + 1
      );
    }

    expect(
      panelLayout.director.scrollWidth,
      'Director console overflow'
    ).toBeLessThanOrEqual(panelLayout.director.clientWidth + 1);
    expect(
      panelLayout.director.meta.scrollWidth,
      'Director plan meta overflow'
    ).toBeLessThanOrEqual(panelLayout.director.meta.clientWidth + 1);
    expect(panelLayout.director.state.label).toBe('0 sections');
    expect(panelLayout.director.state.overflowX).not.toBe('hidden');
    expect(panelLayout.director.state.whiteSpace).not.toBe('nowrap');
    expect(
      panelLayout.director.state.scrollWidth,
      'Director state clipped'
    ).toBeLessThanOrEqual(panelLayout.director.state.clientWidth + 1);
    for (const child of panelLayout.director.meta.children) {
      expect(child.left, `${child.label} meta left`).toBeGreaterThanOrEqual(
        panelLayout.director.meta.box.left - 1
      );
      expect(child.right, `${child.label} meta right`).toBeLessThanOrEqual(
        panelLayout.director.meta.box.right + 1
      );
      expect(
        child.scrollWidth,
        `${child.label} meta overflow`
      ).toBeLessThanOrEqual(child.clientWidth + 1);
    }

    expect(
      panelLayout.directives.scrollWidth,
      'Mode Directives overflow'
    ).toBeLessThanOrEqual(panelLayout.directives.clientWidth + 1);
    expect(panelLayout.directives.rows.length).toBeGreaterThan(0);
    for (const row of panelLayout.directives.rows) {
      expect(row.left, `${row.label} row left`).toBeGreaterThanOrEqual(
        panelLayout.directives.left - 1
      );
      expect(row.right, `${row.label} row right`).toBeLessThanOrEqual(
        panelLayout.directives.right + 1
      );
      expect(row.scrollWidth, `${row.label} row overflow`).toBeLessThanOrEqual(
        row.clientWidth + 1
      );
    }

    // Switch to Social Streaming so the Broadcast Kit renders in the stacked sidebar.
    await page
      .locator('.production-mode-card', { hasText: 'Social Streaming' })
      .click();
    await expect(page.locator('.broadcast-console')).toBeVisible();
    await settle();
    for (let index = 0; index < 24; index += 1) {
      const collapsed = page.locator(
        '.cinema-shell button.section-toggle[aria-expanded="false"]'
      );
      if ((await collapsed.count()) === 0) break;
      await collapsed.first().evaluate((el: HTMLElement) => el.click());
      await page.waitForTimeout(60);
    }
    const broadcast = await page.evaluate(() => {
      const scan = (window as any).__labLayoutScanner;
      if (!scan) throw new Error('layout scanner not installed');
      const visible = scan.visible;
      const rectOf = scan.box;
      const labelOf = (el: Element) => scan.label(el, 40);
      const consoleEl = document.querySelector(
        '.broadcast-console'
      ) as HTMLElement | null;
      if (!consoleEl) throw new Error('missing Broadcast Kit');
      const box = rectOf(consoleEl);
      const blocks = [
        ...consoleEl.querySelectorAll(
          '.director-console-heading, .broadcast-steps, .broadcast-step-list, .broadcast-step-list li, .broadcast-preview-panel, .broadcast-preview-note, .viewer-health-editor, .viewer-health-grid, .director-field'
        ),
      ]
        .filter(visible)
        .map((el) => ({
          label: labelOf(el),
          ...rectOf(el),
          scrollWidth: (el as HTMLElement).scrollWidth,
          clientWidth: (el as HTMLElement).clientWidth,
        }));
      const controls = [
        ...consoleEl.querySelectorAll('button, a[href], input, select, textarea'),
      ]
        .filter(visible)
        .map((el) => ({ label: labelOf(el), ...rectOf(el) }));
      return {
        viewportWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        box,
        scrollWidth: consoleEl.scrollWidth,
        clientWidth: consoleEl.clientWidth,
        blocks,
        controls,
      };
    });

    expect(broadcast.docScrollWidth).toBeLessThanOrEqual(
      broadcast.viewportWidth + 1
    );
    expect(
      broadcast.scrollWidth,
      'Broadcast Kit overflow'
    ).toBeLessThanOrEqual(broadcast.clientWidth + 1);
    for (const block of broadcast.blocks) {
      expect(block.scrollWidth, `${block.label} overflow`).toBeLessThanOrEqual(
        block.clientWidth + 2
      );
      expect(block.left, `${block.label} left`).toBeGreaterThanOrEqual(
        broadcast.box.left - 1
      );
      expect(block.right, `${block.label} right`).toBeLessThanOrEqual(
        broadcast.box.right + 1
      );
    }
    expect(broadcast.controls.length).toBeGreaterThan(10);
    for (const control of broadcast.controls) {
      expect(control.left, `${control.label} left`).toBeGreaterThanOrEqual(
        broadcast.box.left - 1
      );
      expect(control.right, `${control.label} right`).toBeLessThanOrEqual(
        broadcast.box.right + 1
      );
      expect(control.right, `${control.label} viewport`).toBeLessThanOrEqual(
        broadcast.viewportWidth + 1
      );
      expect(control.height, `${control.label} height`).toBeGreaterThanOrEqual(
        43.5
      );
    }
    expect(pageErrors).toEqual([]);
  });
});

const labTextProfiles: Array<{
  name: string;
  options: any;
  zoom: boolean;
  coarse: boolean;
  columns: 1 | 3;
}> = [
  {
    name: '320×800 200% phone',
    options: { ...pixel7, viewport: { width: 320, height: 800 } },
    zoom: true,
    coarse: true,
    columns: 1,
  },
  {
    name: '540×900 200% phone',
    options: { ...pixel7, viewport: { width: 540, height: 900 } },
    zoom: true,
    coarse: true,
    columns: 1,
  },
  {
    name: '360×800 normal touch phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
    zoom: false,
    coarse: true,
    columns: 1,
  },
  {
    name: '1024×768 200% desktop',
    options: { viewport: { width: 1024, height: 768 }, hasTouch: true },
    zoom: true,
    coarse: true,
    columns: 1,
  },
  {
    name: '1280×800 normal desktop',
    options: { viewport: { width: 1280, height: 800 } },
    zoom: false,
    coarse: false,
    columns: 3,
  },
];

for (const profile of labTextProfiles) {
  test.describe(`Capture Deck device labels on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps long device names, angle buttons and camera errors inside the deck', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectCaptureDeckDeviceLabelsFit(page, {
        zoom: profile.zoom,
        coarse: profile.coarse,
        columns: profile.columns,
      });
      expect(pageErrors).toEqual([]);
    });
  });
}

/**
 * Audit the live camera state with a long device name. The live status line
 * showed the device name plus "1920×1080 @ 60fps" and wrapped to five rows on
 * a 320px phone at 200% text, while the live monitor badge made the shell
 * scroll sideways at the same size. The canvas stream mock runs through the
 * real start path in production and development builds.
 */
for (const profile of labTextProfiles) {
  test.describe(`Capture Deck live camera status on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps a long live device name, status line and monitor badge inside the shell', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectCaptureDeckDeviceLabelsFit(page, {
        zoom: profile.zoom,
        coarse: profile.coarse,
        columns: profile.columns,
        live: true,
      });
      expect(pageErrors).toEqual([]);
    });
  });
}

const settleLabText = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );

/**
 * Open the Lab at the chosen text size, wait for the shell to settle, and
 * expand every collapsed section so late panels are laid out for measurement.
 */
const openLabAtText = async (page: Page, zoom: boolean) => {
  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  if (zoom) {
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');
  }
  await settleLabText(page);
  for (let index = 0; index < 24; index += 1) {
    const collapsed = page.locator(
      '.cinema-shell button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed.first().evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(50);
  }
};

const TOOLBAR_ANGLE_NAME =
  'UNBROKEN_ANGLE_NAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_2026';
const TOOLBAR_LUT_NAME =
  'UNBROKEN_LUT_FILE_NAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_2026.cube';

/**
 * Audit the selected-clip toolbar with long unbroken names.
 *
 * A user-entered Multicam angle name and an imported LUT file name both showed
 * as ~880px-wide items at 200% text (443px at normal) inside a 256px-wide
 * scrolling strip. Each dynamic name must stay within its cap and ellipsize,
 * with the full value in the title.
 */
const expectSelectedClipToolbarNamesFit = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await openLabAtText(page, options.zoom);

  await ingestStill(page, TOOLBAR_ANGLE_NAME + '.png');
  await page.getByLabel('Multicam angle name').fill(TOOLBAR_ANGLE_NAME);
  await page
    .locator('button', { hasText: '+ ANGLE' })
    .first()
    .evaluate((el: HTMLButtonElement) => el.click());
  const cube = [
    'LUT_3D_SIZE 2',
    '0 0 0',
    '1 0 0',
    '0 1 0',
    '1 1 0',
    '0 0 1',
    '1 0 1',
    '0 1 1',
    '1 1 1',
  ].join('\n');
  await page.setInputFiles('input[type=file][accept=".cube,text/plain"]', {
    name: TOOLBAR_LUT_NAME,
    mimeType: 'text/plain',
    buffer: Buffer.from(cube),
  });
  const angleButton = page.locator(
    '.keyframe-editor[aria-label="Multicam controls"] button.clip-tool-name'
  );
  await expect(angleButton).toHaveCount(1);
  const lutSpan = page
    .locator('.keyframe-editor[aria-label="Template and LUT controls"] span')
    .filter({ hasText: 'UNBROKEN_LUT_FILE_NAME' });
  await expect(lutSpan).toHaveCount(1);
  await settleLabText(page);

  const layout = await page.evaluate(
    ({ angleName, lutName }) => {
      const scan = (window as any).__labLayoutScanner;
      const rootFont = parseFloat(
        getComputedStyle(document.documentElement).fontSize
      );
      const cap = rootFont * 8 + 1;
      const toolbar = document.querySelector(
        '.selected-clip-toolbar'
      ) as HTMLElement;
      const toolbarWidth = toolbar.clientWidth;
      const issues: string[] = [];
      const check = (
        el: Element,
        label: string,
        expected: string,
        limit = cap
      ) => {
        const node = el as HTMLElement;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const text = (node.textContent ?? '').trim();
        if (rect.width > limit) {
          issues.push(
            `${label} too wide w=${rect.width.toFixed(1)} cap=${limit.toFixed(1)}`
          );
        }
        if (rect.width > toolbarWidth + 1) {
          issues.push(
            `${label} wider than toolbar w=${rect.width.toFixed(1)} toolbar=${toolbarWidth}`
          );
        }
        if (style.textOverflow !== 'ellipsis') {
          issues.push(`${label} missing ellipsis`);
        }
        if (style.whiteSpace !== 'nowrap') {
          issues.push(`${label} is not nowrap`);
        }
        if (style.overflowX !== 'hidden') {
          issues.push(`${label} missing hidden overflow`);
        }
        if (text !== expected) {
          issues.push(`${label} text changed ${text.slice(0, 30)}`);
        }
        if (node.getAttribute('title') !== expected) {
          issues.push(`${label} title missing full value`);
        }
      };
      const angle = toolbar.querySelector(
        '.keyframe-editor[aria-label="Multicam controls"] button.clip-tool-name'
      );
      if (!angle) issues.push('missing multicam angle button');
      else check(angle, 'multicam angle', angleName);
      const lut = [...toolbar.querySelectorAll('span.clip-tool-name')].find(
        (s) => (s.textContent ?? '').includes('UNBROKEN_LUT_FILE_NAME')
      );
      if (!lut) issues.push('missing LUT name');
      else check(lut, 'LUT name', lutName.replace(/\.cube$/i, ''));
      const selectedName = toolbar.querySelector('.selected-clip-name');
      if (!selectedName) issues.push('missing selected clip name');
      else
        check(
          selectedName,
          'selected clip name',
          angleName + '.png',
          rootFont * 13 + 1
        );
      return {
        issues,
        toolbarWidth,
        ...scan.pageOverflow(),
      };
    },
    { angleName: TOOLBAR_ANGLE_NAME, lutName: TOOLBAR_LUT_NAME }
  );
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

for (const profile of labTextProfiles) {
  test.describe(`Selected clip toolbar names on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps a long Multicam angle and LUT file name inside the scrolling clip toolbar', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectSelectedClipToolbarNamesFit(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

const TIMELINE_MARKER_LABEL =
  'UNBROKEN_MARKER_LABEL_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_2026';

/**
 * Audit a marker chip with a long unbroken label at the start of the timeline.
 *
 * The chip capped at 10rem, which is wider than the visible timeline on a
 * 256px phone scroller at 200% text and on the 287px stacked desktop timeline.
 * The chip ran past the right edge and hid most of its remove button behind a
 * sideways scroll. The chip now caps at the visible timeline width, so its
 * jump and remove buttons stay on screen without scrolling.
 */
const expectTimelineMarkerFits = async (
  page: Page,
  options: { zoom: boolean; coarse: boolean }
) => {
  await openLabAtText(page, options.zoom);
  await page.getByLabel('Marker label').fill(TIMELINE_MARKER_LABEL);
  await page
    .locator('.timeline-tool', { hasText: 'MARK' })
    .first()
    .evaluate((el: HTMLButtonElement) => el.click());
  await expect(page.locator('.timeline-marker')).toHaveCount(1);
  await settleLabText(page);

  const layout = await page.evaluate(
    ({ label, coarse }) => {
      const scan = (window as any).__labLayoutScanner;
      const rootFont = parseFloat(
        getComputedStyle(document.documentElement).fontSize
      );
      const minTarget = 2.75 * rootFont - 1;
      const issues: string[] = [];
      const scroller = document.querySelector(
        '.timeline-scroller-touch'
      ) as HTMLElement | null;
      const marker = document.querySelector(
        '.timeline-marker'
      ) as HTMLElement | null;
      const jump = document.querySelector(
        '.timeline-marker-jump'
      ) as HTMLElement | null;
      const remove = document.querySelector(
        '.timeline-marker-remove'
      ) as HTMLElement | null;
      if (!scroller || !marker || !jump || !remove) {
        issues.push('missing timeline marker parts');
        return { issues, ...scan.pageOverflow() };
      }
      const scrollerRect = scroller.getBoundingClientRect();
      const markerRect = marker.getBoundingClientRect();
      const jumpRect = jump.getBoundingClientRect();
      const removeRect = remove.getBoundingClientRect();
      if (markerRect.left < scrollerRect.left - 1) {
        issues.push(
          `marker starts left of timeline left=${markerRect.left.toFixed(1)} scrollerLeft=${scrollerRect.left.toFixed(1)}`
        );
      }
      if (markerRect.right > scrollerRect.right + 1) {
        issues.push(
          `marker extends past visible timeline w=${markerRect.width.toFixed(1)} right=${markerRect.right.toFixed(1)} scrollerRight=${scrollerRect.right.toFixed(1)}`
        );
      }
      if (removeRect.left < scrollerRect.left - 1) {
        issues.push(
          `marker remove starts left of timeline left=${removeRect.left.toFixed(1)}`
        );
      }
      if (removeRect.right > scrollerRect.right + 1) {
        issues.push(
          `marker remove clipped right=${removeRect.right.toFixed(1)} scrollerRight=${scrollerRect.right.toFixed(1)}`
        );
      }
      const lane = scroller.querySelector(
        '[data-track-id]'
      ) as HTMLElement | null;
      if (!lane) {
        issues.push('missing first timeline lane');
      } else {
        const laneRect = lane.getBoundingClientRect();
        if (markerRect.bottom > laneRect.top + 1) {
          issues.push(
            `marker overlaps first lane bottom=${markerRect.bottom.toFixed(1)} laneTop=${laneRect.top.toFixed(1)} overlap=${(markerRect.bottom - laneRect.top).toFixed(1)}`
          );
        }
      }
      if (jumpRect.height < minTarget) {
        issues.push(
          `marker jump target too short h=${jumpRect.height.toFixed(1)}`
        );
      }
      if (removeRect.height < minTarget) {
        issues.push(
          `marker remove target too short h=${removeRect.height.toFixed(1)}`
        );
      }
      if (coarse && jumpRect.width < minTarget) {
        issues.push(
          `marker jump target too narrow w=${jumpRect.width.toFixed(1)}`
        );
      }
      if (coarse && removeRect.width < minTarget) {
        issues.push(
          `marker remove target too narrow w=${removeRect.width.toFixed(1)}`
        );
      }
      const jumpStyle = getComputedStyle(jump);
      if (jumpStyle.textOverflow !== 'ellipsis') {
        issues.push('marker label missing ellipsis');
      }
      if (jumpStyle.whiteSpace !== 'nowrap') {
        issues.push('marker label is not nowrap');
      }
      if (jumpStyle.overflowX !== 'hidden') {
        issues.push('marker label missing hidden overflow');
      }
      if ((jump.textContent ?? '').trim() !== label) {
        issues.push('marker label text changed');
      }
      if (jump.getAttribute('title') !== 'Jump to marker ' + label) {
        issues.push('marker jump title missing full label');
      }
      if (jump.getAttribute('aria-label') !== 'Jump to marker ' + label) {
        issues.push('marker jump aria-label missing full label');
      }
      if (remove.getAttribute('title') !== 'Remove marker ' + label) {
        issues.push('marker remove title missing full label');
      }
      if (remove.getAttribute('aria-label') !== 'Remove marker ' + label) {
        issues.push('marker remove aria-label missing full label');
      }
      return {
        issues,
        ...scan.pageOverflow(),
      };
    },
    { label: TIMELINE_MARKER_LABEL, coarse: options.coarse }
  );
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);

  // The capped chip stays usable: jump keeps the marker, remove deletes it.
  await page.locator('.timeline-marker-jump').click();
  await expect(page.locator('.timeline-marker')).toHaveCount(1);
  await page.locator('.timeline-marker-remove').click();
  await expect(page.locator('.timeline-marker')).toHaveCount(0);
};

for (const profile of labTextProfiles) {
  test.describe(`Long timeline marker on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps a long marker label and its remove button inside the visible timeline', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectTimelineMarkerFits(page, {
        zoom: profile.zoom,
        coarse: profile.coarse,
      });
      expect(pageErrors).toEqual([]);
    });
  });
}

/**
 * Audit the lane name row against clips at the start of the timeline.
 *
 * Every lane pinned its full-height 80px phone / 96px desktop label over the
 * clip row, so an imported still at time 0 (80px wide) hid completely behind
 * the name and only its selection ring peeked around the label. The name now
 * sits in its own row above the clips and still pins to the left edge on a pan.
 */
const expectLaneNamesClearOfClips = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await openLabAtText(page, options.zoom);
  await ingestStill(page, 'lane-name-row.png');
  await settleLabText(page);

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const scroller = document.querySelector(
      '.timeline-scroller-touch'
    ) as HTMLElement | null;
    if (!scroller) {
      return { issues: ['missing timeline scroller'], ...scan.pageOverflow() };
    }
    const lanes = [...scroller.querySelectorAll('[data-track-id]')].map(
      (lane) => lane as HTMLElement
    );
    const clips = [...scroller.querySelectorAll('.clip-block')].map(
      (clip) => clip as HTMLElement
    );
    if (lanes.length === 0 || clips.length === 0) {
      return {
        issues: ['missing timeline lanes or clips'],
        ...scan.pageOverflow(),
      };
    }
    const rect = (el: Element) => el.getBoundingClientRect();
    for (const lane of lanes) {
      const label = lane.querySelector('.track-label') as HTMLElement | null;
      if (!label) {
        issues.push('missing lane label');
        continue;
      }
      const lr = rect(label);
      const laneRect = rect(lane);
      if (lr.width < 1 || lr.height < 1 || !(label.textContent ?? '').trim()) {
        issues.push('lane label has no visible name');
      }
      if (lr.top < laneRect.top - 1 || lr.bottom > laneRect.bottom + 1) {
        issues.push(
          `lane label escapes its lane top=${lr.top.toFixed(1)} bottom=${lr.bottom.toFixed(1)} lane=${laneRect.top.toFixed(1)}-${laneRect.bottom.toFixed(1)}`
        );
      }
      for (const clip of clips) {
        const cr = rect(clip);
        const overlapX =
          Math.min(lr.right, cr.right) - Math.max(lr.left, cr.left);
        const overlapY =
          Math.min(lr.bottom, cr.bottom) - Math.max(lr.top, cr.top);
        if (overlapX > 1 && overlapY > 1) {
          issues.push(
            `lane label ${JSON.stringify((label.textContent ?? '').trim())} covers clip overlap=${overlapX.toFixed(1)}x${overlapY.toFixed(1)}`
          );
        }
      }
    }
    for (const clip of clips) {
      const lane = clip.closest('[data-track-id]') as HTMLElement | null;
      if (!lane) continue;
      const cr = rect(clip);
      const laneRect = rect(lane);
      if (cr.top < laneRect.top - 1 || cr.bottom > laneRect.bottom + 1) {
        issues.push(
          `clip escapes its lane top=${cr.top.toFixed(1)} bottom=${cr.bottom.toFixed(1)} lane=${laneRect.top.toFixed(1)}-${laneRect.bottom.toFixed(1)}`
        );
      }
    }
    const labelled = lanes.filter(
      (lane) => lane.querySelector('.track-label') !== null
    );
    if (labelled.length !== lanes.length) {
      return { issues, ...scan.pageOverflow() };
    }
    const labelRect = (lane: HTMLElement) =>
      rect(lane.querySelector('.track-label') as HTMLElement);
    const labelsBefore = labelled.map((lane) => {
      const lr = labelRect(lane);
      return { left: lr.left, top: lr.top };
    });
    const clipsBefore = clips.map((clip) => rect(clip).left);
    scroller.scrollLeft = 150;
    const labelsAfter = labelled.map((lane) => {
      const lr = labelRect(lane);
      return { left: lr.left, top: lr.top };
    });
    const clipsAfter = clips.map((clip) => rect(clip).left);
    scroller.scrollLeft = 0;
    for (let index = 0; index < labelled.length; index += 1) {
      if (
        Math.abs(labelsAfter[index].left - labelsBefore[index].left) > 1 ||
        Math.abs(labelsAfter[index].top - labelsBefore[index].top) > 1
      ) {
        issues.push(
          `lane label ${index + 1} moved on pan left=${labelsBefore[index].left.toFixed(1)}->${labelsAfter[index].left.toFixed(1)}`
        );
      }
    }
    if (!clips.some((_, index) => clipsAfter[index] < clipsBefore[index] - 100)) {
      issues.push('timeline did not pan while checking lane labels');
    }
    return { issues, ...scan.pageOverflow() };
  });
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

for (const profile of labTextProfiles) {
  test.describe(`Lane name row on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps every lane label above the clips while it pins during a pan', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectLaneNamesClearOfClips(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

const SAVED_PROJECT_NAME =
  'UNBROKEN_PROJECT_NAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789';

/**
 * Audit a saved project with a long unbroken name. The Projects card and the
 * active-project badge both ellipsize it (148px of 484px showed at 1280px, and
 * 143px of 964px at 320px / 200%), so both need the full name in their title.
 */
const expectSavedProjectNameFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await openLabAtText(page, options.zoom);
  await page
    .locator('label.director-field', { hasText: 'Project name' })
    .locator('input')
    .fill(SAVED_PROJECT_NAME);
  await page.getByRole('button', { name: /SAVE AS NEW/i }).click();
  await expect(page.locator('.project-card').first()).toBeVisible({
    timeout: 15_000,
  });
  await settleLabText(page);

  const layout = await page.evaluate((name) => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const card = document.querySelector('.project-card') as HTMLElement | null;
    const open = card?.querySelector('.project-open') as HTMLElement | null;
    const nameEl = card?.querySelector('.project-name') as HTMLElement | null;
    const heading = document.querySelector(
      '.project-console .director-console-heading'
    ) as HTMLElement | null;
    const badge = heading?.querySelector(
      '.director-state'
    ) as HTMLElement | null;
    if (!card || !open || !nameEl || !heading || !badge) {
      return {
        issues: ['missing saved project card or active project badge'],
        ...scan.pageOverflow(),
      };
    }
    for (const [label, el] of [
      ['project card button', open],
      ['active project badge', badge],
    ] as const) {
      if (el.getAttribute('title') !== name) {
        issues.push(`${label} title missing full project name`);
      }
    }
    for (const [label, el, boundary] of [
      ['project card name', nameEl, card],
      ['active project badge', badge, heading],
    ] as const) {
      const rect = el.getBoundingClientRect();
      const bound = boundary.getBoundingClientRect();
      const style = getComputedStyle(el);
      if ((el.textContent ?? '').trim() !== name) {
        issues.push(`${label} text changed`);
      }
      if (style.textOverflow !== 'ellipsis' || style.whiteSpace !== 'nowrap') {
        issues.push(`${label} is not ellipsized on one line`);
      }
      if (el.scrollWidth <= el.clientWidth + 1) {
        issues.push(`${label} is no longer truncated`);
      }
      if (rect.left < bound.left - 1 || rect.right > bound.right + 1) {
        issues.push(`${label} escapes its section`);
      }
    }
    return { issues, ...scan.pageOverflow() };
  }, SAVED_PROJECT_NAME);
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const projectNameProfiles = [
  {
    name: '320×800 200% phone',
    options: { ...pixel7, viewport: { width: 320, height: 800 } },
    zoom: true,
  },
  {
    name: '1280×800 normal desktop',
    options: { viewport: { width: 1280, height: 800 } },
    zoom: false,
  },
];

for (const profile of projectNameProfiles) {
  test.describe(`Saved project name on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps the full saved project name in the card and badge titles', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectSavedProjectNameFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

const liveBroadcastProfiles: Array<{
  name: string;
  options: any;
  zoom: boolean;
  coarse: boolean;
}> = [
  {
    name: '360×800 200% phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
    zoom: true,
    coarse: true,
  },
  {
    name: '500×900 200% phone',
    options: { ...pixel7, viewport: { width: 500, height: 900 } },
    zoom: true,
    coarse: true,
  },
  {
    name: '540×900 200% phone',
    options: { ...pixel7, viewport: { width: 540, height: 900 } },
    zoom: true,
    coarse: true,
  },
  {
    name: 'Pixel 7 200% phone',
    options: pixel7,
    zoom: true,
    coarse: true,
  },
  {
    name: '1024×768 200% desktop',
    options: { viewport: { width: 1024, height: 768 }, hasTouch: true },
    zoom: true,
    coarse: true,
  },
  {
    name: '360×800 normal touch phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
    zoom: false,
    coarse: true,
  },
  {
    name: '1280×800 normal desktop',
    options: { viewport: { width: 1280, height: 800 } },
    zoom: false,
    coarse: false,
  },
];

for (const profile of liveBroadcastProfiles) {
  test.describe(`live Broadcast Kit on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps populated relay rows, viewer chips and live chat inside the console', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectPopulatedLiveBroadcastFits(page, {
        zoom: profile.zoom,
        coarse: profile.coarse,
      });
      expect(pageErrors).toEqual([]);
    });
  });
}

const longTextProfiles: Array<{
  name: string;
  options: any;
  zoom: boolean;
  coarse: boolean;
}> = [
  {
    name: '320×800 200%',
    options: { ...pixel7, viewport: { width: 320, height: 800 } },
    zoom: true,
    coarse: true,
  },
  {
    name: '1024×768 200% desktop',
    options: { viewport: { width: 1024, height: 768 }, hasTouch: true },
    zoom: true,
    coarse: true,
  },
  {
    name: '360×800 normal touch phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
    zoom: false,
    coarse: true,
  },
  {
    name: '1280×800 normal desktop',
    options: { viewport: { width: 1280, height: 800 } },
    zoom: false,
    coarse: false,
  },
];

for (const profile of longTextProfiles) {
  test.describe(`Director Console long text on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps progress, transcript, command exchange and action buttons inside the console', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectDirectorLongTextFits(page, {
        zoom: profile.zoom,
        coarse: profile.coarse,
      });
      expect(pageErrors).toEqual([]);
    });
  });
}

for (const profile of longTextProfiles) {
  test.describe(`Director long plan on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps long unbroken plan, attribution and section effects inside the console', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectDirectorLongPlanFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

for (const profile of longTextProfiles) {
  test.describe(`provider reply cards on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps AI feedback, AI Special Effects, Vision and Director Coach replies inside their cards', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectProviderCardsFit(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

for (const profile of longTextProfiles) {
  test.describe(`Film Maker populated states on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps blocked manifests, stitch errors and long section file names inside the panels', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerStatesFit(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

const fxApplyBoundaryProfiles = [
  {
    name: '500×900',
    options: { ...pixel7, viewport: { width: 500, height: 900 } },
  },
  {
    name: '540×900',
    options: { ...pixel7, viewport: { width: 540, height: 900 } },
  },
];

for (const profile of fxApplyBoundaryProfiles) {
  test.describe(`200% text zoom on ${profile.name} phone`, () => {
    test.use(profile.options);

    test('keeps the FX apply buttons inside their racks across the 16em boundary', async ({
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
      const expandFx = page.getByRole('button', {
        name: 'Expand the FX matrix',
        exact: true,
      });
      if ((await expandFx.count()) > 0) {
        await expandFx.first().tap();
        await expect(expandFx).toHaveCount(0);
      }
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );

      await expectFxApplyButtonsFit(page);
      expect(pageErrors).toEqual([]);
    });

    test('keeps the generated Director plan and command history inside the console across the 16em boundary', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto('/image-video-lab');
      await expect(page.locator('.project-console')).toBeVisible({
        timeout: 60_000,
      });

      await expectDirectorPlanFits(page);
      expect(pageErrors).toEqual([]);
    });

    test('keeps a long Director plan and section effects inside the console across the 16em boundary', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectDirectorLongPlanFits(page, { zoom: true });
      expect(pageErrors).toEqual([]);
    });

    test('keeps a populated capture card and relink picker inside the Lab across the 16em boundary', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectPopulatedDeckAndRelinkFit(page);
      expect(pageErrors).toEqual([]);
    });

    test('keeps populated Photo Studio and Audio Overlay cards inside the Lab across the 16em boundary', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectPopulatedMediaCardsFit(page, { zoom: true });
      expect(pageErrors).toEqual([]);
    });
  });
}


for (const profile of [
  {
    name: '320×800 phone',
    options: { ...pixel7, viewport: { width: 320, height: 800 } },
  },
  {
    name: '500×900 phone',
    options: { ...pixel7, viewport: { width: 500, height: 900 } },
  },
  {
    name: '1440×900 desktop',
    options: { viewport: { width: 1440, height: 900 } },
  },
]) {
  test.describe(`200% text zoom camera viewfinder on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps the offline viewfinder action and recovery inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectCameraOfflineAndRecovery(page, { zoom: true });
    });

    test('keeps the live viewfinder overlays clear inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveViewfinderFits(page, { zoom: true });
    });

    test('keeps a portrait live viewfinder top edge, flip and HUD in view', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveViewfinderFits(page, {
        zoom: true,
        frame: { width: 1080, height: 1920 },
        checkInView: true,
      });
    });

    test('brings the PROGRAM monitor into view when switching from the live camera', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectProgramMonitorAfterLiveInView(page, {
        zoom: true,
        frame: { width: 1080, height: 1920 },
      });
    });
  });
}

// Wide phone camera feeds (20:9 and 2.39:1) make the monitor card shorter
// than 16:9, so the live overlays have to share one row above the HUD.
for (const profile of [
  {
    name: '320×800 phone',
    options: { ...pixel7, viewport: { width: 320, height: 800 } },
  },
  {
    name: '360×800 phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
  },
  {
    name: '412×915 phone',
    options: { ...pixel7, viewport: { width: 412, height: 915 } },
  },
]) {
  test.describe(`200% text zoom wide live camera on ${profile.name}`, () => {
    test.use(profile.options);

    for (const feed of [
      { name: '20:9', width: 2400, height: 1080 },
      { name: '2.39:1', width: 2560, height: 1080 },
    ]) {
      test(`keeps ${feed.name} live overlays clear inside the monitor`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await expectLiveViewfinderFits(page, {
          zoom: true,
          frame: { width: feed.width, height: feed.height },
        });
      });
    }
  });
}

// Landscape phones with a portrait feed: the short-viewport height cap used to
// shrink a 9:16 card to ~85-97px wide even at 200% text. The 10rem width floor
// (320px at this text size) keeps the overlays inside the card, and the 42vh
// height cap plus the start scroll brings the monitor top edge, flip button and
// HUD into the visible scroller strip. Recording and offline recovery stay
// inside the monitor at this text size too.
for (const profile of [
  {
    name: '800×360 landscape phone',
    options: { ...pixel7, viewport: { width: 800, height: 360 } },
  },
  {
    name: '915×412 landscape phone',
    options: { ...pixel7, viewport: { width: 915, height: 412 } },
  },
  {
    name: '568×320 landscape phone',
    options: { ...pixel7, viewport: { width: 568, height: 320 } },
  },
]) {
  test.describe(`200% text zoom portrait live camera on ${profile.name}`, () => {
    test.use(profile.options);

    test('shows the idle PROGRAM monitor in view on first load', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectIdleProgramInView(page, { zoom: true });
    });

    test('keeps the monitor in view when the flip button receives focus', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectFlipFocusKeepsMonitorInView(page, {
        zoom: true,
        frame: { width: 1080, height: 1920 },
      });
    });

    for (const feed of [
      { name: '9:16', width: 1080, height: 1920 },
      { name: '3:4', width: 1080, height: 1440 },
    ]) {
      test(`keeps the ${feed.name} live viewfinder overlays in view inside the monitor`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await expectLiveViewfinderFits(page, {
          zoom: true,
          frame: { width: feed.width, height: feed.height },
          checkInView: true,
        });
      });

      test(`keeps the ${feed.name} recording badge and overlays inside the monitor`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await expectLiveViewfinderFits(page, {
          zoom: true,
          frame: { width: feed.width, height: feed.height },
          record: true,
          checkInView: true,
        });
      });
    }

    test('keeps the offline viewfinder action and retry inside the monitor', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectCameraOfflineAndRecovery(page, { zoom: true });
    });

    test('brings the monitor into view when the deck starts the camera from PROGRAM', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveViewfinderFits(page, {
        zoom: true,
        frame: { width: 1080, height: 1920 },
        startFromProgram: true,
        checkInView: true,
      });
    });

    test('brings the monitor into view after a denied start is retried', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectCameraRetryLiveInView(page, { zoom: true });
    });

    test('brings the PROGRAM monitor into view when switching from the live camera', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectProgramMonitorAfterLiveInView(page, {
        zoom: true,
        frame: { width: 1080, height: 1920 },
      });
    });

    test('keeps the PROGRAM monitor in view when rotating portrait and back', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectProgramMonitorAfterLiveInView(page, {
        zoom: true,
        frame: { width: 1080, height: 1920 },
        rotate: {
          portrait: { width: 390, height: 844 },
          landscape: profile.options.viewport,
        },
      });
    });

    test('keeps the live viewfinder fitted when rotating portrait and back', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await expectLiveCameraRotationInView(page, {
        zoom: true,
        landscape: profile.options.viewport,
      });
    });
  });
}

test.describe('camera viewfinder on 1280×800 desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('keeps the offline viewfinder action and recovery inside the monitor', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await expectCameraOfflineAndRecovery(page, { zoom: false });
  });

  test('keeps the live viewfinder overlays clear inside the monitor', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await expectLiveViewfinderFits(page, { zoom: false });
  });

  test('keeps a portrait live viewfinder top edge, flip and HUD in view', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await expectLiveViewfinderFits(page, {
      zoom: false,
      frame: { width: 1080, height: 1920 },
      checkInView: true,
    });
  });

  test('keeps a 200% text portrait live viewfinder top edge, flip and HUD in view', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await expectLiveViewfinderFits(page, {
      zoom: true,
      frame: { width: 1080, height: 1920 },
      checkInView: true,
    });
  });

  test('brings the PROGRAM monitor into view when switching from the live camera', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await expectProgramMonitorAfterLiveInView(page, {
      zoom: false,
      frame: { width: 1080, height: 1920 },
      checkTabs: true,
    });
  });

  test('brings the PROGRAM monitor into view when switching from the live camera at 200% text', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await expectProgramMonitorAfterLiveInView(page, {
      zoom: true,
      frame: { width: 1080, height: 1920 },
    });
  });
});

test.describe('200% text zoom embedded camera on 320×800 phone', () => {
  test.use({ ...pixel7, viewport: { width: 320, height: 800 } });

  test('keeps the frame-block exit inside the monitor', async ({ page }) => {
    test.setTimeout(120_000);
    await expectCameraOfflineAndRecovery(page, { zoom: true, embedded: true });
  });
});

/*
 * Production-build states that used to need window.ng seeding:
 * - a saved project whose stored media is gone opens the relink report;
 * - Photo Studio and Audio Overlay fed through their real file inputs;
 * - a CGI layer with an imported GLB model whose filename is one long token.
 * The long Director plan already runs through the real GENERATE SHOT PLAN and
 * ASSIGN SECTION EFFECTS buttons in the longTextProfiles block above.
 */

const LONG_RELINK_FILENAME =
  'very_long_missing_camera_original_filename_that_needs_relinking_2026.png';
const LONG_AUDIO_FILENAME =
  'a_very_long_music_bed_filename_that_runs_on_and_on_2026.wav';
const LONG_MODEL_FILENAME =
  'hero_model_with_a_very_long_unbroken_filename_ABCDEFGHIJKLMNOPQRSTUVWXYZ_2026.glb';

const tinyPng = () =>
  Buffer.from(TINY_CAPTURE_PNG.split(',')[1], 'base64');

/** A short mono 16-bit PCM tone the browser can decode as an audio bed. */
const toneWav = (seconds = 0.4, sampleRate = 8000) => {
  const samples = Math.floor(seconds * sampleRate);
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let index = 0; index < samples; index += 1) {
    buffer.writeInt16LE(
      Math.round(
        Math.sin((index / sampleRate) * 2 * Math.PI * 440) * 4000
      ),
      44 + index * 2
    );
  }
  return buffer;
};

const waitForLabReady = async (page: Page, zoom: boolean) => {
  await expect(page.locator('.cinema-resume-overlay')).toHaveCount(0, {
    timeout: 60_000,
  });
  if (zoom) {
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
  }
  await settleLabText(page);
  for (let index = 0; index < 24; index += 1) {
    const collapsed = page.locator(
      '.cinema-shell button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed.first().evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(50);
  }
};

const openReadyLab = async (page: Page, zoom: boolean) => {
  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  await waitForLabReady(page, zoom);
};

const expectSavedProjectRelinkFits = async (
  page: Page,
  options: { zoom: boolean; wrap: boolean }
) => {
  await openReadyLab(page, options.zoom);
  await ingestStill(page, LONG_RELINK_FILENAME);
  await page
    .locator('label.director-field', { hasText: 'Project name' })
    .locator('input')
    .fill('RELINK AUDIT PROJECT');
  await page.getByRole('button', { name: /SAVE AS NEW/i }).click();
  await expect(page.locator('.project-card').first()).toBeVisible({
    timeout: 15_000,
  });

  // Remove the stored footage and scratch drafts, then reopen the project the
  // way a phone does after the media is gone: the relink report asks for files.
  const removed = await page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open('SMUVE_OFFLINE_DB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const stores = ['cinema_media', 'cinema_drafts'].filter((store) =>
            db.objectStoreNames.contains(store)
          );
          const tx = db.transaction(stores, 'readwrite');
          let before = 0;
          const count = tx.objectStore('cinema_media').count();
          count.onsuccess = () => {
            before = count.result;
          };
          for (const store of stores) tx.objectStore(store).clear();
          tx.oncomplete = () => resolve(before);
          tx.onerror = () => reject(tx.error);
        };
      })
  );
  expect(removed).toBeGreaterThan(0);

  await page.reload();
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  await waitForLabReady(page, options.zoom);
  if ((await page.locator('.project-relink').count()) === 0) {
    await page
      .locator('.project-card .project-open')
      .first()
      .evaluate((el: HTMLButtonElement) => el.click());
  }
  await expect(page.locator('.project-relink')).toBeVisible({
    timeout: 10_000,
  });
  await settleLabText(page);

  const layout = await page.evaluate(
    ({ name, expectWrap }) => {
      const scan = (window as any).__labLayoutScanner;
      const issues: string[] = [];
      const box = document.querySelector(
        '.project-relink'
      ) as HTMLElement | null;
      const panel = box?.parentElement as HTMLElement | null;
      const nameEl = box?.querySelector(
        '.project-relink-name'
      ) as HTMLElement | null;
      const pick = box?.querySelector(
        '.project-relink-pick'
      ) as HTMLElement | null;
      if (!box || !panel || !nameEl || !pick) {
        return { issues: ['missing relink report'], ...scan.pageOverflow() };
      }
      const style = getComputedStyle(nameEl);
      const rect = nameEl.getBoundingClientRect();
      const boxRect = box.getBoundingClientRect();
      if ((nameEl.textContent ?? '').trim() !== name) {
        issues.push('relink filename text changed');
      }
      if (nameEl.getAttribute('title') !== name) {
        issues.push('relink filename title missing full name');
      }
      if (expectWrap) {
        if (
          style.whiteSpace !== 'normal' ||
          style.overflowWrap !== 'anywhere'
        ) {
          issues.push(
            `relink filename not wrapping ws=${style.whiteSpace} ow=${style.overflowWrap}`
          );
        }
        if (rect.height < parseFloat(style.fontSize) * 1.8) {
          issues.push(`relink filename did not wrap h=${rect.height.toFixed(1)}`);
        }
        if (
          nameEl.scrollWidth > nameEl.clientWidth + 1 ||
          nameEl.scrollHeight > nameEl.clientHeight + 1
        ) {
          issues.push('relink filename clips');
        }
      } else if (
        style.whiteSpace !== 'nowrap' ||
        style.textOverflow !== 'ellipsis' ||
        nameEl.scrollWidth <= nameEl.clientWidth + 1
      ) {
        issues.push(
          `relink filename not ellipsized ws=${style.whiteSpace} sw=${nameEl.scrollWidth} cw=${nameEl.clientWidth}`
        );
      }
      for (const [label, el] of [
        ['filename', nameEl],
        ['picker', pick],
      ] as Array<[string, HTMLElement]>) {
        const r = el.getBoundingClientRect();
        if (r.left < boxRect.left - 1 || r.right > boxRect.right + 1) {
          issues.push(`relink ${label} escapes report`);
        }
      }
      if (
        pick.scrollWidth > pick.clientWidth + 1 ||
        pick.scrollHeight > pick.clientHeight + 1
      ) {
        issues.push('relink picker clips');
      }
      if (pick.getBoundingClientRect().height < 43.5) {
        issues.push('relink picker below 44px');
      }
      for (const [label, el] of [
        ['report', box],
        ['panel', panel],
      ] as Array<[string, HTMLElement]>) {
        if (el.scrollWidth > el.clientWidth + 1) {
          issues.push(
            `relink ${label} overflow ${el.scrollWidth}/${el.clientWidth}`
          );
        }
      }
      return { issues, ...scan.pageOverflow() };
    },
    { name: LONG_RELINK_FILENAME, expectWrap: options.wrap }
  );
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const expectUploadedMediaCardsFit = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await openReadyLab(page, options.zoom);
  await page
    .locator('input[aria-label="Load a photo for the Photo Studio"]')
    .setInputFiles({
      name: 'location_scout_still_2026.png',
      mimeType: 'image/png',
      buffer: tinyPng(),
    });
  await expect(
    page.locator('img[alt="Photo loaded for the Photo Studio"]')
  ).toBeVisible({ timeout: 15_000 });
  await page
    .locator('input[aria-label="Add a music or voice bed from this device"]')
    .setInputFiles({
      name: LONG_AUDIO_FILENAME,
      mimeType: 'audio/wav',
      buffer: toneWav(),
    });
  await expect(page.locator('.audio-overlay-name')).toContainText(
    'a_very_long_music_bed',
    { timeout: 20_000 }
  );
  await expect(page.locator('.photo-talking-head')).toBeVisible({
    timeout: 10_000,
  });
  await settleLabText(page);

  const layout = await page.evaluate(
    (audio) => {
      const scan = (window as any).__labLayoutScanner;
      const issues: string[] = [];
      const narrowText = matchMedia('(max-width: 16em)').matches;
      const findCard = (title: string) => {
        const label = [...document.querySelectorAll('span')].find(
          (el) => (el.textContent ?? '').trim() === title
        );
        return label?.closest('.rounded-xl') as HTMLElement | null;
      };
      for (const title of ['Photo Studio', 'Audio Overlay']) {
        const card = findCard(title);
        if (!card) {
          issues.push(`missing card ${title}`);
          continue;
        }
        if (card.scrollWidth > card.clientWidth + 1) {
          issues.push(
            `${title} overflow sw=${card.scrollWidth} cw=${card.clientWidth}`
          );
        }
        issues.push(
          ...scan.scanChildren(card, {
            name: title,
            boundary: card,
            vertical: true,
            overflow: false,
            nowrap: false,
            targets:
              'button, select, input[type="text"], input[type="range"], input[type="file"], label',
          })
        );
      }
      const photoStudio = findCard('Photo Studio');
      const photoActions = photoStudio?.querySelector('.photo-actions');
      const talkingHead = document.querySelector(
        '.photo-talking-head-name'
      ) as HTMLElement | null;
      const audioNameEl = document.querySelector(
        '.audio-overlay-name'
      ) as HTMLElement | null;
      if (!photoStudio || !photoActions || !talkingHead || !audioNameEl) {
        issues.push('missing photo or audio state');
      } else {
        if (photoStudio.querySelectorAll('img').length !== 1) {
          issues.push('photo preview image missing');
        }
        const columns = getComputedStyle(photoActions)
          .gridTemplateColumns.trim()
          .split(/\s+/)
          .filter(Boolean).length;
        const expected = narrowText ? 1 : 2;
        if (columns !== expected) {
          issues.push(`photo action columns=${columns} expected=${expected}`);
        }
        for (const [label, el] of [
          ['talking head name', talkingHead],
          ['audio overlay name', audioNameEl],
        ] as Array<[string, HTMLElement]>) {
          if (
            getComputedStyle(el).whiteSpace === 'nowrap' ||
            el.scrollWidth > el.clientWidth + 1 ||
            el.scrollHeight > el.clientHeight + 1
          ) {
            issues.push(
              `${label} clips sw=${el.scrollWidth}/${el.clientWidth} sh=${el.scrollHeight}/${el.clientHeight}`
            );
          }
        }
        if (!(talkingHead.textContent ?? '').includes(audio)) {
          issues.push('talking head name missing audio filename');
        }
        if (!(audioNameEl.textContent ?? '').includes(audio)) {
          issues.push('audio overlay name missing filename');
        }
        if (matchMedia('(pointer: coarse)').matches) {
          for (const button of photoStudio.querySelectorAll(
            '.photo-actions button'
          )) {
            const r = button.getBoundingClientRect();
            if (r.width < 43.5 || r.height < 43.5) {
              issues.push(
                `photo action below 44px ${r.width.toFixed(1)}x${r.height.toFixed(1)}`
              );
            }
          }
        }
      }
      return {
        issues: [...new Set(issues)].slice(0, 30),
        ...scan.pageOverflow(),
      };
    },
    LONG_AUDIO_FILENAME
  );
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const expectCgiLongModelFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await openReadyLab(page, options.zoom);
  await ingestStill(page, 'cgi-long-model-clip.png');
  await page.getByRole('button', { name: 'ADD CGI LAYER' }).click();
  await expect(page.locator('app-cgi-scene-panel .cgi-card')).toBeVisible();
  await page
    .locator('app-cgi-scene-panel .cgi-import input[type="file"]')
    .setInputFiles({
      name: LONG_MODEL_FILENAME,
      mimeType: 'model/gltf-binary',
      buffer: minimalGlb(),
    });
  await expect(
    page.locator('app-cgi-scene-panel .cgi-object-kind')
  ).toHaveText('MODEL');
  await settleLabText(page);

  const layout = await page.evaluate((modelName) => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const panel = document.querySelector(
      'app-cgi-scene-panel'
    ) as HTMLElement | null;
    const card = panel?.querySelector('.cgi-card') as HTMLElement | null;
    if (!panel || !card) {
      return { issues: ['missing CGI panel'], ...scan.pageOverflow() };
    }
    const cardRect = card.getBoundingClientRect();
    const pick = [...card.querySelectorAll('.cgi-object-pick')].find((el) =>
      (el.textContent ?? '').includes('hero_model')
    ) as HTMLElement | null;
    const legend = card.querySelector(
      '.cgi-object-editor legend'
    ) as HTMLElement | null;
    if (!pick || !legend) {
      return { issues: ['missing imported model parts'], ...scan.pageOverflow() };
    }
    if ((pick.textContent ?? '').trim() !== modelName) {
      issues.push('object pick lost the model filename');
    }
    if ((legend.textContent ?? '').trim() !== `${modelName} · Object`) {
      issues.push('editor legend lost the model filename');
    }
    for (const [label, el] of [
      ['object pick', pick],
      ['editor legend', legend],
    ] as Array<[string, HTMLElement]>) {
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.left < cardRect.left - 1 || r.right > cardRect.right + 1) {
        issues.push(`${label} escapes the CGI card`);
      }
      if (style.whiteSpace !== 'normal') {
        issues.push(`${label} whiteSpace=${style.whiteSpace}`);
      }
      if (el.scrollWidth > el.clientWidth + 1) {
        issues.push(
          `${label} overflows sw=${el.scrollWidth} cw=${el.clientWidth}`
        );
      }
      if (el.scrollHeight > el.clientHeight + 1) {
        issues.push(
          `${label} clips height sh=${el.scrollHeight} ch=${el.clientHeight}`
        );
      }
      if (r.height < parseFloat(style.fontSize) * 1.8) {
        issues.push(`${label} did not wrap`);
      }
    }
    if (card.scrollWidth > card.clientWidth + 1) {
      issues.push(`CGI card overflow sw=${card.scrollWidth} cw=${card.clientWidth}`);
    }
    issues.push(
      ...scan.scanChildren(card, {
        name: 'CGI',
        boundary: card,
        vertical: true,
        overflow: false,
        nowrap: false,
        targets: 'button, select, input[type="number"], input[type="file"]',
      })
    );
    return {
      issues: [...new Set(issues)].slice(0, 30),
      ...scan.pageOverflow(),
    };
  }, LONG_MODEL_FILENAME);
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const productionStateProfiles = [
  {
    name: '320×800 200% phone',
    options: { ...pixel7, viewport: { width: 320, height: 800 } },
    zoom: true,
  },
  {
    name: '360×800 normal touch phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
    zoom: false,
  },
  {
    name: '1280×800 normal desktop',
    options: { viewport: { width: 1280, height: 800 } },
    zoom: false,
  },
];

const productionRelinkProfiles = [
  {
    name: '360×800 normal touch phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
    zoom: false,
    wrap: true,
  },
  {
    name: '1280×800 normal desktop',
    options: { viewport: { width: 1280, height: 800 } },
    zoom: false,
    wrap: false,
  },
];

for (const profile of productionRelinkProfiles) {
  test.describe(`Saved project relink on ${profile.name}`, () => {
    test.use(profile.options);

    test('wraps a long missing filename on touch and ellipsizes it on desktop', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectSavedProjectRelinkFits(page, {
        zoom: profile.zoom,
        wrap: profile.wrap,
      });
      expect(pageErrors).toEqual([]);
    });
  });
}

for (const profile of productionStateProfiles) {
  test.describe(`Uploaded Photo Studio and Audio Overlay on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps real uploaded photo and audio cards inside the Lab', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectUploadedMediaCardsFit(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Imported GLB long filename on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps the model name and axis controls inside the CGI card', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectCgiLongModelFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

/*
 * Desktop normal-size audit of the remaining states that had no production
 * test: the Photo Studio result actions after Enhance and Cut out, a long
 * list of saved projects read back from storage, and the CGI panel with a
 * full object list plus a long imported model filename and a keyframe.
 */

const desktopNormalProfiles = [
  {
    name: '1280×800 normal desktop',
    options: { viewport: { width: 1280, height: 800 } },
  },
  {
    name: '1024×768 normal desktop',
    options: { viewport: { width: 1024, height: 768 } },
  },
];

const expectPhotoStudioResultsFitOnDesktop = async (page: Page) => {
  await page.route('**/api/ai/**', (route) => {
    const url = route.request().url();
    if (url.endsWith('/photo/enhance') || url.endsWith('/photo/cutout')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'image', url: TINY_CAPTURE_PNG }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    });
  });
  await openReadyLab(page, false);
  await page
    .locator('input[aria-label="Load a photo for the Photo Studio"]')
    .setInputFiles({
      name: 'location_scout_still_2026.png',
      mimeType: 'image/png',
      buffer: tinyPng(),
    });
  await expect(
    page.locator('img[alt="Photo loaded for the Photo Studio"]')
  ).toBeVisible({ timeout: 15_000 });
  await page
    .locator('.photo-studio .photo-actions button')
    .filter({ hasText: /Enhance/i })
    .click();
  await expect(page.locator('img[alt="Enhanced photo"]')).toBeVisible({
    timeout: 15_000,
  });
  await page
    .locator('.photo-studio .photo-actions button')
    .filter({ hasText: /Cut out/i })
    .click();
  await expect(page.locator('img[alt="Cutout photo"]')).toBeVisible({
    timeout: 15_000,
  });
  await page
    .locator('input[aria-label="Add a music or voice bed from this device"]')
    .setInputFiles({
      name: LONG_AUDIO_FILENAME,
      mimeType: 'audio/wav',
      buffer: toneWav(),
    });
  await expect(page.locator('.audio-overlay-name')).toContainText(
    'a_very_long_music_bed',
    { timeout: 20_000 }
  );
  await expect(page.locator('.photo-talking-head')).toBeVisible({
    timeout: 10_000,
  });
  // Press the real result action: the enhanced still cuts onto the overlay lane.
  await page
    .locator('.photo-studio button')
    .filter({ hasText: 'Place on lane' })
    .first()
    .click();
  await expect(page.locator('.ai-feedback-card')).toContainText(
    'PLACED ON THE OVERLAY LANE',
    { timeout: 10_000 }
  );
  await expect(
    page.locator('.clip-block').filter({ hasText: 'Enhanced Photo' }).first()
  ).toBeVisible({ timeout: 10_000 });
  await settleLabText(page);

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const label = [...document.querySelectorAll('span')].find(
      (el) => (el.textContent ?? '').trim() === 'Photo Studio'
    );
    const card = label?.closest('.rounded-xl') as HTMLElement | null;
    if (!card) {
      return { issues: ['missing Photo Studio card'], ...scan.pageOverflow() };
    }
    const cardRect = card.getBoundingClientRect();
    const images = [...card.querySelectorAll('img')];
    if (images.length !== 3) issues.push(`images=${images.length}`);
    for (const image of images) {
      const r = image.getBoundingClientRect();
      if (r.left < cardRect.left - 1 || r.right > cardRect.right + 1) {
        issues.push(`image escapes card: ${image.getAttribute('alt')}`);
      }
      if (image.scrollWidth > image.clientWidth + 1) {
        issues.push(`image overflows: ${image.getAttribute('alt')}`);
      }
    }
    const actionGrid = card.querySelector('.photo-actions');
    if (!actionGrid) {
      issues.push('missing photo actions');
    } else {
      const columns = getComputedStyle(actionGrid)
        .gridTemplateColumns.trim()
        .split(/\s+/)
        .filter(Boolean).length;
      if (columns !== 2) issues.push(`photo action columns=${columns}`);
    }
    const buttons = [...card.querySelectorAll('button')];
    const place = buttons.filter((b) =>
      (b.textContent ?? '').includes('Place on lane')
    );
    if (place.length !== 2) issues.push(`place buttons=${place.length}`);
    if (
      !buttons.some((b) =>
        (b.textContent ?? '').toLowerCase().includes('make it talk')
      )
    ) {
      issues.push('missing talking head button');
    }
    for (const button of buttons) {
      const r = button.getBoundingClientRect();
      const text = (button.textContent ?? '').trim().slice(0, 30);
      if (r.left < cardRect.left - 1 || r.right > cardRect.right + 1) {
        issues.push(`button escapes card: ${text}`);
      }
      if (
        button.scrollWidth > button.clientWidth + 1 ||
        button.scrollHeight > button.clientHeight + 1
      ) {
        issues.push(`button clips: ${text}`);
      }
    }
    const talkingHead = card.querySelector(
      '.photo-talking-head-name'
    ) as HTMLElement | null;
    if (!talkingHead) {
      issues.push('missing talking head name');
    } else if (
      talkingHead.scrollWidth > talkingHead.clientWidth + 1 ||
      talkingHead.scrollHeight > talkingHead.clientHeight + 1
    ) {
      issues.push('talking head name clips');
    }
    if (card.scrollWidth > card.clientWidth + 1) {
      issues.push(
        `Photo Studio overflow sw=${card.scrollWidth} cw=${card.clientWidth}`
      );
    }
    issues.push(
      ...scan.scanChildren(card, {
        name: 'Photo Studio',
        boundary: card,
        vertical: true,
        overflow: false,
        nowrap: false,
        targets: 'button, select, input[type="file"], label',
      })
    );
    return {
      issues: [...new Set(issues)].slice(0, 30),
      ...scan.pageOverflow(),
    };
  });
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const expectLongProjectListFitsOnDesktop = async (page: Page) => {
  await openReadyLab(page, false);
  // Save one real, openable project through the UI, then add 29 older records
  // to storage so the list is long and one card can be reopened for real.
  await page
    .locator('label.director-field', { hasText: 'Project name' })
    .locator('input')
    .fill('REAL LIST PROJECT');
  await page.getByRole('button', { name: /SAVE AS NEW/i }).click();
  await expect(page.locator('.project-card').first()).toBeVisible({
    timeout: 15_000,
  });
  const seeded = await page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open('SMUVE_OFFLINE_DB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(['cinema_projects'], 'readwrite');
          const store = tx.objectStore('cinema_projects');
          const now = Date.now();
          const extra = 29;
          for (let index = 0; index < extra; index += 1) {
            const name =
              index % 3 === 0
                ? `LONG_${'X'.repeat(70)}_${index}`
                : `Project ${index} — ${index % 2 ? 'Film director cut' : 'Music video master'} with a moderately long name`;
            store.put({
              id: `p${index}`,
              name,
              createdAt: now - index * 1000,
              updatedAt: now - (index + 1) * 60000,
              productionMode: index % 2 ? 'music' : 'movie',
              presetName:
                index % 4 === 0 ? 'Cinema Wide 2.39:1' : 'Vertical 9:16',
              clipCount: index * 3,
              markerCount: index,
              musicBarsPerPart: 8,
              needsMediaCount: index % 5 === 0 ? 2 : 0,
              snapshot: { version: 12 },
            });
          }
          tx.oncomplete = () => resolve(extra);
          tx.onerror = () => reject(tx.error);
        };
      })
  );
  expect(seeded).toBe(29);
  await page.reload();
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  await waitForLabReady(page, false);
  await expect(page.locator('.project-list .project-card')).toHaveCount(30, {
    timeout: 15_000,
  });
  await page
    .locator('.project-card .project-open[title="REAL LIST PROJECT"]')
    .evaluate((el: HTMLButtonElement) => el.click());
  await expect(
    page.locator('.project-card.active .project-name')
  ).toHaveText('REAL LIST PROJECT', { timeout: 15_000 });
  await expect(page.locator('.cinema-resume-overlay')).toHaveCount(0, {
    timeout: 15_000,
  });
  await settleLabText(page);

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const list = document.querySelector('.project-list') as HTMLElement | null;
    const consoleEl = document.querySelector(
      '.project-console'
    ) as HTMLElement | null;
    if (!list || !consoleEl) {
      return { issues: ['missing project list'], ...scan.pageOverflow() };
    }
    if (list.scrollWidth > list.clientWidth + 1) {
      issues.push(`project list overflow sw=${list.scrollWidth} cw=${list.clientWidth}`);
    }
    if (consoleEl.scrollWidth > consoleEl.clientWidth + 1) {
      issues.push(
        `project console overflow sw=${consoleEl.scrollWidth} cw=${consoleEl.clientWidth}`
      );
    }
    const listRect = list.getBoundingClientRect();
    const cards = [...list.querySelectorAll('.project-card')] as HTMLElement[];
    for (const card of cards) {
      const r = card.getBoundingClientRect();
      if (r.left < listRect.left - 1 || r.right > listRect.right + 1) {
        issues.push('project card escapes list');
      }
      if (card.scrollWidth > card.clientWidth + 1) {
        issues.push(
          `project card overflow sw=${card.scrollWidth} cw=${card.clientWidth}`
        );
      }
      const cardRect = card.getBoundingClientRect();
      for (const button of [...card.querySelectorAll('button')]) {
        const br = button.getBoundingClientRect();
        if (br.left < cardRect.left - 1 || br.right > cardRect.right + 1) {
          issues.push(`project button escapes card: ${button.className}`);
        }
        if (
          button.classList.contains('project-maker') &&
          (button.scrollWidth > button.clientWidth + 1 ||
            button.scrollHeight > button.clientHeight + 1)
        ) {
          issues.push('maker button clips');
        }
        if (
          button.classList.contains('project-open') &&
          !button.getAttribute('title')
        ) {
          issues.push('open button missing title');
        }
      }
      const remove = card.querySelector('.project-delete');
      if (!remove) {
        issues.push('missing delete button');
      } else {
        const dr = remove.getBoundingClientRect();
        if (dr.width < 43.5 || dr.height < 43.5) {
          issues.push(
            `delete button too small ${dr.width.toFixed(1)}x${dr.height.toFixed(1)}`
          );
        }
      }
    }
    return {
      issues: [...new Set(issues)].slice(0, 30),
      cards: cards.length,
      ...scan.pageOverflow(),
    };
  });
  expect(layout.issues).toEqual([]);
  expect(layout.cards).toBe(30);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const expectCgiFullObjectListFitsOnDesktop = async (page: Page) => {
  await openReadyLab(page, false);
  await ingestStill(page, 'cgi-desktop-clip.png');
  await page.getByRole('button', { name: 'ADD CGI LAYER' }).click();
  const addObject = page.getByRole('button', { name: 'ADD OBJECT' });
  await expect(addObject).toBeVisible();
  for (let index = 0; index < 3; index += 1) await addObject.click();
  await page
    .locator('app-cgi-scene-panel .cgi-import input[type="file"]')
    .setInputFiles({
      name: LONG_MODEL_FILENAME,
      mimeType: 'model/gltf-binary',
      buffer: minimalGlb(),
    });
  await expect(
    page.locator('app-cgi-scene-panel .cgi-object-kind')
  ).toHaveText('MODEL');
  await page
    .locator('app-cgi-scene-panel button')
    .filter({ hasText: '+ KEY @' })
    .first()
    .click();
  await settleLabText(page);

  const layout = await page.evaluate((modelName) => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const panel = document.querySelector(
      'app-cgi-scene-panel'
    ) as HTMLElement | null;
    const card = panel?.querySelector('.cgi-card') as HTMLElement | null;
    const list = panel?.querySelector('.cgi-objects') as HTMLElement | null;
    if (!panel || !card || !list) {
      return { issues: ['missing CGI panel'], ...scan.pageOverflow() };
    }
    const cardRect = card.getBoundingClientRect();
    if (card.scrollWidth > card.clientWidth + 1) {
      issues.push(`CGI card overflow sw=${card.scrollWidth} cw=${card.clientWidth}`);
    }
    if (list.scrollWidth > list.clientWidth + 1) {
      issues.push(
        `CGI object list overflow sw=${list.scrollWidth} cw=${list.clientWidth}`
      );
    }
    const rows = [...list.querySelectorAll('.cgi-object')];
    if (rows.length !== 5) issues.push(`CGI objects=${rows.length}`);
    for (const row of rows) {
      if ((row as HTMLElement).scrollWidth > (row as HTMLElement).clientWidth + 1) {
        issues.push('CGI object row overflow');
      }
    }
    const pick = [...list.querySelectorAll('.cgi-object-pick')].find((el) =>
      (el.textContent ?? '').includes('hero_model')
    ) as HTMLElement | null;
    const legend = card.querySelector(
      '.cgi-object-editor legend'
    ) as HTMLElement | null;
    if (!pick || !legend) {
      return { issues: ['missing imported model parts'], ...scan.pageOverflow() };
    }
    if ((pick.textContent ?? '').trim() !== modelName) {
      issues.push('model pick lost the filename');
    }
    if ((legend.textContent ?? '').trim() !== `${modelName} · Object`) {
      issues.push('editor legend lost the filename');
    }
    for (const [label, el] of [
      ['model pick', pick],
      ['editor legend', legend],
    ] as Array<[string, HTMLElement]>) {
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.left < cardRect.left - 1 || r.right > cardRect.right + 1) {
        issues.push(`${label} escapes the CGI card`);
      }
      if (style.whiteSpace !== 'normal') {
        issues.push(`${label} whiteSpace=${style.whiteSpace}`);
      }
      if (el.scrollWidth > el.clientWidth + 1) {
        issues.push(`${label} overflows sw=${el.scrollWidth} cw=${el.clientWidth}`);
      }
      if (el.scrollHeight > el.clientHeight + 1) {
        issues.push(`${label} clips height sh=${el.scrollHeight} ch=${el.clientHeight}`);
      }
    }
    for (const input of [...card.querySelectorAll('.cgi-axis-grid input')]) {
      const r = input.getBoundingClientRect();
      if (r.width < 30) {
        issues.push(`axis input narrow ${r.width.toFixed(1)}`);
      }
    }
    issues.push(
      ...scan.scanChildren(card, {
        name: 'CGI',
        boundary: card,
        vertical: true,
        overflow: false,
        nowrap: false,
        targets: 'button, select, input[type="number"], input[type="file"]',
      })
    );
    return {
      issues: [...new Set(issues)].slice(0, 30),
      listScrollHeight: list.scrollHeight,
      listClientHeight: list.clientHeight,
      ...scan.pageOverflow(),
    };
  }, LONG_MODEL_FILENAME);
  expect(layout.issues).toEqual([]);
  expect(layout.listScrollHeight).toBeGreaterThan(layout.listClientHeight);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

for (const profile of desktopNormalProfiles) {
  test.describe(`Photo Studio result actions on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps enhanced, cutout and talking-head actions inside the card', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectPhotoStudioResultsFitOnDesktop(page);
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Long project list on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps thirty saved projects and their actions inside the sidebar', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectLongProjectListFitsOnDesktop(page);
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`CGI full object list on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps five objects, a keyframe and a long model name inside the card', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectCgiFullObjectListFitsOnDesktop(page);
      expect(pageErrors).toEqual([]);
    });
  });
}

/*
 * Production-build checks for the states that used to be seeded only:
 * - Capture Deck tray fed by a real camera shutter on a fake video track;
 * - Broadcast Kit taken ON AIR through the real GO LIVE click against a
 *   mocked /api/users/:id/live-streams POST;
 * - the boot resume overlay, held open by delaying cinema_projects reads,
 *   showing the long saved project name while the project reopens.
 */

const RESUME_OVERLAY_NAME =
  'RESUME_PROBE_LONG_PROJECT_ABCDEFGHIJKLMNOPQRSTUVWXYZ_2026_OK';

const installFakeVideoCamera = async (page: Page) => {
  await page.addInitScript(() => {
    if (!navigator.mediaDevices) return;
    navigator.mediaDevices.enumerateDevices = async () =>
      [
        {
          deviceId: 'front',
          kind: 'videoinput',
          label: 'Front Camera',
          groupId: 'g1',
        },
        {
          deviceId: 'rear',
          kind: 'videoinput',
          label: 'Back Camera',
          groupId: 'g2',
        },
        { deviceId: 'mic', kind: 'audioinput', label: 'Built-in Mic', groupId: 'g3' },
      ] as unknown as MediaDeviceInfo[];
    navigator.mediaDevices.getUserMedia = async (
      constraints?: MediaStreamConstraints
    ) => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#10b981';
      ctx.fillRect(0, 0, 640, 360);
      const stream = canvas.captureStream(5);
      const video = (constraints?.video ?? {}) as MediaTrackConstraints;
      const requested = video.deviceId as { exact?: string } | undefined;
      const deviceId = requested?.exact === 'rear' ? 'rear' : 'front';
      const facingMode = deviceId === 'rear' ? 'environment' : 'user';
      const track = stream.getVideoTracks()[0];
      track.getSettings = () =>
        ({
          width: 640,
          height: 360,
          frameRate: 30,
          deviceId,
          facingMode,
        }) as MediaTrackSettings;
      track.getCapabilities = () =>
        ({
          width: { max: 1920 },
          height: { max: 1080 },
          frameRate: { max: 60 },
          facingMode: ['user', 'environment'],
        }) as unknown as MediaTrackCapabilities;
      track.applyConstraints = async () => {};
      return stream;
    };
  });
};

const expectCaptureTrayProductionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await installFakeVideoCamera(page);
  await openReadyLab(page, options.zoom);
  const start = page.locator(
    'button.capture-shutter[aria-label="Start camera"]'
  );
  await expect(start).toBeEnabled({ timeout: 10_000 });
  await start.click();
  const photo = page.locator('button[aria-label="Take a photo"]');
  await expect(photo).toBeEnabled({ timeout: 20_000 });
  await photo.click();
  await expect(page.locator('.capture-card')).toHaveCount(1, {
    timeout: 20_000,
  });
  await photo.click();
  await expect(page.locator('.capture-card')).toHaveCount(2, {
    timeout: 20_000,
  });
  await settleLabText(page);

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const list = document.querySelector(
      '.capture-tray-list'
    ) as HTMLElement | null;
    const tray = document.querySelector('.capture-tray') as HTMLElement | null;
    const cards = [...document.querySelectorAll('.capture-card')] as HTMLElement[];
    if (!list || !tray || cards.length !== 2) {
      return { issues: ['missing capture tray'], ...scan.pageOverflow() };
    }
    if (tray.scrollWidth > tray.clientWidth + 1) {
      issues.push(`capture tray overflow sw=${tray.scrollWidth} cw=${tray.clientWidth}`);
    }
    const listRect = list.getBoundingClientRect();
    const scrollLeft = list.scrollLeft;
    const contentRight = listRect.left - scrollLeft + list.scrollWidth + 1;
    const coarse = matchMedia('(pointer: coarse)').matches;
    for (const card of cards) {
      const cardRect = card.getBoundingClientRect();
      if (
        cardRect.left < listRect.left - scrollLeft - 1 ||
        cardRect.right > contentRight
      ) {
        issues.push('capture card escapes tray content');
      }
      if (card.scrollWidth > card.clientWidth + 1) {
        issues.push(
          `capture card overflow sw=${card.scrollWidth} cw=${card.clientWidth}`
        );
      }
      if (cardRect.width > list.clientWidth + 1) {
        issues.push('capture card wider than tray');
      }
      const name = (card.querySelector('.capture-name')?.textContent ?? '').trim();
      if (!name.includes('Camera Photo')) {
        issues.push(`capture name changed: ${name}`);
      }
      for (const button of [...card.querySelectorAll('.capture-card-actions button')]) {
        const br = button.getBoundingClientRect();
        if (br.left < cardRect.left - 1 || br.right > cardRect.right + 1) {
          issues.push(`capture action escapes: ${button.getAttribute('aria-label')}`);
        }
        if (br.height < 43.5 || (coarse && br.width < 43.5)) {
          issues.push(
            `capture action too small: ${button.getAttribute('aria-label')} ${br.width.toFixed(1)}x${br.height.toFixed(1)}`
          );
        }
      }
      for (const text of [...card.querySelectorAll('.capture-name, .capture-sub')] as HTMLElement[]) {
        if (
          text.scrollWidth > text.clientWidth + 1 ||
          text.scrollHeight > text.clientHeight + 1
        ) {
          issues.push(`capture text clips: ${text.className}`);
        }
      }
    }
    return {
      issues: [...new Set(issues)].slice(0, 30),
      names: cards.map((card) =>
        (card.querySelector('.capture-name')?.textContent ?? '').trim()
      ),
      ...scan.pageOverflow(),
    };
  });
  expect(layout.issues).toEqual([]);
  expect(layout.names).toEqual(['Camera Photo 2', 'Camera Photo 1']);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const expectLiveBroadcastProductionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await page.addInitScript(() => {
    localStorage.setItem('smuve_jwt_token', 'e2e.jwt.token');
    localStorage.setItem('smuve_jwt_source', 'api');
  });
  await installFakeVideoCamera(page);
  await page.route('**/api/users/*/live-streams', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 77,
        shareToken: 'tok-live-probe-1',
        hostId: 'user_e2e_exec',
        hostDisplayName: 'Executive Artist',
        platform: 'smuve',
        gameId: null,
        lobbyId: null,
        payload: null,
        active: true,
        startedAt: '2026-12-30T09:00:00.000Z',
        endedAt: null,
        viewerJoins: 0,
        shareUrl: 'https://smuve.live/watch/tok-live-probe-1',
      }),
    });
  });
  await openReadyLab(page, options.zoom);
  await page
    .locator('.production-mode-card')
    .filter({ hasText: 'Social Streaming' })
    .click();
  const consoleEl = page.locator('.broadcast-console');
  await expect(consoleEl).toBeVisible({ timeout: 10_000 });
  await waitForLabReady(page, options.zoom);
  await page
    .locator('.broadcast-console button')
    .filter({ hasText: /^\s*GO LIVE\s*$/ })
    .first()
    .click();
  await expect(consoleEl).toContainText('ON AIR', { timeout: 20_000 });
  await expect(page.locator('.ai-feedback-card')).toContainText(
    'SMUVE IS LIVE',
    { timeout: 10_000 }
  );
  await settleLabText(page);

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const consoleEl = document.querySelector(
      '.broadcast-console'
    ) as HTMLElement | null;
    if (!consoleEl) {
      return { issues: ['missing Broadcast Kit'], ...scan.pageOverflow() };
    }
    const text = consoleEl.textContent ?? '';
    if (consoleEl.scrollWidth > consoleEl.clientWidth + 1) {
      issues.push(
        `Broadcast Kit overflow sw=${consoleEl.scrollWidth} cw=${consoleEl.clientWidth}`
      );
    }
    issues.push(
      ...scan.scanChildren(consoleEl, {
        name: 'broadcast',
        boundary: consoleEl,
        vertical: true,
        overflow: false,
        nowrap: false,
        targets: 'button, select, input, textarea, a',
      })
    );
    const actions = [...consoleEl.querySelectorAll('.director-actions button')].map(
      (button) => ({
        text: (button.textContent ?? '').trim().replace(/\s+/g, ' '),
        disabled: (button as HTMLButtonElement).disabled,
      })
    );
    const action = (label: string) =>
      actions.find((entry) => entry.text === label);
    if (!action('GO LIVE')?.disabled) issues.push('GO LIVE is not disabled on air');
    if (action('END LIVE')?.disabled !== false) issues.push('END LIVE is not enabled on air');
    if (action('COPY VIEWER LINK')?.disabled !== false) {
      issues.push('COPY VIEWER LINK is not enabled on air');
    }
    if (!text.includes('LIVE — COPY THE VIEWER LINK')) {
      issues.push('Broadcast Kit next step is not live');
    }
    return { issues: [...new Set(issues)].slice(0, 30), ...scan.pageOverflow() };
  });
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const expectBootResumeOverlayFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await openReadyLab(page, options.zoom);
  await ingestStill(page, 'resume-probe-clip.png');
  await page
    .locator('label.director-field', { hasText: 'Project name' })
    .locator('input')
    .fill(RESUME_OVERLAY_NAME);
  await page.getByRole('button', { name: /SAVE AS NEW/i }).click();
  await expect(page.locator('.project-card').first()).toBeVisible({
    timeout: 15_000,
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem('smuve_cinema_last_project')
      )
    )
    .not.toBeNull();

  // Hold the boot project read so the real resume overlay stays on screen long
  // enough to measure; no component state is touched.
  await page.addInitScript(() => {
    for (const method of ['get', 'getAll'] as const) {
      const original = (IDBObjectStore.prototype as any)[method];
      (IDBObjectStore.prototype as any)[method] = function (
        this: IDBObjectStore,
        ...args: any[]
      ) {
        const request = original.apply(this, args) as IDBRequest;
        if (this.name !== 'cinema_projects') return request;
        return new Proxy(request, {
          set(target: any, prop: string | symbol, value: any) {
            if (prop === 'onsuccess') {
              target.onsuccess = (event: Event) =>
                setTimeout(() => value.call(target, event), 1800);
              return true;
            }
            target[prop] = value;
            return true;
          },
          get(target: any, prop: string | symbol) {
            const value = target[prop];
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      };
    }
  });
  await page.reload();
  await page.waitForSelector('.cinema-resume-overlay', {
    state: 'visible',
    timeout: 20_000,
  });
  await page.waitForFunction(
    (name) =>
      (document.querySelector('.cinema-resume-title')?.textContent ?? '').includes(
        name
      ),
    RESUME_OVERLAY_NAME,
    { timeout: 15_000 }
  );

  const layout = await page.evaluate((name) => {
    const issues: string[] = [];
    const root = document.querySelector('.cinema-resume-overlay') as HTMLElement | null;
    const card = root?.querySelector('.cinema-resume-card') as HTMLElement | null;
    const pulse = root?.querySelector('.cinema-resume-pulse') as HTMLElement | null;
    const copy = root?.querySelector('.cinema-resume-copy') as HTMLElement | null;
    const title = root?.querySelector('.cinema-resume-title') as HTMLElement | null;
    const detail = root?.querySelector('.cinema-resume-detail') as HTMLElement | null;
    if (!root || !card || !pulse || !copy || !title || !detail) {
      return { issues: ['missing resume overlay parts'] };
    }
    const rootRect = root.getBoundingClientRect();
    if (
      Math.abs(rootRect.left) > 1 ||
      Math.abs(rootRect.top) > 1 ||
      Math.abs(rootRect.width - window.innerWidth) > 1 ||
      Math.abs(rootRect.height - window.innerHeight) > 1
    ) {
      issues.push('resume overlay does not cover the viewport');
    }
    const cardRect = card.getBoundingClientRect();
    for (const el of [card, pulse, copy, title, detail] as HTMLElement[]) {
      const rect = el.getBoundingClientRect();
      if (
        rect.left < -1 ||
        rect.right > window.innerWidth + 1 ||
        rect.top < -1 ||
        rect.bottom > window.innerHeight + 1
      ) {
        issues.push(`resume ${el.className} leaves viewport`);
      }
      if (
        el !== card &&
        (rect.left < cardRect.left - 1 ||
          rect.right > cardRect.right + 1 ||
          rect.top < cardRect.top - 1 ||
          rect.bottom > cardRect.bottom + 1)
      ) {
        issues.push(`resume ${el.className} escapes card`);
      }
      if (el !== card && el.scrollWidth > el.clientWidth + 1) {
        issues.push(`resume ${el.className} overflows`);
      }
    }
    if (root.scrollWidth > root.clientWidth + 1) issues.push('resume overlay overflow');
    if (card.scrollWidth > card.clientWidth + 1) issues.push('resume card overflow');
    if (copy.scrollWidth > copy.clientWidth + 1) issues.push('resume copy overflow');
    if (!(title.textContent ?? '').includes(name)) {
      issues.push('resume title lost the project name');
    }
    return { issues };
  }, RESUME_OVERLAY_NAME);
  expect(layout.issues).toEqual([]);

  await expect(page.locator('.cinema-resume-overlay')).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 15_000,
  });
};

for (const profile of productionStateProfiles) {
  test.describe(`Capture Deck real camera tray on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps two real shutter photos and their actions inside the tray', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectCaptureTrayProductionFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Live Broadcast Kit go-live on ${profile.name}`, () => {
    test.use(profile.options);

    test('takes the real GO LIVE path on air and keeps its actions inside the console', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectLiveBroadcastProductionFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

const resumeOverlayProfiles = productionStateProfiles.filter(
  (profile) => profile.zoom || profile.options.viewport.width === 1280
);

for (const profile of resumeOverlayProfiles) {
  test.describe(`Boot resume overlay on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps the boot resume overlay and long project name inside the viewport', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectBootResumeOverlayFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

/*
 * Production checks for the remaining populated and failure states:
 * - Broadcast Kit with two live viewers over the real socket handshake, one
 *   direct and one relayed through TURN with poor latency and bitrate, plus
 *   incoming and sent live-chat lines. RTCPeerConnection is stubbed with
 *   deterministic stats because the peer itself has no remote browser.
 * - Photo Studio Enhance and Cut out server error replies, including a long
 *   unbroken provider code, with no result image and editable buttons back.
 */

const installFakePeerConnections = async (page: Page) => {
  await page.addInitScript(() => {
    let peerCount = 0;
    class FakeStats {
      private rows = new Map<string, any>();
      constructor(rows: [string, any][]) {
        for (const [key, value] of rows) {
          this.rows.set(key, { ...value, id: key });
        }
      }
      forEach(cb: (value: any) => void) {
        this.rows.forEach((value) => cb(value));
      }
      get(key: string) {
        return this.rows.get(key);
      }
    }
    class FakeRTCPeerConnection {
      connectionState = 'new';
      onicecandidate: ((event: any) => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      localDescription: any = null;
      private startedAt = Date.now();
      private index: number;
      constructor() {
        peerCount += 1;
        this.index = peerCount;
      }
      addTrack() {
        return { replaceTrack: async () => {} };
      }
      async createOffer() {
        return {
          type: 'offer',
          sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n',
        };
      }
      async setLocalDescription(description: any) {
        this.localDescription = description;
        this.connectionState = 'connected';
        setTimeout(() => this.onconnectionstatechange?.(), 0);
      }
      async setRemoteDescription() {}
      async addIceCandidate() {}
      close() {
        this.connectionState = 'closed';
      }
      async getStats() {
        const relay = this.index % 2 === 0;
        const elapsed = Date.now() - this.startedAt;
        const bytes = (relay ? 50_000 : 100_000) + elapsed * (relay ? 35 : 250);
        return new FakeStats([
          [
            'pair-1',
            {
              type: 'candidate-pair',
              state: 'succeeded',
              selected: true,
              nominated: true,
              localCandidateId: 'local-1',
              remoteCandidateId: 'remote-1',
              currentRoundTripTime: relay ? 0.52 : 0.08,
              bytesSent: bytes,
            },
          ],
          [
            'local-1',
            { type: 'local-candidate', candidateType: relay ? 'relay' : 'host' },
          ],
          ['remote-1', { type: 'remote-candidate', candidateType: 'host' }],
          ['rtp-video', { type: 'outbound-rtp', kind: 'video', bytesSent: bytes }],
          [
            'rtp-audio',
            { type: 'outbound-rtp', kind: 'audio', bytesSent: bytes / 10 },
          ],
        ]);
      }
    }
    (window as any).RTCPeerConnection = FakeRTCPeerConnection;
  });
};

const expectLiveBroadcastPopulatedProductionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  let hostToken: string | null = null;
  let server: any = null;
  let echoCount = 0;
  await page.routeWebSocket(/socket\.io\//, (ws) => {
    server = ws;
    ws.send(
      '0{"sid":"e2e-engine","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}'
    );
    ws.onMessage((raw) => {
      const text = typeof raw === 'string' ? raw : raw.toString();
      if (text.startsWith('40')) {
        ws.send('40{"sid":"e2e-socket"}');
        return;
      }
      if (text === '2') {
        ws.send('3');
        return;
      }
      if (!text.startsWith('42')) return;
      try {
        const [event, data] = JSON.parse(text.slice(2));
        if (event === 'live_stream_host_join') {
          hostToken = data?.token ?? null;
        }
        if (event === 'live_stream_chat') {
          echoCount += 1;
          server?.send(
            '42' +
              JSON.stringify([
                'live_stream_chat_message',
                {
                  id: `chat-echo-${echoCount}`,
                  fromUserId: 'user_e2e_exec',
                  fromUserName: 'Executive Artist',
                  message: data?.message,
                  timestamp: Date.now(),
                },
              ])
          );
        }
      } catch {
        /* ignore non-chat frames */
      }
    });
  });
  await page.addInitScript(() => {
    localStorage.setItem('smuve_jwt_token', 'e2e.jwt.token');
    localStorage.setItem('smuve_jwt_source', 'api');
  });
  await installFakeVideoCamera(page);
  await installFakePeerConnections(page);
  await page.route('**/live-streams/ice*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        iceServers: [{ urls: 'stun:stun.example.test:3478' }],
        turn: {
          configured: true,
          managed: true,
          available: true,
          source: 'cloudflare',
        },
      }),
    })
  );
  await page.route('**/api/users/*/live-streams', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 77,
        shareToken: 'tok-live-probe-1',
        hostId: 'user_e2e_exec',
        hostDisplayName: 'Executive Artist',
        platform: 'smuve',
        gameId: null,
        lobbyId: null,
        payload: null,
        active: true,
        startedAt: '2026-12-30T09:00:00.000Z',
        endedAt: null,
        viewerJoins: 0,
        shareUrl: 'https://smuve.live/watch/tok-live-probe-1',
      }),
    });
  });
  await openReadyLab(page, options.zoom);
  await page
    .locator('.production-mode-card')
    .filter({ hasText: 'Social Streaming' })
    .click();
  const consoleEl = page.locator('.broadcast-console');
  await expect(consoleEl).toBeVisible({ timeout: 10_000 });
  await page
    .locator('.broadcast-console button')
    .filter({ hasText: /^\s*GO LIVE\s*$/ })
    .first()
    .click();
  await expect(consoleEl).toContainText('ON AIR', { timeout: 20_000 });
  await expect.poll(() => hostToken, { timeout: 15_000 }).not.toBeNull();

  const sendEvent = (event: string, data: unknown) => {
    if (!server) throw new Error('socket server not connected');
    server.send('42' + JSON.stringify([event, data]));
  };
  sendEvent('live_stream_viewer_joined', {
    streamToken: hostToken,
    socketId: 'viewer-1',
    viewerName: 'Maya Chen',
  });
  sendEvent('live_stream_viewer_joined', {
    streamToken: hostToken,
    socketId: 'viewer-2',
    viewerName:
      'Maya Longviewer-Name-With-A-Very-Long-Unbroken-Handle_2026',
  });
  sendEvent('live_stream_chat_message', {
    id: 'chat-in-1',
    fromUserId: 'viewer-1',
    fromUserName: 'Maya Chen',
    message:
      'Hello from the audience — this line is long enough to wrap several times at 320 pixels and 200 percent text size, including an unbroken token ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ.',
    timestamp: Date.now(),
  });
  sendEvent('live_stream_chat_message', {
    id: 'chat-in-2',
    fromUserId: 'viewer-2',
    fromUserName:
      'A_Very_Long_Unbroken_Viewer_Handle_Without_Any_Spaces_2026_XYZ',
    message: 'Second line.',
    timestamp: Date.now(),
  });

  const strip = page.locator('app-live-relay-strip');
  const chat = page.locator('app-live-chat');
  const chips = strip.locator('.relay-chip');
  await expect(chips).toHaveCount(2, { timeout: 10_000 });
  await expect(chat.locator('.live-chat-line')).toHaveCount(2, {
    timeout: 10_000,
  });
  await expect(
    strip.locator('.relay-row').filter({ hasText: 'Turn Relay' }).locator('.relay-value')
  ).toHaveText('MANAGED TURN READY', { timeout: 10_000 });
  await expect(
    strip.locator('.relay-row').filter({ hasText: 'Feed Route' }).locator('.relay-value')
  ).toHaveText('1 DIRECT | 1 RELAY | 1 POOR', { timeout: 12_000 });
  await expect(chips.nth(0)).toContainText('Maya Chen · direct 80 MS', {
    timeout: 12_000,
  });
  await expect(chips.nth(0)).toHaveClass(/direct/);
  await expect(chips.nth(0)).toContainText(/\d+\.\d MBPS/);
  await expect(chips.nth(1)).toContainText('relay 520 MS', {
    timeout: 12_000,
  });
  await expect(chips.nth(1)).toHaveClass(/relay/);
  await expect(chips.nth(1)).toHaveClass(/poor/);
  await expect(chips.nth(1).locator('.relay-flag')).toHaveText('POOR');
  await expect(chips.nth(1)).toContainText(/\d+ KBPS/);
  const poorTitle = (await chips.nth(1).getAttribute('title')) ?? '';
  expect(poorTitle).toContain('relayed through TURN');
  expect(poorTitle).toContain('high round-trip time (520 ms');
  expect(poorTitle).toContain('low bitrate');
  const healthLimits = await strip
    .locator('.relay-row')
    .filter({ hasText: 'Health Limits' })
    .locator('.relay-value')
    .innerText();
  expect(healthLimits).toMatch(/^\d+\/\d+ MS · \d+\/\d+ KBPS$/);

  const chatInput = chat.locator('input[aria-label="Live chat message"]');
  await expect(chatInput).toBeEnabled();
  await expect(chatInput).toHaveAttribute('placeholder', 'Message');
  await chatInput.fill('Host reply from the studio');
  await chat.locator('.live-chat-composer button').click();
  await expect(chat.locator('.live-chat-line')).toHaveCount(3, {
    timeout: 10_000,
  });
  await expect(chat.locator('.live-chat-line').last()).toContainText(
    'Host reply from the studio'
  );
  await expect(chatInput).toHaveValue('');
  await settleLabText(page);

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const consoleEl = document.querySelector(
      '.broadcast-console'
    ) as HTMLElement | null;
    const stripEl = document.querySelector(
      'app-live-relay-strip'
    ) as HTMLElement | null;
    const chatEl = document.querySelector('app-live-chat') as HTMLElement | null;
    if (!consoleEl || !stripEl || !chatEl) {
      return { issues: ['missing populated Broadcast Kit parts'], ...scan.pageOverflow() };
    }
    if (consoleEl.scrollWidth > consoleEl.clientWidth + 1) {
      issues.push(
        `Broadcast Kit overflow sw=${consoleEl.scrollWidth} cw=${consoleEl.clientWidth}`
      );
    }
    issues.push(
      ...scan.scanChildren(consoleEl, {
        name: 'broadcast',
        boundary: consoleEl,
        vertical: true,
        overflow: false,
        nowrap: false,
        targets: 'button, select, input, textarea, a',
      })
    );
    const consoleRect = consoleEl.getBoundingClientRect();
    for (const el of [stripEl, chatEl]) {
      const rect = el.getBoundingClientRect();
      if (rect.left < consoleRect.left - 1 || rect.right > consoleRect.right + 1) {
        issues.push(`${el.tagName.toLowerCase()} escapes console`);
      }
      if (el.scrollWidth > el.clientWidth + 1) {
        issues.push(
          `${el.tagName.toLowerCase()} overflow sw=${el.scrollWidth} cw=${el.clientWidth}`
        );
      }
    }
    issues.push(
      ...scan.scanChildren(stripEl, {
        name: 'relay strip',
        boundary: stripEl,
        vertical: true,
        overflow: false,
        nowrap: false,
      })
    );
    issues.push(
      ...scan.scanChildren(chatEl, {
        name: 'live chat',
        boundary: chatEl,
        vertical: false,
        overflow: false,
        nowrap: false,
        targets: 'button, input',
      })
    );
    for (const chip of [...stripEl.querySelectorAll('.relay-chip')] as HTMLElement[]) {
      if (chip.scrollWidth > chip.clientWidth + 1) {
        issues.push(`relay chip clips: ${(chip.textContent ?? '').trim()}`);
      }
    }
    const list = chatEl.querySelector('.live-chat-list') as HTMLElement | null;
    if (!list) issues.push('missing live chat list');
    else if (list.scrollWidth > list.clientWidth + 1) {
      issues.push(`live chat list overflows sw=${list.scrollWidth} cw=${list.clientWidth}`);
    }
    for (const line of [...chatEl.querySelectorAll('.live-chat-line')] as HTMLElement[]) {
      const lineRect = line.getBoundingClientRect();
      if (lineRect.left < consoleRect.left - 1 || lineRect.right > consoleRect.right + 1) {
        issues.push('live chat line escapes console');
      }
      if (line.scrollWidth > line.clientWidth + 1) {
        issues.push(`live chat line overflows sw=${line.scrollWidth} cw=${line.clientWidth}`);
      }
      for (const part of [...line.children] as HTMLElement[]) {
        const partRect = part.getBoundingClientRect();
        if (partRect.left < lineRect.left - 1 || partRect.right > lineRect.right + 1) {
          issues.push('live chat line part escapes line');
        }
        if (part.scrollWidth > part.clientWidth + 1) {
          issues.push('live chat line part overflows');
        }
      }
    }
    return {
      issues: [...new Set(issues)].slice(0, 30),
      chatCount: (chatEl.querySelector('.live-chat-count')?.textContent ?? '').trim(),
      chips: [...stripEl.querySelectorAll('.relay-chip')].map((chip) =>
        (chip.textContent ?? '').trim().replace(/\s+/g, ' ')
      ),
      routes: [...stripEl.querySelectorAll('.relay-value')].map((el) =>
        (el.textContent ?? '').trim()
      ),
      ...scan.pageOverflow(),
    };
  });
  expect(layout.issues).toEqual([]);
  expect(layout.chatCount).toBe('3');
  expect(layout.chips.length).toBe(2);
  expect(layout.chips[0]).toContain('Maya Chen · direct 80 MS');
  expect(layout.chips[1]).toContain('relay 520 MS');
  expect(layout.chips[1]).toContain('POOR');
  expect(layout.routes[0]).toBe('MANAGED TURN READY');
  expect(layout.routes[1]).toBe('1 DIRECT | 1 RELAY | 1 POOR');
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const expectPhotoStudioFailuresProductionFit = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await page.route('**/api/ai/photo/enhance', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error:
          'ENHANCE_UPSTREAM_FAILED: provider rejected the upscale request because the account quota is exhausted; check Settings → AI Provider.',
      }),
    })
  );
  await page.route('**/api/ai/photo/cutout', (route) =>
    route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'CUTOUT_PROVIDER_ERROR_' + 'X'.repeat(90),
      }),
    })
  );
  await openReadyLab(page, options.zoom);
  const tiny = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  await page
    .locator('input[aria-label="Load a photo for the Photo Studio"]')
    .setInputFiles({ name: 'photo-failure.png', mimeType: 'image/png', buffer: tiny });
  const studio = page.locator('.photo-studio');
  const feedback = page.locator('.ai-feedback-card');
  await expect(
    studio.locator('img[alt="Photo loaded for the Photo Studio"]')
  ).toBeVisible({ timeout: 10_000 });
  const enhance = studio.locator('button').filter({ hasText: 'Enhance' });
  const cutout = studio.locator('button').filter({ hasText: 'Cut out' });

  await enhance.click();
  await expect(feedback).toContainText('ENHANCE_UPSTREAM_FAILED', {
    timeout: 10_000,
  });
  await expect(feedback).toContainText('CHECK SETTINGS');
  await expect(enhance).toBeEnabled();
  await expect(cutout).toBeEnabled();
  await expect(studio.locator('img[alt="Enhanced photo"]')).toHaveCount(0);
  await expect(studio.locator('button', { hasText: 'Place on lane' })).toHaveCount(0);

  await cutout.click();
  await expect(feedback).toContainText('CUTOUT_PROVIDER_ERROR_', {
    timeout: 10_000,
  });
  await expect(feedback).toContainText('X'.repeat(40));
  await expect(studio.locator('img[alt="Cutout photo"]')).toHaveCount(0);
  await expect(enhance).toBeEnabled();
  await expect(cutout).toBeEnabled();
  await settleLabText(page);

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const studio = document.querySelector('.photo-studio') as HTMLElement | null;
    const feedback = document.querySelector(
      '.ai-feedback-card'
    ) as HTMLElement | null;
    const aside = document.querySelector('.cinema-aside') as HTMLElement | null;
    if (!studio || !feedback || !aside) {
      return { issues: ['missing Photo Studio or feedback card'], ...scan.pageOverflow() };
    }
    const studioRect = studio.getBoundingClientRect();
    const parentRect = studio.parentElement!.getBoundingClientRect();
    if (studioRect.left < parentRect.left - 1 || studioRect.right > parentRect.right + 1) {
      issues.push('Photo Studio escapes its column');
    }
    if (studio.scrollWidth > studio.clientWidth + 1) {
      issues.push(`Photo Studio overflow sw=${studio.scrollWidth} cw=${studio.clientWidth}`);
    }
    const buttons = [...studio.querySelectorAll('button')] as HTMLButtonElement[];
    if (buttons.length !== 2) issues.push(`photo buttons=${buttons.length}`);
    for (const button of buttons) {
      const text = (button.textContent ?? '').trim();
      const rect = button.getBoundingClientRect();
      if (rect.left < studioRect.left - 1 || rect.right > studioRect.right + 1) {
        issues.push(`photo button escapes: ${text}`);
      }
      if (button.scrollWidth > button.clientWidth + 1 || button.scrollHeight > button.clientHeight + 1) {
        issues.push(`photo button clips: ${text}`);
      }
      if (button.disabled) issues.push(`photo button still busy: ${text}`);
    }
    for (const img of [...studio.querySelectorAll('img')] as HTMLElement[]) {
      const rect = img.getBoundingClientRect();
      if (rect.left < studioRect.left - 1 || rect.right > studioRect.right + 1) {
        issues.push('Photo Studio image escapes card');
      }
    }
    issues.push(
      ...scan.scanChildren(studio, {
        name: 'Photo Studio',
        boundary: studio,
        vertical: true,
        overflow: false,
        nowrap: false,
        targets: 'button, select, input[type="file"], label',
      })
    );
    const feedbackRect = feedback.getBoundingClientRect();
    const asideRect = aside.getBoundingClientRect();
    if (feedbackRect.left < asideRect.left - 1 || feedbackRect.right > asideRect.right + 1) {
      issues.push('AI feedback escapes sidebar');
    }
    if (feedback.scrollWidth > feedback.clientWidth + 1) {
      issues.push(`AI feedback overflow sw=${feedback.scrollWidth} cw=${feedback.clientWidth}`);
    }
    const copy = feedback.querySelector('p') as HTMLElement | null;
    if (!copy) issues.push('missing AI feedback text');
    else if (
      copy.scrollWidth > copy.clientWidth + 1 ||
      copy.scrollHeight > copy.clientHeight + 1
    ) {
      issues.push(`AI feedback text clips sw=${copy.scrollWidth} cw=${copy.clientWidth} sh=${copy.scrollHeight} ch=${copy.clientHeight}`);
    } else if (!(copy.textContent ?? '').includes('CUTOUT_PROVIDER_ERROR_')) {
      issues.push('AI feedback lost the cutout error');
    }
    return { issues: [...new Set(issues)].slice(0, 30), ...scan.pageOverflow() };
  });
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

for (const profile of productionStateProfiles) {
  test.describe(`Populated Broadcast Kit on ${profile.name}`, () => {
    test.use(profile.options);

    test('shows relay chips, viewer health and live chat inside the console', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectLiveBroadcastPopulatedProductionFits(page, {
        zoom: profile.zoom,
      });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Photo Studio failure replies on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps Enhance and Cut out errors inside the card and sidebar', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectPhotoStudioFailuresProductionFit(page, {
        zoom: profile.zoom,
      });
      expect(pageErrors).toEqual([]);
    });
  });
}
