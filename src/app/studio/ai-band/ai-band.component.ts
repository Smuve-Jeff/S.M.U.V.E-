import { Component, computed, inject } from "@angular/core";
import { CommonModule } from "@angular/common";
import { AiService } from "../../services/ai.service";
import { AiMusiciansService } from "../ai-musicians.service";

/**
 * The AI band strip — three one-tap toggles for the virtual session players.
 *
 * They improvise over the arrangement during playback (see AiMusiciansService),
 * so the strip carries its own live read-out of the last step they played. It
 * lives in the Studio chrome rather than inside a `.comp-view` so it stays
 * reachable in every workspace and never inherits a restricted `touch-action`.
 */
@Component({
  selector: "app-ai-band",
  standalone: true,
  imports: [CommonModule],
  templateUrl: "./ai-band.component.html",
  styleUrls: ["./ai-band.component.css", "../shared/platform-ux.css"],
})
export class AiBandComponent {
  ai = inject(AiService);
  band = inject(AiMusiciansService);

  /**
   * Session players are model-backed, so a guest session can never engage one:
   * AiService refuses the toggle and only a transient notice would say so. The
   * strip renders that locked state instead of a button that looks live and
   * does nothing.
   */
  readonly locked = computed(() => !this.ai.aiAccess());

  toggle(who: "drummer" | "bassist" | "keyboardist"): void {
    if (this.locked()) return;
    this.ai.toggleAIMusician(who);
  }

  engagedCount(): number {
    return this.ai.sessionMusicians.filter((m) =>
      this.ai.isMusicianActive(m.id),
    ).length;
  }
}
