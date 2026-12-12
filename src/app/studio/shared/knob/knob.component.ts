import {
  Component,
  Input,
  Output,
  EventEmitter,
  HostListener,
  signal,
  OnChanges,
  OnDestroy,
  OnInit,
  computed,
  inject,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { HapticService } from "../../../services/haptic.service";

@Component({
  selector: "app-knob",
  standalone: true,
  imports: [CommonModule],
  template: `
    <div
      class="knob-wrapper"
      role="slider"
      tabindex="0"
      [attr.aria-label]="label || 'Parameter'"
      [attr.aria-valuemin]="min"
      [attr.aria-valuemax]="max"
      [attr.aria-valuenow]="value"
      [attr.aria-valuetext]="displayValue()"
      [class.fine-mode]="isFineMode()"
      [class.at-limit]="isAtLimit()"
      (pointerdown)="startDrag($event)"
      (lostpointercapture)="stopDrag()"
      (mousedown)="startDrag($event)"
      (touchstart)="startDrag($event)"
      (keydown)="onKeydown($event)"
    >
      <div class="knob-label" *ngIf="label">{{ label }}</div>
      <div class="knob-outer shadow-v42-xl">
        <div
          class="knob-face"
          [style.transform]="'rotate(' + rotation() + 'deg)'"
        >
          <div class="knob-indicator"></div>
          <div class="knob-center-cap"></div>
        </div>
        <svg class="knob-ring-svg absolute inset-[-4px]" viewBox="0 0 72 72">
          <circle class="ring-bg" cx="36" cy="36" r="32" />
          <circle
            class="ring-fill"
            cx="36"
            cy="36"
            r="32"
            [style.stroke-dasharray]="dashArray()"
            [style.stroke]="ringColor()"
          />
        </svg>
      </div>
      <div class="knob-value" *ngIf="showValue">{{ displayValue() }}</div>
    </div>
  `,
  styles: [
    `
      :host {
        display: inline-block;
      }
      .knob-wrapper {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        user-select: none;
        touch-action: none;
        position: relative;
      }
      .knob-outer {
        width: 64px;
        height: 64px;
        position: relative;
        cursor: ns-resize;
      }
      .knob-face {
        width: 100%;
        height: 100%;
        border-radius: 50%;
        background: radial-gradient(
          circle at 30% 30%,
          #444 0%,
          #222 50%,
          #111 100%
        );
        border: 2px solid rgba(255, 255, 255, 0.05);
        position: relative;
        z-index: 2;
        box-shadow:
          0 4px 10px rgba(0, 0, 0, 0.5),
          inset 0 1px 1px rgba(255, 255, 255, 0.1);
        transition: border-color 0.2s;
      }
      .knob-outer:hover .knob-face {
        border-color: rgba(255, 154, 31, 0.45);
      }
      .knob-indicator {
        width: 3px;
        height: 10px;
        background: var(--fl-accent, #ff9a1f);
        position: absolute;
        top: 6px;
        left: 50%;
        transform: translateX(-50%);
        border-radius: 2px;
        box-shadow:
          0 0 10px rgba(255, 154, 31, 0.7),
          0 0 20px rgba(255, 154, 31, 0.35);
      }
      .knob-center-cap {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #111;
        border: 2px solid #000;
      }
      .knob-ring-svg {
        width: calc(100% + 8px);
        height: calc(100% + 8px);
        transform: rotate(135deg);
        pointer-events: none;
      }
      .ring-bg {
        fill: none;
        stroke: rgba(255, 255, 255, 0.05);
        stroke-width: 3;
      }
      .ring-fill {
        fill: none;
        stroke-width: 3;
        stroke-linecap: round;
        transition:
          stroke-dasharray 0.1s ease,
          stroke 0.3s ease;
      }
      .knob-label {
        font-size: 8px;
        font-weight: 900;
        color: #7a7a9a;
        text-transform: uppercase;
        letter-spacing: 0.15em;
        text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
      }
      .knob-value {
        font-family: var(--font-mono, "Geist Mono", monospace);
        font-size: 9px;
        font-weight: 700;
        color: var(--fl-accent, #ff9a1f);
        background: rgba(0, 0, 0, 0.4);
        padding: 2px 6px;
        border-radius: 4px;
        min-width: 40px;
        text-align: center;
        border: 1px solid rgba(255, 154, 31, 0.18);
      }
      @media (max-width: 1024px) {
        .knob-outer {
          width: 72px;
          height: 72px;
        }
        .knob-label {
          font-size: 10px;
        }
        .knob-wrapper {
          min-width: 72px;
          min-height: 72px;
        }
      }

      /* Fine mode indicator */
      .knob-wrapper.fine-mode .knob-face {
        border-color: var(--neon-violet, #8b5cf6);
        box-shadow:
          0 0 20px rgba(139, 92, 246, 0.4),
          0 4px 10px rgba(0, 0, 0, 0.5);
      }
      .knob-wrapper.fine-mode .knob-indicator {
        background: var(--neon-violet, #8b5cf6);
        box-shadow:
          0 0 10px var(--neon-violet, #8b5cf6),
          0 0 20px rgba(139, 92, 246, 0.4);
      }

      /* Limit flash */
      .knob-wrapper.at-limit .knob-face {
        animation: knob-limit-flash 0.3s ease-out;
      }
      @keyframes knob-limit-flash {
        0% {
          border-color: #ff4d4d;
          box-shadow: 0 0 16px rgba(255, 77, 77, 0.5);
        }
        100% {
          border-color: rgba(255, 255, 255, 0.05);
        }
      }
    `,
  ],
})
export class KnobComponent implements OnInit, OnChanges, OnDestroy {
  private readonly haptic = inject(HapticService);

  @Input() label = "";
  @Input() min = 0;
  @Input() max = 100;
  @Input() step = 1;
  @Input() value = 0;
  @Input() defaultValue = 0;
  @Input() showValue = true;
  @Input() unit = "";
  /** Haptic detent positions (normalized 0..1). Default: [0, 0.5, 1] */
  @Input() detents: number[] = [0, 0.5, 1];

  @Output() valueChange = new EventEmitter<number>();

  rotation = signal(-135);
  displayValue = signal("0");
  isFineMode = signal(false);
  isAtLimit = signal(false);

  // Inputs are plain properties; a computed reading them never invalidates.
  // Refresh this signal alongside rotation for every input/gesture update.
  percent = signal(0);

  dashArray = computed(() => {
    const circumference = 2 * Math.PI * 32;
    const fill = ((this.percent() * 270) / 360) * circumference;
    return `${fill} ${circumference}`;
  });

  /**
   * FL-style knob ring: orange through the working range, hot orange past
   * half, red near the top of the range. (Was cyan in the Stage 2.0 skin.)
   */
  ringColor = computed(() => {
    const p = this.percent();
    if (p > 0.8) return "#ff4d4d"; // Warning
    if (p > 0.5) return "#ec5b13"; // Active
    return "#ff9a1f"; // Normal — FL orange
  });

  /**
   * How long a finger must rest on the knob before a drag starts. A swipe that
   * begins on a knob is a scroll gesture: it must never twist the control.
   */
  private static readonly TOUCH_HOLD_MS = 200;
  /** Travel that turns a resting finger into a swipe. */
  private static readonly TOUCH_SLOP_PX = 10;

  private isDragging = false;
  private pendingTouch: {
    pointerId: number;
    y: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private rejectedPointerId: number | null = null;
  private startY = 0;
  private startValue = 0;
  private lastDetentHit = -1;
  private prevValue = 0;
  private dragVelocity = 0;
  private lastDragY = 0;
  private lastDragTime = 0;
  private tapCount = 0;
  private tapTimer: ReturnType<typeof setTimeout> | null = null;
  /** Pointer id captured for the active drag, when Pointer Events are used. */
  private capturedPointerId: number | null = null;
  private capturedPointerTarget: Element | null = null;
  /** Timestamp of the last pointerdown, used to ignore its paired mousedown. */
  private lastPointerStartAt = 0;

  ngOnInit() {
    this.updateFromValue(this.value);
    this.prevValue = this.value;
  }

  ngOnDestroy() {
    this.isDragging = false;
    this.cancelTouchHold();
    this.stopDrag();
    if (this.tapTimer !== null) {
      clearTimeout(this.tapTimer);
      this.tapTimer = null;
    }
  }

  ngOnChanges() {
    if (!this.isDragging) {
      this.updateFromValue(this.value);
    }
  }

  /**
   * Vertical position of the gesture. Reads `touches` defensively instead of
   * `instanceof TouchEvent`, because TouchEvent is not defined in every
   * environment that renders this control (jsdom, older WebViews) and the
   * instanceof check threw a ReferenceError there.
   */
  private clientYOf(event: MouseEvent | TouchEvent | PointerEvent): number {
    const touches = (event as TouchEvent)?.touches;
    if (touches && touches.length > 0) return touches[0].clientY;
    return (event as MouseEvent).clientY;
  }

  /** True when the gesture has more than one contact point. */
  private isMultiTouch(event: MouseEvent | TouchEvent | PointerEvent): boolean {
    const touches = (event as TouchEvent)?.touches;
    return !!touches && touches.length > 1;
  }

  private isPointerEvent(
    event: MouseEvent | TouchEvent | PointerEvent,
  ): event is PointerEvent {
    return typeof PointerEvent !== "undefined" && event instanceof PointerEvent;
  }

  startDrag(event: MouseEvent | TouchEvent | PointerEvent) {
    if (this.isPointerEvent(event)) {
      // Chrome fires pointerdown *and* mousedown for a mouse. Remember the
      // pointer start so the mirrored mousedown is ignored below — otherwise a
      // single tap incremented tapCount twice and the double-tap reset fired
      // on one tap.
      this.lastPointerStartAt = Date.now();
      if (event.pointerType === "touch") {
        this.holdForTouch(event);
        return;
      }
      this.capturedPointerId = event.pointerId;
      // Capture keeps the gesture alive when the finger leaves the 64px knob,
      // so a drag no longer stalls on a phone. Best-effort: not every target
      // supports it and jsdom does not implement it at all.
      try {
        const target = event.currentTarget as Element | null;
        this.capturedPointerTarget = target;
        target?.setPointerCapture?.(event.pointerId);
      } catch {
        /* capture is an optimisation, never a requirement */
      }
    } else if (Date.now() - this.lastPointerStartAt < 400) {
      // The pointerdown that produced this synthetic mouse/touch event was
      // already handled — do not treat it as a second tap.
      return;
    }

    this.beginDrag(this.clientYOf(event), event);
  }

  /**
   * A finger rests first. If it moves more than the slop before the hold ends,
   * it is scrolling and the knob ignores the rest of that gesture.
   */
  private holdForTouch(event: PointerEvent) {
    this.cancelTouchHold();
    this.rejectedPointerId = null;
    const pointerId = event.pointerId;
    const target = event.currentTarget as Element | null;
    const y = this.clientYOf(event);
    this.pendingTouch = {
      pointerId,
      y,
      timer: setTimeout(() => {
        this.pendingTouch = null;
        this.capturedPointerId = pointerId;
        this.capturedPointerTarget = target;
        try {
          target?.setPointerCapture?.(pointerId);
        } catch {
          /* capture is an optimisation, never a requirement */
        }
        this.beginDrag(y, event);
      }, KnobComponent.TOUCH_HOLD_MS),
    };
  }

  private cancelTouchHold() {
    if (this.pendingTouch) {
      clearTimeout(this.pendingTouch.timer);
      this.pendingTouch = null;
    }
  }

  private beginDrag(
    pointY: number,
    event: MouseEvent | TouchEvent | PointerEvent,
  ) {
    this.isDragging = true;
    this.startY = pointY;
    this.startValue = this.value;
    this.prevValue = this.value;
    this.lastDragY = pointY;
    this.lastDragTime = Date.now();
    this.dragVelocity = 0;

    // Two-finger = precision mode
    if (this.isMultiTouch(event)) {
      this.isFineMode.set(true);
    }

    // Multi-tap detection for double-tap reset
    this.tapCount++;
    if (this.tapTimer) clearTimeout(this.tapTimer);
    this.tapTimer = setTimeout(() => {
      this.tapCount = 0;
    }, 350);
    if (this.tapCount >= 2) {
      this.resetToDefault();
      this.tapCount = 0;
      this.isDragging = false;
      return;
    }

    this.haptic.preset("snap");
  }

  @HostListener("window:pointermove", ["$event"])
  @HostListener("window:mousemove", ["$event"])
  @HostListener("window:touchmove", ["$event"])
  onDrag(event: MouseEvent | TouchEvent | PointerEvent) {
    if (this.pendingTouch) {
      const pending = this.pendingTouch;
      if (!this.isPointerEvent(event) || event.pointerId === pending.pointerId) {
        if (Math.abs(this.clientYOf(event) - pending.y) > KnobComponent.TOUCH_SLOP_PX) {
          // This finger is scrolling. Keep the knob still for the gesture.
          this.rejectedPointerId = pending.pointerId;
          this.cancelTouchHold();
        }
      }
      return;
    }
    if (!this.isDragging) return;
    if (
      this.rejectedPointerId !== null &&
      this.isPointerEvent(event) &&
      event.pointerId === this.rejectedPointerId
    ) {
      return;
    }
    if (this.isPointerEvent(event) && this.capturedPointerId !== null && event.pointerId !== this.capturedPointerId) return;

    const currentY = this.clientYOf(event);
    const deltaY = this.startY - currentY;
    const range = this.max - this.min;
    const isMobile = typeof window !== "undefined" && window.innerWidth <= 1024;

    // Precision mode: two-finger, shift key, or the fine-mode detent
    const isFine =
      this.isFineMode() ||
      (event as MouseEvent).shiftKey === true ||
      this.isMultiTouch(event);
    const sensitivity = isFine ? (isMobile ? 1200 : 800) : isMobile ? 300 : 180;

    // Track drag velocity for velocity-sensitive throw
    const now = Date.now();
    const dt = Math.max(1, now - this.lastDragTime);
    this.dragVelocity = Math.abs(currentY - this.lastDragY) / dt;
    this.lastDragY = currentY;
    this.lastDragTime = now;

    let newValue = this.startValue + (deltaY / sensitivity) * range;
    newValue = Math.max(this.min, Math.min(this.max, newValue));
    newValue = this.quantize(newValue);

    if (newValue !== this.value) {
      this.value = newValue;
      this.updateFromValue(newValue);
      this.valueChange.emit(newValue);

      // Haptic detent detection
      this.checkDetents();

      // Limit haptic
      if (
        (newValue === this.min || newValue === this.max) &&
        !this.isAtLimit()
      ) {
        this.isAtLimit.set(true);
        this.haptic.preset("knobLimit");
      } else if (newValue !== this.min && newValue !== this.max) {
        this.isAtLimit.set(false);
      }
    }
  }

  @HostListener("window:pointerup")
  @HostListener("window:pointercancel")
  @HostListener("window:lostpointercapture")
  @HostListener("window:blur")
  @HostListener("window:mouseup")
  @HostListener("window:touchend")
  @HostListener("window:touchcancel")
  stopDrag() {
    this.cancelTouchHold();
    if (this.capturedPointerId !== null) {
      try {
        const target = this.capturedPointerTarget as HTMLElement | null;
        if (target?.hasPointerCapture?.(this.capturedPointerId)) {
          target.releasePointerCapture(this.capturedPointerId);
        }
      } catch {
        // Pointer capture is best-effort in jsdom and older WebViews.
      }
      this.capturedPointerTarget = null;
    }
    if (this.isDragging) {
      // Snap to nearest detent if close enough
      this.snapToNearestDetent();
    }
    this.isDragging = false;
    this.isFineMode.set(false);
    this.isAtLimit.set(false);
    this.capturedPointerId = null;
    this.rejectedPointerId = null;
  }

  /**
   * Keyboard control. A knob with role="slider" is expected to be operable
   * without a pointer: arrows nudge by one step, Shift multiplies that by 10,
   * PageUp/PageDown move by 10%, Home/End jump to the limits and Escape
   * restores the default — matching the double-tap/double-click reset.
   */
  onKeydown(event: KeyboardEvent) {
    const range = this.max - this.min;
    const bigStep = Math.max(this.step, range / 10);
    let next = this.value;

    switch (event.key) {
      case "ArrowUp":
      case "ArrowRight":
        next = this.value + this.step * (event.shiftKey ? 10 : 1);
        break;
      case "ArrowDown":
      case "ArrowLeft":
        next = this.value - this.step * (event.shiftKey ? 10 : 1);
        break;
      case "PageUp":
        next = this.value + bigStep;
        break;
      case "PageDown":
        next = this.value - bigStep;
        break;
      case "Home":
        next = this.min;
        break;
      case "End":
        next = this.max;
        break;
      case "Escape":
        event.preventDefault();
        this.resetToDefault();
        return;
      default:
        return;
    }

    event.preventDefault();
    next = Math.max(this.min, Math.min(this.max, next));
    next = this.quantize(next);
    if (next !== this.value) {
      this.value = next;
      this.updateFromValue(next);
      this.valueChange.emit(next);
      this.checkDetents();
      this.haptic.preset("detent");
    }
  }

  private checkDetents() {
    const p = this.percent();
    const detentThreshold = 0.03; // 3% of range

    for (let i = 0; i < this.detents.length; i++) {
      const detent = this.detents[i];
      if (Math.abs(p - detent) < detentThreshold && this.lastDetentHit !== i) {
        this.lastDetentHit = i;
        this.haptic.preset("detent");
        break;
      }
    }
    // Reset if moved away from detent
    if (this.lastDetentHit >= 0) {
      const detent = this.detents[this.lastDetentHit];
      if (Math.abs(p - detent) >= detentThreshold * 2) {
        this.lastDetentHit = -1;
      }
    }
  }

  private snapToNearestDetent() {
    const p = this.percent();
    const snapThreshold = 0.05; // 5% of range

    for (const detent of this.detents) {
      if (Math.abs(p - detent) < snapThreshold) {
        const range = this.max - this.min;
        const snappedValue = this.min + detent * range;
        const rounded = this.quantize(snappedValue);
        if (rounded !== this.value) {
          this.value = rounded;
          this.updateFromValue(rounded);
          this.valueChange.emit(rounded);
          this.haptic.preset("detent");
        }
        break;
      }
    }
  }

  private updateFromValue(val: number) {
    const range = this.max - this.min;
    const p = range === 0 ? 0.5 : (val - this.min) / range;
    const rot = -135 + p * 270;
    this.percent.set(Math.max(0, Math.min(1, p)));
    this.rotation.set(rot);

    const formatted = val % 1 === 0 ? val.toString() : val.toFixed(1);
    this.displayValue.set(formatted + this.unit);
  }

  private quantize(value: number): number {
    const step = Number.isFinite(this.step) && this.step > 0 ? this.step : 1;
    const rounded = this.min + Math.round((value - this.min) / step) * step;
    return Math.max(this.min, Math.min(this.max, Number(rounded.toFixed(8))));
  }

  @HostListener("dblclick")
  resetToDefault() {
    this.value = this.quantize(this.defaultValue);
    this.updateFromValue(this.value);
    this.valueChange.emit(this.value);
    this.haptic.medium();
  }
}
