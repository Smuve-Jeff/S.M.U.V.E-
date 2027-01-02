import { Component, EventEmitter, Input, Output } from "@angular/core";

/**
 * First-visit coach mark for a Studio surface. It sits as a compact band at
 * the top of the active canvas until the artist dismisses it.
 */
@Component({
  selector: "app-surface-coach",
  standalone: true,
  template: `
    <div
      class="surface-coach"
      role="note"
      [attr.aria-label]="label + ' tip'"
    >
      <span class="material-symbols-outlined surface-coach-icon" aria-hidden="true">{{
        icon
      }}</span>
      <span class="surface-coach-copy">
        <strong class="surface-coach-title">{{ label }} tip</strong>
        <span class="surface-coach-text">{{ tip }}</span>
      </span>
      <button
        type="button"
        class="surface-coach-dismiss"
        (click)="dismiss.emit()"
      >
        Got it
      </button>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        flex: 0 0 auto;
        box-sizing: border-box;
        padding: 6px 12px 0;
      }

      .surface-coach {
        display: flex;
        align-items: center;
        gap: 10px;
        box-sizing: border-box;
        width: 100%;
        max-width: 900px;
        margin: 0 auto;
        padding: 8px 10px 8px 12px;
        border: 1px solid
          color-mix(in srgb, var(--teal-500, #0e7c7b) 32%, transparent);
        border-radius: 10px;
        background: color-mix(
          in srgb,
          var(--ivory-panel, #fffdf8) 90%,
          var(--teal-500, #0e7c7b)
        );
        color: var(--espresso-text, #1f1a12);
        font-family: var(--font-sans);
        line-height: 1.35;
      }

      .surface-coach-icon {
        flex: 0 0 auto;
        font-size: 18px;
        color: var(--teal-500, #0e7c7b);
      }

      .surface-coach-copy {
        display: grid;
        flex: 1 1 auto;
        gap: 1px;
        min-width: 0;
      }

      .surface-coach-title {
        font-size: 0.78rem;
        font-weight: 900;
      }

      .surface-coach-text {
        color: var(--espresso-muted, #6f6553);
        font-size: 0.73rem;
      }

      .surface-coach-dismiss {
        flex: 0 0 auto;
        min-height: 44px;
        padding: 6px 12px;
        border: 1px solid
          color-mix(in srgb, var(--teal-500, #0e7c7b) 45%, transparent);
        border-radius: 8px;
        background: transparent;
        color: var(--teal-500, #0e7c7b);
        font: inherit;
        font-size: 0.75rem;
        font-weight: 800;
        cursor: pointer;
      }

      .surface-coach-dismiss:focus-visible {
        outline: 2px solid var(--teal-500, #0e7c7b);
        outline-offset: 2px;
      }

      :host-context(.dark-mode) .surface-coach {
        border-color: color-mix(in srgb, var(--teal-400, #66f0ff) 40%, transparent);
        background: color-mix(in srgb, #14192e 88%, var(--teal-500, #00e5ff));
        color: var(--espresso-text, #f1f5ff);
      }

      :host-context(.dark-mode) .surface-coach-icon,
      :host-context(.dark-mode) .surface-coach-dismiss {
        color: var(--teal-400, #66f0ff);
      }

      :host-context(.dark-mode) .surface-coach-text {
        color: var(--espresso-muted, #94a3c8);
      }

      @media (max-width: 480px) {
        :host {
          padding: 4px 8px 0;
        }

        .surface-coach {
          gap: 8px;
          padding: 7px 8px 7px 10px;
        }

        .surface-coach-text {
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }

        .surface-coach-dismiss {
          padding: 6px 10px;
        }
      }

      /* Short portrait phones: keep the tip readable but cap it to one line so
         the onboarding card does not eat the canvas above the surface. */
      @media (max-width: 480px) and (max-height: 700px) and (orientation: portrait) {
        :host {
          padding: 2px 8px 0;
        }

        .surface-coach {
          gap: 6px;
          min-height: 44px;
          padding: 3px 4px 3px 8px;
          border-radius: 8px;
        }

        .surface-coach-icon {
          font-size: 16px;
        }

        .surface-coach-copy {
          gap: 0;
        }

        .surface-coach-title {
          font-size: 0.72rem;
          line-height: 1.15;
        }

        .surface-coach-text {
          display: block;
          overflow: hidden;
          font-size: 0.68rem;
          line-height: 1.2;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .surface-coach-dismiss {
          min-height: 44px;
          padding: 4px 8px;
        }
      }

      /* Short landscape phones: keep the tip on one compact row so it leaves
         room for the Piano Roll grid inside the short workspace. */
      @media (max-width: 932px) and (orientation: landscape) and (pointer: coarse) and (max-height: 430px) {
        :host {
          padding: 0 8px;
        }

        .surface-coach {
          gap: 6px;
          min-height: 44px;
          padding: 3px 4px 3px 8px;
          border-radius: 8px;
        }

        .surface-coach-icon {
          font-size: 16px;
        }

        .surface-coach-copy {
          gap: 0;
        }

        .surface-coach-title {
          font-size: 0.72rem;
          line-height: 1.15;
        }

        .surface-coach-text {
          display: block;
          overflow: hidden;
          font-size: 0.68rem;
          line-height: 1.2;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .surface-coach-dismiss {
          min-height: 44px;
          padding: 4px 8px;
        }
      }

      /* Very short landscape phones (740×360, 667×375): the optional tip costs
         the whole Piano Roll grid, so keep the editing surface instead. It
         stays visible at 390px landscape and taller. */
      @media (max-width: 932px) and (orientation: landscape) and (pointer: coarse) and (max-height: 380px) {
        :host {
          display: none;
        }
      }
    `,
  ],
})
export class SurfaceCoachComponent {
  @Input({ required: true }) label = "";
  @Input({ required: true }) icon = "";
  @Input({ required: true }) tip = "";
  @Output() dismiss = new EventEmitter<void>();
}
