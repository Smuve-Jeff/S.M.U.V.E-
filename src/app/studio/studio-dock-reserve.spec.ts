import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * The phone transport dock is fixed above the tab bar, and `.comp-main` pays
 * for its footprint so the canvas ends exactly at the dock's top edge. That
 * reserve lives in one stylesheet only. A second copy in another sheet can win
 * the cascade with a different value and then show an empty strip above the
 * dock, or hide a view's last row behind it.
 *
 * This guard fails if the reserve appears anywhere else, and also if the one
 * owner loses it.
 */
const ROOT = process.cwd();
const SRC = join(ROOT, 'src');
const OWNER = 'src/studio-fl-mobile.css';

/** `padding-bottom: var(--transport-dock-height ...)`, allowing spaced CSS. */
const DOCK_RESERVE = /padding-bottom\s*:\s*var\(\s*--transport-dock-height/;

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

const reserveFiles = (): string[] =>
  cssFiles(SRC)
    .filter((file) => DOCK_RESERVE.test(readFileSync(file, 'utf8')))
    .map(toPosix);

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
