import { TestBed } from '@angular/core/testing';
import { PeerNetworkingService } from './peer-networking.service';
import { SocialNetworkingService } from './social-networking.service';
import { AuxAudioContextService } from './aux-audio-context.service';

describe('PeerNetworkingService', () => {
  let service: PeerNetworkingService;
  let socialMock: { sendVoiceSignal: jest.Mock };

  beforeEach(() => {
    socialMock = { sendVoiceSignal: jest.fn() };

    TestBed.configureTestingModule({
      providers: [
        PeerNetworkingService,
        { provide: SocialNetworkingService, useValue: socialMock },
      ],
    });
    service = TestBed.inject(PeerNetworkingService);
  });

  it('knocks on the target user when a call starts', () => {
    service.startCall('peer-1');

    expect(socialMock.sendVoiceSignal).toHaveBeenCalledWith('peer-1', {
      type: 'KNOCK',
    });
    expect(service.isCallActive()).toBe(true);
    expect(service.callState()).toBe('calling');
  });

  it('refuses a second call while the first is still ringing', async () => {
    await expect(service.startCall('peer-1')).resolves.toBe(true);
    await expect(service.startCall('peer-2')).resolves.toBe(false);

    expect(socialMock.sendVoiceSignal).toHaveBeenCalledTimes(1);
    expect(socialMock.sendVoiceSignal).toHaveBeenCalledWith('peer-1', {
      type: 'KNOCK',
    });
    expect(service.callState()).toBe('calling');
  });

  it('auto-declines a knock while another call is active', () => {
    service.startCall('peer-1');
    socialMock.sendVoiceSignal.mockClear();

    service.handleSignal('peer-2', { type: 'KNOCK' });

    expect(socialMock.sendVoiceSignal).toHaveBeenCalledWith('peer-2', {
      type: 'KNOCK_DECLINED',
    });
    expect(service.knockFromUserId()).toBeNull();
    expect(service.callState()).toBe('calling');
  });

  it('ignores signals from a peer other than the call target', async () => {
    await service.startCall('peer-1');

    await service.handleSignal('peer-2', { type: 'KNOCK_DECLINED' });
    await service.handleSignal('peer-2', { type: 'KNOCK_ACCEPTED' });

    expect(service.callState()).toBe('calling');
    expect(service.isCallActive()).toBe(true);
  });

  it('expires an unanswered knock so the UI never hangs on "calling"', () => {
    jest.useFakeTimers();
    try {
      service.startCall('peer-1');
      expect(service.callState()).toBe('calling');

      // 15s in — still unanswered, still calling.
      jest.advanceTimersByTime(15_000);
      expect(service.callState()).toBe('calling');

      // Past the 30s expiry — the knock must reset cleanly.
      jest.advanceTimersByTime(15_001);
      expect(service.callState()).toBe('idle');
      expect(service.isCallActive()).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops the timeout once the callee accepts the knock', async () => {
    jest.useFakeTimers();
    try {
      // KNOCK_ACCEPTED triggers an RTCPeerConnection path we cannot run in
      // jsdom — simulate the failure branch and confirm the timer cleared.
      service.startCall('peer-1');
      const initSpy = jest
        .spyOn(service as any, 'initializePeerConnection')
        .mockRejectedValue(new Error('no webrtc'));
      await service.handleSignal('peer-1', { type: 'KNOCK_ACCEPTED' });
      initSpy.mockRestore();

      // No new timeout may have been armed; advancing well past 30s must not
      // flip state since the flow already failed to idle/failed.
      jest.advanceTimersByTime(40_000);
      expect(service.isCallActive()).toBe(false);
      expect(service.callState()).toBe('failed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('notifies the caller with KNOCK_DECLINED when the callee declines', () => {
    service.handleSignal('peer-1', { type: 'KNOCK' });
    expect(service.isKnocking()).toBe(true);
    expect(service.knockFromUserId()).toBe('peer-1');

    service.declineKnock();

    expect(socialMock.sendVoiceSignal).toHaveBeenCalledWith('peer-1', {
      type: 'KNOCK_DECLINED',
    });
    expect(service.isKnocking()).toBe(false);
    expect(service.knockFromUserId()).toBeNull();
    expect(service.callState()).toBe('idle');
  });

  it('shares the engine graph for call voice activity and leaves it open on end', async () => {
    const source = { connect: jest.fn(), disconnect: jest.fn() };
    const analyser = {
      fftSize: 0,
      frequencyBinCount: 8,
      connect: jest.fn(),
      disconnect: jest.fn(),
      getByteFrequencyData: jest.fn(),
    };
    const sink = {
      gain: { value: 1 },
      connect: jest.fn(),
      disconnect: jest.fn(),
    };
    const engineCtx: any = {
      state: 'running',
      destination: {},
      createMediaStreamSource: jest.fn(() => source),
      createAnalyser: jest.fn(() => analyser),
      createGain: jest.fn(() => sink),
      close: jest.fn().mockResolvedValue(undefined),
    };
    TestBed.inject(AuxAudioContextService).registerEngineContext(engineCtx);
    const peer = {
      addTrack: jest.fn(),
      close: jest.fn(),
      createOffer: jest.fn(),
      setLocalDescription: jest.fn(),
    };
    const OriginalRtc = (globalThis as any).RTCPeerConnection;
    (globalThis as any).RTCPeerConnection = jest.fn(() => peer);
    const mediaDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const track = { stop: jest.fn(), enabled: true };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: jest.fn().mockResolvedValue({
          getTracks: () => [track],
          getAudioTracks: () => [track],
        }),
      },
    });

    try {
      await (service as any).initializePeerConnection('peer-1');

      expect(engineCtx.createMediaStreamSource).toHaveBeenCalled();
      expect(engineCtx.createAnalyser).toHaveBeenCalled();

      service.endCall();

      expect(engineCtx.close).not.toHaveBeenCalled();
      expect(sink.disconnect).toHaveBeenCalled();
      expect(source.disconnect).toHaveBeenCalled();
      expect(peer.close).toHaveBeenCalled();
    } finally {
      (globalThis as any).RTCPeerConnection = OriginalRtc;
      if (mediaDescriptor) {
        Object.defineProperty(navigator, 'mediaDevices', mediaDescriptor);
      } else {
        delete (navigator as any).mediaDevices;
      }
    }
  });
});
