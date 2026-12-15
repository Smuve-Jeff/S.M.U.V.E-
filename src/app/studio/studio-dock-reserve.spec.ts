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
