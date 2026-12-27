import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(
  join(__dirname, 'image-video-lab.component.css'),
  'utf8',
);
const template = readFileSync(
  join(__dirname, 'image-video-lab.component.html'),
  'utf8',
);

/** The full first block whose text starts with `needle`, braces included. */
const blockAt = (needle: string, from = 0): string => {
  const start = css.indexOf(needle, from);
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

  it('keeps the Academy controls at the 44px floor on touch', () => {
    const touch = blockAt(
      '@media (max-width: 900px), (max-height: 560px), (pointer: coarse)',
    );

    expect(touch).toContain('.learn-close');
    expect(touch).toContain('.learn-show');
    expect(touch).toContain('.learn-master');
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

  it('keeps the compact director and clip rules on fine pointers only', () => {
    // A landscape phone is wider than 768px: a width-only relaxation dropped
    // its director buttons to 35px and its clips to 32px.
    expect(
      css.match(
        /@media \(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\) \{\n  \.director-button/
      )
    ).not.toBeNull();
    expect(
      css.match(
        /@media \(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\) \{\n  \.clip-block/
      )
    ).not.toBeNull();
    expect(css).not.toContain('@media (min-width: 768px) {\n  .director-button');
    expect(css).not.toContain('@media (min-width: 768px) {\n  .clip-block');
  });

  it('puts every Lab control on the 44px touch floor', () => {
    const touch = blockAt('@media (pointer: coarse) {\n  .cinema-shell input');

    expect(touch).toContain('.cinema-shell button');
    expect(touch).toContain('.cinema-shell textarea');
    expect(touch).toContain("input[type='file']");
    expect(touch).toContain('.keyframe-editor label');
    expect(touch).toContain('.film-maker-file input');
    expect(touch).toContain('min-height: 2.75rem');
    expect(touch).toContain('min-width: 2.75rem');
  });

  it('lets the Film Maker fields share a 320px phone panel', () => {
    const narrow = blockAt(
      '@media (max-width: 767.98px) {\n  .film-maker {\n    margin:'
    );

    expect(narrow).toContain('flex: 1 1 7.5rem');
    expect(narrow).toContain('min-width: 0');
    expect(narrow).toContain('width: 100%');
  });

  it('wraps the console headings instead of pushing a long name offscreen', () => {
    expect(blockAt('.director-console-heading {')).toContain(
      'flex-wrap: wrap'
    );
    expect(blockAt('.panel-head {')).toContain('flex-wrap: wrap');
    expect(blockAt('.capture-deck-head {')).toContain('flex-wrap: wrap');
    expect(blockAt('.film-maker-meta {')).toContain('flex-wrap: wrap');
    const state = blockAt('.director-state {');
    expect(state).toContain('text-overflow: ellipsis');
    expect(state).toContain('min-width: 0');
  });

  it('keeps the ruler at the 44px touch floor on wide touch tablets', () => {
    const touch = blockAt('@media (max-width: 1023.98px), (pointer: coarse) {');

    expect(touch).toContain('.timeline-ruler');
    expect(touch).toContain('height: 2.75rem');
    expect(blockAt('.timeline-tick {')).toContain('pointer-events: none');
  });

  it('keeps the Film Maker grid inside a portrait phone', () => {
    expect(blockAt('.film-maker-grid {')).toContain(
      'grid-template-columns: minmax(0, 1fr)'
    );
    expect(blockAt('.film-maker-panel {')).toContain('min-width: 0');
    expect(blockAt('.film-maker-row {')).toContain('min-height: 2.75rem');
    expect(blockAt('.film-maker-file {')).toContain('min-height: 2.75rem');
  });

  it('wraps long Academy chapter titles instead of ellipsizing them', () => {
    const title = blockAt('.learn-chapter-copy strong {');
    expect(title).toContain('overflow-wrap: anywhere');
    expect(title).not.toContain('text-overflow: ellipsis');
  });

  it('scrolls the Academy dialog and moves its intro into the body at 200% text zoom on a phone', () => {
    const zoom = blockAt('@media (max-width: 16em) {');
    expect(zoom).toContain('.learn-shell');
    expect(zoom).toContain('overflow-y: auto');
    expect(zoom).toContain('.learn-body');
    expect(zoom).toContain('flex: 0 0 auto');
    expect(zoom).toContain('.learn-head p');
    expect(zoom).toContain('.learn-intro-body');
    expect(zoom).toContain('display: block');
    expect(zoom).toContain('.learn-chapter {');
    expect(zoom).toContain('grid-template-columns: 1.5rem minmax(0, 1fr) 1.1rem');
  });

  it('keeps the resume card inside a 200% text phone and centers it with auto margins', () => {
    const overlay = blockAt('.cinema-resume-overlay {');
    expect(overlay).toContain('display: flex');
    expect(overlay).toContain('overflow-y: auto');
    const card = blockAt('.cinema-resume-card {');
    expect(card).toContain('margin: auto');
    expect(card).toContain('min-width: 0');
    const zoom = blockAt('@media (max-width: 16em) {');
    expect(zoom).toContain('.cinema-resume-overlay');
    expect(zoom).toContain('.cinema-resume-card');
    expect(zoom).toContain('flex-direction: column');
    expect(zoom).toContain('width: 100%');
  });

  it('keeps the ruler slider and scrub bubble bound to the touch surface', () => {
    const track = blockAt('.timeline-ruler-track {');
    expect(track).toContain('position: absolute');
    expect(track).toContain('inset: 0');
    expect(css).toContain('.timeline-ruler-track:focus-visible');
    expect(css).not.toContain('.timeline-ruler:focus-visible');
    const bubble = blockAt('.timeline-scrub-bubble {');
    expect(bubble).toContain('position: fixed');
    expect(bubble).toContain('pointer-events: none');
  });

  it('stacks the blueprint and mode grids when text zoom leaves too little width', () => {
    const zoom = blockAt('@media (max-width: 20em) {');
    expect(zoom).toContain('.production-mode-grid');
    expect(zoom).toContain('.production-blueprint-grid');
    expect(zoom).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(zoom).toMatch(/\.header-actions\s*\{[^}]*display:\s*flex;/);
    // The monitor tabs, HUD tags and header must wrap rather than run off.
    expect(blockAt('.monitor-tabs {')).toContain('flex-wrap: wrap');
    expect(blockAt('\n.monitor-hud {')).toContain('flex-wrap: wrap');
    expect(blockAt('.section-head-row {')).toContain('flex-wrap: wrap');
  });

  it('drops Film Maker section times to a second line at large text zoom', () => {
    const zoom = blockAt('@media (max-width: 20em) {\n  .film-maker-row {');

    expect(zoom).toContain('grid-template-areas');
    expect(zoom).toContain("'check part length'");
    expect(zoom).toContain("'time time time'");
    expect(zoom).toMatch(/\.film-maker-row input\s*\{[^}]*grid-area:\s*check;/);
    expect(zoom).toMatch(/\.film-maker-part\s*\{[^}]*grid-area:\s*part;/);
    expect(zoom).toMatch(/\.film-maker-time\s*\{[^}]*grid-area:\s*time;/);
    expect(zoom).toMatch(/overflow-wrap:\s*anywhere/);
    expect(zoom).toMatch(
      /\.film-maker-length\s*\{[^}]*grid-area:\s*length;/,
    );
  });

  it('keeps populated project cards and their delete button inside the aside', () => {
    const consoleBlock = blockAt('.project-console {');
    expect(consoleBlock).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(blockAt('.project-list {')).toContain(
      'grid-template-columns: minmax(0, 1fr)'
    );
    expect(blockAt('.project-card {')).toContain('min-width: 0');
    expect(blockAt('.project-open {')).toContain(
      'grid-template-columns: minmax(0, 1fr)'
    );
    expect(blockAt('.project-maker span:first-child {')).toContain(
      'min-width: 0'
    );
    expect(blockAt('.project-meta {')).toContain('overflow-wrap: anywhere');
    expect(blockAt('.project-warning {')).toContain('overflow-wrap: anywhere');
    const heading = blockAt('.section-head-actions {');
    expect(heading).toContain('flex-wrap: wrap');
    expect(heading).toContain('min-width: 0');
    expect(heading).toContain('max-width: 100%');
    // A phone at 200% text zoom matches 16em; Delete drops below the body so
    // the project details keep the full card width. Normal 320px phones do not.
    const narrow = blockAt('@media (max-width: 16em) {');
    expect(narrow).toContain('.project-console');
    expect(narrow).toContain('padding: 0.5rem');
    expect(narrow).toContain('.project-card');
    expect(narrow).toContain('flex-wrap: wrap');
    expect(narrow).toContain('row-gap: 0');
    expect(narrow).toContain('.project-body');
    expect(narrow).toContain('flex-basis: 100%');
    expect(narrow).toContain('.project-delete');
    expect(narrow).toContain('width: 100%');
  });

  it('wraps the AI VFX actions and monitor transport at large text zoom', () => {
    expect(template).toMatch(
      /class="ai-vfx-actions"[\s\S]*?\(click\)="applyAiVfxToSelected\(\)"/
    );
    const actions = blockAt('.ai-vfx-actions {');
    expect(actions).toContain('display: flex');
    expect(actions).toContain('flex-wrap: wrap');
    expect(blockAt('.ai-vfx-actions > button {')).toContain('flex: 1 1 4rem');
    // At 200% zoom the transport buttons no longer fit beside the scrubber in
    // a two-column layout, so they wrap inside the bar instead of sliding over
    // the AI Director panel.
    expect(blockAt('.monitor-transport-bar {')).toContain('flex-wrap: wrap');
  });

  it('wraps the timeline title row and clip names at large text zoom', () => {
    expect(template).toContain(
      'class="timeline-head-title flex items-center gap-4 md:gap-6"'
    );
    expect(template).toMatch(
      /class="clip-name[^"]*"\s*>\{\{ clip\.name \}\}/
    );
    expect(blockAt('.timeline-head-title {')).toContain('flex-wrap: wrap');
    const name = blockAt('.clip-block > .clip-name {');
    expect(name).toContain('display: -webkit-box');
    expect(name).toContain('-webkit-box-orient: vertical');
    expect(name).toContain('-webkit-line-clamp: 2');
    expect(name).toContain('overflow: hidden');
    expect(name).toContain('overflow-wrap: anywhere');
    expect(name).toContain('line-height: 1.2');
  });

  it('stacks the Capture Deck below 63.99em and keeps its panes shrinkable', () => {
    const stacked = blockAt('@media (max-width: 63.99em) {');

    expect(stacked).toMatch(
      /\.capture-deck-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s
    );
    expect(stacked).toMatch(/\.capture-shutters\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(stacked).toMatch(
      /\.capture-shutters\s*\{[^}]*justify-content:\s*center/s
    );
    expect(blockAt('.director-console,')).toContain(
      'grid-template-columns: minmax(0, 1fr)'
    );
    expect(blockAt('.director-console > *,')).toContain('min-width: 0');
    expect(blockAt('.production-directives-panel {')).toContain(
      'grid-template-columns: minmax(0, 1fr)'
    );
  });

  it('lets the Title Cards and Voice Overlay buttons grow on normal phones', () => {
    const phones = blockAt(
      '@media (max-width: 767.98px) {\n  .fx-action-grid > button {'
    );

    expect(phones).toMatch(/\.fx-action-grid > button\s*\{[^}]*height:\s*auto/s);
    expect(phones).toMatch(
      /\.fx-action-grid > button\s*\{[^}]*padding:\s*0\.35rem 0\.25rem/s
    );
    expect(phones).toMatch(
      /\.fx-action-grid > button\s*\{[^}]*white-space:\s*normal/s
    );
  });

  it('keeps the 320px zoomed FX action grids, consoles and directives inside their cards', () => {
    const grids = [
      ...template.matchAll(/class="fx-action-grid[^"]*"[\s\S]*?<\/div>/g),
    ].map((match) => match[0]);
    expect(grids).toHaveLength(2);
    expect(grids[0]).toContain('addTitleCard()');
    expect(grids[0]).toContain('updateSelectedTitle()');
    expect(grids[1]).toContain('addNarrationLine()');
    expect(grids[1]).toContain('speakSelectedVoiceover()');

    const zoom = blockAt('@media (max-width: 16em) {');
    expect(zoom).toMatch(
      /\.fx-action-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s
    );
    expect(zoom).toMatch(
      /\.fx-action-grid > button\s*\{[^}]*padding:\s*0\.35rem 0/s
    );
    expect(zoom).toMatch(
      /\.director-plan-meta \.director-state\s*\{[^}]*flex:\s*1 0 100%/s
    );
    expect(zoom).toMatch(
      /\.director-plan-meta \.director-state\s*\{[^}]*white-space:\s*normal/s
    );
    expect(zoom).toMatch(
      /\.broadcast-step-list li\s*\{[^}]*grid-template-columns:\s*1\.25rem minmax\(0, 1fr\)/s
    );
    expect(zoom).toMatch(/\.safe-zone-toggle\s*\{[^}]*max-width:\s*100%/s);
    expect(zoom).toMatch(
      /\.production-directive-row\s*\{[^}]*padding:\s*0\.65rem 0\.75rem/s
    );
  });

  it('lets the wide FX apply buttons grow and wrap inside the 16em zoom block', () => {
    const handlers = [
      'applyEnhancementsToActiveClips',
      'gradeWholeTimeline',
      'applyFxRackToActiveClips',
      'applyMotionToSelectedClip',
      'loadSelectedTitleIntoEditor',
      'cutTimelineIntoScenes',
    ];
    expect(template.match(/fx-apply-button/g)).toHaveLength(6);
    for (const handler of handlers) {
      expect(template).toMatch(
        new RegExp(`fx-apply-button[^>]*\\(click\\)="${handler}\\(\\)"`)
      );
    }

    const zoom = blockAt('@media (max-width: 16em) {');
    expect(zoom).toMatch(
      /\.fx-action-grid > button,\s*\.fx-apply-button\s*\{[^}]*height:\s*auto/s
    );
    expect(zoom).toMatch(
      /\.fx-action-grid > button,\s*\.fx-apply-button\s*\{[^}]*white-space:\s*normal/s
    );
    expect(zoom).toMatch(
      /\.fx-apply-button\s*\{[^}]*padding:\s*0\.35rem 0\.5rem/s
    );
    // Normal phones keep the compact one-line action sizing.
    expect(
      blockAt(
        '@media (max-width: 767.98px) {\n  .fx-action-grid > button {'
      )
    ).not.toContain('.fx-apply-button');
  });

  it('wraps and compacts live viewfinder overlays above the HUD on short cards', () => {
    // The flip button and quality badge share a wrapping row, with the badge
    // pushed to the trailing edge and wrapping below the button at 200% text.
    expect(template).toMatch(
      /<div class="monitor-live-top">\s*<!--[\s\S]*?-->\s*@if \(camera\.angles\(\)\.length > 1\) \{\s*<button[\s\S]*?class="monitor-flip"[\s\S]*?<\/button>\s*\}\s*<div class="monitor-rec"/s,
    );
    const top = blockAt('.monitor-live-top {');
    expect(top).toContain('position: absolute');
    expect(top).toContain('display: flex');
    expect(top).toContain('flex-wrap: wrap');
    expect(top).toContain('justify-content: flex-end');
    expect(top).toContain('pointer-events: none');
    expect(blockAt('.monitor-live-top > * {')).toContain('pointer-events: auto');
    const flip = blockAt('\n.monitor-flip {');
    expect(flip).toContain('margin-right: auto');
    expect(flip).toContain('scroll-margin-bottom');
    expect(flip).toContain('min-height: 2.75rem');
    expect(flip).not.toContain('position: absolute');
    expect(css).toContain('.monitor-flip span:last-child {');
    const rec = blockAt('\n.monitor-rec {');
    expect(rec).toContain('max-width: 70%');
    expect(rec).not.toContain('position: absolute');
    expect(blockAt('.monitor-rec > span:last-child {')).toContain(
      'text-overflow: ellipsis',
    );

    // The compact live tier follows the base rules so it wins the cascade and
    // keeps the 44px touch floor with px floors.
    const liveTier = blockAt(
      '@container monitor-card (max-height: 10rem) {',
      css.indexOf('.monitor-rec-dot {'),
    );
    expect(liveTier).toContain('.monitor-live-top {');
    expect(liveTier).toMatch(/top:\s*0\.4rem/);
    expect(liveTier).toMatch(/left:\s*0\.4rem/);
    expect(liveTier).toMatch(/right:\s*0\.4rem/);
    expect(liveTier).toMatch(/gap:\s*0\.2rem/);
    // Scoped under the row so the compact values beat the coarse-pointer
    // `.cinema-shell button` floor (which would restore 2.75rem on touch).
    expect(liveTier).toMatch(
      /\.monitor-live-top \.monitor-flip\s*\{[^}]*min-height:\s*max\(1\.5rem,\s*44px\)/s,
    );
    expect(liveTier).toMatch(
      /\.monitor-live-top \.monitor-flip\s*\{[^}]*font-size:\s*max\(0\.5rem,\s*10px\)/s,
    );
    expect(liveTier).toMatch(
      /\.monitor-live-top \.monitor-flip \.material-symbols-outlined\s*\{[^}]*font-size:\s*max\(0\.7rem,\s*12px\)/s,
    );
    expect(liveTier).toMatch(
      /\.monitor-live-top \.monitor-rec\s*\{[^}]*max-width:\s*100%/s,
    );
    expect(liveTier).toMatch(
      /\.monitor-live-top \.monitor-rec\s*\{[^}]*font-size:\s*max\(0\.42rem,\s*9px\)/s,
    );
    expect(liveTier).toMatch(
      /\.monitor-live-top \.monitor-flip \.material-symbols-outlined\s*\{[^}]*flex:\s*0 0 auto/s,
    );
    expect(liveTier).toMatch(
      /\.monitor-live-top \.monitor-flip span:last-child\s*\{[^}]*min-width:\s*0/s,
    );
    expect(liveTier).toMatch(
      /\.monitor-live-top \.monitor-rec-dot\s*\{[^}]*width:\s*0\.3rem/s,
    );

    // Wide camera feeds make the card too short to stack; one row keeps both
    // overlays above the HUD, with the badge taking the remaining width. The
    // query measures the content box, so 4.625rem leaves 16:9 on a 320px phone
    // in the stacked tier with its full quality text.
    const rowTier = blockAt(
      '@container monitor-card (max-height: 4.625rem) {',
      css.indexOf('.monitor-rec-dot {'),
    );
    expect(rowTier).not.toBe('');
    expect(rowTier).toContain('.monitor-live-top {');
    expect(rowTier).toMatch(/flex-wrap:\s*nowrap/);
    expect(rowTier).toMatch(
      /\.monitor-live-top \.monitor-flip\s*\{[^}]*flex:\s*0 1 auto/s,
    );
    expect(rowTier).toMatch(
      /\.monitor-live-top \.monitor-flip\s*\{[^}]*max-width:\s*50%/s,
    );
    expect(rowTier).toMatch(
      /\.monitor-live-top \.monitor-rec\s*\{[^}]*flex:\s*1 1 0/s,
    );
    expect(rowTier).toMatch(
      /\.monitor-live-top \.monitor-rec\s*\{[^}]*min-width:\s*0/s,
    );
  });

  it('keeps a portrait camera feed wide enough on a landscape phone', () => {
    // The short-viewport 42vh height cap shrinks a 9:16 feed to ~85-97px wide,
    // narrower than the touch-floor flip button and HUD. A 10rem floor (160px
    // at 100% text, 320px at 200%) keeps the live overlays inside the card.
    const landscape = blockAt(
      '@media (max-height: 560px) {\n  .cinema-shell header {',
    );
    expect(landscape).toContain('.monitor-card {');
    expect(landscape).toContain(
      'max-width: min(100%, calc(42vh * var(--monitor-ratio, 1.7778)))',
    );
    expect(landscape).toContain('min-width: min(100%, 10rem)');
    // The 42vh height cap holds the wider portrait card to the short viewport
    // so its top edge, flip button and HUD fit the visible scroller strip.
    expect(landscape).toContain('max-height: 42vh');
    // Tall viewports keep the plain width-driven card with no floor or cap.
    const baseCard = blockAt('\n.monitor-card {');
    expect(baseCard).not.toContain('min-width');
    expect(baseCard).not.toContain('max-height');
  });

  it('keeps the offline viewfinder overlay scrollable, compact and clear of the HUD', () => {
    const container = blockAt('@supports (container-type: size) {');
    expect(container).toContain('.monitor-card');
    expect(container).toContain('container-type: size');
    expect(container).toContain('container-name: monitor-card');

    const empty = blockAt('.monitor-empty {');
    expect(empty).toContain('overflow-y: auto');
    expect(empty).toContain('overflow-x: hidden');
    expect(empty).not.toContain('justify-content: center');
    const inner = blockAt('.monitor-empty-inner {');
    expect(inner).toContain('display: flex');
    expect(inner).toContain('margin: auto');

    // The decorative overlay icon must not reach the icon inside the button.
    expect(css).toContain(
      '.monitor-empty-inner > .material-symbols-outlined {',
    );
    const icon = blockAt('.monitor-empty-cta .material-symbols-outlined {');
    expect(icon).toContain('font-size: 1.15em');
    expect(icon).toContain('color: inherit');
    expect(blockAt('.monitor-empty-cta {')).toContain('max-width: 100%');
    expect(
      blockAt('.monitor-empty-cta > span:not(.material-symbols-outlined) {'),
    ).toContain('overflow-wrap: anywhere');

    const compact = blockAt('@container monitor-card (max-height: 11rem) {');
    expect(compact).toContain('.monitor-empty {');
    expect(compact).toContain('padding: 0.5rem');
    expect(compact).toContain('.monitor-empty-inner {');
    expect(compact).toContain('gap: 0.25rem');
    expect(compact).toContain('.monitor-empty-cta {');
    expect(compact).toContain('padding-inline: 0.6rem');
    expect(compact).toContain('.monitor-empty-inner > .material-symbols-outlined');
    expect(compact).toMatch(
      /\.monitor-empty-inner > \.material-symbols-outlined\s*\{[^}]*display:\s*none/s,
    );
    const short = blockAt('@container monitor-card (max-height: 7rem) {');
    expect(short).toMatch(/\.monitor-empty-copy\s*\{[^}]*display:\s*none/s);
    const chip = short.slice(short.indexOf('.camera-retry-chip'));
    expect(chip).toMatch(/bottom:\s*0\.4rem/);
    expect(chip).toMatch(/left:\s*0\.4rem/);
    // The idle HUD stays visible on short cards but compacts to fit them. Its
    // tier comes after the base HUD rules so the compact values win.
    const hudTier = blockAt(
      '@container monitor-card (max-height: 7.25rem) {',
      css.indexOf('.monitor-dot {'),
    );
    // The compact HUD tier must not reach the normal 320px PROGRAM card
    // (7.74rem at 100% text), which keeps its full-size pills.
    expect(hudTier).not.toBe('');
    expect(hudTier).not.toContain('max-height: 8rem');
    expect(hudTier).toMatch(/inset:\s*auto 0\.4rem 0\.4rem 0\.4rem/);
    expect(hudTier).toMatch(/gap:\s*0\.25rem/);
    expect(hudTier).toMatch(
      /\.monitor-transport,\s*\.monitor-source-tag\s*\{[^}]*font-size:\s*0\.42rem/s,
    );
    expect(hudTier).toMatch(/\.monitor-dot\s*\{[^}]*width:\s*0\.3rem/s);

    // A live camera card stacks the flip button and REC badge above the HUD,
    // so its HUD compacts sooner than an idle PROGRAM card of the same height.
    // Scoping under `.monitor-live-top ~` keeps the 320px PROGRAM card intact.
    const liveHudTier = blockAt(
      '@container monitor-card (max-height: 10rem) {\n  .monitor-live-top ~ .monitor-hud {',
      css.indexOf('.monitor-dot {'),
    );
    expect(liveHudTier).not.toBe('');
    expect(liveHudTier).toContain('.monitor-live-top ~ .monitor-hud {');
    expect(liveHudTier).toMatch(
      /\.monitor-live-top ~ \.monitor-hud \.monitor-transport,\s*\.monitor-live-top ~ \.monitor-hud \.monitor-source-tag\s*\{[^}]*font-size:\s*0\.42rem/s,
    );
    expect(liveHudTier).toMatch(
      /\.monitor-live-top ~ \.monitor-hud \.monitor-dot\s*\{[^}]*width:\s*0\.3rem/s,
    );

    // The shortest landscape cards tighten insets so the one-row live overlays
    // and compact HUD stay clear of each other.
    const veryShortLive = blockAt(
      '@container monitor-card (max-height: 4rem) {\n  .monitor-live-top {',
      css.indexOf('.monitor-dot {'),
    );
    expect(veryShortLive).not.toBe('');
    expect(veryShortLive).toMatch(/\.monitor-live-top\s*\{[^}]*top:\s*0\.3rem/s);
    expect(veryShortLive).toMatch(
      /\.monitor-live-top ~ \.monitor-hud\s*\{[^}]*inset:\s*auto 0\.3rem 0\.3rem 0\.3rem/s,
    );

    const shortest = blockAt('@container monitor-card (max-height: 6rem) {');
    expect(shortest).toMatch(
      /\.monitor-empty-title\s*\{[^}]*display:\s*none/s,
    );
    // The idle PROGRAM HUD keeps its transport and source pills on short
    // cards; only the template hides it for the empty state or recovery.
    expect(shortest).not.toContain('.monitor-hud');

    // One primary action lives inside the empty state; recovery is folded in
    // instead of drawing a second button over START CAMERA.
    expect(template).toContain('class="monitor-empty-inner"');
    expect(template).toMatch(
      /@if \(camera\.canRetry\(\) \|\| camera\.isRetrying\(\)\) \{\s*<button[^>]*class="monitor-empty-cta"[^>]*\(click\)="retryCamera\(\)"/s,
    );
    expect(template).toMatch(
      /@else if \(camera\.status\(\) === 'embedded'\) \{\s*<button[^>]*class="monitor-empty-cta"[^>]*\(click\)="openCaptureInNewTab\(\)"/s,
    );
    expect(template).toMatch(
      /<button[^>]*class="monitor-empty-cta"[^>]*\(click\)="toggleCamera\(\)"/s,
    );
    // The outer chip is not drawn over the empty state; the HUD is hidden
    // while the empty state or the recovery chip is on screen.
    expect(template).toMatch(
      /@if \(!showCameraSurface\(\) \|\| camera\.isLive\(\)\) \{\s*@if \(camera\.canRetry\(\) \|\| camera\.isRetrying\(\)\) \{\s*<button[^>]*class="camera-retry-chip"/s,
    );
    expect(template).toMatch(
      /@if \(\s*\(!showCameraSurface\(\) \|\| camera\.isLive\(\)\) &&\s*!camera\.canRetry\(\) &&\s*!camera\.isRetrying\(\) &&\s*camera\.status\(\) !== 'embedded'\s*\) \{\s*<div class="monitor-hud">/s,
    );
  });
});
