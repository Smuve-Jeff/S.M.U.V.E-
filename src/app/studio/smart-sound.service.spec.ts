import { TestBed } from '@angular/core/testing';
import { SmartSoundService } from './smart-sound.service';
import { LocalStorageService } from '../services/local-storage.service';
import { LoggingService } from '../services/logging.service';

describe('SmartSoundService curated packs', () => {
  let service: SmartSoundService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        SmartSoundService,
        {
          provide: LocalStorageService,
          useValue: {
            getItem: jest.fn().mockResolvedValue(null),
            saveItem: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
      ],
    });
    service = TestBed.inject(SmartSoundService);
  });

  it('ships an Afrobeats pack with eight existing presets', () => {
    const pack = service
      .curatedPacks()
      .find((candidate) => candidate.id === 'pack-afrobeats-essentials');

    expect(pack).toBeTruthy();
    expect(pack!.genre).toBe('afrobeats');
    expect(pack!.presetCount).toBe(8);
    expect(pack!.presets).toHaveLength(8);
    expect(new Set(pack!.presets).size).toBe(8);
    expect(service.genres).toContain('afrobeats');
  });
});
