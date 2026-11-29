import { TestBed, ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import { LegalTemplateComponent } from './legal-template.component';
import { ArtistProfileFinetuneService } from '../../services/artist-profile-finetune.service';
import { InteractionDialogService } from '../../services/interaction-dialog.service';
import { saveJson } from '../../services/guarded-storage';

jest.mock('../../services/guarded-storage', () => ({
  saveJson: jest.fn(() => true),
}));

/**
 * The legal template overlay is reached from a pathway step. Its fields used to
 * be decoration: the only action claimed to generate a watermarked PDF and
 * produced nothing, and deleting a draft was a single unguarded tap.
 */
describe('LegalTemplateComponent', () => {
  let fixture: ComponentFixture<LegalTemplateComponent>;
  let component: LegalTemplateComponent;
  let native: HTMLElement;
  let dialogMock: { confirm: jest.Mock; alert: jest.Mock; prompt: jest.Mock };

  const create = async () => {
    dialogMock = {
      confirm: jest.fn().mockResolvedValue(false),
      alert: jest.fn().mockResolvedValue(undefined),
      prompt: jest.fn().mockResolvedValue(null),
    };
    await TestBed.configureTestingModule({
      imports: [LegalTemplateComponent],
      providers: [
        {
          provide: ArtistProfileFinetuneService,
          useValue: {
            knowledge: signal({ completeness: 40, missing: [] }),
            directiveFor: jest.fn(() => ({
              directive: 'Keep rights explicit.',
              tips: ['Name every collaborator.'],
            })),
          },
        },
        { provide: InteractionDialogService, useValue: dialogMock },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LegalTemplateComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    native = fixture.nativeElement as HTMLElement;
  };

  const typeInto = async (id: string, value: string) => {
    const input = native.querySelector(`#${id}`) as HTMLInputElement;
    expect(input).not.toBeNull();
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (saveJson as jest.Mock).mockReturnValue(true);
    TestBed.resetTestingModule();
  });

  it('drafts a document from the fields the artist filled in', async () => {
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
    await create();

    await typeInto('legal-field-title', 'Midnight Run');
    await typeInto('legal-field-shareA', '50%');

    const draftButton = Array.from(native.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Draft This Document'
    ) as HTMLButtonElement;
    expect(draftButton).toBeDefined();
    draftButton.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.editorOpen()).toBe(true);
    const target = component.draftTarget()!;
    expect(target.title).toBe('Songwriting Split Sheet');
    expect(target.type).toBe('Split Sheet');
    expect(target.content).toContain('Song Title: Midnight Run');
    expect(target.content).toContain('Artist A Share: 50%');
    // Unfilled fields are marked for the artist instead of silently dropped.
    expect(target.content).toContain('[ENTER ARTIST B SHARE]');

    // The editor really renders the document it was handed.
    const editor = native.querySelector('app-legal-document-editor');
    expect(editor).not.toBeNull();
    const textarea = editor!.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.value).toContain('Song Title: Midnight Run');

    await component.saveDraft(target);

    expect(saveJson).toHaveBeenCalledWith(
      'smuve.legal.drafts.v1',
      [expect.objectContaining({ title: 'Songwriting Split Sheet' })],
      'localStorage'
    );
    expect(component.drafts()).toHaveLength(1);
    expect(component.editorOpen()).toBe(false);
    // No blocking browser alert, and no claim of a generated PDF.
    expect(alert).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  it('clears the previous template’s answers when another is chosen', async () => {
    await create();

    await typeInto('legal-field-title', 'Midnight Run');
    expect(component.fieldValue('title')).toBe('Midnight Run');

    const buttons = Array.from(native.querySelectorAll('button'));
    const workForHire = buttons.find((button) =>
      button.textContent?.includes('Work-for-Hire Agreement')
    ) as HTMLButtonElement;
    workForHire.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.selectedTemplate().name).toBe('Work-for-Hire Agreement');
    expect(component.fieldValue('title')).toBe('');
    expect(
      (native.querySelector('#legal-field-contractor') as HTMLInputElement).value
    ).toBe('');
  });

  it('refuses to delete a draft until the artist confirms', async () => {
    await create();
    component.drafts.set([
      { id: 'd1', title: 'Midnight Run Split', content: 'body' },
    ]);
    fixture.detectChanges();

    await component.removeDraft(component.drafts()[0]);
    expect(component.drafts()).toHaveLength(1);
    expect(dialogMock.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ tone: 'danger' })
    );

    dialogMock.confirm.mockResolvedValueOnce(true);
    await component.removeDraft(component.drafts()[0]);
    expect(component.drafts()).toHaveLength(0);
  });

  it('keeps a draft on the desk when storage refuses the write', async () => {
    await create();
    component.drafts.set([{ id: 'd2', title: 'Still here', content: '' }]);
    (saveJson as jest.Mock).mockReturnValueOnce(false);
    dialogMock.confirm.mockResolvedValueOnce(true);

    await component.removeDraft(component.drafts()[0]);

    // A delete that storage refused is not a delete: the draft stays visible
    // and the artist is told why, rather than losing it until the next load.
    expect(component.drafts().map((draft) => draft.id)).toEqual(['d2']);
    expect(dialogMock.alert).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Draft not deleted' })
    );
  });
});
