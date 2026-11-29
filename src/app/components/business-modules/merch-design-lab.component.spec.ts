import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MerchDesignLabComponent } from './merch-design-lab.component';
import { InteractionDialogService } from '../../services/interaction-dialog.service';

/**
 * The Merch Lab used to be a poster: its template buttons swapped an image, and
 * "Generate AI Variant" fired a `window.alert` that recorded nothing. These
 * tests pin the behaviour the overlay now promises — a variant is written,
 * kept, reusable, and deleted only on request.
 */
describe('MerchDesignLabComponent', () => {
  let fixture: ComponentFixture<MerchDesignLabComponent>;
  let component: MerchDesignLabComponent;
  let dialog: { confirm: jest.Mock; alert: jest.Mock; prompt: jest.Mock };

  const create = () => {
    dialog = {
      confirm: jest.fn().mockResolvedValue(false),
      alert: jest.fn().mockResolvedValue(undefined),
      prompt: jest.fn().mockResolvedValue(null),
    };
    TestBed.configureTestingModule({
      imports: [MerchDesignLabComponent],
      providers: [
        { provide: InteractionDialogService, useValue: dialog },
      ],
    });

    fixture = TestBed.createComponent(MerchDesignLabComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('records a generated variant on the artist’s device', async () => {
    create();

    await component.generateVariant();

    expect(component.designs()).toHaveLength(1);
    const saved = JSON.parse(
      localStorage.getItem('smuve.merch.designs.v1') || '[]'
    );
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toContain('Oversized Tee');
    expect(saved[0].paletteLabel).toBe('Titanium Noir');
    // The preview follows the record, so the chosen variant is what is shown.
    expect(component.activeDesign()?.id).toBe(saved[0].id);
    expect(component.previewLabel()).toBe(saved[0].name);
  });

  it('says a variant was not saved instead of adding a phantom entry', async () => {
    create();
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });

    await component.generateVariant();

    expect(component.designs()).toEqual([]);
    expect(dialog.alert).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Variant not saved' })
    );
  });

  it('keeps a variant when the delete confirmation is declined', async () => {
    create();
    await component.generateVariant();
    const [design] = component.designs();

    dialog.confirm.mockResolvedValueOnce(false);
    await component.removeDesign(design);
    expect(component.designs()).toHaveLength(1);

    dialog.confirm.mockResolvedValueOnce(true);
    await component.removeDesign(design);
    expect(component.designs()).toEqual([]);
    expect(component.activeDesign()).toBeNull();
    expect(JSON.parse(localStorage.getItem('smuve.merch.designs.v1') || '[]')).toEqual(
      []
    );
  });

  it('drops a variant that belongs to another product mockup', async () => {
    create();
    await component.generateVariant();
    expect(component.activeDesign()).not.toBeNull();

    component.selectProduct(component.templates[1]);

    expect(component.selectedProduct().name).toBe('Classic Hoodie');
    expect(component.activeDesign()).toBeNull();
  });

  it('labels every product button and marks the selected one', () => {
    const nativeElement = create();

    const buttons = Array.from(
      nativeElement.querySelectorAll('button[aria-label^="Preview "]')
    ) as HTMLButtonElement[];

    expect(buttons).toHaveLength(component.templates.length);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('false');

    buttons[1].click();
    fixture.detectChanges();

    expect(component.selectedProduct().name).toBe('Classic Hoodie');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[0].getAttribute('aria-pressed')).toBe('false');
  });
});
