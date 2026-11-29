import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(
  join(__dirname, 'image-video-lab.component.css'),
  'utf8',
);

/** The full first block whose text starts with `needle`, braces included. */
const blockAt = (needle: string): string => {
  const start = css.indexOf(needle);
  if (start < 0) return '';
  const open = css.indexOf('{', start);
  if (open < 0) return css.slice(start);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1;
    else if (css[index] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, index + 1);
    }
  }
  return css.slice(start);
};

describe('ImageVideoLab device CSS', () => {
  it('gives the Academy a short-landscape layout above the 900px breakpoint', () => {
    const short = blockAt('@media (max-height: 560px) {\n  .learn-overlay');

    expect(short).toContain('.learn-shell');
    expect(short).toContain('max-height: 100dvh');
    expect(short).toContain('.learn-body');
    expect(short).toContain('.learn-head p');
  });

  it('keeps a vh fallback before every dvh cap', () => {
    expect(css).toContain(
      'max-height: calc(100vh - 2rem);\n  max-height: calc(100dvh - 2rem);',
    );
    expect(css).toMatch(/max-height: 100vh;\s*\n\s*max-height: 100dvh;/);
  });

  it('protects the page from the landscape cutout', () => {
    expect(css).toMatch(
      /:host \{[^}]*padding-left: env\(safe-area-inset-left/s,
    );
  });

  it('keeps the Academy close target at the 44px floor on touch', () => {
    const touch = blockAt(
      '@media (max-width: 900px), (max-height: 560px), (pointer: coarse)',
    );

    expect(touch).toContain('.learn-close');
    expect(touch).toContain('min-height: 2.75rem');
  });

  it('stacks the film-maker header on a phone', () => {
    const narrow = blockAt('@media (max-width: 640px) {\n  .film-maker-head');

    expect(narrow).toContain('flex-direction: column');
    expect(narrow).toContain('.film-maker-close');
  });

  it('gives touch form controls the 16px no-zoom floor in every orientation', () => {
    // iOS zooms on focus by font size, not by viewport: a landscape phone is
    // wider than the old 767.98px cap and still zoomed on a 10px select.
    const touch = blockAt(
      "@media (pointer: coarse) {\n  .cinema-shell input[type='text']",
    );

    expect(touch).toContain('font-size: 16px');
    expect(touch).toContain('.cinema-shell select');
  });

  it('gives the Raster preset two cells on a touch phone', () => {
    const touch = blockAt(
      '@media (max-width: 767.98px) and (pointer: coarse) {\n  .export-raster',
    );

    expect(touch).toContain('grid-column: span 2');
  });

  it('gives the primary export a full-width phone row', () => {
    const phone = blockAt('@media (max-width: 767.98px) {\n  .cinema-shell header');

    expect(phone).toContain('.export-primary');
    expect(phone).toContain('.film-maker-launch');
    expect(phone).toContain('grid-column: 1 / -1');
  });

  it('stacks the brand over full-width actions on a touch tablet', () => {
    const tablet = blockAt(
      '@media (min-width: 768px) and (max-width: 1366px) and (pointer: coarse) {',
    );

    expect(tablet).toContain('flex-direction: column');
    expect(tablet).toContain('align-items: stretch');
    expect(tablet).toContain('column-gap: 0.5rem');
    expect(tablet).toContain('display: flex');
  });

  it('keeps EXPORT and FILM MAKER in one wrap unit', () => {
    const base = blockAt('.export-actions {');

    expect(base).toContain('display: contents');
  });

  it('keeps CANCEL and STOP on one line inside the export unit', () => {
    const tablet = blockAt(
      '@media (min-width: 768px) and (max-width: 1366px) and (pointer: coarse) {',
    );

    expect(tablet).toContain('.export-actions');
    expect(tablet).toContain('flex-wrap: nowrap');
  });

  it('keeps the safe-zone and stop controls at the touch floor', () => {
    expect(blockAt('.safe-zone-toggle {')).toContain('min-height: 2.75rem');
    expect(blockAt('.export-queue-stop {')).toContain('min-width: 2.75rem');
  });
});
