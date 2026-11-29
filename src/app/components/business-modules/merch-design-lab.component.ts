import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { saveJson } from '../../services/guarded-storage';
import { InteractionDialogService } from '../../services/interaction-dialog.service';

const MERCH_DESIGN_STORAGE_KEY = 'smuve.merch.designs.v1';

/** A colourway the artist generated for a product mockup. */
interface MerchDesign {
  id: string;
  name: string;
  product: string;
  paletteLabel: string;
  primary: string;
  accent: string;
  createdAt: number;
}

interface MerchTemplate {
  name: string;
  url: string;
}

/**
 * Colourways a variant is built from. Each generated variant is a named,
 * recorded option — not a mocked "AI is thinking" alert.
 */
const PALETTES: { label: string; primary: string; accent: string }[] = [
  { label: 'Titanium Noir', primary: '#0f172a', accent: '#10b981' },
  { label: 'Neon Voltage', primary: '#1e1b4b', accent: '#22d3ee' },
  { label: 'Acid Violet', primary: '#2e1065', accent: '#c084fc' },
  { label: 'Blood Ember', primary: '#1c1917', accent: '#f97316' },
];

@Component({
  selector: 'app-merch-design-lab',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div
      class="merch-lab p-8 bg-brand-surface/50 rounded-3xl border border-white/10 animate-enter"
    >
      <div class="flex items-center gap-3 mb-6">
        <i class="fas fa-palette text-brand-primary"></i>
        <h2 class="text-2xl font-black text-white uppercase italic">
          S.M.U.V.E. <span class="text-brand-primary">MERCH LAB</span>
        </h2>
      </div>

      <div
        class="merch-design-grid grid grid-cols-1 lg:grid-cols-2 gap-12"
      >
        <!-- Preview: the selected product with the active variant's colours. -->
        <div class="space-y-4">
          <div
            class="merch-preview aspect-square bg-black/60 rounded-3xl border border-white/10 overflow-hidden relative group"
          >
            <img
              [src]="selectedProduct().url"
              [alt]="selectedProduct().name + ' merchandising mockup'"
              class="w-full h-full object-contain transition-transform group-hover:scale-110"
            />
            <div
              class="absolute inset-x-0 bottom-0 p-4 bg-gradient-to-t from-black/90 to-transparent"
            >
              <div class="text-[9px] font-black text-brand-primary uppercase tracking-widest">
                Preview Mode
              </div>
              <div
                class="merch-preview-title text-sm font-black text-white uppercase italic truncate"
              >
                {{ previewLabel() }}
              </div>
            </div>
          </div>

          <div class="flex items-center gap-3 flex-wrap">
            <span
              class="text-[9px] font-black text-slate-500 uppercase tracking-widest"
              >Palette</span
            >
            <span
              class="w-6 h-6 rounded-full border border-white/20"
              [style.background]="activePrimary()"
              [attr.aria-label]="'Base ' + activePrimary()"
            ></span>
            <span
              class="w-6 h-6 rounded-full border border-white/20"
              [style.background]="activeAccent()"
              [attr.aria-label]="'Accent ' + activeAccent()"
            ></span>
            <span class="text-[10px] font-bold text-slate-300 uppercase">
              {{ activePaletteLabel() }}
            </span>
          </div>
        </div>

        <div class="space-y-8">
          <div>
            <div
              class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-4"
            >
              Select Product
            </div>
            <div
              class="flex flex-wrap gap-4"
              role="group"
              aria-label="Merch product templates"
            >
              <button
                *ngFor="let t of templates"
                type="button"
                (click)="selectProduct(t)"
                class="w-16 h-16 rounded-xl border-2 transition-all p-1"
                [attr.aria-label]="'Preview ' + t.name"
                [attr.aria-pressed]="selectedProduct().name === t.name"
                [ngClass]="
                  selectedProduct().name === t.name
                    ? 'border-brand-primary bg-brand-primary/10'
                    : 'border-white/5 hover:border-white/20 bg-black/40'
                "
              >
                <img
                  [src]="t.url"
                  [alt]="t.name"
                  class="w-full h-full object-cover rounded-lg"
                />
              </button>
            </div>
            <div class="text-[9px] font-bold text-slate-500 uppercase mt-3">
              {{ selectedProduct().name }}
            </div>
          </div>

          <div>
            <div
              class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-4"
            >
              Variant Lab
            </div>
            <button
              type="button"
              (click)="generateVariant()"
              class="w-full py-4 bg-white/5 border border-white/10 text-white text-[10px] font-black uppercase tracking-[0.2em] rounded-2xl hover:border-brand-primary transition-all flex items-center justify-center gap-3"
            >
              <i class="fas fa-swatchbook text-brand-primary"></i>
              Generate Variant
            </button>
            <p class="text-[9px] font-bold text-slate-500 uppercase mt-3 leading-relaxed">
              Records one saved colourway for {{ selectedProduct().name }}. The
              variant survives this overlay and can be reused or deleted.
            </p>
          </div>

          <div>
            <div class="flex items-center justify-between gap-3 mb-4">
              <div
                class="text-[10px] font-black text-slate-500 uppercase tracking-widest"
              >
                Saved Variants ({{ designs().length }})
              </div>
            </div>

            <div
              *ngIf="!designs().length"
              class="merch-design-empty text-[10px] font-bold text-slate-500 uppercase"
            >
              No variants saved yet.
            </div>

            <div class="space-y-3">
              <div
                *ngFor="let design of designs()"
                class="merch-design-row p-4 rounded-2xl border bg-black/40 flex items-start justify-between gap-3"
                [ngClass]="
                  activeDesign()?.id === design.id
                    ? 'border-brand-primary/40'
                    : 'border-white/5'
                "
              >
                <div class="min-w-0">
                  <div
                    class="text-xs font-black text-white uppercase tracking-tight truncate"
                  >
                    {{ design.name }}
                  </div>
                  <div class="flex items-center gap-2 mt-1">
                    <span
                      class="w-3 h-3 rounded-full border border-white/20"
                      [style.background]="design.primary"
                    ></span>
                    <span
                      class="w-3 h-3 rounded-full border border-white/20"
                      [style.background]="design.accent"
                    ></span>
                    <span
                      class="text-[9px] text-slate-400 font-bold uppercase tracking-widest"
                      >{{ design.paletteLabel }}</span
                    >
                  </div>
                </div>
                <div class="flex gap-3 shrink-0">
                  <button
                    type="button"
                    (click)="useDesign(design)"
                    class="text-[9px] font-black text-slate-300 uppercase hover:text-brand-primary transition-colors"
                    [attr.aria-label]="'Use ' + design.name"
                  >
                    Use
                  </button>
                  <button
                    type="button"
                    (click)="removeDesign(design)"
                    class="text-[9px] font-black text-red-400/80 uppercase hover:text-red-400 transition-colors"
                    [attr.aria-label]="'Delete ' + design.name"
                  >
                    Del
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="bg-black/40 p-6 rounded-2xl border border-white/5">
            <div
              class="text-[9px] font-black text-brand-primary uppercase tracking-widest mb-2"
            >
              S.M.U.V.E. Advice
            </div>
            <p class="text-xs text-slate-400 leading-relaxed font-medium">
              "High-contrast obsidian and neon emerald are performing 34% better
              for your genre profile. Stick to the 'Titanium-Noir' aesthetic for
              maximum impact."
            </p>
          </div>
        </div>
      </div>
    </div>
  `,
  styles: [
    `
      .animate-enter {
        animation: slide-up 0.4s ease-out;
      }
      @keyframes slide-up {
        from {
          opacity: 0;
          transform: translateY(10px);
        }
        to {
          opacity: 1;
          transform: translateY(0);
        }
      }

      @media (max-width: 520px) {
        :host > div {
          padding: 1rem;
        }
      }

      /*
       * This panel is its own component view, so the pathway page's phone floor
       * does not reach the product buttons, the variant actions, or the CLOSE
       * region above it. Fingertip targets get the same 44px floor here.
       */
      @media (max-width: 768px) {
        :host button,
        :host select,
        :host input,
        :host a[href] {
          min-height: 44px;
        }

        :host button,
        :host select {
          min-width: 44px;
        }
      }
    `,
  ],
})
export class MerchDesignLabComponent {
  private dialog = inject(InteractionDialogService);

  templates: MerchTemplate[] = [
    {
      name: 'Oversized Tee',
      url: 'https://images.unsplash.com/photo-1521572163474-6864f9cf17ab?w=400',
    },
    {
      name: 'Classic Hoodie',
      url: 'https://images.unsplash.com/photo-1556821840-3a63f95609a7?w=400',
    },
    {
      name: 'Tote Bag',
      url: 'https://images.unsplash.com/photo-1544816155-12df9643f363?w=400',
    },
  ];

  selectedProduct = signal<MerchTemplate>(this.templates[0]);

  /** Colourway variants the artist generated for this line. */
  designs = signal<MerchDesign[]>(this.loadDesigns());

  activeDesign = signal<MerchDesign | null>(null);

  previewLabel = computed(() => {
    const design = this.activeDesign();
    return design ? design.name : this.selectedProduct().name;
  });

  activePaletteLabel = computed(
    () => this.activeDesign()?.paletteLabel ?? 'Product default'
  );

  activePrimary = computed(
    () => this.activeDesign()?.primary ?? 'transparent'
  );

  activeAccent = computed(() => this.activeDesign()?.accent ?? 'transparent');

  /** Switching product drops a variant that belongs to another mockup. */
  selectProduct(template: MerchTemplate): void {
    this.selectedProduct.set(template);
    const active = this.activeDesign();
    if (active && active.product !== template.name) {
      this.activeDesign.set(null);
    }
  }

  /**
   * The old button threw a `window.alert` claiming a design was generated and
   * recorded nothing. This writes a real, reusable variant — and says so when
   * storage refuses it.
   */
  async generateVariant(): Promise<void> {
    const product = this.selectedProduct();
    const palette = PALETTES[this.designs().length % PALETTES.length];
    const variant: MerchDesign = {
      id: `merch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: `${product.name} · ${palette.label}`,
      product: product.name,
      paletteLabel: palette.label,
      primary: palette.primary,
      accent: palette.accent,
      createdAt: Date.now(),
    };

    const next = [variant, ...this.designs()];
    if (!this.persistDesigns(next)) {
      await this.dialog.alert({
        title: 'Variant not saved',
        message:
          'The variant could not be written to this browser. Nothing was changed — free some storage or leave private mode, then try again.',
        confirmLabel: 'Got it',
      });
      return;
    }

    this.designs.set(next);
    this.activeDesign.set(variant);
  }

  /** Applies a saved variant to the preview and its product. */
  useDesign(design: MerchDesign): void {
    this.activeDesign.set(design);
    const template = this.templates.find(
      (candidate) => candidate.name === design.product
    );
    if (template) this.selectedProduct.set(template);
  }

  /** Deleting a variant is permanent, so it is confirmed like any removal. */
  async removeDesign(design: MerchDesign): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: `Delete ${design.name}?`,
      message:
        'The variant and its saved colours are removed from this browser. This cannot be undone.',
      confirmLabel: 'Delete variant',
      cancelLabel: 'Keep it',
      tone: 'danger',
    });
    if (!confirmed) return;

    const next = this.designs().filter((entry) => entry.id !== design.id);
    if (!this.persistDesigns(next)) {
      await this.dialog.alert({
        title: 'Variant not deleted',
        message:
          'Storage refused the change, so the variant is still on this browser. Try again once storage is available.',
        confirmLabel: 'Got it',
      });
      return;
    }

    this.designs.set(next);
    if (this.activeDesign()?.id === design.id) {
      this.activeDesign.set(null);
    }
  }

  private loadDesigns(): MerchDesign[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = window.localStorage.getItem(MERCH_DESIGN_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private persistDesigns(designs: MerchDesign[]): boolean {
    if (typeof window === 'undefined') return false;
    return saveJson(MERCH_DESIGN_STORAGE_KEY, designs, 'localStorage');
  }
}
