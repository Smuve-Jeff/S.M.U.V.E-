import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * The phone transport dock is fixed above the tab bar, and `.comp-main` pays
 * for its footprint so the canvas ends exactly at the dock's top edge. That
 * reserve lives in one stylesheet only. A second copy in another sheet can win
 * the cascade with a different value and then show an empty strip above the
 * dock, or hide a view's last row behind it.
 *
 * The same idea covers the numbers the chrome is built from: the dock height,
 * the tab-bar height and the FAB clearance have one owner each. A per-view copy
 * of one of those numbers can drift from the others and put a control behind
 * the dock or under the gesture bar.
 *
 * These guards fail only for a real duplicate: a second reserve, a second
 * declaration of a chrome height, or a FAB offset that copies a pixel number
 * instead of reading the shared one.
 */
const ROOT = process.cwd();
const SRC = join(ROOT, 'src');
const OWNER = 'src/studio-fl-mobile.css';

/** `padding-bottom: var(--transport-dock-height ...)`, allowing spaced CSS. */
const DOCK_RESERVE = /padding-bottom\s*:\s*var\(\s*--transport-dock-height/;

/**
 * The only sheets allowed to state a phone chrome height. Each one owns a
 * device tier: the global defaults, the portrait/landscape phone tiers, and the
 * short-phone override. Every other sheet reads the value through `var()`.
 */
const CHROME_OWNERS = [
  'src/styles.css',
  'src/app/studio/studio.component.css',
  'src/studio-pro-surface.css',
];

/** The heights that must agree with one another on a phone. */
const CHROME_HEIGHTS = [
  'transport-dock-height',
  'mobile-nav-height',
  'studio-mobile-dock-height',
];

const CHROME_HEIGHT_DECLARATION = new RegExp(
  `(?:^|[\\s;{])--(${CHROME_HEIGHTS.join('|')})\\s*:`,
);

/** A FAB offset that reads one of the shared heights. */
const CHROME_HEIGHT_READ = new RegExp(
  `var\\(\\s*--(${CHROME_HEIGHTS.join('|')})`,
);

const SKIP_DIRS = new Set(['node_modules', 'dist', 'Build', '.git', 'artifacts']);

const cssFiles = (dir: string): string[] => {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      found.push(...cssFiles(join(dir, entry.name)));
    } else if (entry.name.endsWith('.css')) {
      found.push(join(dir, entry.name));
    }
  }
  return found;
};

const toPosix = (file: string): string =>
  relative(ROOT, file).split(sep).join('/');

const sheets = (): { file: string; css: string }[] =>
  cssFiles(SRC).map((file) => ({
    file: toPosix(file),
    css: readFileSync(file, 'utf8'),
  }));

const reserveFiles = (): string[] =>
  sheets()
    .filter(({ css }) => DOCK_RESERVE.test(css))
    .map(({ file }) => file);

/**
 * Flat `selector { body }` pairs, with the offset the rule starts at so its
 * enclosing media queries can be read back.
 */
const rules = (css: string): { selector: string; body: string; index: number }[] => {
  const found: { selector: string; body: string; index: number }[] = [];
  const pattern = /([^{}]*)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css)) !== null) {
    found.push({ selector: match[1].trim(), body: match[2], index: match.index });
  }
  return found;
};

/** The at-rule preludes that wrap the rule at `index`, outermost first. */
const enclosingAtRules = (css: string, index: number): string[] => {
  const stack: string[] = [];
  let pending = '';
  for (let i = 0; i < index; i += 1) {
    const char = css[i];
    if (char === '{') {
      stack.push(pending.trim());
      pending = '';
    } else if (char === '}') {
      stack.pop();
      pending = '';
    } else {
      pending += char;
    }
  }
  return stack;
};

/** Selector parts that name the shell itself, not something inside it. */
const SHELL_ONLY =
  /^(?:body|html|:host|:host-context\([^)]*\)|\.dark-mode|\.comp-shell(?:\.[a-z-]+)*)$/;

/**
 * `true` when the selector names a view or other part inside the shell, as in
 * `.comp-drum-view .comp-bottombar`. A shell-only prefix still counts as the
 * plain phone bar, so `body .comp-shell .comp-bottombar` is not view-scoped.
 */
const viewScoped = (selector: string): boolean => {
  const parts = selector.split(/[\s>+~]+/).filter((part) => part.length > 0);
  const bar = parts.findIndex((part) => part.includes('.comp-bottombar'));
  if (bar < 0) return false;
  return parts.slice(0, bar).some((part) => !SHELL_ONLY.test(part));
};

/**
 * Tab-bar rules that pin `height`/`min-height` to a literal instead of reading
 * the chrome height.
 *
 * A literal is allowed only where the rule is not the plain phone bar: a rule
 * scoped to a view (the drum view's 40px bar) or one inside a short-viewport
 * query (the 44px keyboard tier). Anywhere else the number is a copy of a tier
 * height, so it fails whether or not it still matches one: a stale 68px fails
 * after the tiers move to 70, and a made-up 58px fails too.
 */
const copiedTabBarHeights = (): string[] => {
  const offences: string[] = [];

  for (const { file, css } of sheets()) {
    for (const { selector, body, index } of rules(css)) {
      if (!selector.includes('.comp-bottombar')) continue;
      if (viewScoped(selector)) continue;
      if (enclosingAtRules(css, index).some((rule) => /max-height\s*:/.test(rule))) {
        continue;
      }
      const heights = /(?:^|[;{])\s*(?:min-)?height\s*:\s*(\d+)px/g;
      let match: RegExpExecArray | null;
      while ((match = heights.exec(body)) !== null) {
        offences.push(
          `${file} — ${selector} — ${match[1]}px (a view-scoped or short-height rule may pin a literal)`,
        );
      }
    }
  }
  return offences;
};

/** FAB rules that clear the gesture bar but copy the chrome height as a number. */
const copiedFabOffsets = (): string[] => {
  const offences: string[] = [];
  for (const { file, css } of sheets()) {
    for (const { selector, body } of rules(css)) {
      if (!selector.includes('.comp-fab')) continue;
      if (!body.includes('bottom:') || !body.includes('safe-area-inset-bottom')) {
        continue;
      }
      if (!CHROME_HEIGHT_READ.test(body)) {
        offences.push(`${file} — ${selector}`);
      }
    }
  }
  return offences;
};

describe('Studio phone dock reserve', () => {
  it('is written in exactly one stylesheet', () => {
    expect(reserveFiles()).toEqual([OWNER]);
  });

  it('reads the dock height with a zero fallback, so landscape reserves nothing', () => {
    const owner = readFileSync(join(ROOT, OWNER), 'utf8');
    const line = owner
      .split('\n')
      .filter((text) => DOCK_RESERVE.test(text))
      .join('\n');

    expect(line).toContain('var(--transport-dock-height, 0px)');
  });
});

/**
 * The bottom safe area has one owner: the tab bar. Its height is
 * `--mobile-nav-height + env(safe-area-inset-bottom)` and its own bottom
 * padding carries the inset, so its content always ends above the gesture
 * strip. The shell host and `.comp-view` used to pad for the same inset too:
 * on a notched phone that lifted the whole shell by the inset (an empty band
 * under the bar) and left a second band at the end of every view above the
 * dock — 2 × inset of canvas lost to one gesture bar.
 */
const HOST_BOTTOM_INSET =
  /:host\s*\{[^}]*padding-bottom\s*:\s*env\(\s*safe-area-inset-bottom/;
const SHELL_BOTTOM_INSET =
  /\.comp-shell\s*\{[^}]*padding-bottom\s*:\s*env\(\s*safe-area-inset-bottom/;
const VIEW_BOTTOM_INSET =
  /\.comp-view\s*\{[^}]*padding-bottom\s*:\s*env\(\s*safe-area-inset-bottom/;

const bottomInsetCopies = (): string[] => {
  const studio = readFileSync(
    join(ROOT, 'src/app/studio/studio.component.css'),
    'utf8',
  );
  const copies = sheets()
    .filter(({ css }) => VIEW_BOTTOM_INSET.test(css))
    .map(({ file }) => file);
  if (HOST_BOTTOM_INSET.test(studio)) {
    copies.push('src/app/studio/studio.component.css — shell :host');
  }
  for (const { file, css } of sheets()) {
    if (SHELL_BOTTOM_INSET.test(css) && !copies.includes(`${file} — .comp-shell`)) {
      copies.push(`${file} — .comp-shell`);
    }
  }
  return copies;
};

describe('Studio phone bottom inset', () => {
  it('is paid by the tab bar only, not by the host or the view', () => {
    expect(bottomInsetCopies()).toEqual([]);
  });

  it('stays in the tab-bar height, so the bar reaches the gesture strip', () => {
    const refinement = readFileSync(
      join(ROOT, 'src/app/studio/studio-shell-refinement.css'),
      'utf8',
    ).replace(/\s+/g, ' ');

    expect(refinement).toMatch(
      /\.comp-bottombar \{[^}]*height: calc\( var\(--mobile-nav-height[^}]*env\(safe-area-inset-bottom/,
    );
  });
});

/**
 * The top safe area has one owner: the shell. Its first in-flow child is the
 * status strip, so a top pad on the shell moves the whole chrome below the
 * notch once. The topbar used to add the same inset to itself, inside a fixed
 * 50px height: a 47px notch left 3px of content and clipped the rest.
 */
const SHELL_TOP_INSET =
  /(?:^|[\s}])(?:body\s+)?\.comp-shell\s*\{[^}]*padding-top\s*:\s*env\(\s*safe-area-inset-top/;
const TOPBAR_TOP_INSET =
  /\.comp-topbar\s*\{[^}]*padding-top\s*:\s*env\(\s*safe-area-inset-top/;

describe('Studio phone top inset', () => {
  it('is paid once, by the shell', () => {
    const owners = sheets()
      .filter(({ css }) => SHELL_TOP_INSET.test(css))
      .map(({ file }) => file)
      .sort();

    expect(owners).toEqual(['src/app/studio/studio.component.css']);
  });

  it('is not added again to the topbar', () => {
    const offenders = sheets()
      .filter(({ css }) => TOPBAR_TOP_INSET.test(css))
      .map(({ file }) => file);

    expect(offenders).toEqual([]);
  });
});

/**
 * The side safe areas are paid once, by the shell, for the same reason as the
 * top: every chrome row is an in-flow child. In landscape the notch sits on a
 * side edge, and a row that adds the inset again double-pads the content.
 */
const shellSideInset = (css: string): boolean => {
  const rule = /(?:^|[\s}])(?:body\s+)?\.comp-shell\s*\{([^}]*)\}/.exec(css);
  if (!rule) return false;
  const body = rule[1];
  return (
    /padding-left\s*:\s*env\(\s*safe-area-inset-left/.test(body) &&
    /padding-right\s*:\s*env\(\s*safe-area-inset-right/.test(body)
  );
};

const ROW_SIDE_INSET =
  /\.comp-(?:topbar|topbar-tools|bottombar|footer)\s*\{[^}]*padding-(?:left|right)\s*:\s*max\([^;]*safe-area-inset-(?:left|right)/;

describe('Studio phone side insets', () => {
  it('are paid once, by the shell', () => {
    const owners = sheets()
      .filter(({ css }) => shellSideInset(css))
      .map(({ file }) => file)
      .sort();

    expect(owners).toEqual(['src/app/studio/studio.component.css']);
  });

  it('are not added again by a shell row', () => {
    const offenders = sheets()
      .filter(({ css }) => ROW_SIDE_INSET.test(css))
      .map(({ file }) => file);

    expect(offenders).toEqual([]);
  });
});

/**
 * Fixed and absolutely positioned overlays cannot inherit the shell's safe
 * area: the drawer is fixed to the viewport, and panels sit against the
 * shell's padding box. They must read the side insets themselves, or their
 * close buttons and wide action rows sit in the notch strip.
 */
describe('Studio fixed overlays', () => {
  it('inset the panel header and body for the side safe areas', () => {
    const css = readFileSync(join(ROOT, 'src/studio-pro-surface.css'), 'utf8');

    expect(css).toMatch(
      /\.comp-panel-body \{[^}]*padding-left: max\(16px, env\(safe-area-inset-left[^}]*padding-right: max\(16px, env\(safe-area-inset-right/,
    );
  });

  it('start the drawer at the left safe area', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );

    expect(css).toMatch(
      /\.comp-drawer \{[^}]*left: env\(safe-area-inset-left, 0px\)/,
    );
  });

  it('inset the tools sheet for the side safe areas', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );

    expect(css).toMatch(
      /\.comp-tools-sheet \{[^}]*padding-left: env\(safe-area-inset-left, 0px\)[^}]*padding-right: env\(safe-area-inset-right, 0px\)/,
    );
  });
});

/**
 * `.comp-meta-action-btn` has no padding or width of its own, so the Snap
toggle shrank to the width of "ON" beside its label. In the import editor
on a 360px phone that was a 19px target. These guards keep the word button
wide enough to tap and keep the class that widens it in the markup.
 */
describe('Studio import editor targets', () => {
  it('give the Snap toggle a tap-sized target', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );
    const html = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.html'),
      'utf8',
    );

    expect(css).toMatch(
      /\.comp-import-slider-row \.comp-import-snap-btn \{[^}]*min-width: 64px/,
    );
    expect(html).toMatch(
      /class="comp-meta-action-btn comp-import-snap-btn"[^>]*toggleImportSnap/,
    );
  });

  it('let the Normalize row toggle from its label', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );
    const html = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.html'),
      'utf8',
    );

    expect(css).toMatch(/\.comp-import-toggle-row \{[^}]*min-height: 44px/);
    expect(html).toMatch(
      /<label class="comp-import-slider-row comp-import-toggle-row">[\s\S]{0,400}?type="checkbox"[\s\S]{0,200}?toggleNormalize/,
    );
  });

  it('give the import sliders a fingertip thumb on phones', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );

    expect(css).toMatch(
      /@media \(max-width: 768px\)[\s\S]{0,1200}?\.comp-import-slider-row \{\s*min-height: 44px/,
    );
    expect(css).toMatch(
      /@media \(max-width: 768px\)[\s\S]{0,1400}?\.comp-import-slider::-webkit-slider-thumb \{\s*width: 22px;\s*height: 22px/,
    );
  });

  it('give the import BPM field and Enhance select a 44px height on phones', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );

    expect(css).toMatch(
      /@media \(max-width: 768px\)[\s\S]{0,400}?\.comp-import-number,[\s\S]{0,80}?\.comp-import-select \{[\s\S]{0,120}?height: 44px/,
    );
  });

  it('keep the import remove chip at the touch floor on phones', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );

    expect(css).toMatch(
      /@media \(max-width: 768px\)[\s\S]{0,80}?\.comp-import-remove \{[\s\S]{0,200}?min-width: 44px/,
    );
  });
});

/**
 * The phone tiers shrink every `.comp-icon-btn` to 36px. A panel or drawer
 * close button is the only way out of a full-height overlay, so it keeps the
 * 44px touch floor. This guard keeps a rule that out-specifies those tiers,
 * because the button is 36px again the moment it loses that specificity.
 */
describe('Studio panel close targets', () => {
  it('keep the panel and drawer close buttons at the touch floor on phones', () => {
    const css = readFileSync(
      join(ROOT, 'src/studio-pro-surface.css'),
      'utf8',
    );
    const rule = css.match(
      /\.comp-panel-header \.comp-icon-btn,[\s\S]{0,160}?\.comp-drawer-header \.comp-icon-btn \{[^}]*\}/,
    );

    expect(rule?.[0]).toMatch(/min-width: 44px !important/);
    expect(rule?.[0]).toMatch(/min-height: 44px !important/);
  });
});

/**
 * The AI band component states a 44px minimum for its roster chips, but the
 * phone tiers had shrunk the player to 36px to save chrome. That is the only
 * reachable control in the top chrome under the floor, so these guards keep
 * the tier rules at 44.
 */
describe('Studio chrome tap targets', () => {
  it('never force an icon button below the touch floor with !important', () => {
    const offenders: string[] = [];
    for (const { file, css } of sheets()) {
      for (const block of css.matchAll(
        /[^{}]*\.comp-icon-btn[^{}]*\{([^}]*)\}/g,
      )) {
        for (const min of block[1].matchAll(
          /min-(?:width|height):\s*(\d+)px\s*!important/g,
        )) {
          if (Number(min[1]) < 44) {
            offenders.push(`${file}: ${min[0]}`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('keep the short-landscape transport buttons at the touch floor', () => {
    const css = readFileSync(
      join(ROOT, 'src/studio-fl-mobile.css'),
      'utf8',
    );
    const tier = css.slice(
      css.indexOf(
        '@media (max-width: 1023px) and (orientation: landscape) and (max-height: 520px)',
      ),
    );

    expect(tier).toMatch(/\.ctb-btn \{\s*width: 44px;\s*height: 44px/);
    expect(tier).toMatch(
      /\.ctb-toggle,[\s\S]{0,80}?\.ctb-nudge \{\s*width: 44px;\s*height: 44px;[\s\S]{0,80}?min-width: 44px !important/,
    );
  });

  it('keep the AI band roster chips at the touch floor on phones', () => {
    const mobile = readFileSync(
      join(ROOT, 'src/studio-fl-mobile.css'),
      'utf8',
    );
    const surface = readFileSync(
      join(ROOT, 'src/studio-pro-surface.css'),
      'utf8',
    );

    expect(mobile).toMatch(
      /body \.comp-shell \.ai-band-player \{\s*min-height: 44px/,
    );
    expect(surface).toMatch(
      /\.comp-chrome-rail \.ai-band-player,[\s\S]{0,240}?min-height: 44px/,
    );
  });

  it('keep the short-landscape AI band roster chips at the touch floor', () => {
    const mobile = readFileSync(
      join(ROOT, 'src/studio-fl-mobile.css'),
      'utf8',
    );
    const surface = readFileSync(
      join(ROOT, 'src/studio-pro-surface.css'),
      'utf8',
    );
    const tier = mobile.slice(
      mobile.indexOf(
        '@media (max-width: 1023px) and (orientation: landscape) and (max-height: 520px)',
      ),
    );

    expect(tier).toMatch(/\.ai-band-player \{\s*min-height: 44px/);
    expect(surface).toMatch(
      /\.comp-shell\.comp-shell \.ai-band-player \{\s*height: 44px;\s*min-height: 44px/,
    );
  });

  it('let the short-landscape topbar grow to hold its two rows', () => {
    const mobile = readFileSync(
      join(ROOT, 'src/studio-fl-mobile.css'),
      'utf8',
    );
    const tier = mobile.slice(
      mobile.indexOf(
        '@media (max-width: 1023px) and (orientation: landscape) and (max-height: 520px)',
      ),
    );

    // A fixed height here clips the transport strip over the AI band, so the
    // bar must size to its rows instead.
    expect(tier).toMatch(
      /\.comp-topbar \{\s*flex: 0 0 auto;\s*height: auto;\s*min-height: 50px/,
    );
    // The right cluster must stay on the first row. In flow it wrapped under
    // the transport strip as a third row and the bar took 159px of the screen.
    expect(tier).toMatch(
      /\.comp-topbar-right \{\s*position: absolute;\s*top: 2px;\s*right: 8px/,
    );
  });

  it('keep the short-landscape chrome triggers at the touch floor', () => {
    const mobile = readFileSync(
      join(ROOT, 'src/studio-fl-mobile.css'),
      'utf8',
    );
    const tier = mobile.slice(
      mobile.indexOf(
        '@media (max-width: 1023px) and (orientation: landscape) and (max-height: 520px)',
      ),
    );

    // The rail's MORE was 32px under the blanket rule; the strip's Controls
    // trigger was 34px. Both are reachable chrome on a keyboard-open phone.
    expect(tier).toMatch(
      /\.comp-tool-btn\.comp-tool-more \{\s*min-height: 44px !important;\s*height: 44px !important/,
    );
    expect(tier).toMatch(
      /\.ctb-secondary-trigger \{\s*min-width: 44px;\s*min-height: 44px/,
    );
  });

  it('keep the phone shortcuts popover inside the viewport with a close', () => {
    const mobile = readFileSync(
      join(ROOT, 'src/studio-fl-mobile.css'),
      'utf8',
    );
    const stage = readFileSync(
      join(ROOT, 'src/app/studio/stage-2.0-atmosphere.css'),
      'utf8',
    );
    const html = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.html'),
      'utf8',
    );

    // It opened at 165px with no height cap and ran off a keyboard-open screen.
    expect(mobile).toMatch(
      /body \.comp-shell \.comp-kbd-popover \{[^}]*max-height: calc\(100dvh - 16px\)[^}]*overflow: hidden/,
    );
    // Keys scroll under a fixed header, so the close stays reachable.
    expect(mobile).toMatch(
      /body \.comp-shell \.comp-kbd-grid \{[^}]*overflow-y: auto/,
    );
    expect(stage).toMatch(
      /\.comp-kbd-popover-close \{[^}]*width: 44px;[^}]*height: 44px;/,
    );
    expect(html).toMatch(
      /class="comp-kbd-popover-close"[\s\S]{0,160}?aria-label="Close shortcuts"/,
    );
  });

  it('never style a body theme class from a component sheet', () => {
    // Angular stamps a scope attribute on every compound, so a rule that starts
    // with a class on <body> (`.dark-mode .x`) can never match. Component sheets
    // must use `:host-context(.class) .x`.
    const bodyClasses = [
      'dark-mode',
      'light-mode',
      'focus-mode',
      'stage-fx-off',
      'glow-active',
      'perf-mode-active',
    ];
    // `.dark-mode .x` and `body.dark-mode .x` both start on <body>, which gets a
    // scope attribute, so both are dead. A bare `body .x` is dead for the same
    // reason, whatever the class on it.
    const dead = new RegExp(
      '(^|\\n)[ \\t]*(?:' +
        `\\.(${bodyClasses.join('|')})` +
        '|(?:body|html|:root)(?![\\w-])' +
        ')[\\s,{:.#\\[]',
      'g',
    );
    const offenders: string[] = [];
    for (const file of readdirSync(join(ROOT, 'src/app'), {
      recursive: true,
    }) as string[]) {
      if (!file.endsWith('.css')) continue;
      const css = readFileSync(join(ROOT, 'src/app', file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      for (const hit of css.match(dead) ?? []) {
        offenders.push(`${file}: ${hit.trim()}`);
      }
    }

    expect(offenders).toEqual([]);
    // The studio sheet keeps its dark rules as host-context rules.
    const studio = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );
    expect((studio.match(/:host-context\(\.dark-mode\)/g) ?? []).length)
      .toBeGreaterThanOrEqual(30);
  });

  it('puts every dark override after a base rule of equal weight', () => {
    // The theme part is a selector on its own: `:host-context(.dark-mode) .x`
    // weighs one class more than `.x`, so it wins wherever it sits. Order only
    // decides the outcome against a later rule of equal or greater weight, such
    // as `.dm-shell .x` or a repeated class. Only that case is a dead override;
    // flagging every later base rule reported live rules as dead.
    const weight = (selector: string): number => {
      const text = selector.replace(/:host-context\([^)]*\)/g, ':host-context');
      const classes = (text.match(/[.:][\w-]+|\[[^\]]*\]/g) ?? []).filter(
        (token) => !token.startsWith('::'),
      ).length;
      const elements = (text.match(/(?:^|[\s>+~])[a-z][\w-]*/gi) ?? []).length;
      return classes * 100 + elements;
    };
    const lastPart = (selector: string) =>
      selector.trim().split(/\s+/).pop()!.replace(/:host-context\([^)]*\)/, '');
    const props = (body: string) =>
      body
        .split(';')
        .map((decl) => decl.split(':')[0]?.trim())
        .filter((name): name is string => !!name && !name.startsWith('--'));
    const importantProps = (body: string) =>
      props(
        body
          .split(';')
          .filter((decl) => decl.includes('!important'))
          .join(';'),
      );
    /** A dark part and a base part that address the same element. */
    const sameTarget = (a: string, b: string) => lastPart(a) === lastPart(b);
    /** `:is()` and friends hold selector lists, so their last part is unclear. */
    const simple = (selector: string) =>
      !/:(is|where|not|has|host)\(/.test(selector);
    const offenders: string[] = [];

    // Global sheets count as well: studio-fl-mobile.css restated the drum pad
    // shadow with !important and silenced the dark rule from the component.
    const all: {
      file: string;
      selector: string;
      body: string;
      index: number;
      dark: boolean;
      media: string;
    }[] = [];

    for (const { file, css: raw } of sheets()) {
      const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
      for (const rule of rules(css)) {
        const selector = rule.selector;
        if (!selector || selector.startsWith('@')) continue;
        all.push({
          file,
          selector,
          body: rule.body,
          index: rule.index,
          dark: selector.includes(':host-context('),
          // A forced rule inside a query, such as the contrast mode sheet, only
          // claims the property while that query matches.
          media: enclosingAtRules(css, rule.index).join(' and '),
        });
      }
    }

    for (const rule of all) {
      if (!rule.dark || !simple(rule.selector)) continue;
      const parts = rule.selector
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      const darkProps = props(rule.body);

      for (const other of all) {
        if (other === rule || other.dark) continue;
        if (!simple(other.selector)) continue;
        const otherParts = other.selector.split(',').map((part) => part.trim());
        const matched = parts.some((part) =>
          otherParts.some((candidate) => sameTarget(candidate, part)),
        );
        if (!matched) continue;

        const shared = props(other.body).filter((name) =>
          darkProps.includes(name),
        );
        if (!shared.length) continue;

        // `!important` outranks any normal rule. When both sides are forced,
        // the heavier selector still wins, so only a forced base rule that
        // outranks the dark one is fatal.
        const forced = importantProps(other.body).filter((name) =>
          shared.includes(name),
        );
        const darkForced = importantProps(rule.body);
        const outranked = forced.some((name) => {
          if (!darkForced.includes(name)) return true;
          return parts.some((part) =>
            otherParts.some(
              (candidate) =>
                sameTarget(candidate, part) && weight(candidate) > weight(part),
            ),
          );
        });
        if (outranked && !other.media) {
          offenders.push(
            `${rule.file}: ${rule.selector} -> ${other.file}: ${other.selector} (!important ${forced.join(',')})`,
          );
          break;
        }

        const later =
          other.file === rule.file &&
          other.media === rule.media &&
          other.index > rule.index &&
          parts.some((part) =>
            otherParts.some(
              (candidate) =>
                sameTarget(candidate, part) &&
                weight(candidate) >= weight(part),
            ),
          );
        if (later) {
          offenders.push(
            `${rule.file}: ${rule.selector} -> ${other.selector} (${shared.join(',')})`,
          );
          break;
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('keep the narrow-desktop tool row inside the bar', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );

    // 769-1152: the row overflowed and the last two tools sat outside it.
    expect(css).toMatch(
      /\.comp-tool-btn\.comp-tool-vocals\s*\.comp-tool-label,[\s\S]{0,220}?\.comp-tool-btn\.comp-tool-activity\s*\.comp-tool-label \{\s*display: none/,
    );
    // 1153-1365: labels return and the row needed every pixel (1px over at
    // 1153, no slack at 1280). A tighter pad keeps every tool in the bar. It
    // must live in a global sheet: in the component sheet `body` gets a scope
    // attribute and the selector never matches.
    const surface = readFileSync(
      join(ROOT, 'src/studio-pro-surface.css'),
      'utf8',
    );
    expect(surface).toMatch(
      /@media \(min-width: 1153px\) and \(max-width: 1365px\) \{\s*body \.comp-shell \.comp-topbar-tools \.comp-tool-btn \{\s*padding-inline: 8px;/,
    );
  });

  it('give the track panels a way in and a thumb-sized empty action', () => {
    const html = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.html'),
      'utf8',
    );
    const compCss = readFileSync(
      join(
        ROOT,
        'src/app/studio/vocal-comp-view/vocal-comp-view.component.css',
      ),
      'utf8',
    );

    // Both panels used to open only from a track's own editor.
    expect(html).toMatch(
      /\(click\)="toggleVocalComp\(\); toggleMobileToolsSheet\(false\)"/,
    );
    expect(html).toMatch(
      /\(click\)="toggleBezierEditor\(\); toggleMobileToolsSheet\(false\)"/,
    );
    // The empty comp panel's only action was a 32px text link.
    expect(compCss).toMatch(
      /\.comp-vocal-empty-cta \{[^}]*min-height: 44px/,
    );
    // Desktop needs its own entry; the sheet entry is phone-only.
    expect(html).toMatch(
      /class="comp-tool-btn comp-tool-vocals"[\s\S]{0,200}?toggleVocalComp\(\)/,
    );
    // The curve editor says when there is no lane to write to.
    expect(html).toMatch(
      /class="comp-bezier-no-lane" \*ngIf="!bezierLaneId\(\)"/,
    );
  });

  it('keep the Controls popover and bezier presets at the touch floor', () => {
    const mobile = readFileSync(
      join(ROOT, 'src/studio-fl-mobile.css'),
      'utf8',
    );

    // The 34px strip rule reached into the popover and shrank punch/count-in.
    // The list may grow (click chips, export actions), so match the first and
    // last selector of the popover rule rather than a fixed pair.
    expect(mobile).toMatch(
      /\.ctb-secondary-panel \.ctb-punch,[\s\S]{0,600}?min-height: 44px !important/,
    );
    expect(mobile).toMatch(/\.ctb-secondary-panel \.ctb-countin-chip,/);
    expect(mobile).toMatch(
      /body \.comp-shell \.bezier-preset-btn \{\s*min-height: 44px/,
    );
  });

  it('keep the rail MORE inside the band row', () => {
    const surface = readFileSync(
      join(ROOT, 'src/studio-pro-surface.css'),
      'utf8',
    );

    // At min-height 0 the 44px trigger centred on a 36px box and poked 4px
    // above the band row.
    expect(surface).toMatch(
      /\.comp-chrome-rail > \.comp-topbar-tools \{[^}]*align-self: center;[^}]*min-height: 44px;/,
    );
  });

  it('name only one phone chrome button MORE', () => {
    const transport = readFileSync(
      join(ROOT, 'src/app/studio/transport-bar/transport-bar.component.html'),
      'utf8',
    );

    // The band row's MORE opens the tools sheet; the strip's trigger opens the
    // click/punch/clock controls. Two buttons read MORE in landscape before.
    expect(transport).not.toMatch(/>More</);
    expect(transport).toMatch(/<span>Controls<\/span>/);
  });

  it('keep the Project info key chips and FOLLOW toggle at the touch floor', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );
    const surface = readFileSync(
      join(ROOT, 'src/studio-pro-surface.css'),
      'utf8',
    );

    // The phone sheet: one-letter key chips were 32px wide, FOLLOW 32px tall.
    expect(css).toMatch(
      /@media \(max-width: 768px\) \{\s*button\.comp-meta-state-pill \{\s*min-height: 44px;\s*\}\s*\.comp-meta-chip \{\s*min-width: 44px;\s*min-height: 44px;/,
    );
    // Landscape phones: the same chips under the surface tier.
    expect(surface).toMatch(
      /\.comp-meta-chip \{\s*min-width: 44px;\s*min-height: 44px;/,
    );
  });
});

describe('Studio phone chrome heights', () => {
  it('are declared only by the sheets that own a device tier', () => {
    const declarers = sheets()
      .filter(({ css }) => CHROME_HEIGHT_DECLARATION.test(css))
      .map(({ file }) => file)
      .sort();

    expect(declarers).toEqual([...CHROME_OWNERS].sort());
  });

  it('keep the FAB offset derived from the height, not copied as a number', () => {
    expect(copiedFabOffsets()).toEqual([]);
  });

  it('do not pin the tab bar with a copied height', () => {
    expect(copiedTabBarHeights()).toEqual([]);
  });
});

/**
 * The assistant button is fixed over the bottom-right of the workspace, and the
 * session view's last cell carries a launch-quantization badge in its bottom
 * corner. At 1025x768 that badge sat under the button: a click at its centre
 * opened the assistant instead of the quantization sheet. The grid now
 * reserves a right gutter, so every badge ends left of the button.
 *
 * The gutter is not a number to keep in step with the button by hand. With no
 * gutter, the badge's right edge is 52px in from the window edge, while the
 * button's left edge is 70px in (56px wide, 14px inset). The button therefore
 * covers the last 18px of the cell, and the reserve must be at least that plus
 * 8px of daylight. Widen the button, move it further in, or shrink the gutter
 * and this guard fails.
 */
describe('Session badge clearance from the assistant button', () => {
  const session = (): string =>
    readFileSync(
      join(ROOT, 'src/app/studio/session-view/session-view.component.css'),
      'utf8',
    );

  /** The desktop tier that holds the grid's right reserve. */
  const desktopTier = (): string => {
    const css = session();
    const start = css.indexOf('@media (min-width: 1025px)');
    expect(start).toBeGreaterThan(-1);
    const open = css.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) return css.slice(open, i + 1);
      }
    }
    throw new Error('unclosed session desktop tier');
  };

  const px = (match: RegExpMatchArray | null, where: string): number => {
    if (!match) throw new Error(`no px value for ${where}`);
    return Number(match[1]);
  };

  it('reserves more than the assistant button covers of the last cell', () => {
    const studio = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );
    const surface = readFileSync(join(ROOT, 'src/studio-pro-surface.css'), 'utf8');

    const fabWidth = px(
      studio.match(/\.comp-fab \{[^}]*?width: (\d+)px/) ?? null,
      'the assistant button width',
    );
    // `body .comp-shell .comp-fab` outranks the component's own `right`, so it
    // is the inset that paints over the canvas at desktop.
    const fabRight = px(
      surface.match(
        /body \.comp-shell \.comp-fab \{[^}]*?right: max\((\d+)px/,
      ) ?? null,
      'the assistant button inset',
    );
    const gutter = px(
      desktopTier().match(/\.sv-grid \{\s*padding-right: (\d+)px/) ?? null,
      'the session grid gutter',
    );
    // Measured at 1025 with no gutter: the last badge's right edge is 973px,
    // 52px in from the window edge. The canvas pad, the view pad, the wrap's
    // 1px border and 10px pad and the badge's own 4px offset make that number;
    // none of them live in the session sheet, so it is a measured input.
    const badgeEdge = 52;
    const daylight = 8;

    const needed = fabWidth + fabRight - badgeEdge + daylight;
    // A parse miss would produce a nonsense floor; 26px is the real one.
    expect(needed).toBeGreaterThan(0);
    expect(gutter).toBeGreaterThanOrEqual(needed);
  });

  it('keeps the badge inside the cell, so the gutter is the gap', () => {
    // The badge is pinned 4px inside the cell's right edge; a larger offset
    // would eat the daylight the gutter buys.
    expect(session()).toMatch(/\.sv-cell-quant \{[^}]*?right: 4px/);
  });

  it('applies the reserve only from the desktop tier', () => {
    // Below 1025 the cells are narrow and the button is not over the grid, so a
    // 30px reserve would only squeeze the clip cells.
    const css = session();
    const base = css.slice(0, css.indexOf('@media (min-width: 1025px)'));
    expect(base).not.toMatch(/\.sv-grid \{[^}]*padding-right/);
  });
});

/**
 * The floating assistant button sits 60px inside the workspace's right edge
 * (56px wide, 14px from the window, and the canvas ends 10px in). Two small
 * desktop controls ended under it: the chord editor's Clear button (right edge
 * 35px in) and deck B's TAP TEMPO key (40px in). Each view now reserves the
 * difference from 933px up, because the button shows from 933 and the
 * controls slide under it when the view scrolls. The reserve leaves 8px of
 * daylight. The floor is derived from the button's own size, so a wider button
 * or a smaller reserve fails.
 */
describe('Studio small controls clear the assistant button', () => {
  const px = (match: RegExpMatchArray | null, where: string): number => {
    if (!match) throw new Error(`no px value for ${where}`);
    return Number(match[1]);
  };

  /** Button width plus its inset from the window edge, in px. */
  const fabFootprint = (): number => {
    const studio = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );
    const surface = readFileSync(join(ROOT, 'src/studio-pro-surface.css'), 'utf8');
    const width = px(
      studio.match(/\.comp-fab \{[^}]*?width: (\d+)px/) ?? null,
      'the assistant button width',
    );
    const right = px(
      surface.match(
        /body \.comp-shell \.comp-fab \{[^}]*?right: max\((\d+)px/,
      ) ?? null,
      'the assistant button inset',
    );
    return width + right;
  };

  // The canvas ends 10px from the window edge at desktop, so the button's left
  // edge is `footprint - 10` inside the workspace (measured at 1025, 1366, 1440
  // and 1512). A control also needs 8px of daylight past that edge.
  const CANVAS_INSET = 10;
  const DAYLIGHT = 8;
  const needed = (naturalEdge: number): number =>
    fabFootprint() - CANVAS_INSET + DAYLIGHT - naturalEdge;

  it('gives the chord editor Clear button room at desktop', () => {
    const ts = readFileSync(
      join(ROOT, 'src/app/studio/chord-editor/chord-editor.component.ts'),
      'utf8',
    );
    const at = ts.lastIndexOf('@media (min-width: 933px) {');
    expect(at).toBeGreaterThan(-1);
    const reserve = px(
      ts
        .slice(at, at + 300)
        .match(/\.ce-label-row \{\s*padding-right: (\d+)px/) ?? null,
      'the chord editor reserve',
    );
    // Measured: Clear's right edge is 35px in from the canvas edge (the view
    // pad, the section pad and the card border).
    expect(reserve).toBeGreaterThanOrEqual(needed(35));
    // The reserve must sit on the row that holds Clear, not on a control that
    // never reaches the corner.
    expect(ts).toMatch(
      /<div class="ce-label-row">[\s\S]{0,500}?\(click\)="clearAll\(\)"/,
    );
  });

  it('gives the DJ tap tempo key room at desktop', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/dj-deck/dj-deck.component.css'),
      'utf8',
    );
    const at = css.lastIndexOf('@media (min-width: 933px) {');
    expect(at).toBeGreaterThan(-1);
    const reserve = px(
      css
        .slice(at, at + 300)
        .match(/\.dj-booth \.deck-metrics \{\s*margin-right: (\d+)px/) ?? null,
      'the DJ reserve',
    );
    // Measured: the metric plate's right edge is 40px in from the canvas edge
    // (the booth pad, the console pad and the plate border).
    expect(reserve).toBeGreaterThanOrEqual(needed(40));
    // TAP TEMPO must live in the plate that carries the reserve.
    const html = readFileSync(
      join(ROOT, 'src/app/studio/dj-deck/dj-deck.component.html'),
      'utf8',
    );
    expect(html).toMatch(
      /<div class="deck-metrics">[\s\S]{0,600}?tapBpm\('A'\)/,
    );
  });
});

/**
 * The assistant chip shows from 933px, but the views only carry their own side
 * reserves from 1025px. At 933–1024 the chip therefore sat on the last small
 * control of any row that scrolled sideways: the session Q badge, the channel
 * rack's Next bar, the sound browser's row buttons and the drum machine's step
 * cells among them. The canvas now reserves the chip's footprint for the whole
 * band, so the ceiling and floor both matter: start too late and the band is
 * bare, stop too late and the desktop views pay the reserve twice.
 */
describe('Studio canvas reserves the assistant button from 933 to 1024', () => {
  const surface = (): string =>
    readFileSync(join(ROOT, 'src/studio-pro-surface.css'), 'utf8');

  const px = (match: RegExpMatchArray | null, where: string): number => {
    if (!match) throw new Error(`no px value for ${where}`);
    return Number(match[1]);
  };

  /** The body of the 933–1024 canvas tier. */
  const band = (): string => {
    const css = surface();
    const start = css.indexOf('@media (min-width: 933px) and (max-width: 1024px)');
    expect(start).toBeGreaterThan(-1);
    const open = css.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) return css.slice(start, i + 1);
      }
    }
    throw new Error('unclosed canvas band tier');
  };

  it('reserves the chip footprint plus daylight inside the canvas', () => {
    const studio = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );
    const width = px(
      studio.match(/\.comp-fab \{[^}]*?width: (\d+)px/) ?? null,
      'the assistant button width',
    );
    const right = px(
      surface().match(
        /body \.comp-shell \.comp-fab \{[^}]*?right: max\((\d+)px/,
      ) ?? null,
      'the assistant button inset',
    );
    const reserve = px(
      band().match(
        /\.studio-primary-canvas \{\s*padding-right: (\d+)px/,
      ) ?? null,
      'the canvas reserve',
    );

    // The canvas ends 10px from the window edge, so the chip reaches
    // `width + right - 10` into it; a control needs 8px of daylight past that.
    const needed = width + right - 10 + 8;
    expect(needed).toBeGreaterThan(0);
    expect(reserve).toBeGreaterThanOrEqual(needed);
  });

  it('covers the band the chip shows in and stops where the views take over', () => {
    // The chip is hidden at 932 and below, and every view's own reserve starts
    // at 1025, so 933–1024 is the only gap this rule may fill.
    const css = surface();
    expect(css).toMatch(
      /@media \(min-width: 933px\) and \(max-width: 1024px\) \{\s*body \.comp-shell \.studio-primary-canvas \{\s*padding-right: \d+px;/,
    );
    expect(css).not.toMatch(
      /@media \(min-width: 933px\) and \(max-width: 1025px\)/,
    );
  });

  it('leaves the phone and desktop tiers without the side reserve', () => {
    const css = surface();
    // The phone tier's canvas rule only reserves height.
    const phone = css.match(
      /@media \(max-width: 932px\), \(pointer: coarse\) \{\s*body \.comp-shell \.studio-primary-canvas \{[^}]*\}/,
    );
    expect(phone).not.toBeNull();
    expect(phone?.[0]).not.toContain('padding-right');
    // A second canvas rule outside the band would reserve space where the
    // views already do it.
    const canvasRules = css.match(
      /\.studio-primary-canvas \{[^}]*\}/g,
    ) ?? [];
    const withSideReserve = canvasRules.filter((rule) =>
      rule.includes('padding-right'),
    );
    expect(withSideReserve).toHaveLength(1);
  });
});

describe('Studio transport strip width', () => {
  const tier = (): string => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/transport-bar/transport-bar.component.css'),
      'utf8',
    );
    const start = css.indexOf('@media (min-width: 1025px) and (max-width: 1439px)');
    expect(start).toBeGreaterThan(-1);
    const open = css.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) return css.slice(open, i + 1);
      }
    }
    throw new Error('unclosed tier');
  };

  it('keeps the strip content inside its 1366 box', () => {
    const block = tier();

    // At 1366 the strip box is 727px and the full row needs 754px. Two rules
    // buy the slack: the Controls chip drops its word, and the shell keeps 4px
    // of side padding. Remove either and the last chip clips again.
    expect(block).toMatch(
      /\.ctb-secondary-trigger > span:not\(\.material-symbols-outlined\) \{\s*display: none;/,
    );
    expect(block).toMatch(/\.ctb-shell \{\s*padding-inline: 4px;/);
  });

  it('gives the Controls word back at 1440', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/transport-bar/transport-bar.component.css'),
      'utf8',
    );
    // The tier stops at 1439, so 1440 is outside it and keeps the word.
    expect(css).toContain(
      '@media (min-width: 1025px) and (max-width: 1439px)',
    );
    expect(css).not.toMatch(
      /@media \(min-width: 1025px\) and \(max-width: 1440px\)/,
    );
  });
});

describe('Beginner wizard footer reach', () => {
  const desktop = (): string => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/beginner-wizard/beginner-wizard.component.css'),
      'utf8',
    );
    const start = css.indexOf('@media (min-width: 1025px)');
    expect(start).toBeGreaterThan(-1);
    const open = css.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) return css.slice(open, i + 1);
      }
    }
    throw new Error('unclosed wizard desktop tier');
  };

  /**
   * The wizard panel is 449px tall at 1366x768 and 586px at 1280x900, while the
   * six steps need 1083px. In flow the footer sat 500px below the fold, so the
   * pro-mode and start-over buttons were unreachable without a long scroll.
   * Pinned at the bottom they stay in reach; the rail is pinned at the top so a
   * pinned footer can never paint over the six words.
   */
  it('pins the escape buttons to the panel bottom', () => {
    expect(desktop()).toMatch(
      /\.wizard-footer \{\s*position: sticky;\s*bottom: 0;/,
    );
  });

  it('parks the step rail at the top of the panel', () => {
    expect(desktop()).toMatch(/\.wizard-path \{\s*position: sticky;\s*top: 0;/);
  });

  it('keeps end clearance so the last card clears the pinned footer', () => {
    // The reserve is written in two sheets, but it is not a number to copy by
    // hand: it has to stay equal to the pinned bar's height. The bar is the
    // desktop footer's own padding (top and bottom) around the button it wraps,
    // plus its top rule. Change any of those and this sum changes.
    const css = readFileSync(
      join(ROOT, 'src/app/studio/beginner-wizard/beginner-wizard.component.css'),
      'utf8',
    );
    const surface = readFileSync(join(ROOT, 'src/studio-pro-surface.css'), 'utf8');
    const block = desktop();

    const firstPx = (m: RegExpMatchArray | null): number => {
      if (!m) throw new Error('no px value where the guard expects one');
      return Number(m[1]);
    };
    /** The first `<prop>: <n>px` inside the first `selector { ... }`. */
    const px = (sheet: string, selector: string, prop: string): number => {
      const at = sheet.indexOf(`${selector} {`);
      expect(at).toBeGreaterThan(-1);
      const rule = sheet.slice(at, sheet.indexOf('}', at));
      return firstPx(
        rule.match(new RegExp(`${prop}: (\\d+)px`)) as RegExpMatchArray | null,
      );
    };

    const padTop = px(block, '.wizard-footer', 'padding');
    const padBottom = firstPx(
      block.match(
        /\.wizard-footer \{[\s\S]*?padding: \d+px \d+px calc\((\d+)px \+ env/,
      ) as RegExpMatchArray | null,
    );
    const button = px(css, '.wizard-footer-btn', 'min-height');
    const rule = px(css, '.wizard-footer', 'border-top');
    const bar = padTop + padBottom + button + rule;
    // A parse miss would sum to nonsense; 44px is the floor for a real bar.
    expect(bar).toBeGreaterThan(44);

    // The component sheet says it, and the global rule that outranks it says it
    // too, or the reserve never paints.
    const componentReserve = firstPx(
      block.match(/\.wizard-cards \{[\s\S]*?padding-bottom: (\d+)px;/) as
        | RegExpMatchArray
        | null,
    );
    const globalReserve = firstPx(
      surface.match(
        /body \.comp-shell \.wizard-cards \{\s*padding-bottom: (\d+)px;/,
      ) as RegExpMatchArray | null,
    );

    expect(componentReserve).toBe(bar);
    expect(globalReserve).toBe(bar);
  });

  it('paints an opaque footer band', () => {
    // A see-through band let the travelling rail ghost through it, so the six
    // words read as faded text above the buttons.
    const block = desktop();
    const footer = block.slice(block.lastIndexOf('.wizard-footer {'));
    expect(footer).toMatch(/background: var\(--ivory-deep/);
    expect(footer).not.toMatch(/background:[^;]*color-mix/);
  });

  it('keeps the rail under the footer so it never covers a button', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/beginner-wizard/beginner-wizard.component.css'),
      'utf8',
    );
    const block = desktop();
    expect(block).toMatch(/\.wizard-path \{[\s\S]*?z-index: 4;/);
    expect(css).toMatch(/\.wizard-footer \{[\s\S]*?z-index: 5;/);
  });

  it('uses one one-row masthead on desktop', () => {
    // A stacked masthead filled 304px of a 489-644px panel, leaving the step
    // card 25-38px above the pinned bar. One row is about 44px.
    const block = desktop();
    expect(block).toMatch(/\.wizard-hero \{\s*flex-direction: row;/);
    expect(block).toMatch(/\.wizard-hero-sub \{\s*display: none;/);
    expect(block).toMatch(/\.wizard-hero-icon \{\s*width: 40px;\s*height: 40px;/);
  });

  it('spends little room above the card in the 440px panel', () => {
    // At 1025x768 the studio chrome leaves the wizard 440px, 49px less than at
    // 1153. At full spacing the card started 118px above the pinned bar, so its
    // icon and tag line showed and the step title sat under the bar. Each band
    // above the card gives a few pixels back.
    const block = desktop();
    expect(block).toMatch(/\.wizard-shell \{[\s\S]*?padding: 12px 16px/);
    expect(block).toMatch(/\.wizard-starters \{[\s\S]*?gap: 6px;/);
    expect(block).toMatch(/\.wizard-starter \{[\s\S]*?padding: 7px 10px;/);
    expect(block).toMatch(/\.wizard-path \{[\s\S]*?padding: 6px 16px;/);
    expect(block).toMatch(/\.wizard-cards \{[\s\S]*?margin-top: 10px;/);
    expect(block).toMatch(/\.wizard-card \{[\s\S]*?padding-top: 10px;/);
  });

  it('keeps the step title above the bar when the stage ticker shows', () => {
    // The 20px stage ticker appears above the workspace whenever the window is
    // taller than 880px, so a resize can show it while the panel is still short:
    // the wizard measured at 1025x768 with the ticker on got 420px, and the step
    // title ended 10px under the pinned bar. The bar is 65px now instead of 77px
    // and the card's first row is 78px instead of 94px, so the title clears.
    const block = desktop();
    expect(block).toMatch(
      /\.wizard-footer \{[\s\S]*?padding: 8px 16px calc\(8px \+ env\(safe-area-inset-bottom, 0px\)\);/,
    );
    expect(block).toMatch(/\.wizard-card \{[\s\S]*?gap: 10px;/);
    expect(block).toMatch(
      /\.wizard-card-subtitle \{\s*margin-bottom: 4px;/,
    );
  });

  it('has no height-based masthead tiers left', () => {
    // The masthead cannot key off the window height: the studio chrome leaves a
    // different panel at each width, so the same height is short on one width
    // and roomy on another. One row works at every height.
    const css = readFileSync(
      join(ROOT, 'src/app/studio/beginner-wizard/beginner-wizard.component.css'),
      'utf8',
    );
    expect(css).not.toMatch(/@media \(min-width: 1025px\) and \(max-height/);
  });
});

/**
 * The drum view is the one Studio view that stacks an instrument inside the
 * canvas. On a portrait phone the body is the flex filler left after the
 * header, the pattern bar and the action bar.
 *
 * Tall portrait phones (390x844) fit all 16 pads in a 4x4 grid, the BAR row
 * and the first step row only because the beginner strip is hidden in this
 * view, the canvas pays no scroll-end reserve, and every band around the
 * pads is trimmed to spacing — never to a smaller control.
 *
 * Short portrait phones (360x640) get 387px from the compact shell: 139px of
 * Studio header, a 56px dock and a 56px tab bar take the rest. A 4x4 grid at
 * the 44px floor needs 446px there, so the short tier changes the layout
 * instead of the targets: pads move to six columns (three rows of the same
 * 48px tile, 53px wide), the pattern bar folds to one row with stacked
 * readouts, and the bands spend their height on buttons rather than padding
 * (measured in the browser: the first step row ends 4.4px above the body
 * edge). These guards keep both tiers honest: spacing trims only on the tall
 * trims, the 48px pad tile, the 44px floor, and every control kept in the
 * short one-row pattern bar.
 */
describe('Drum machine portrait phone fit', () => {
  const drumCss = (): string =>
    readFileSync(
      join(ROOT, 'src/app/studio/drum-machine/drum-machine.component.css'),
      'utf8',
    );

  /** The body of the CSS block opened by the `{` at `open`. */
  const blockBody = (css: string, open: number): string => {
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) return css.slice(open + 1, i);
      }
    }
    throw new Error('unclosed CSS block');
  };

  /** The portrait phone fit block near the end of the drum sheet. */
  const portraitFit = (): string => {
    const css = drumCss();
    const at = css.indexOf(
      '@media (max-width: 768px) and (orientation: portrait) {',
    );
    expect(at).toBeGreaterThan(-1);
    return blockBody(css, css.indexOf('{', at)).replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
  };

  /** The short portrait tier that folds 360x640 into one screen. */
  const shortPortraitFit = (): string => {
    const css = drumCss();
    const at = css.indexOf(
      '@media (max-width: 480px) and (max-height: 700px) and (orientation: portrait) {',
    );
    expect(at).toBeGreaterThan(-1);
    return blockBody(css, css.indexOf('{', at)).replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
  };

  /** Declarations of every rule in the short portrait tier naming `selector`. */
  const shortDeclarations = (selector: string): string[] => {
    const found: string[] = [];
    for (const rule of rules(shortPortraitFit())) {
      const names = rule.selector.split(',').map((part) => part.trim());
      if (!names.includes(selector)) continue;
      for (const decl of rule.body.split(';')) {
        const text = decl.trim();
        if (text) found.push(text);
      }
    }
    return found;
  };

  /** The declarations of the rule `selector` inside `block`. */
  const declarations = (block: string, selector: string): string[] => {
    const rule = rules(block).find((r) => r.selector === selector);
    if (!rule) throw new Error(`missing ${selector}`);
    return rule.body
      .split(';')
      .map((text) => text.trim())
      .filter((text) => text.length > 0);
  };

  it('hides the beginner strip inside the drum view on phones only', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );
    const rule = rules(css).find(
      (r) =>
        r.selector ===
        '.comp-drum-view .studio-primary-canvas > app-beginner-step-hint',
    );
    expect(rule).toBeTruthy();
    expect(rule!.body).toMatch(/display:\s*none/);
    expect(
      enclosingAtRules(css, rule!.index).some((query) =>
        /@media \(max-width: 768px\)\s*$/.test(query),
      ),
    ).toBe(true);
  });

  it('drops the canvas scroll-end padding for the drum view on phones', () => {
    const css = readFileSync(
      join(ROOT, 'src/app/studio/studio.component.css'),
      'utf8',
    );
    const rule = rules(css).find(
      (r) => r.selector === '.comp-drum-view .studio-primary-canvas',
    );
    expect(rule).toBeTruthy();
    expect(rule!.body).toMatch(/padding-bottom:\s*0;/);
    expect(
      enclosingAtRules(css, rule!.index).some((query) =>
        query.includes('@media (max-width: 932px), (pointer: coarse)'),
      ),
    ).toBe(true);
  });

  it('keeps the phone pad tile at 48px', () => {
    const css = drumCss();
    const pad = rules(css).find(
      (r) =>
        r.selector === '.dm-pad' && /(?:^|;)\s*height:\s*48px/.test(r.body),
    );
    expect(pad).toBeTruthy();
    expect(pad!.body).toMatch(/min-height:\s*48px/);
    expect(
      enclosingAtRules(css, pad!.index).some((query) =>
        /@media \(max-width: 768px\)\s*$/.test(query),
      ),
    ).toBe(true);
  });

  it('keeps the portrait trims that make the 390x844 view fit', () => {
    const fit = portraitFit();
    const expectDecl = (selector: string, ...wanted: RegExp[]) => {
      const decls = declarations(fit, selector);
      for (const re of wanted) {
        if (!decls.some((decl) => re.test(decl))) {
          throw new Error(
            `${selector} lost ${re} — got: ${decls.join('; ')}`,
          );
        }
      }
    };
    expectDecl('.dm-shell', /^gap:\s*6px$/, /^padding-bottom:\s*4px$/);
    expectDecl('.dm-header', /^padding:\s*4px 9px$/);
    expectDecl(
      '.dm-pattern-context',
      /^padding:\s*4px 9px$/,
      /^gap:\s*4px 8px$/,
    );
    expectDecl('.dm-pads', /^padding:\s*6px$/, /^gap:\s*5px$/);
    // The FL skin states `body .comp-shell .dm-step-grid { padding: 6px }`;
    // only this deeper selector puts the BAR row flush inside the grid.
    expectDecl('.dm-shell .dm-body .dm-step-grid', /^padding:\s*0$/);
    expectDecl('.dm-step-bar-tabs', /^padding:\s*2px 8px$/);
    expectDecl(
      '.dm-mobile-actions',
      /^min-height:\s*56px$/,
      /^padding:\s*4px 8px calc\(4px \+ env\(safe-area-inset-bottom, 0px\)\)$/,
    );
  });

  it('trims only box spacing, never a control size', () => {
    const spacing =
      /^(?:padding(?:-(?:top|right|bottom|left|inline|block))?|(?:row-|column-)?gap)$/;
    const offences: string[] = [];
    for (const rule of rules(portraitFit())) {
      if (!rule.selector) continue;
      for (const decl of rule.body.split(';')) {
        const text = decl.trim();
        if (!text) continue;
        const sep = text.indexOf(':');
        const prop = sep < 0 ? text : text.slice(0, sep).trim();
        const value = sep < 0 ? '' : text.slice(sep + 1).trim();
        if (spacing.test(prop)) continue;
        // The action bar's own height may be stated; it must stay above the
        // 44px touch floor its buttons follow.
        const barHeight =
          rule.selector === '.dm-mobile-actions' &&
          (prop === 'min-height' || prop === 'height') &&
          /^(\d+)px$/.test(value) &&
          Number(value.slice(0, -2)) >= 44;
        if (barHeight) continue;
        offences.push(`${rule.selector} — ${text}`);
      }
    }
    expect(offences).toEqual([]);
  });

  it('applies its trims to the whole portrait phone range', () => {
    const css = drumCss();
    expect(
      css.split('@media (max-width: 768px) and (orientation: portrait) {')
        .length - 1,
    ).toBe(1);
    // No narrower portrait block may take over (or drop below) 360x640.
    const portraitQueries =
      css.match(/@media[^{]*orientation:\s*portrait[^{]*\{/g) ?? [];
    expect(portraitQueries.filter((query) => /min-width/.test(query))).toEqual(
      [],
    );
  });

  it('keeps the 44px touch floor in portrait; only short landscape lowers it', () => {
    const surface = readFileSync(
      join(ROOT, 'src/app/studio/shared/platform-ux.css'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    const lowered = [...surface.matchAll(/--studio-tap-floor:\s*(\d+)px/g)];
    expect(lowered.length).toBeGreaterThan(0);
    for (const match of lowered) {
      const queries = enclosingAtRules(surface, match.index!);
      if (Number(match[1]) < 44) {
        expect(
          queries.some((query) => /orientation:\s*landscape/.test(query)),
        ).toBe(true);
      }
      expect(
        queries.some((query) => /orientation:\s*portrait/.test(query)),
      ).toBe(false);
    }
  });

  it('keeps the 56px dock and tab bar on the short portrait tier', () => {
    const surface = readFileSync(
      join(ROOT, 'src/studio-pro-surface.css'),
      'utf8',
    );
    const at = surface.indexOf(
      '@media (max-width: 480px) and (max-height: 700px) and (orientation: portrait) {',
    );
    expect(at).toBeGreaterThan(-1);
    const tier = blockBody(surface, surface.indexOf('{', at));
    expect(tier).toMatch(/--transport-dock-height:\s*56px;/);
    expect(tier).toMatch(/--mobile-nav-height:\s*56px;/);
    expect(tier).toMatch(/--studio-mobile-dock-height:\s*56px;/);
  });

  it('lays the short portrait pads out in a six-column grid', () => {
    expect(shortDeclarations('.dm-pads')).toEqual(
      expect.arrayContaining([
        'grid-template-columns: repeat(6, minmax(0, 1fr))',
        'padding: 0',
        'gap: 0',
      ]),
    );
    // 16 pads at six per row take three rows; pad 13 opens the last row one
    // column in, so the four leftover tiles sit centred. The tile itself
    // keeps the 48px phone height (no rule here resizes it).
    expect(shortDeclarations('.dm-pad:nth-child(13)')).toContain(
      'grid-column-start: 2',
    );
    expect(shortDeclarations('.dm-pad')).toEqual([]);
  });

  it('folds the short portrait pattern bar into one row without hiding a control', () => {
    expect(shortDeclarations('.dm-pattern-context')).toEqual(
      expect.arrayContaining([
        'display: flex',
        'grid-template-areas: none',
        'flex-wrap: nowrap',
        'gap: 3px',
        'padding: 0 4px',
      ]),
    );
    expect(shortDeclarations('.dm-pattern-actions')).toEqual(
      expect.arrayContaining(['flex: 0 0 auto', 'width: auto']),
    );
    expect(shortDeclarations('.dm-context-btn')).toEqual(
      expect.arrayContaining(['flex: 0 0 auto', 'min-width: 44px']),
    );
    expect(shortDeclarations('.dm-metronome-toggle')).toContain(
      'flex: 0 0 auto',
    );
    expect(shortDeclarations('.dm-channel-readout')).toEqual(
      expect.arrayContaining(['flex: 1 1 0', 'min-width: 0']),
    );
    expect(shortDeclarations('.dm-tempo-readout')).toEqual(
      expect.arrayContaining(['flex-direction: column', 'gap: 0']),
    );
    expect(shortDeclarations('.dm-bar-readout')).toEqual(
      expect.arrayContaining(['flex-direction: column', 'gap: 0']),
    );
    // Nothing in this tier may hide a control to buy the row.
    expect(shortPortraitFit()).not.toMatch(/display:\s*none/);
  });

  it('spends the short portrait height on buttons rather than padding', () => {
    expect(shortDeclarations('.dm-shell')).toEqual(
      expect.arrayContaining(['gap: 2px', 'padding-bottom: 0']),
    );
    expect(shortDeclarations('.dm-header')).toEqual(
      expect.arrayContaining(['padding-block: 0']),
    );
    expect(shortDeclarations('.dm-step-bar-tabs')).toEqual(
      expect.arrayContaining(['padding: 0 8px']),
    );
    expect(shortDeclarations('.dm-mobile-actions')).toEqual(
      expect.arrayContaining(['min-height: 48px', 'padding: 0 8px']),
    );
    expect(shortDeclarations('.dm-body')).toEqual(
      expect.arrayContaining(['padding-bottom: 0']),
    );
  });

  it('keeps every literal size in the short portrait tier at or above 44px', () => {
    const small: string[] = [];
    for (const rule of rules(shortPortraitFit())) {
      if (!rule.selector) continue;
      for (const decl of rule.body.split(';')) {
        const text = decl.trim();
        const size = /^(min-height|min-width|height|width):\s*(\d+)px$/.exec(
          text,
        );
        if (size && Number(size[2]) < 44) {
          small.push(`${rule.selector} — ${text}`);
        }
      }
    }
    expect(small).toEqual([]);
  });

  it('keeps the short portrait tier after the tall trims and before dark overrides', () => {
    const css = drumCss();
    const tall = css.indexOf(
      '@media (max-width: 768px) and (orientation: portrait) {',
    );
    const short = css.indexOf(
      '@media (max-width: 480px) and (max-height: 700px) and (orientation: portrait) {',
    );
    const dark = css.indexOf(':host-context(.dark-mode)');
    expect(tall).toBeGreaterThan(-1);
    expect(short).toBeGreaterThan(tall);
    expect(dark).toBeGreaterThan(short);
    // The tier keys off height, not width: 360x640 is inside it and the
    // 390x844 phone stays on the 4x4 layout.
    expect(
      css.match(/@media[^{]*max-height:\s*700px[^{]*\{/g)?.length,
    ).toBe(1);
  });

  it('keeps the active bar tab readable in dark mode', () => {
    // Comments sit in the prelude the rule parser reads, so strip them first.
    const css = drumCss().replace(/\/\*[\s\S]*?\*\//g, '');
    const all = rules(css);
    const darkTab = all.find(
      (r) => r.selector === ':host-context(.dark-mode) .dm-bar-tab',
    );
    const darkActive = all.find(
      (r) =>
        r.selector === ':host-context(.dark-mode) .dm-bar-tab.active',
    );
    expect(darkTab).toBeTruthy();
    expect(darkActive).toBeTruthy();

    const value = (body: string, prop: string): string => {
      const decl = body
        .split(';')
        .map((text) => text.trim())
        .find((text) => text.startsWith(`${prop}:`));
      return decl ? decl.slice(prop.length + 1).trim() : '';
    };

    // The dark active rule must repaint fill and ink over the generic dark
    // tab, or the armed BAR is dark text on the same dark tile as BAR 2-4.
    const inactiveFill = value(darkTab!.body, 'background');
    const activeFill = value(darkActive!.body, 'background');
    expect(inactiveFill).toBeTruthy();
    expect(activeFill).toMatch(/var\(--teal-500\)/);
    expect(activeFill).not.toBe(inactiveFill);
    expect(value(darkActive!.body, 'border-color')).toMatch(
      /var\(--teal-500\)/,
    );
    expect(value(darkActive!.body, 'color')).toMatch(/var\(--ivory-deep\)/);
    expect(value(darkActive!.body, 'box-shadow')).toContain(
      'var(--teal-glow)',
    );

    // It has to land after the generic dark tab rule and after the phone
    // block that restates the active tab shadow, or those win the cascade.
    expect(darkActive!.index).toBeGreaterThan(darkTab!.index);
    expect(darkActive!.index).toBeGreaterThan(
      css.lastIndexOf('@media (pointer: coarse)'),
    );
  });

  it('keeps every armed drum chip and the context buttons visible in dark mode', () => {
    // The generic dark chip block paints style, groove, kit, channel-length
    // and take chips #1a202a with #d7dee8 ink, the same tile as inactive
    // chips, and outranks the hover/pressed rules on the context buttons.
    // Each armed state needs its own dark rule after that block.
    const css = drumCss().replace(/\/\*[\s\S]*?\*\//g, '');
    const all = rules(css);
    const parts = (selector: string): string[] =>
      selector.split(',').map((part) => part.trim());
    const generic = all.find(
      (r) =>
        parts(r.selector).includes(
          ':host-context(.dark-mode) .dm-style-chip',
        ) && /(?:^|;)\s*background:\s*#1a202a\b/.test(r.body),
    );
    expect(generic).toBeTruthy();

    const decl = (body: string, prop: string): string => {
      const text = body
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${prop}:`));
      return text ? text.slice(prop.length + 1).trim() : '';
    };

    const armed = [
      '.dm-style-chip.dm-style-chip-active',
      '.dm-groove-chip.dm-groove-chip-active',
      '.dm-kit-chip.dm-kit-chip-active',
      '.dm-polymeter-option.active',
      '.dm-take-chip.dm-take-chip-active',
    ];
    const gaps: string[] = [];
    for (const selector of armed) {
      const rule = all.find(
        (r) => r.selector === `:host-context(.dark-mode) ${selector}`,
      );
      if (!rule) {
        gaps.push(`${selector}: no dark rule`);
        continue;
      }
      const fill = decl(rule.body, 'background');
      if (!/var\(--teal-(?:500|700)\)/.test(fill)) {
        gaps.push(`${selector}: dark fill ${fill || 'missing'}`);
      }
      if (!/var\(--teal-500\)/.test(decl(rule.body, 'border-color'))) {
        gaps.push(`${selector}: dark border`);
      }
      if (!/var\(--ivory-deep\)/.test(decl(rule.body, 'color'))) {
        gaps.push(`${selector}: dark ink`);
      }
      if (rule.index < generic!.index) {
        gaps.push(`${selector}: dark rule before the generic chip block`);
      }
    }
    expect(gaps).toEqual([]);

    // The base sheet must paint the active class the template sets: the old
    // `.dm-kit-chip.active` and `.dm-take-chip.active` selectors never matched
    // the `dm-kit-chip-active` and `dm-take-chip-active` classes.
    const baseFills: [string, RegExp][] = [
      ['.dm-groove-chip.dm-groove-chip-active', /var\(--teal-500[,)]/],
      ['.dm-kit-chip.dm-kit-chip-active', /linear-gradient\(/],
      ['.dm-polymeter-option.active', /var\(--teal-500[,)]/],
      ['.dm-take-chip.dm-take-chip-active', /var\(--neon-amber[,)]/],
    ];
    const missingBase: string[] = [];
    for (const [selector, fill] of baseFills) {
      const base = all.find(
        (r) =>
          !r.selector.includes(':host-context(') &&
          parts(r.selector).includes(selector) &&
          /(?:^|;)\s*background:/.test(r.body),
      );
      if (!base || !fill.test(decl(base.body, 'background'))) {
        missingBase.push(selector);
      }
    }
    expect(missingBase).toEqual([]);

    // The metronome's on state: tinted accent fill, accent border, bright ink.
    const met = all.find(
      (r) =>
        r.selector === ':host-context(.dark-mode) .dm-metronome-toggle.is-on',
    );
    expect(met).toBeTruthy();
    expect(decl(met!.body, 'background')).toMatch(/var\(--teal-100\)/);
    expect(decl(met!.body, 'border-color')).toMatch(/var\(--teal-500\)/);
    expect(decl(met!.body, 'color')).toMatch(/var\(--teal-300\)/);
    expect(met!.index).toBeGreaterThan(generic!.index);

    // The header Style toggle follows the theme accent, not a hard-coded teal.
    const tools = all.find(
      (r) =>
        r.selector === ':host-context(.dark-mode) .dm-phone-tools.active',
    );
    expect(tools).toBeTruthy();
    expect(tools!.body).not.toMatch(/rgba\(14,\s*124,\s*123/);
    expect(decl(tools!.body, 'background')).toMatch(/var\(--teal-100\)/);
    expect(decl(tools!.body, 'color')).toMatch(/var\(--teal-300\)/);

    // Pressed and hover feedback on the context buttons outranks the generic
    // dark chip rule and uses the same tinted accent.
    const pressed = all.find(
      (r) =>
        r.selector === ':host-context(.dark-mode) .dm-context-btn:active',
    );
    const hovered = all.find((r) =>
      parts(r.selector).some((part) =>
        part === ':host-context(.dark-mode) .dm-context-btn:hover',
      ),
    );
    expect(pressed).toBeTruthy();
    expect(hovered).toBeTruthy();
    expect(decl(pressed!.body, 'background')).toMatch(/var\(--teal-100\)/);
    expect(decl(pressed!.body, 'border-color')).toMatch(/var\(--teal-500\)/);
    expect(decl(pressed!.body, 'color')).toMatch(/var\(--teal-300\)/);
    expect(hovered!.index).toBeGreaterThan(generic!.index);
    expect(pressed!.index).toBeGreaterThan(generic!.index);
  });

  it('keeps the base active chip inks dark in light mode', () => {
    // The base active rules paint dark ink over their bright accent fills, so
    // the labels stay readable in light mode; white text was unreadable on the
    // amber and cyan gradients.
    const css = drumCss().replace(/\/\*[\s\S]*?\*\//g, '');
    const all = rules(css);
    const parts = (selector: string): string[] =>
      selector.split(',').map((part) => part.trim());
    const decl = (body: string, prop: string): string => {
      const text = body
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${prop}:`));
      return text ? text.slice(prop.length + 1).trim() : '';
    };

    const baseInk = [
      '.dm-groove-chip.dm-groove-chip-active',
      '.dm-kit-chip.dm-kit-chip-active',
      '.dm-polymeter-option.active',
      '.dm-take-chip.dm-take-chip-active',
      '.dm-slide-toggle.active',
    ];
    const gaps: string[] = [];
    for (const selector of baseInk) {
      const base = all.find(
        (r) =>
          !r.selector.includes(':host-context(') &&
          parts(r.selector).includes(selector) &&
          /(?:^|;)\s*background:/.test(r.body),
      );
      const ink = base ? decl(base.body, 'color') : '';
      if (!/^var\(--ivory-deep\)(?:\s*!important)?$/.test(ink)) {
        gaps.push(`${selector}: ${ink || 'missing'}`);
      }
    }
    expect(gaps).toEqual([]);

    // The style chip's active rule lives in the global sheet: dark ink and a
    // theme-token gradient end instead of white on a hard-coded cyan stop.
    const globalCss = readFileSync(join(ROOT, 'src/styles.css'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    const styleActive = rules(globalCss).find(
      (r) => r.selector === '.dm-style-chip-active',
    );
    expect(styleActive).toBeTruthy();
    expect(decl(styleActive!.body, 'color')).toMatch(
      /^var\(--ivory-deep\)\s*!important$/,
    );
    expect(decl(styleActive!.body, 'background')).toMatch(/var\(--teal-600\)/);
    expect(styleActive!.body).not.toMatch(/#00b8d4|white/i);

    // The active Style button uses the tinted accent fill and its accent ink,
    // not the old dark teal that vanished on the dark tint.
    const phoneToolsActive = all.find(
      (r) =>
        !r.selector.includes(':host-context(') &&
        parts(r.selector).includes('.dm-phone-tools.active') &&
        /(?:^|;)\s*background:/.test(r.body),
    );
    expect(phoneToolsActive).toBeTruthy();
    expect(decl(phoneToolsActive!.body, 'background')).toMatch(/var\(--teal-100\)/);
    expect(decl(phoneToolsActive!.body, 'border-color')).toMatch(
      /var\(--teal-500\)/,
    );
    expect(decl(phoneToolsActive!.body, 'color')).toMatch(/var\(--teal-300\)/);
    expect(phoneToolsActive!.body).not.toMatch(
      /#0b4a46|rgba\(14,\s*124,\s*123/,
    );
  });

  it('keeps the drum action inks readable on their fills', () => {
    // Contrast audit fixes: white text on the Play, Generate KICK and
    // Generate Style fills, dark take labels on the dark take chips, orange
    // macros over a cream gradient stop, and light kit text on a white pill.
    const css = drumCss().replace(/\/\*[\s\S]*?\*\//g, '');
    const all = rules(css);
    const parts = (selector: string): string[] =>
      selector.split(',').map((part) => part.trim());
    const decl = (body: string, prop: string): string => {
      const text = body
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${prop}:`));
      return text ? text.slice(prop.length + 1).trim() : '';
    };
    const baseRules = (selector: string) =>
      all.filter(
        (r) =>
          !r.selector.includes(':host-context(') &&
          parts(r.selector).includes(selector),
      );

    // Take chip label and remove button inherit the chip ink: dark on the
    // active orange chip, amber on the dark inactive chip.
    for (const selector of ['.dm-take-chip-load', '.dm-take-chip-remove']) {
      const base = baseRules(selector).find((r) =>
        /(?:^|;)\s*color:/.test(r.body),
      );
      expect(base).toBeTruthy();
      expect(decl(base!.body, 'color')).toBe('inherit');
      expect(base!.body).not.toMatch(/rgba\(36,\s*29,\s*21/);
    }

    // Macro buttons keep a dark theme surface; the old second stop faded to a
    // light cream that swallowed the orange label.
    const macroFill = baseRules('.dm-macro').find((r) =>
      /linear-gradient/.test(r.body),
    );
    expect(macroFill).toBeTruthy();
    expect(decl(macroFill!.body, 'background')).toMatch(/var\(--ivory-paper/);
    expect(decl(macroFill!.body, 'background')).toMatch(/var\(--ivory-panel/);
    expect(macroFill!.body).not.toMatch(/rgba\(245,\s*239,\s*224/);

    // Inactive kit chips: light ink on the dark panel surface, not on a white
    // translucent pill that washed the ink out.
    const kitRules = all.filter(
      (r) =>
        !r.selector.includes(':host-context(') && r.selector === '.dm-kit-chip',
    );
    expect(kitRules.length).toBeGreaterThanOrEqual(2);
    for (const r of kitRules) {
      expect(decl(r.body, 'color')).toBe('var(--espresso-text)');
      expect(decl(r.body, 'background')).toMatch(/var\(--ivory-paper\)/);
      expect(r.body).not.toMatch(/rgba\(255,\s*255,\s*255,\s*0\.[45]/);
    }

    // Play, Generate KICK and Generate Style carry dark ink on their accent
    // fills; the playing state keeps white ink on the red fill.
    const play = baseRules('.dm-play-toggle').find((r) =>
      /background:/.test(r.body),
    );
    expect(play).toBeTruthy();
    expect(decl(play!.body, 'color')).toBe('var(--ivory-deep)');
    const playing = baseRules('.dm-play-toggle.is-playing');
    expect(playing.length).toBeGreaterThan(0);
    expect(decl(playing[0].body, 'color')).toMatch(/^#fff(?:fff)?$/i);

    const mobilePlay = baseRules('.dm-mobile-play').filter((r) =>
      /background:/.test(r.body),
    );
    expect(mobilePlay.length).toBeGreaterThanOrEqual(2);
    for (const r of mobilePlay) {
      expect(decl(r.body, 'color')).toBe('var(--ivory-deep)');
    }
    const mobilePlaying = baseRules('.dm-mobile-play.is-playing');
    expect(mobilePlaying.length).toBeGreaterThanOrEqual(2);
    for (const r of mobilePlaying) {
      expect(decl(r.body, 'color')).toMatch(/^#fff(?:fff)?$/i);
    }

    const generate = baseRules('.dm-ai-generate').find((r) =>
      /(?:^|;)\s*color:/.test(r.body),
    );
    expect(generate).toBeTruthy();
    expect(decl(generate!.body, 'color')).toBe('var(--ivory-deep)');

    const globalCss = readFileSync(join(ROOT, 'src/styles.css'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    const styleApply = rules(globalCss).find(
      (r) => r.selector === '.dm-style-apply',
    );
    expect(styleApply).toBeTruthy();
    expect(decl(styleApply!.body, 'color')).toBe('var(--ivory-deep)');

    // New Take is a solid accent pill with dark ink in both themes.
    const newTake = all.find(
      (r) =>
        !r.selector.includes(':host-context(') &&
        r.selector === '.dm-takes-new-btn',
    );
    expect(newTake).toBeTruthy();
    expect(decl(newTake!.body, 'color')).toBe('var(--ivory-deep)');
    expect(decl(newTake!.body, 'background')).toMatch(/var\(--teal-500/);
    const newTakeHover = all.find(
      (r) =>
        !r.selector.includes(':host-context(') &&
        r.selector === '.dm-takes-new-btn:hover',
    );
    expect(newTakeHover).toBeTruthy();
    expect(decl(newTakeHover!.body, 'color')).toBe('var(--ivory-deep)');

    // Click's on state uses the bright accent ink, not the dim teal-700.
    const clickOn = all.find(
      (r) =>
        !r.selector.includes(':host-context(') &&
        r.selector === '.dm-metronome-toggle.is-on',
    );
    expect(clickOn).toBeTruthy();
    expect(decl(clickOn!.body, 'color')).toMatch(/var\(--teal-300\)/);
    expect(decl(clickOn!.body, 'background')).toMatch(/var\(--teal-100\)/);

    // The active take chip's gradient stays light enough for dark ink at the
    // far corner, and the remove hover keeps readable ink on both chips.
    const activeTake = baseRules('.dm-take-chip.dm-take-chip-active').find((r) =>
      /linear-gradient/.test(r.body),
    );
    expect(activeTake).toBeTruthy();
    expect(decl(activeTake!.body, 'background')).toMatch(
      /var\(--neon-amber\),\s*var\(--orange[,)]/,
    );
    // The inactive take chip is a solid theme pill, so its amber ink stays
    // readable even over the light base take bar, and its hover keeps a dark
    // fill instead of a pale tint.
    const takeChip = baseRules('.dm-take-chip').find((r) =>
      /(?:^|;)\s*background:/.test(r.body),
    );
    expect(takeChip).toBeTruthy();
    expect(decl(takeChip!.body, 'background')).toBe('var(--ivory-paper)');
    const takeChipHover = baseRules('.dm-take-chip:hover');
    expect(takeChipHover.length).toBeGreaterThan(0);
    expect(decl(takeChipHover[0].body, 'background')).toMatch(
      /color-mix\(in srgb, var\(--ivory-paper\) 82%, var\(--neon-amber\)\)/,
    );
    const removeHover = baseRules('.dm-take-chip-remove:hover');
    expect(removeHover.length).toBeGreaterThan(0);
    expect(decl(removeHover[0].body, 'color')).toBe('#ff9aa8');
    const activeRemoveHover = baseRules(
      '.dm-take-chip.dm-take-chip-active .dm-take-chip-remove:hover',
    );
    expect(activeRemoveHover.length).toBeGreaterThan(0);
    expect(decl(activeRemoveHover[0].body, 'color')).toBe('#7f1d1d');
  });
});
