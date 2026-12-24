import { TestBed } from '@angular/core/testing';
import { HapticService } from './haptic.service';
import { AuxAudioContextService } from './aux-audio-context.service';

describe('HapticService audio click', () => {
  it('borrows the open engine graph and leaves it open', () => {
    const oscillator = {
      type: '',
      frequency: { value: 0 },
      connect: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
    };
    const gain = {
      gain: {
        setValueAtTime: jest.fn(),
        exponentialRampToValueAtTime: jest.fn(),
      },
      connect: jest.fn(),
      disconnect: jest.fn(),
    };
    const engineCtx: any = {
      state: 'running',
      currentTime: 0,
      destination: {},
      createOscillator: jest.fn(() => oscillator),
      createGain: jest.fn(() => gain),
      close: jest.fn(),
    };
    TestBed.configureTestingModule({ providers: [HapticService] });
    TestBed.inject(AuxAudioContextService).registerEngineContext(engineCtx);
    const service = TestBed.inject(HapticService);

    service.audioClick(880, 10);

    expect(engineCtx.createOscillator).toHaveBeenCalled();
    expect(gain.connect).toHaveBeenCalledWith(engineCtx.destination);
    expect(engineCtx.close).not.toHaveBeenCalled();
  });
});
