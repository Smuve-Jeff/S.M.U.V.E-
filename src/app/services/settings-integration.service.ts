import { Injectable, inject, effect, untracked } from '@angular/core';
import { UserProfileService } from './user-profile.service';
import { AudioEngineService } from './audio-engine.service';
import { AutomationLaneGuardService } from './automation-lane-guard.service';
import { saveString } from './guarded-storage';

@Injectable({
  providedIn: 'root',
})
export class SettingsIntegrationService {
  private profileService = inject(UserProfileService);
  private audioEngine = inject(AudioEngineService);
  private laneGuard = inject(AutomationLaneGuardService);

  constructor() {
    // Audio Integration
    effect(() => {
      const audioSettings = this.profileService.profile().settings.audio;
      // A profile sync must not overwrite the live fader or its saved
      // fallback while a master volume lane owns that value. Read the lane
      // state untracked so disabling a lane does not reapply the profile and
      // overwrite the restored static value.
      const laneOwnsMaster = untracked(() =>
        this.laneGuard.hasActiveMasterLane('volume', 'gain'),
      );
      if (laneOwnsMaster) return;
      if (this.audioEngine.masterGain) {
        this.audioEngine.setMasterOutputLevel(audioSettings.masterVolume);
      }
    });

    // Stage FX Integration — the profile preference drives the global
    // ambience. Mirrors into localStorage (`smuve_stage_fx`, the Studio
    // shell's working store) and applies the `stage-fx-off` body class so
    // every view honors the choice — even outside the Studio. Profiles
    // saved before this field existed skip the sync (`undefined` guard).
    effect(() => {
      const stageFx =
        this.profileService.profile().settings.studio?.stageFxEnabled;
      if (stageFx === undefined) return;
      if (typeof document !== 'undefined') {
        document.body.classList.toggle('stage-fx-off', !stageFx);
      }
      saveString('smuve_stage_fx', stageFx ? 'on' : 'off', 'localStorage');
    });
  }
}
