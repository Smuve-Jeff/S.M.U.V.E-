import { TimelineRenderer } from "./timeline-renderer";

const rendererStub = () => ({
  visibleBounds: { left: 0, right: 400, top: 0, bottom: 100 },
  beginFrame: jest.fn(),
  drawQuad: jest.fn(),
  drawVLine: jest.fn(),
  flush: jest.fn(),
});

const camera = { scrollX: 0, scrollY: 0, zoom: 1 };

/** Beat-line x positions between two bar edges, at 200 px per bar. */
function beatLinesBetween(
  fake: ReturnType<typeof rendererStub>,
  from: number,
  to: number,
): number[] {
  return fake.drawVLine.mock.calls
    .filter(([x, y1, y2]) => x > from && x < to && y1 === 40 && y2 === 100)
    .map(([x]) => Number(x.toFixed(2)));
}

/** Beat-line x positions inside the first bar, at 200 px per bar. */
function firstBarBeatLines(fake: ReturnType<typeof rendererStub>): number[] {
  return beatLinesBetween(fake, 0, 200);
}

describe("TimelineRenderer", () => {
  it("draws three beat lines in a 3/4 bar", () => {
    const fake = rendererStub();
    const timeline = new TimelineRenderer(fake as any);
    timeline.setPixelsPerBar(200);

    timeline.render([], [], 0, 1, camera, 40, () => 3);

    expect(firstBarBeatLines(fake)).toEqual([66.67, 133.33]);
  });

  it("draws six beat lines in a 6/8 bar", () => {
    const fake = rendererStub();
    const timeline = new TimelineRenderer(fake as any);
    timeline.setPixelsPerBar(200);

    timeline.render([], [], 0, 1, camera, 40, () => 6);

    expect(firstBarBeatLines(fake)).toEqual([
      33.33, 66.67, 100, 133.33, 166.67,
    ]);
  });

  it("changes from six to three beat lines at the change bar", () => {
    const fake = rendererStub();
    const timeline = new TimelineRenderer(fake as any);
    timeline.setPixelsPerBar(200);

    // Bar 1 is 6/8; bar 2 changes to 3/4.
    timeline.render([], [], 0, 2, camera, 40, (bar) => (bar === 0 ? 6 : 3));

    expect(firstBarBeatLines(fake)).toEqual([
      33.33, 66.67, 100, 133.33, 166.67,
    ]);
    expect(beatLinesBetween(fake, 200, 400)).toEqual([266.67, 333.33]);
  });

  it("culls grid, backgrounds, clips and playhead to the visible bar window", () => {
    const fake = rendererStub();
    // The full WebGL canvas is 64 bars wide, but only bars 10-11 are on screen.
    fake.visibleBounds = { left: 0, right: 12800, top: 0, bottom: 200 };
    const timeline = new TimelineRenderer(fake as any);
    timeline.setPixelsPerBar(200);
    const clip = (id: string, x: number, color: any) => ({
      id,
      x,
      y: 40,
      width: 1,
      height: 60,
      color,
      label: id,
      selected: false,
      isCrosslinked: false,
      type: "midi" as const,
    });
    const clips = [
      clip("first", 0, { r: 1, g: 0, b: 0, a: 1 }),
      clip("visible", 10, { r: 0, g: 1, b: 0, a: 1 }),
      clip("last", 50, { r: 0, g: 0, b: 1, a: 1 }),
    ];

    timeline.render(
      clips,
      [{ id: "t", name: "T", y: 40, height: 60, muted: false, soloed: false }],
      0,
      64,
      camera,
      40,
      () => 4,
      { left: 2000, right: 2400, top: 0, bottom: 200 },
    );

    const drawnClipColors = fake.drawQuad.mock.calls
      .map((call) => call[4])
      .filter((color: any) => color?.g === 1 || color?.r === 1 || color?.b === 1);
    expect(drawnClipColors).toEqual([{ r: 0, g: 1, b: 0, a: 1 }]);
    expect(
      fake.drawQuad.mock.calls.some(
        (call) => call[0] === 2000 && call[2] === 400,
      ),
    ).toBe(true);
    expect(
      fake.drawQuad.mock.calls.some(
        (call) => call[0] === 0 && call[2] === 12800,
      ),
    ).toBe(false);
    const xs = fake.drawVLine.mock.calls.map((call) => call[0]);
    expect(xs.length).toBeLessThan(30);
    expect(xs.every((x) => x >= 2000 && x <= 2400)).toBe(true);
  });
});
