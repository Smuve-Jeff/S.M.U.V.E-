import { ComponentFixture, TestBed } from "@angular/core/testing";
import { SurfaceCoachComponent } from "./surface-coach.component";

describe("SurfaceCoachComponent", () => {
  let fixture: ComponentFixture<SurfaceCoachComponent>;
  let component: SurfaceCoachComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SurfaceCoachComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(SurfaceCoachComponent);
    component = fixture.componentInstance;
    component.label = "Arrangement";
    component.icon = "view_quilt";
    component.tip = "Put clips on tracks and drag to move them.";
    fixture.detectChanges();
  });

  it("shows the surface tip and dismisses on click", () => {
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain("Arrangement tip");
    expect(root.textContent).toContain("Put clips on tracks");
    const emitted = jest.fn();
    component.dismiss.subscribe(emitted);

    root.querySelector<HTMLButtonElement>(".surface-coach-dismiss")!.click();

    expect(emitted).toHaveBeenCalledTimes(1);
  });
});
