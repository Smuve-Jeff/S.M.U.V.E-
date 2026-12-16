import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  HostListener,
  Input,
  OnDestroy,
  Output,
} from "@angular/core";
import { CommonModule } from "@angular/common";

@Component({
  selector: "app-studio-bottom-sheet",
  standalone: true,
  imports: [CommonModule],
  templateUrl: "./studio-bottom-sheet.component.html",
  styleUrl: "./studio-bottom-sheet.component.css",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudioBottomSheetComponent implements OnDestroy {
  private static openCount = 0;
  private isOpen = false;

  /**
   * Sheets render inside the Studio canvas, which is its own stacking context
   * below the topbar and bottom nav. Lift that context while a sheet is open so
   * a tall sheet on a short phone keeps its header above the chrome.
   */
  @Input()
  set open(value: boolean) {
    const next = !!value;
    if (next === this.isOpen) return;
    this.isOpen = next;
    if (typeof document === "undefined") return;
    if (next) {
      StudioBottomSheetComponent.openCount += 1;
      document.body.classList.add("studio-sheet-open");
    } else {
      StudioBottomSheetComponent.openCount = Math.max(
        0,
        StudioBottomSheetComponent.openCount - 1,
      );
      if (StudioBottomSheetComponent.openCount === 0) {
        document.body.classList.remove("studio-sheet-open");
      }
    }
  }

  get open(): boolean {
    return this.isOpen;
  }

  @Input() title = "";
  @Input() description = "";
  @Input() closeLabel = "Close";
  @Output() readonly closed = new EventEmitter<void>();

  @HostListener("document:keydown.escape")
  onEscape(): void {
    if (this.open) this.close();
  }

  close(): void {
    this.closed.emit();
  }

  onBackdropClick(): void {
    this.close();
  }

  ngOnDestroy(): void {
    if (this.isOpen) this.open = false;
  }
}
