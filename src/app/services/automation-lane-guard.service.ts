import { Injectable } from '@angular/core';
import type { AutomationLane } from '../studio/automation.service';

type LaneSource = () => readonly AutomationLane[];

/**
 * Read-only view of the live automation lanes for services that write directly
 * to the audio engine or the plugin store. A lane with points owns its target
 * while it is enabled; static controls and macros must not move that value.
 *
 * The automation service registers a synchronous source, so this service has
 * no dependency on it and can be injected anywhere without a DI cycle.
 */
@Injectable({ providedIn: 'root' })
export class AutomationLaneGuardService {
  private source: LaneSource | null = null;
  private bypassDepth = 0;

  registerSource(source: LaneSource): void {
    this.source = source;
  }

  private lanes(): readonly AutomationLane[] {
    if (this.bypassDepth > 0) return [];
    return this.source?.() ?? [];
  }

  private isActive(lane: AutomationLane): boolean {
    return lane.enabled && lane.points.length > 0;
  }

  /** True when an active lane owns this exact target, or any parameter on it. */
  private ownsLane(targetId: string, parameter?: string): boolean {
    return this.lanes().some(
      (lane) =>
        this.isActive(lane) &&
        lane.target.trackId === targetId &&
        (parameter === undefined || lane.target.parameter === parameter),
    );
  }

  /** True when an active master lane owns any of the listed parameters. */
  hasActiveMasterLane(...parameters: string[]): boolean {
    return parameters.some((parameter) => this.ownsLane('master', parameter));
  }

  /** True when an active lane owns an aux return trim. */
  hasActiveAuxLane(aux: 'reverb' | 'echo'): boolean {
    return this.ownsLane(`aux:${aux}`);
  }

  /** True when an active lane owns a plugin parameter, regardless of track. */
  hasActivePluginLane(pluginId: string, paramId: string): boolean {
    const key = `plugin:${pluginId}:${paramId}`;
    return this.lanes().some(
      (lane) => this.isActive(lane) && lane.target.parameter === key,
    );
  }

  /**
   * Run the owner's own live writes without treating its lanes as blockers.
   * Automation playback uses this so the lane can drive the value it owns.
   */
  withoutGuard<T>(fn: () => T): T {
    this.bypassDepth += 1;
    try {
      return fn();
    } finally {
      this.bypassDepth -= 1;
    }
  }
}
