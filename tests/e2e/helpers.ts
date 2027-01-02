import { expect, type Page } from '@playwright/test';
import { APP_SECURITY_CONFIG } from '../../src/app/app.security';

/**
 * True for phone viewports used by the e2e sweeps: up to 768px wide on any
 * pointer, or a short landscape handset up to 932px wide. Specs that sweep
 * these sizes use it to turn on touch emulation, because the Studio gates
 * its phone-landscape CSS on `(pointer: coarse)`.
 */
export function isPhoneViewport(viewport: { width: number; height: number }): boolean {
  return (
    viewport.width <= 768 ||
    (viewport.width <= 932 && viewport.height <= 500 && viewport.height < viewport.width)
  );
}

/**
 * Stand-in for the app's API during e2e runs.
 *
 * The profile endpoint is stateful: the app GETs `/api/profile/:userId` on every
 * boot and POSTs `/api/profile` on every save. Answering both with a blanket
 * `{}` made the app believe the cloud held an empty profile — a reload then
 * replaced the artist's record with a fresh one and every pathway vanished,
 * while the app still reported a cloud sync that never happened. Keeping one
 * profile per user in memory makes a reload behave like a real backend.
 */
export async function mockAppApi(page: Page) {
  const profiles = new Map<string, unknown>();

  await page.route('**/api/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;

    // A save keeps the record the app will read back after a reload.
    if (request.method() === 'POST' && path.endsWith('/profile')) {
      try {
        const body = request.postDataJSON() as {
          userId?: string;
          profileData?: unknown;
        };
        if (body?.userId && body.profileData) {
          profiles.set(body.userId, body.profileData);
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true }),
        });
      } catch {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: '{}',
        });
      }
    }

    // No stored record means "this account has no cloud copy", not an empty
    // profile: a 404 sends the app to its local backup.
    const profileRead = path.match(/\/profile\/([^/]+)$/);
    if (profileRead) {
      const stored = profiles.get(decodeURIComponent(profileRead[1]));
      return route.fulfill({
        status: stored === undefined ? 404 : 200,
        contentType: 'application/json',
        body: stored === undefined ? '{}' : JSON.stringify(stored),
      });
    }

    const body =
      path.endsWith('/security/logs') || path.endsWith('/security/sessions')
        ? '[]'
        : '{}';
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body,
    });
  });
}

/**
 * Seed an authenticated session the way AuthService actually persists it:
 * a base64(`JSON(user)|auth_salt`) blob in SESSION storage under
 * `smuve_auth_session`. Sessions moved from localStorage to sessionStorage
 * (with a salt-integrity check on load), so seeding localStorage never
 * authenticated — every auth-gated e2e spec silently redirected to /login.
 */
export async function seedAuthenticatedSession(page: Page) {
  const user = {
    id: 'user_e2e_exec',
    email: 'e2e@smuve.test',
    artistName: 'Executive Artist',
    role: 'Artist',
    permissions: ['STANDARD'],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    lastLogin: new Date('2026-01-01T00:00:00.000Z'),
    profileCompleteness: 100,
  };

  const session = Buffer.from(
    `${JSON.stringify(user)}|${APP_SECURITY_CONFIG.auth_salt}`
  ).toString('base64');

  await page.addInitScript(
    ({ authSession }) => {
      sessionStorage.setItem('smuve_auth_session', authSession);
    },
    { authSession: session }
  );
}

/**
 * Seed three saved projects, including long names, an active project and a
 * media warning, so the Projects panel renders the same populated cards a
 * returning user sees. Display-only fixture: it skips IndexedDB, so a real
 * Delete click would reload an empty list from storage.
 */
export async function seedPopulatedProjects(page: Page) {
  await page.evaluate(() => {
    const host = document.querySelector('app-image-video-lab');
    const component = (window as any).ng?.getComponent?.(host);
    if (!component) throw new Error('Lab component not found');
    const now = Date.now();
    const make = (
      id: string,
      name: string,
      productionMode: 'film' | 'music',
      presetName: string,
      clipCount: number,
      markerCount: number,
      musicBarsPerPart: number,
      needsMediaCount: number
    ) => ({
      id,
      name,
      createdAt: now - 8_000_000,
      updatedAt: now - Number(id.slice(1)) * 600_000,
      productionMode,
      presetName,
      clipCount,
      markerCount,
      musicBarsPerPart,
      needsMediaCount,
    });
    component.cinemaProjects.projects.set([
      make(
        'p1',
        'THE LAST ORCHESTRA OF THE NORTHERN COAST — DIRECTOR CUT',
        'film',
        'Cinema Wide 2.39:1',
        12,
        34,
        8,
        3
      ),
      make(
        'p2',
        'Midnight Bassline Music Video Master Extended',
        'music',
        'Vertical 9:16',
        4,
        7,
        16,
        0
      ),
      make('p3', 'Quick test', 'film', 'Square 1:1', 1, 0, 8, 0),
    ]);
    component.cinemaProjects.activeProjectId.set('p2');
  });
  await expect(page.locator('app-image-video-lab .project-card')).toHaveCount(
    3
  );
}

/**
 * Populated Projects cards must stay inside the aside at normal and zoomed
 * text sizes: long names ellipsize, metadata wraps, and Delete stays visible.
 * Below 16em (a phone at 200% text zoom) Delete moves below the card body.
 */
export async function expectPopulatedProjectsFit(page: Page) {
  const collapsed = page.locator(
    '.project-console .section-toggle[aria-expanded="false"]'
  );
  if ((await collapsed.count()) > 0) {
    await collapsed.first().click();
    await expect(collapsed).toHaveCount(0);
  }
  await seedPopulatedProjects(page);
  const layout = await page.evaluate(() => {
    const shell = document.querySelector('.cinema-shell') as HTMLElement;
    const consoleEl = document.querySelector('.project-console') as HTMLElement;
    const heading = document.querySelector(
      '.director-console-heading'
    ) as HTMLElement;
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
    const headingRect = heading.getBoundingClientRect();
    const headingEscaped: string[] = [];
    if (heading.scrollWidth > heading.clientWidth + 1) {
      headingEscaped.push(
        `heading sw=${heading.scrollWidth} cw=${heading.clientWidth}`
      );
    }
    for (const el of [...heading.querySelectorAll('*')].filter(visible)) {
      const rect = el.getBoundingClientRect();
      if (
        rect.left < headingRect.left - 1 ||
        rect.right > headingRect.right + 1
      ) {
        headingEscaped.push(`${label(el)} escapes the heading`);
      }
    }
    const cards = [...document.querySelectorAll('.project-card')]
      .filter(visible)
      .map((card) => {
        const cardEl = card as HTMLElement;
        const cardRect = cardEl.getBoundingClientRect();
        const name = (
          card.querySelector('.project-name')?.textContent ?? ''
        ).trim();
        const body = card.querySelector('.project-body') as HTMLElement;
        const del = card.querySelector('.project-delete') as HTMLElement;
        const open = card.querySelector('.project-open') as HTMLElement;
        const maker = card.querySelector('.project-maker') as HTMLElement;
        const bodyRect = body.getBoundingClientRect();
        const delRect = del.getBoundingClientRect();
        const escaped: string[] = [];
        const overlaps: string[] = [];
        const clipped: string[] = [];
        if (cardEl.scrollWidth > cardEl.clientWidth + 1) {
          escaped.push(`card sw=${cardEl.scrollWidth} cw=${cardEl.clientWidth}`);
        }
        const inside = [
          body,
          del,
          open,
          maker,
          ...card.querySelectorAll(
            '.project-open > *, .project-maker > *'
          ),
        ];
        for (const el of inside.filter(visible)) {
          const rect = el.getBoundingClientRect();
          if (rect.left < cardRect.left - 1 || rect.right > cardRect.right + 1) {
            escaped.push(`${label(el)} escapes the card`);
          }
          if (rect.left < -1 || rect.right > window.innerWidth + 1) {
            escaped.push(`${label(el)} leaves the viewport`);
          }
        }
        for (const el of [
          open,
          maker,
          ...card.querySelectorAll('.project-meta, .project-warning'),
        ].filter(visible)) {
          if (el.scrollWidth > el.clientWidth + 1) {
            clipped.push(
              `${label(el)} sw=${el.scrollWidth} cw=${el.clientWidth}`
            );
          }
        }
        const compare = (a: Element, b: Element) => {
          const ar = a.getBoundingClientRect();
          const br = b.getBoundingClientRect();
          const overlapX =
            Math.min(ar.right, br.right) - Math.max(ar.left, br.left);
          const overlapY =
            Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top);
          if (overlapX > 1 && overlapY > 1) {
            overlaps.push(`${label(a)} overlaps ${label(b)}`);
          }
        };
        for (const block of [open, maker].filter(visible)) {
          compare(block, del);
        }
        for (const parent of [open, maker]) {
          const kids = [...parent.children].filter(visible);
          for (let i = 0; i < kids.length; i += 1) {
            for (let j = i + 1; j < kids.length; j += 1) {
              compare(kids[i], kids[j]);
            }
          }
        }
        const placement =
          delRect.top >= bodyRect.bottom - 1
            ? 'below'
            : delRect.left >= bodyRect.right - 1
              ? 'side'
              : 'overlap';
        return {
          name,
          placement,
          deleteWidth: delRect.width,
          cardScrollWidth: cardEl.scrollWidth,
          cardClientWidth: cardEl.clientWidth,
          escaped: [...new Set(escaped)],
          overlaps: [...new Set(overlaps)],
          clipped: [...new Set(clipped)],
        };
      });
    return {
      narrowLayout: matchMedia('(max-width: 16em)').matches,
      cards,
      headingEscaped: [...new Set(headingEscaped)],
      headingScrollWidth: heading.scrollWidth,
      headingClientWidth: heading.clientWidth,
      consoleScrollWidth: consoleEl.scrollWidth,
      consoleClientWidth: consoleEl.clientWidth,
      shellScrollWidth: shell.scrollWidth,
      shellClientWidth: shell.clientWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    };
  });
  expect(layout.cards).toHaveLength(3);
  expect(layout.headingEscaped).toEqual([]);
  expect(layout.headingScrollWidth).toBeLessThanOrEqual(
    layout.headingClientWidth + 1
  );
  expect(layout.consoleScrollWidth).toBeLessThanOrEqual(
    layout.consoleClientWidth + 1
  );
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(
    layout.viewportWidth + 1
  );
  for (const card of layout.cards) {
    expect(card.cardScrollWidth, card.name).toBeLessThanOrEqual(
      card.cardClientWidth + 1
    );
    expect(card.escaped, card.name).toEqual([]);
    expect(card.overlaps, card.name).toEqual([]);
    expect(card.clipped, card.name).toEqual([]);
    expect(card.deleteWidth, card.name).toBeGreaterThanOrEqual(44);
    expect(card.placement, card.name).toBe(
      layout.narrowLayout ? 'below' : 'side'
    );
  }

  // Geometry is not enough: each Delete button must also take focus and be
  // the element hit at its center, with no overlay covering it.
  const deletes = page.locator('.project-delete');
  for (let index = 0; index < 3; index += 1) {
    const button = deletes.nth(index);
    await button.scrollIntoViewIfNeeded();
    const hit = await button.evaluate((el) => {
      const control = el as HTMLButtonElement;
      control.focus();
      const rect = control.getBoundingClientRect();
      const target = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2
      );
      return {
        focused: document.activeElement === control,
        uncovered: target === control || control.contains(target),
        disabled: control.disabled,
      };
    });
    expect(hit.focused, `Delete ${index + 1} focus`).toBe(true);
    expect(hit.uncovered, `Delete ${index + 1} uncovered`).toBe(true);
    expect(hit.disabled, `Delete ${index + 1} enabled`).toBe(false);
  }
}

/**
 * The Academy dialog must keep its head, chapters and actions inside the
 * shell at normal and 200% text sizes. At 200% on a phone, the shell scrolls
 * as one surface so the lesson body never shrinks to a sliver.
 */
export async function expectAcademyDialogFits(page: Page) {
  await page.locator('.learn-launch').click();
  await expect(page.locator('.learn-overlay')).toBeVisible();

  const audit = (lesson: string) =>
    page.evaluate((lesson) => {
      const root = document.querySelector('.learn-overlay') as HTMLElement;
      if (!root) throw new Error('Academy dialog not found');
      const shell = root.querySelector('.learn-shell') as HTMLElement;
      const head = root.querySelector('.learn-head') as HTMLElement;
      const body = root.querySelector('.learn-body') as HTMLElement;
      const player = root.querySelector('.learn-player') as HTMLElement;
      const detail = root.querySelector('.learn-detail') as HTMLElement;
      const actions = root.querySelector(
        '.learn-head-actions'
      ) as HTMLElement;
      const close = root.querySelector('.learn-close') as HTMLElement;
      const progress = root.querySelector(
        '.learn-progress-label'
      ) as HTMLElement;
      const show = root.querySelector('.learn-show') as HTMLElement;
      const master = root.querySelector('.learn-master') as HTMLElement;
      const video = root.querySelector('.learn-video') as HTMLElement;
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
      const shellRect = shell.getBoundingClientRect();
      const escaped: string[] = [];
      const clipped: string[] = [];
      const overlaps: string[] = [];
      const scoped = [
        head,
        body,
        player,
        detail,
        actions,
        close,
        progress,
        ...root.querySelectorAll(
          'button, .learn-head h2, .learn-head p, .learn-chapter-copy > *, .learn-player-caption > span, .learn-detail > *'
        ),
      ];
      for (const el of scoped.filter(visible)) {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (rect.left < -1 || rect.right > window.innerWidth + 1) {
          escaped.push(`${label(el)} leaves the viewport`);
        }
        if (
          rect.left < shellRect.left - 1 ||
          rect.right > shellRect.right + 1
        ) {
          escaped.push(`${label(el)} escapes the dialog`);
        }
        if (
          el.scrollWidth > el.clientWidth + 1 &&
          /(hidden|clip)/.test(style.overflowX)
        ) {
          clipped.push(`${label(el)} sw=${el.scrollWidth} cw=${el.clientWidth}`);
        }
      }
      const compare = (a: Element, b: Element) => {
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        const overlapX =
          Math.min(ar.right, br.right) - Math.max(ar.left, br.left);
        const overlapY =
          Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top);
        if (overlapX > 1 && overlapY > 1) {
          overlaps.push(`${label(a)} overlaps ${label(b)}`);
        }
      };
      if (visible(progress) && visible(close)) compare(progress, close);
      if (visible(show) && visible(master)) compare(show, master);
      const shellStyle = getComputedStyle(shell);
      const videoRect = video.getBoundingClientRect();
      const closeRect = close.getBoundingClientRect();
      return {
        lesson,
        escaped: [...new Set(escaped)],
        clipped: [...new Set(clipped)],
        overlaps: [...new Set(overlaps)],
        bodyHeight: body.getBoundingClientRect().height,
        videoVisible:
          videoRect.width > 0 &&
          videoRect.height > 0 &&
          videoRect.bottom > 1 &&
          videoRect.top < window.innerHeight - 1,
        closeInViewport:
          closeRect.left >= -1 &&
          closeRect.right <= window.innerWidth + 1 &&
          closeRect.top >= -1 &&
          closeRect.bottom <= window.innerHeight + 1,
        shellScrollWidth: shell.scrollWidth,
        shellClientWidth: shell.clientWidth,
        bodyScrollWidth: body.scrollWidth,
        bodyClientWidth: body.clientWidth,
        playerScrollWidth: player.scrollWidth,
        playerClientWidth: player.clientWidth,
        canScroll:
          shell.scrollHeight <= shell.clientHeight + 1 ||
          /(auto|scroll)/.test(shellStyle.overflowY),
      };
    }, lesson);

  const check = async (lesson: string, opening = false) => {
    const layout = await audit(lesson);
    expect(layout.escaped, lesson).toEqual([]);
    expect(layout.clipped, lesson).toEqual([]);
    expect(layout.overlaps, lesson).toEqual([]);
    expect(layout.bodyHeight, lesson).toBeGreaterThan(0);
    expect(layout.canScroll, lesson).toBe(true);
    expect(layout.shellScrollWidth, lesson).toBeLessThanOrEqual(
      layout.shellClientWidth + 1
    );
    expect(layout.bodyScrollWidth, lesson).toBeLessThanOrEqual(
      layout.bodyClientWidth + 1
    );
    expect(layout.playerScrollWidth, lesson).toBeLessThanOrEqual(
      layout.playerClientWidth + 1
    );
    if (opening) {
      expect(layout.videoVisible, lesson).toBe(true);
      expect(layout.closeInViewport, lesson).toBe(true);
    }
  };

  await check('opening lesson', true);
  await page.locator('.learn-chapter').last().click();
  await expect(page.locator('.learn-detail h3')).toContainText(
    'Calibrate the display'
  );
  await check('display reference');

  const close = page.locator('.learn-close');
  await close.scrollIntoViewIfNeeded();
  const hit = await close.evaluate((el) => {
    const control = el as HTMLButtonElement;
    control.focus();
    const rect = control.getBoundingClientRect();
    const target = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2
    );
    return {
      focused: document.activeElement === control,
      uncovered: target === control || control.contains(target),
      inViewport:
        rect.left >= -1 &&
        rect.right <= window.innerWidth + 1 &&
        rect.top >= -1 &&
        rect.bottom <= window.innerHeight + 1,
    };
  });
  expect(hit.focused, 'Academy close focus').toBe(true);
  expect(hit.uncovered, 'Academy close uncovered').toBe(true);
  expect(hit.inViewport, 'Academy close in viewport').toBe(true);
  await close.click();
  await expect(page.locator('.learn-overlay')).toHaveCount(0);
}

/**
 * While a saved project loads, the fixed resume gate must track the viewport
 * from the first frame (not the tall page), keep a long project name inside
 * the card, and stay put when the route scroller moves.
 */
export async function expectResumeOverlayFits(
  page: Page,
  options: { duringEntry?: boolean } = {}
) {
  if (options.duringEntry) {
    // Trigger the gate on the first frame of the Lab route enter animation so
    // a transform on the host cannot trap the fixed overlay for 320ms.
    await page.goto('/image-video-lab', { waitUntil: 'commit' });
    await page.waitForFunction(
      () => {
        const host = document.querySelector(
          'app-image-video-lab'
        ) as HTMLElement | null;
        const ng = (window as any).ng;
        if (!host || !host.classList.contains('ng-animating') || !ng?.getComponent) {
          return false;
        }
        const component = ng.getComponent(host);
        if (!component) return false;
        // The route enter animation is only 320ms. Slow it down while the
        // overlay is mounted so a busy host cannot finish the enter state
        // between setting the gate and checking that the host is still
        // animating; playbackRate keeps ng-animating active without freezing
        // the page or hiding the overlay.
        for (const animation of document.getAnimations()) {
          if (animation.playState === 'running') animation.playbackRate = 0.001;
        }
        component.resumingProjectName.set(
          'THE LAST ORCHESTRA OF THE NORTHERN COAST — DIRECTOR CUT'
        );
        component.resumingProject.set(true);
        return true;
      },
      null,
      { timeout: 60_000 }
    );
    await expect(page.locator('.cinema-resume-overlay')).toBeVisible({
      timeout: 60_000,
    });
    await expect
      .poll(
        () =>
          page.evaluate(
            () => getComputedStyle(document.documentElement).fontSize
          ),
        { timeout: 30_000 }
      )
      .toBe('32px');
    const stillEntering = await page.evaluate(
      () =>
        document
          .querySelector('app-image-video-lab')
          ?.classList.contains('ng-animating') ?? false
    );
    expect(stillEntering, 'Lab host still entering').toBe(true);
  } else {
    await page.evaluate(() => {
      const host = document.querySelector('app-image-video-lab');
      const component = (window as any).ng?.getComponent?.(host);
      if (!component) throw new Error('Lab component not found');
      component.resumingProjectName.set(
        'THE LAST ORCHESTRA OF THE NORTHERN COAST — DIRECTOR CUT'
      );
      component.resumingProject.set(true);
    });
    await expect(page.locator('.cinema-resume-overlay')).toBeVisible();
  }

  const layout = await page.evaluate(() => {
    const root = document.querySelector(
      '.cinema-resume-overlay'
    ) as HTMLElement;
    if (!root) throw new Error('Resume overlay not found');
    const card = root.querySelector('.cinema-resume-card') as HTMLElement;
    const pulse = root.querySelector('.cinema-resume-pulse') as HTMLElement;
    const copy = root.querySelector('.cinema-resume-copy') as HTMLElement;
    const eyebrow = root.querySelector(
      '.cinema-resume-eyebrow'
    ) as HTMLElement;
    const title = root.querySelector('.cinema-resume-title') as HTMLElement;
    const detail = root.querySelector('.cinema-resume-detail') as HTMLElement;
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
      el.className;
    const rootRect = root.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const escaped: string[] = [];
    const clipped: string[] = [];
    const overlaps: string[] = [];
    if (
      Math.abs(rootRect.left) > 1 ||
      Math.abs(rootRect.top) > 1 ||
      Math.abs(rootRect.width - window.innerWidth) > 1 ||
      Math.abs(rootRect.height - window.innerHeight) > 1
    ) {
      escaped.push(
        `overlay ${Math.round(rootRect.width)}x${Math.round(rootRect.height)} at ${Math.round(rootRect.left)},${Math.round(rootRect.top)}`
      );
    }
    for (const el of [card, pulse, copy, eyebrow, title, detail].filter(
      visible
    )) {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (
        rect.left < -1 ||
        rect.right > window.innerWidth + 1 ||
        rect.top < -1 ||
        rect.bottom > window.innerHeight + 1
      ) {
        escaped.push(`${label(el)} leaves the viewport`);
      }
      if (
        el !== card &&
        (rect.left < cardRect.left - 1 ||
          rect.right > cardRect.right + 1 ||
          rect.top < cardRect.top - 1 ||
          rect.bottom > cardRect.bottom + 1)
      ) {
        escaped.push(`${label(el)} escapes the card`);
      }
      if (
        el !== card &&
        el.scrollWidth > el.clientWidth + 1 &&
        /(hidden|clip)/.test(style.overflowX)
      ) {
        clipped.push(`${label(el)} sw=${el.scrollWidth} cw=${el.clientWidth}`);
      }
    }
    const pulseRect = pulse.getBoundingClientRect();
    const copyRect = copy.getBoundingClientRect();
    if (
      Math.min(pulseRect.right, copyRect.right) -
        Math.max(pulseRect.left, copyRect.left) >
        1 &&
      Math.min(pulseRect.bottom, copyRect.bottom) -
        Math.max(pulseRect.top, copyRect.top) >
        1
    ) {
      overlaps.push('pulse overlaps copy');
    }
    return {
      escaped: [...new Set(escaped)],
      clipped: [...new Set(clipped)],
      overlaps: [...new Set(overlaps)],
      overlayScrollWidth: root.scrollWidth,
      overlayClientWidth: root.clientWidth,
      cardScrollWidth: card.scrollWidth,
      cardClientWidth: card.clientWidth,
      copyScrollWidth: copy.scrollWidth,
      copyClientWidth: copy.clientWidth,
    };
  });
  expect(layout.escaped).toEqual([]);
  expect(layout.clipped).toEqual([]);
  expect(layout.overlaps).toEqual([]);
  expect(layout.overlayScrollWidth).toBeLessThanOrEqual(
    layout.overlayClientWidth + 1
  );
  expect(layout.cardScrollWidth).toBeLessThanOrEqual(
    layout.cardClientWidth + 1
  );
  expect(layout.copyScrollWidth).toBeLessThanOrEqual(layout.copyClientWidth + 1);

  // The gate must stay on the viewport when the route scroller moves.
  const scrolled = await page.evaluate(async () => {
    const scroller = document.querySelector(
      '.route-anim-host'
    ) as HTMLElement | null;
    const root = document.querySelector(
      '.cinema-resume-overlay'
    ) as HTMLElement;
    const before = root.getBoundingClientRect();
    if (scroller) scroller.scrollTop = 220;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
    const after = root.getBoundingClientRect();
    if (scroller) scroller.scrollTop = 0;
    return {
      sameTop: Math.abs(after.top - before.top) <= 1,
      sameHeight: Math.abs(after.height - before.height) <= 1,
      viewport: window.innerHeight,
      height: after.height,
    };
  });
  expect(scrolled.sameTop).toBe(true);
  expect(scrolled.sameHeight).toBe(true);
  expect(Math.abs(scrolled.height - scrolled.viewport)).toBeLessThanOrEqual(1);

  await page.evaluate(() => {
    const host = document.querySelector('app-image-video-lab');
    const component = (window as any).ng?.getComponent?.(host);
    component?.resumingProject?.set(false);
    component?.resumingProjectName?.set('');
  });
  await expect(page.locator('.cinema-resume-overlay')).toHaveCount(0);
}

/**
 * The camera viewfinder's offline empty state lives inside the aspect-ratio
 * monitor card. At 200% text the overlay is taller than the card on phones and
 * narrow desktop columns, so it must compact and scroll instead of clipping
 * START CAMERA; the HUD and the program recovery chip must never sit on top of
 * it. Assumes the CAMERA tab is active and the viewfinder is offline.
 */
export async function expectOfflineViewfinderFits(
  page: Page,
  expectedLabel: RegExp = /START CAMERA/i
) {
  await expect(page.locator('.monitor-empty')).toBeVisible();
  await expect(page.locator('.monitor-empty-cta')).toBeVisible();
  await expect(page.locator('.monitor-empty-cta')).toContainText(expectedLabel);
  // The HUD duplicates the offline state and used to cover its copy and CTA.
  // The recovery chip is folded into the empty state's primary button.
  await expect(page.locator('.monitor-hud')).toHaveCount(0);
  await expect(page.locator('.camera-retry-chip')).toHaveCount(0);

  const layout = await page.evaluate(() => {
    const card = document.querySelector('.monitor-card') as HTMLElement;
    const empty = document.querySelector('.monitor-empty') as HTMLElement;
    const inner = document.querySelector(
      '.monitor-empty-inner'
    ) as HTMLElement;
    const cta = document.querySelector('.monitor-empty-cta') as HTMLElement;
    if (!card || !empty || !inner || !cta) {
      throw new Error('offline viewfinder markup missing');
    }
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
    const round = (value: number) => Math.round(value * 10) / 10;
    const box = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return {
        left: round(rect.left),
        right: round(rect.right),
        top: round(rect.top),
        bottom: round(rect.bottom),
        width: round(rect.width),
        height: round(rect.height),
      };
    };
    const cardBox = box(card);
    const emptyStyle = getComputedStyle(empty);
    const kids = [...inner.children].filter(visible).map((el) => ({
      label: String((el as HTMLElement).className || el.tagName),
      text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40),
      ...box(el),
      scrollWidth: (el as HTMLElement).scrollWidth,
      clientWidth: (el as HTMLElement).clientWidth,
      scrollHeight: (el as HTMLElement).scrollHeight,
      clientHeight: (el as HTMLElement).clientHeight,
    }));
    const escaped = kids
      .filter(
        (kid) => kid.left < cardBox.left - 1 || kid.right > cardBox.right + 1
      )
      .map((kid) => `${kid.label} (${kid.text}) escapes the card`);
    const clipped = kids
      // The decorative Material Symbols glyph paints 3px past its 2rem line
      // box, so it is not a clipped-text signal; real copy and buttons are.
      .filter((kid) => !kid.label.includes('material-symbols-outlined'))
      .filter(
        (kid) =>
          kid.scrollWidth > kid.clientWidth + 1 ||
          kid.scrollHeight > kid.clientHeight + 1
      )
      .map(
        (kid) =>
          `${kid.label} (${kid.text}) sw=${kid.scrollWidth} cw=${kid.clientWidth} sh=${kid.scrollHeight} ch=${kid.clientHeight}`
      );
    const overlaps: string[] = [];
    for (let i = 0; i < kids.length; i += 1) {
      for (let j = i + 1; j < kids.length; j += 1) {
        const a = kids[i];
        const b = kids[j];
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
    // Every label inside the primary button stays inside its border.
    const ctaBox = cta.getBoundingClientRect();
    const walker = document.createTreeWalker(cta, NodeFilter.SHOW_TEXT);
    const textOutside: string[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!node.textContent?.trim()) continue;
      if (
        (node.parentElement as Element | null)?.closest(
          '.material-symbols-outlined'
        )
      ) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const textRect of range.getClientRects()) {
        if (textRect.width <= 0 || textRect.height <= 0) continue;
        if (
          textRect.left < ctaBox.left - 1.5 ||
          textRect.right > ctaBox.right + 1.5 ||
          textRect.top < ctaBox.top - 1.5 ||
          textRect.bottom > ctaBox.bottom + 1.5
        ) {
          textOutside.push(
            `${node.textContent.trim().slice(0, 30)} outside the action`
          );
        }
      }
    }
    // Scroll to the bottom to prove the action is reachable when the overlay
    // is taller than the monitor card at this text size.
    const atRest = box(cta);
    empty.scrollTop = empty.scrollHeight;
    const atEnd = box(cta);
    empty.scrollTop = 0;
    const insideCard = (rect: ReturnType<typeof box>) =>
      rect.left >= cardBox.left - 1 &&
      rect.right <= cardBox.right + 1 &&
      rect.top >= cardBox.top - 1 &&
      rect.bottom <= cardBox.bottom + 1;
    return {
      viewportWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      scrollWidth: empty.scrollWidth,
      clientWidth: empty.clientWidth,
      scrollHeight: empty.scrollHeight,
      clientHeight: empty.clientHeight,
      overflowY: emptyStyle.overflowY,
      kids,
      escaped,
      clipped,
      overlaps,
      cta: atRest,
      ctaScrollWidth: cta.scrollWidth,
      ctaClientWidth: cta.clientWidth,
      ctaScrollHeight: cta.scrollHeight,
      ctaClientHeight: cta.clientHeight,
      textOutside,
      ctaInsideAtRest: insideCard(atRest),
      ctaInsideAtEnd: insideCard(atEnd),
    };
  });

  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
  expect(layout.overflowY).toBe('auto');
  expect(layout.kids.length).toBeGreaterThan(0);
  expect(layout.escaped).toEqual([]);
  expect(layout.clipped).toEqual([]);
  expect(layout.overlaps).toEqual([]);
  expect(layout.textOutside).toEqual([]);
  expect(layout.ctaScrollWidth).toBeLessThanOrEqual(layout.ctaClientWidth + 1);
  expect(layout.ctaScrollHeight).toBeLessThanOrEqual(
    layout.ctaClientHeight + 1
  );
  expect(layout.cta.height).toBeGreaterThanOrEqual(43.5);
  expect(layout.cta.width).toBeGreaterThanOrEqual(43.5);
  expect(layout.ctaInsideAtEnd).toBe(true);
  // At rest the action is either fully visible or the overlay scrolls to it.
  if (!layout.ctaInsideAtRest) {
    expect(layout.scrollHeight).toBeGreaterThan(layout.clientHeight);
  }
}

/**
 * Exercises the offline camera viewfinder end to end: the CAMERA tab with
 * camera access denied, a denied start that turns the primary action into
 * RETRY CAPTURE, and the PROGRAM surface where the recovery chip must stay
 * inside the monitor and clear of the hidden HUD. Callers seed auth and API
 * mocks first, then choose 100% or 200% text zoom.
 */
export async function expectCameraOfflineAndRecovery(
  page: Page,
  options: { zoom?: boolean; embedded?: boolean } = {}
) {
  const pageErrors: string[] = [];
  const onError = (error: Error) => pageErrors.push(error.message);
  page.on('pageerror', onError);
  await page.addInitScript((embedded: boolean) => {
    if (embedded) {
      // A cross-origin preview frame refuses the camera before any prompt.
      Object.defineProperty(document, 'permissionsPolicy', {
        configurable: true,
        value: { allowsFeature: (feature: string) => feature !== 'camera' },
      });
      return;
    }
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(
          Object.assign(new Error('Permission denied'), {
            name: 'NotAllowedError',
          })
        );
      navigator.mediaDevices.enumerateDevices = () => Promise.resolve([]);
    }
  }, Boolean(options.embedded));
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

  // The idle PROGRAM monitor keeps its transport and source HUD on short
  // cards at 200% text, and the pills stay inside the monitor.
  await expect(page.locator('.monitor-hud')).toBeVisible();
  const idleHud = await page.evaluate(() => {
    const card = document.querySelector('.monitor-card')!.getBoundingClientRect();
    const hud = document.querySelector('.monitor-hud')!.getBoundingClientRect();
    const pills = [
      ...document.querySelectorAll(
        '.monitor-hud .monitor-transport, .monitor-hud .monitor-source-tag'
      ),
    ] as HTMLElement[];
    const inside = (rect: DOMRect) =>
      rect.left >= card.left - 1 &&
      rect.right <= card.right + 1 &&
      rect.top >= card.top - 1 &&
      rect.bottom <= card.bottom + 1;
    const pillsInside = pills.every(
      (pill) =>
        inside(pill.getBoundingClientRect()) &&
        pill.scrollWidth <= pill.clientWidth + 1
    );
    return {
      fits: inside(hud) && pills.length === 2 && pillsInside,
      card: `${Math.round(card.width)}x${Math.round(card.height)}`,
      hud: `${Math.round(hud.width)}x${Math.round(hud.height)}`,
      pills: pills.length,
      pillsInside,
      pillFont: pills.length
        ? Math.min(
            ...pills.map((pill) => parseFloat(getComputedStyle(pill).fontSize))
          )
        : 0,
    };
  });
  expect(idleHud.fits, JSON.stringify(idleHud)).toBe(true);
  // The normal 320px PROGRAM card keeps the full-size pills; only the short
  // zoomed card drops to the compact type (13.44px at 200% text).
  expect(idleHud.pillFont, JSON.stringify(idleHud)).toBeGreaterThanOrEqual(8.5);

  await page.locator('.monitor-tab', { hasText: 'CAMERA' }).click();
  if (options.embedded) {
    // A frame block replaces START CAMERA in place with the only useful exit.
    await expectOfflineViewfinderFits(page);
    await page.locator('.monitor-empty-cta').click();
    await expect(page.locator('.monitor-empty-cta')).toContainText(
      /OPEN IN NEW TAB/i,
      { timeout: 20_000 }
    );
    await expectOfflineViewfinderFits(page, /OPEN IN NEW TAB/i);
  } else {
    await expectOfflineViewfinderFits(page);

    // A denied start keeps one primary action in place instead of stacking a
    // second retry chip on top of START CAMERA.
    await page.locator('.monitor-empty-cta').click();
    await expect(page.locator('.monitor-empty-cta')).toContainText(
      /RETRY CAPTURE/i,
      { timeout: 20_000 }
    );
    await expectOfflineViewfinderFits(page, /RETRY CAPTURE/i);
  }

  // PROGRAM keeps the recovery chip, but it must fit in the monitor, and the
  // HUD stays hidden while the chip is on screen.
  await page.locator('.monitor-tab', { hasText: 'PROGRAM' }).click();
  await expect(page.locator('.monitor-empty')).toHaveCount(0);
  await expect(page.locator('.camera-retry-chip')).toBeVisible();
  if (options.embedded) {
    await expect(page.locator('.camera-retry-chip')).toContainText(
      /OPEN IN NEW TAB/i
    );
  }
  await expect(page.locator('.monitor-hud')).toHaveCount(0);
  const chipBox = await page.locator('.camera-retry-chip').boundingBox();
  const cardBox = await page.locator('.monitor-card').boundingBox();
  expect(chipBox).not.toBeNull();
  expect(cardBox).not.toBeNull();
  expect(chipBox!.x).toBeGreaterThanOrEqual(cardBox!.x - 1);
  expect(chipBox!.x + chipBox!.width).toBeLessThanOrEqual(
    cardBox!.x + cardBox!.width + 1
  );
  expect(chipBox!.y).toBeGreaterThanOrEqual(cardBox!.y - 1);
  expect(chipBox!.y + chipBox!.height).toBeLessThanOrEqual(
    cardBox!.y + cardBox!.height + 1
  );
  page.off('pageerror', onError);
  expect(pageErrors).toEqual([]);
}

export async function installLiveCameraStub(
  page: Page,
  frame: { width: number; height: number },
  failFirst = false
) {
  await page.addInitScript(
    ({ feed, denyFirst }) => {
      if (!navigator.mediaDevices) return;
      let deniedOnce = false;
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
        ] as unknown as MediaDeviceInfo[];
      navigator.mediaDevices.getUserMedia = async (
        constraints?: MediaStreamConstraints
      ) => {
        if (denyFirst && !deniedOnce) {
          deniedOnce = true;
          throw Object.assign(new Error('Permission denied'), {
            name: 'NotAllowedError',
          });
        }
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#10b981';
        ctx.fillRect(0, 0, 640, 360);
        const stream = canvas.captureStream(5);
        const track = stream.getVideoTracks()[0];
        // Honour the requested input so the rear angle reports its own device.
        const video = (constraints?.video ?? {}) as MediaTrackConstraints;
        const requested = video.deviceId as { exact?: string } | undefined;
        const deviceId = requested?.exact === 'rear' ? 'rear' : 'front';
        const facingMode = deviceId === 'rear' ? 'environment' : 'user';
        track.getSettings = () =>
          ({
            width: feed.width,
            height: feed.height,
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
    },
    { feed: frame, denyFirst: failFirst }
  );
}

async function gotoLabAtText(page: Page, options: { zoom?: boolean }) {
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
}

/**
 * Phones and desktop scroll inside `.route-anim-host`; the monitor top edge,
 * flip button and HUD must sit inside that visible strip after a live start,
 * flip or rotation.
 */
async function expectMonitorInView(page: Page) {
  const readInView = () =>
    page.evaluate(() => {
      const scroller = document.querySelector('.route-anim-host');
      const card = document.querySelector('.monitor-card');
      const flip = document.querySelector('.monitor-flip');
      const hud = document.querySelector('.monitor-hud');
      if (!scroller || !card || !flip || !hud) {
        return { topEdgeInView: false, flipInView: false, hudInView: false };
      }
      const s = scroller.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      const f = flip.getBoundingClientRect();
      const h = hud.getBoundingClientRect();
      const inside = (r: DOMRect) =>
        r.left >= s.left - 1 &&
        r.right <= s.right + 1 &&
        r.top >= s.top - 1 &&
        r.bottom <= s.bottom + 1;
      return {
        topEdgeInView: c.top >= s.top - 1 && c.top <= s.bottom,
        flipInView: inside(f),
        hudInView: inside(h),
        scroller: `${Math.round(s.top)}-${Math.round(s.bottom)}`,
        stripHeight: Math.round(s.height * 10) / 10,
        cardTop: Math.round(c.top),
        cardHeight: Math.round(c.height * 10) / 10,
        flip: `${Math.round(f.top)}-${Math.round(f.bottom)}`,
        hud: `${Math.round(h.top)}-${Math.round(h.bottom)}`,
      };
    });
  // Rotation animates the scroller height, so an early in-view read can be
  // true while the strip is still shrinking. Require the geometry to stay
  // unchanged and in view for two further reads before accepting it.
  let view = await readInView();
  let previousSnap = '';
  let stableInView = 0;
  for (let attempt = 0; attempt < 50 && stableInView < 2; attempt += 1) {
    const inView = view.topEdgeInView && view.flipInView && view.hudInView;
    const snap = [
      view.scroller,
      view.stripHeight,
      view.cardTop,
      view.cardHeight,
      view.flip,
      view.hud,
    ].join('|');
    if (inView && snap === previousSnap) {
      stableInView += 1;
    } else {
      stableInView = 0;
      previousSnap = snap;
    }
    if (stableInView >= 2) break;
    await page.waitForTimeout(100);
    view = await readInView();
  }
  expect(view, 'monitor top edge, flip and HUD in the scroller').toMatchObject({
    topEdgeInView: true,
    flipInView: true,
    hudInView: true,
  });
}

/**
 * Starts a synthetic live camera (a canvas MediaStream behind two named video
 * inputs) and checks the live viewfinder overlays: the flip button and quality
 * badge must not overlap each other or the HUD, must stay inside the monitor
 * card at 100% and 200% text, and must survive flipping to the rear angle.
 * PROGRAM must keep the live HUD inside its shorter card with no live badges.
 * Callers seed auth and API mocks first.
 */
export async function expectLiveViewfinderFits(
  page: Page,
  options: {
    zoom?: boolean;
    /** Camera feed frame size; drives the monitor aspect ratio. */
    frame?: { width: number; height: number };
    /** Assert the monitor top edge, flip button and HUD sit in the scroller. */
    checkInView?: boolean;
    /** Record a take (REC badge), stop it, and check the overlays in both. */
    record?: boolean;
    /** Start from the deck shutter while PROGRAM is on the monitor. */
    startFromProgram?: boolean;
  } = {}
) {
  const pageErrors: string[] = [];
  const onError = (error: Error) => pageErrors.push(error.message);
  page.on('pageerror', onError);
  const frame = options.frame ?? { width: 1280, height: 720 };
  await installLiveCameraStub(page, frame);
  await gotoLabAtText(page, options);

  if (options.startFromProgram) {
    await page
      .locator('button.capture-shutter[aria-label="Start camera"]')
      .click();
  } else {
    await page.locator('.monitor-tab', { hasText: 'CAMERA' }).click();
    await page.locator('.monitor-empty-cta').click();
  }
  await expect(page.locator('.monitor-rec')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.camera-status-chip').first()).toHaveText('LIVE', {
    timeout: 15_000,
  });
  await expect(page.locator('.monitor-flip')).toBeVisible();
  await expect(page.locator('.monitor-hud')).toBeVisible();

  if (options.checkInView) await expectMonitorInView(page);

  const measure = () =>
    page.evaluate(() => {
      const card = document.querySelector('.monitor-card')!.getBoundingClientRect();
      const box = (el: Element) => {
        const rect = el.getBoundingClientRect();
        return {
          left: Math.round(rect.left * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
          top: Math.round(rect.top * 10) / 10,
          bottom: Math.round(rect.bottom * 10) / 10,
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
        };
      };
      const inside = (rect: {
        left: number;
        right: number;
        top: number;
        bottom: number;
      }) =>
        rect.left >= card.left - 1 &&
        rect.right <= card.right + 1 &&
        rect.top >= card.top - 1 &&
        rect.bottom <= card.bottom + 1;
      const pick = (selector: string) => {
        const el = document.querySelector(selector) as HTMLElement | null;
        if (!el) throw new Error(`missing ${selector}`);
        return el;
      };
      const rec = pick('.monitor-rec');
      const flip = pick('.monitor-flip');
      const hud = pick('.monitor-hud');
      const top = pick('.monitor-live-top');
      const flipLabel = pick('.monitor-flip span:last-child');
      const pills = [
        ...hud.querySelectorAll('.monitor-transport, .monitor-source-tag'),
      ] as HTMLElement[];
      const items = [
        { name: 'quality badge', el: rec, own: true },
        { name: 'flip button', el: flip, own: true },
        { name: 'HUD', el: hud, own: true },
        ...pills.map((el, index) => ({
          name: `HUD pill ${index + 1}`,
          el,
          own: false,
        })),
      ];
      const boxes = items.map((item) => ({
        name: item.name,
        own: item.own,
        box: box(item.el),
        scrollWidth: item.el.scrollWidth,
        clientWidth: item.el.clientWidth,
      }));
      const overlaps: string[] = [];
      for (let first = 0; first < boxes.length; first += 1) {
        for (let second = first + 1; second < boxes.length; second += 1) {
          // Pills live inside the HUD box; check them against each other and
          // against the other overlays, not against their own container.
          if (!boxes[first].own && !boxes[second].own) {
            // pill pair: keep
          } else if (boxes[first].name === 'HUD' || boxes[second].name === 'HUD') {
            if (!boxes[first].own || !boxes[second].own) continue;
          }
          const a = boxes[first].box;
          const b = boxes[second].box;
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY =
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 1 && overlapY > 1) {
            overlaps.push(
              `${boxes[first].name} overlaps ${boxes[second].name} (${Math.round(overlapX)}x${Math.round(overlapY)})`
            );
          }
        }
      }
      return {
        top: box(top),
        recText: (rec.textContent ?? '').trim().replace(/\s+/g, ' '),
        flipText: (flipLabel.textContent ?? '').trim(),
        items: boxes.map(({ name, box: rect }) => ({
          name,
          ...rect,
          inside: inside(rect),
        })),
        overlaps,
        flipOverflow: flip.scrollWidth > flip.clientWidth + 1,
        flipLabelOverflow: flipLabel.scrollWidth > flipLabel.clientWidth + 1,
        recFits: rec.scrollWidth <= rec.clientWidth + 1,
        hudPillsFit: boxes
          .filter((entry) => !entry.own)
          .every((entry) => entry.scrollWidth <= entry.clientWidth + 1),
        pageWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
      };
    });

  let layout = await measure();
  expect(layout.recText, 'quality badge text').toContain(
    `${frame.width}×${frame.height}`
  );
  expect(layout.pageWidth, 'page horizontal overflow').toBeLessThanOrEqual(
    layout.viewportWidth + 1
  );
  expect(layout.flipText, 'flip button angle').toBe('Front');
  // The 16:9 feed always keeps the full quality text; only the one-row tier
  // for wide feeds ellipsizes it.
  if (!options.frame) {
    expect(layout.recFits, 'quality badge text fits').toBe(true);
  }
  expect(layout.overlaps).toEqual([]);
  expect(layout.flipOverflow, 'flip button overflow').toBe(false);
  expect(layout.flipLabelOverflow, 'flip label overflow').toBe(false);
  expect(layout.hudPillsFit, 'HUD pills overflow').toBe(true);
  for (const item of layout.items) {
    expect(
      item.inside,
      `${item.name} inside monitor (${JSON.stringify(item)})`
    ).toBe(true);
  }
  const flipBox = layout.items.find((item) => item.name === 'flip button')!;
  expect(flipBox.height, 'flip touch height').toBeGreaterThanOrEqual(43.5);
  expect(flipBox.width, 'flip touch width').toBeGreaterThanOrEqual(43.5);

  // Flipping to the rear angle must keep every overlay readable and clear.
  await page.locator('.monitor-flip').click();
  await expect(page.locator('.monitor-flip')).toContainText(/Rear/i, {
    timeout: 10_000,
  });
  layout = await measure();
  expect(layout.flipText, 'flipped angle').toBe('Rear');
  expect(layout.overlaps).toEqual([]);
  for (const item of layout.items) {
    expect(
      item.inside,
      `${item.name} inside monitor after flip (${JSON.stringify(item)})`
    ).toBe(true);
  }
  if (options.checkInView) await expectMonitorInView(page);

  if (options.record) {
    // A take swaps the quality badge for REC + seconds. Tapping the shutter in
    // the deck scrolls the monitor away, so this checks the overlays stay
    // inside the card while recording and after the take stops.
    const shutter = page.locator('.capture-shutter-record');
    await expect(shutter).toBeVisible();
    await shutter.click();
    const rec = page.locator('.monitor-rec');
    await expect(rec).toHaveClass(/recording/, { timeout: 10_000 });
    await expect(rec).toContainText(/REC\s+\d+s/, { timeout: 10_000 });
    layout = await measure();
    expect(layout.recText, 'recording badge text').toMatch(/^REC \d+s$/);
    expect(layout.overlaps).toEqual([]);
    expect(layout.flipOverflow, 'flip button overflow while recording').toBe(
      false
    );
    expect(layout.flipLabelOverflow, 'flip label overflow while recording').toBe(
      false
    );
    expect(layout.hudPillsFit, 'HUD pills overflow while recording').toBe(true);
    for (const item of layout.items) {
      expect(
        item.inside,
        `${item.name} inside monitor while recording (${JSON.stringify(item)})`
      ).toBe(true);
    }

    await shutter.click();
    await expect(rec).not.toHaveClass(/recording/, { timeout: 15_000 });
    await expect(rec).toContainText(`${frame.width}×${frame.height}`, {
      timeout: 15_000,
    });
    layout = await measure();
    expect(layout.overlaps, 'overlaps after the take stops').toEqual([]);
    for (const item of layout.items) {
      expect(
        item.inside,
        `${item.name} inside monitor after the take (${JSON.stringify(item)})`
      ).toBe(true);
    }
  }

  // PROGRAM while live keeps the HUD inside its shorter card; the camera-only
  // badges are not drawn there.
  await page.locator('.monitor-tab', { hasText: 'PROGRAM' }).click();
  await expect(page.locator('.monitor-rec')).toHaveCount(0);
  await expect(page.locator('.monitor-flip')).toHaveCount(0);
  await expect(page.locator('.monitor-hud')).toBeVisible();
  const program = await page.evaluate(() => {
    const card = document.querySelector('.monitor-card')!.getBoundingClientRect();
    const hud = document.querySelector('.monitor-hud')!.getBoundingClientRect();
    const pills = [
      ...document.querySelectorAll(
        '.monitor-hud .monitor-transport, .monitor-hud .monitor-source-tag'
      ),
    ] as HTMLElement[];
    const inside = (rect: DOMRect) =>
      rect.left >= card.left - 1 &&
      rect.right <= card.right + 1 &&
      rect.top >= card.top - 1 &&
      rect.bottom <= card.bottom + 1;
    return {
      hudInside: inside(hud),
      pillsFit:
        pills.length === 2 &&
        pills.every(
          (pill) =>
            inside(pill.getBoundingClientRect()) &&
            pill.scrollWidth <= pill.clientWidth + 1
        ),
    };
  });
  expect(program.hudInside, 'PROGRAM live HUD inside monitor').toBe(true);
  expect(program.pillsFit, 'PROGRAM live HUD pills fit').toBe(true);
  page.off('pageerror', onError);
  expect(pageErrors).toEqual([]);
}

/**
 * First camera request is denied, the RETRY CAPTURE action succeeds with a
 * portrait feed, and the live monitor must land in the short-landscape scroller
 * strip with its flip button and HUD. Callers seed auth and API mocks first.
 */
export async function expectCameraRetryLiveInView(
  page: Page,
  options: { zoom?: boolean; frame?: { width: number; height: number } } = {}
) {
  const pageErrors: string[] = [];
  const onError = (error: Error) => pageErrors.push(error.message);
  page.on('pageerror', onError);
  const frame = options.frame ?? { width: 1080, height: 1920 };
  await installLiveCameraStub(page, frame, true);
  await gotoLabAtText(page, options);
  await page.locator('.monitor-tab', { hasText: 'CAMERA' }).click();
  await page.locator('.monitor-empty-cta').click();
  await expect(page.locator('.monitor-empty-cta')).toContainText(
    /RETRY CAPTURE/i,
    { timeout: 20_000 }
  );
  await page.locator('.monitor-empty-cta').click();
  await expect(page.locator('.monitor-rec')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.camera-status-chip').first()).toHaveText('LIVE', {
    timeout: 15_000,
  });
  await expect(page.locator('.monitor-flip')).toBeVisible();
  await expect(page.locator('.monitor-hud')).toBeVisible();
  await expectMonitorInView(page);
  page.off('pageerror', onError);
  expect(pageErrors).toEqual([]);
}

/**
 * Opens the camera while the phone is in tall portrait, rotates to the short
 * landscape strip, then rotates back. Landscape must bring the monitor top
 * edge, flip button and HUD into view; portrait must drop the height cap so
 * the feed fills the card again. Callers seed auth and API mocks first.
 */
export async function expectLiveCameraRotationInView(
  page: Page,
  options: {
    zoom?: boolean;
    landscape: { width: number; height: number };
    frame?: { width: number; height: number };
  }
) {
  const pageErrors: string[] = [];
  const onError = (error: Error) => pageErrors.push(error.message);
  page.on('pageerror', onError);
  const portrait = { width: 390, height: 844 };
  await installLiveCameraStub(
    page,
    options.frame ?? { width: 1080, height: 1920 }
  );
  await page.setViewportSize(portrait);
  await gotoLabAtText(page, options);
  await page.locator('.monitor-tab', { hasText: 'CAMERA' }).click();
  await page.locator('.monitor-empty-cta').click();
  await expect(page.locator('.monitor-rec')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.camera-status-chip').first()).toHaveText('LIVE', {
    timeout: 15_000,
  });
  await expect(page.locator('.monitor-flip')).toBeVisible();
  await expect(page.locator('.monitor-hud')).toBeVisible();
  const inlineCap = () =>
    page
      .locator('.monitor-card')
      .evaluate((card) => (card as HTMLElement).style.maxHeight);
  expect(await inlineCap(), 'portrait start without a height cap').toBe('');

  await page.setViewportSize(options.landscape);
  await expectMonitorInView(page);

  await page.setViewportSize(portrait);
  await expectMonitorInView(page);
  await expect.poll(inlineCap, { timeout: 5_000 }).toBe('');
  const portraitCardHeight = await page
    .locator('.monitor-card')
    .evaluate((card) => card.getBoundingClientRect().height);
  expect(
    portraitCardHeight,
    'portrait rotation drops the short-landscape cap'
  ).toBeGreaterThan(250);
  page.off('pageerror', onError);
  expect(pageErrors).toEqual([]);
}

/**
 * After switching to PROGRAM the program monitor card and its HUD must sit
 * inside the routed scroller strip, not below it. On tall viewports whose
 * head and card fit together, the active tab must stay in the strip too.
 * Waits for the strip and card geometry to settle before asserting.
 */
async function expectProgramMonitorInView(
  page: Page,
  options: { checkTabs?: boolean } = {}
) {
  const readInView = () =>
    page.evaluate(() => {
      const scroller = document.querySelector('.route-anim-host');
      const card = document.querySelector('.monitor-card');
      const hud = document.querySelector('.monitor-hud');
      const tab = document.querySelector('.monitor-tab.active');
      if (!scroller || !card || !hud) {
        return {
          topEdgeInView: false,
          cardInView: false,
          hudInView: false,
          tabInView: false,
          scroller: '',
          stripHeight: 0,
          cardTop: 0,
          cardHeight: 0,
          cardBottom: 0,
          hud: '',
          tab: '',
        };
      }
      const s = scroller.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      const h = hud.getBoundingClientRect();
      const t = tab?.getBoundingClientRect() ?? null;
      const inside = (r: DOMRect) =>
        r.left >= s.left - 1 &&
        r.right <= s.right + 1 &&
        r.top >= s.top - 1 &&
        r.bottom <= s.bottom + 1;
      return {
        topEdgeInView: c.top >= s.top - 1 && c.top <= s.bottom,
        cardInView: inside(c),
        hudInView: inside(h),
        tabInView: !!t && inside(t),
        scroller: `${Math.round(s.top)}-${Math.round(s.bottom)}`,
        stripHeight: Math.round(s.height * 10) / 10,
        cardTop: Math.round(c.top),
        cardHeight: Math.round(c.height * 10) / 10,
        cardBottom: Math.round(c.bottom),
        hud: `${Math.round(h.top)}-${Math.round(h.bottom)}`,
        tab: t ? `${Math.round(t.top)}-${Math.round(t.bottom)}` : '',
      };
    });
  let view = await readInView();
  let previousSnap = '';
  let stableInView = 0;
  for (let attempt = 0; attempt < 50 && stableInView < 2; attempt += 1) {
    const inView =
      view.topEdgeInView &&
      view.cardInView &&
      view.hudInView &&
      (!options.checkTabs || view.tabInView);
    const snap = [
      view.scroller,
      view.stripHeight,
      view.cardTop,
      view.cardHeight,
      view.cardBottom,
      view.hud,
      view.tab,
    ].join('|');
    if (inView && snap === previousSnap) {
      stableInView += 1;
    } else {
      stableInView = 0;
      previousSnap = snap;
    }
    if (stableInView >= 2) break;
    await page.waitForTimeout(100);
    view = await readInView();
  }
  expect(view, 'PROGRAM card and HUD in the scroller').toMatchObject({
    topEdgeInView: true,
    cardInView: true,
    hudInView: true,
    ...(options.checkTabs ? { tabInView: true } : {}),
  });
}

/**
 * First load on a short landscape phone must show the idle PROGRAM card and
 * HUD inside the routed scroller strip, at 100% and at 200% text.
 * Callers seed auth and API mocks first.
 */
export async function expectIdleProgramInView(
  page: Page,
  options: { zoom?: boolean } = {}
) {
  const pageErrors: string[] = [];
  const onError = (error: Error) => pageErrors.push(error.message);
  page.on('pageerror', onError);
  await gotoLabAtText(page, options);
  await expect(page.locator('.monitor-tab.active')).toHaveText('PROGRAM');
  await expect(page.locator('.monitor-hud')).toBeVisible();
  await expect(page.locator('.monitor-flip')).toHaveCount(0);
  await expectProgramMonitorInView(page);
  page.off('pageerror', onError);
  expect(pageErrors).toEqual([]);
}

/**
 * Keyboard-style focus of the on-picture flip button must not scroll the live
 * monitor out of the short-landscape strip before activation. Enter still
 * switches the angle and keeps the fitted monitor in view.
 * Callers seed auth and API mocks first.
 */
export async function expectFlipFocusKeepsMonitorInView(
  page: Page,
  options: { zoom?: boolean; frame?: { width: number; height: number } } = {}
) {
  const pageErrors: string[] = [];
  const onError = (error: Error) => pageErrors.push(error.message);
  page.on('pageerror', onError);
  await installLiveCameraStub(
    page,
    options.frame ?? { width: 1080, height: 1920 }
  );
  await gotoLabAtText(page, options);
  await page.locator('.monitor-tab', { hasText: 'CAMERA' }).click();
  await page.locator('.monitor-empty-cta').click();
  await expect(page.locator('.monitor-rec')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.camera-status-chip').first()).toHaveText('LIVE', {
    timeout: 15_000,
  });
  await expect(page.locator('.monitor-flip')).toBeVisible();
  await expect(page.locator('.monitor-hud')).toBeVisible();
  await expectMonitorInView(page);
  const scrollTop = () =>
    page.evaluate(() =>
      Math.round(document.querySelector('.route-anim-host')?.scrollTop ?? -1)
    );
  const before = await scrollTop();
  // Native focus follows the same scroll-into-view path as keyboard Tab, but
  // does not run Playwright's pointer pre-scroll.
  await page
    .locator('.monitor-flip')
    .evaluate((flip) => (flip as HTMLElement).focus());
  await expect(page.locator('.monitor-flip')).toBeFocused();
  await page.waitForTimeout(250);
  expect(
    Math.abs((await scrollTop()) - before),
    'flip focus must not scroll the monitor'
  ).toBeLessThanOrEqual(1);
  await expectMonitorInView(page);
  await page.keyboard.press('Enter');
  await expect(page.locator('.monitor-flip')).toContainText(/Rear/i, {
    timeout: 10_000,
  });
  await expectMonitorInView(page);
  page.off('pageerror', onError);
  expect(pageErrors).toEqual([]);
}

/**
 * Starts a portrait live camera, switches the monitor to PROGRAM, and checks
 * the program card and HUD stay inside the routed scroller strip on short
 * landscape phones, tall phones and desktop. Callers seed auth and API mocks
 * first.
 */
export async function expectProgramMonitorAfterLiveInView(
  page: Page,
  options: {
    zoom?: boolean;
    frame?: { width: number; height: number };
    /** Rotate to portrait and back, checking the program monitor each time. */
    rotate?: {
      portrait: { width: number; height: number };
      landscape: { width: number; height: number };
    };
    /** Assert the active monitor tab button stays inside the scroller strip. */
    checkTabs?: boolean;
  } = {}
) {
  const pageErrors: string[] = [];
  const onError = (error: Error) => pageErrors.push(error.message);
  page.on('pageerror', onError);
  await installLiveCameraStub(
    page,
    options.frame ?? { width: 1080, height: 1920 }
  );
  await gotoLabAtText(page, options);
  await page.locator('.monitor-tab', { hasText: 'CAMERA' }).click();
  await page.locator('.monitor-empty-cta').click();
  await expect(page.locator('.monitor-rec')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.camera-status-chip').first()).toHaveText('LIVE', {
    timeout: 15_000,
  });
  await expect(page.locator('.monitor-hud')).toBeVisible();
  await page.locator('.monitor-tab', { hasText: 'PROGRAM' }).click();
  await expect(page.locator('.monitor-tab.active')).toHaveText('PROGRAM');
  await expect(page.locator('.monitor-flip')).toHaveCount(0);
  await expect(page.locator('.monitor-rec')).toHaveCount(0);
  await expect(page.locator('.monitor-hud')).toBeVisible();
  await expectProgramMonitorInView(page, { checkTabs: options.checkTabs });
  if (options.rotate) {
    await page.setViewportSize(options.rotate.portrait);
    await expectProgramMonitorInView(page);
    await page.setViewportSize(options.rotate.landscape);
    await expectProgramMonitorInView(page);
  }
  page.off('pageerror', onError);
  expect(pageErrors).toEqual([]);
}

/**
 * Shared layout scanner for the Image & Video Lab e2e specs.
 *
 * Installed before page scripts run on `window.__labLayoutScanner`, so every
 * `page.evaluate` measurement uses the same visibility, box, label, overlap
 * and overflow rules. Helpers call this one scanner instead of copying their
 * own copy of each check.
 */
export async function installLayoutScanner(page: Page) {
  await page.addInitScript(() => {
    type Box = {
      left: number;
      right: number;
      top: number;
      bottom: number;
      width: number;
      height: number;
    };
    type ScanOptions = {
      name?: string;
      boundary?: Element;
      escapeTolerance?: number;
      vertical?: boolean;
      overflow?: boolean;
      overflowTolerance?: number;
      nowrap?: boolean;
      targets?: string;
      buttonText?: boolean;
    };
    const box = (el: Element): Box => {
      const rect = el.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    };
    const visible = (el: Element): boolean => {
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
    const label = (el: Element, limit = 40): string =>
      (el.getAttribute('aria-label') || el.textContent || '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, limit) || el.tagName.toLowerCase();
    const overlaps = (a: Box, b: Box): boolean =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    const buttonTextEscapes = (button: Element): boolean => {
      const rect = button.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(button);
      const text = range.getBoundingClientRect();
      return (
        text.width > 0 &&
        (text.left < rect.left - 1.5 ||
          text.right > rect.right + 1.5 ||
          text.top < rect.top - 1.5 ||
          text.bottom > rect.bottom + 1.5)
      );
    };
    const textClipped = (el: Element): boolean => {
      const node = el as HTMLElement;
      return (
        getComputedStyle(node).whiteSpace === 'nowrap' ||
        node.scrollWidth > node.clientWidth + 1 ||
        node.scrollHeight > node.clientHeight + 1
      );
    };
    const scanChildren = (
      root: Element,
      options: ScanOptions = {}
    ): string[] => {
      const {
        name = '',
        boundary = root,
        escapeTolerance = 1,
        vertical = false,
        overflow = true,
        overflowTolerance = 1,
        nowrap = true,
        targets = '',
        buttonText = true,
      } = options;
      const issues: string[] = [];
      const prefix = name ? `${name} ` : '';
      const bounds = box(boundary);
      const coarse = matchMedia('(pointer: coarse)').matches;
      for (const child of [...root.querySelectorAll('*')].filter(visible)) {
        const rect = box(child);
        const el = child as HTMLElement;
        const outX =
          rect.left < bounds.left - escapeTolerance ||
          rect.right > bounds.right + escapeTolerance;
        const outY =
          vertical &&
          (rect.top < bounds.top - escapeTolerance ||
            rect.bottom > bounds.bottom + escapeTolerance);
        if (outX || outY) {
          issues.push(
            `${prefix}child escapes ${label(child)} left=${rect.left.toFixed(1)} right=${rect.right.toFixed(1)} box=${bounds.left.toFixed(1)}-${bounds.right.toFixed(1)}`
          );
        }
        if (
          overflow &&
          !el.matches('input, select, textarea') &&
          el.scrollWidth > el.clientWidth + overflowTolerance
        ) {
          issues.push(
            `${prefix}child overflow ${label(child)} sw=${el.scrollWidth} cw=${el.clientWidth}`
          );
        }
        if (
          nowrap &&
          getComputedStyle(el).whiteSpace === 'nowrap' &&
          (el.textContent ?? '').trim() &&
          !el.classList.contains('material-symbols-outlined') &&
          el.scrollWidth > el.clientWidth + 1
        ) {
          issues.push(
            `${prefix}nowrap ${label(child)} sw=${el.scrollWidth} cw=${el.clientWidth}`
          );
        }
        if (
          targets &&
          coarse &&
          el.matches(targets) &&
          (rect.width < 43.5 || rect.height < 43.5)
        ) {
          issues.push(
            `${prefix}small target ${label(el, 26)} ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}`
          );
        }
        if (buttonText && el.matches('button') && buttonTextEscapes(el)) {
          issues.push(`${prefix}button text escapes ${label(el, 30)}`);
        }
      }
      return [...new Set(issues)].slice(0, 30);
    };
    const pageOverflow = () => {
      const shell = document.querySelector(
        '.cinema-shell'
      ) as HTMLElement | null;
      return {
        shellScrollWidth: shell?.scrollWidth ?? 0,
        shellClientWidth: shell?.clientWidth ?? 0,
        docScrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
      };
    };
    (window as any).__labLayoutScanner = {
      coarse: () => matchMedia('(pointer: coarse)').matches,
      box,
      visible,
      label,
      overlaps,
      textClipped,
      scanChildren,
      pageOverflow,
    };
  });
}
