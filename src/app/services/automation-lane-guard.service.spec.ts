import { AutomationLaneGuardService } from './automation-lane-guard.service';
import type { AutomationLane } from '../studio/automation.service';

function lane(trackId: string, parameter: string, points = 1): AutomationLane {
  return {
    id: `${trackId}:${parameter}`,
    target: { trackId, parameter },
    points: Array.from({ length: points }, (_, index) => ({
      time: index,
      value: 0.5,
    })),
    enabled: true,
    interpolation: 'linear',
    modulationDepth: 0,
  };
}

describe('AutomationLaneGuardService', () => {
  it('reports active master, aux, and plugin lanes', () => {
    const guard = new AutomationLaneGuardService();
    guard.registerSource(() => [
      lane('master', 'volume'),
      lane('aux:reverb', 'volume'),
      lane('track-1', 'plugin:smuve.reverb.v2:mix'),
    ]);

    expect(guard.hasActiveMasterLane('volume')).toBe(true);
    expect(guard.hasActiveMasterLane('filterHz')).toBe(false);
    expect(guard.hasActiveAuxLane('reverb')).toBe(true);
    expect(guard.hasActiveAuxLane('echo')).toBe(false);
    expect(guard.hasActivePluginLane('smuve.reverb.v2', 'mix')).toBe(true);
    expect(guard.hasActivePluginLane('smuve.reverb.v2', 'wet')).toBe(false);
  });

  it('ignores empty and disabled lanes', () => {
    const guard = new AutomationLaneGuardService();
    const empty = lane('master', 'filterHz', 0);
    const disabled = { ...lane('master', 'volume'), enabled: false };
    const active = lane('aux:echo', 'volume');
    const lanes: AutomationLane[] = [empty, disabled, active];
    guard.registerSource(() => lanes);

    expect(guard.hasActiveMasterLane('filterHz')).toBe(false);
    expect(guard.hasActiveMasterLane('volume')).toBe(false);
    expect(guard.hasActiveAuxLane('echo')).toBe(true);

    lanes.pop();
    expect(guard.hasActiveAuxLane('echo')).toBe(false);
  });

  it('bypasses the guard only inside an owner write', () => {
    const guard = new AutomationLaneGuardService();
    guard.registerSource(() => [lane('master', 'volume')]);

    expect(guard.hasActiveMasterLane('volume')).toBe(true);
    const seen = guard.withoutGuard(() => guard.hasActiveMasterLane('volume'));
    expect(seen).toBe(false);
    expect(guard.hasActiveMasterLane('volume')).toBe(true);
  });
});
