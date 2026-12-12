import { PianoRollRenderer } from "./piano-roll-renderer";

describe("PianoRollRenderer grid", () => {
  it("draws bar lines where the song meter says", () => {
    const drawVLine = jest.fn();
    const fake = {
      visibleBounds: { left: 0, top: 0, right: 32 * 40, bottom: 32 },
      beginFrame: jest.fn(),
      drawQuad: jest.fn(),
      drawHLine: jest.fn(),
      drawVLine,
      flush: jest.fn(),
    };
    const renderer = new PianoRollRenderer(fake as any);
    renderer.setPixelsPerStep(32);
    renderer.setMidiRange(60, 61);

    renderer.render(
      [],
      0,
      36,
      { scrollX: 0, scrollY: 0, zoom: 1 } as any,
      96,
      {
        barStarts: [0, 12, 24],
        beatStarts: [0, 4, 8, 12, 16, 20, 24, 28, 32],
      },
    );

    // A 3/4 bar is 12 steps: bar lines at 0, 384 and 768 px.
    const bars = drawVLine.mock.calls
      .filter((call) => call[3]?.a === 0.5)
      .map((call) => call[0]);
    expect(bars).toEqual([0, 384, 768]);
  });
});
