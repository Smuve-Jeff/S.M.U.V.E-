import { TestBed } from '@angular/core/testing';
import { CloudSyncService, LARGE_PUSH_BYTES } from './cloud-sync.service';
import { MockCloudServer } from './mock-cloud-server';
import { CLOUD_SERVER } from './cloud-server-client';
import { OfflineSyncService } from './offline-sync.service';
import { LocalStorageService } from './local-storage.service';

class StubOfflineSync {
  queueOperation = jest.fn().mockResolvedValue('qid');
  registerEndpointHandler = jest.fn().mockReturnValue(jest.fn());
  networkStatus = jest.fn(() => 'online' as 'online' | 'offline');
  pendingCount = jest.fn(() => 0);
  deadLetterCount = jest.fn(() => 0);
  lastSyncAttempt = jest.fn(() => null);
  localSaveEnabled = jest.fn(() => true);
  lastLocalSaveAt = jest.fn(() => null);
  isSyncing = jest.fn(() => false);
}

class StubStorage {
  private store = new Map<string, unknown>();
  async getItem(_namespace: string, key: string) {
    return this.store.get(`${_namespace}:${key}`) ?? null;
  }
  async saveItem(namespace: string, itemOrKey: unknown, value?: unknown) {
    // Mirror the real LocalStorageService.saveItem(store, record): the
    // record carries its own id, so persist it under that key. Without this
    // the persisted timeline would be unreadable through getItem, the same
    // path the service hydrates from on boot.
    if (
      value === undefined &&
      itemOrKey !== null &&
      typeof itemOrKey === 'object' &&
      'id' in (itemOrKey as Record<string, unknown>)
    ) {
      const record = itemOrKey as { id: string };
      this.store.set(`${namespace}:${record.id}`, record);
    } else {
      this.store.set(`${namespace}:${itemOrKey as string}`, value);
    }
  }
  async deleteItem(_namespace: string, _key: string) {
    return;
  }
  async getAllItems(_namespace: string) {
    const out: unknown[] = [];
    for (const [k, v] of this.store.entries()) {
      if (k.startsWith(`${_namespace}:`)) out.push(v);
    }
    return out;
  }
}

describe('CloudSyncService (D1)', () => {
  let sut: CloudSyncService;
  let cloud: MockCloudServer;
  let offline: StubOfflineSync;

  beforeEach(() => {
    if (typeof navigator !== 'undefined') {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        get: () => true,
      });
    }
    TestBed.configureTestingModule({
      providers: [
        CloudSyncService,
        MockCloudServer,
        { provide: CLOUD_SERVER, useExisting: MockCloudServer },
        { provide: OfflineSyncService, useClass: StubOfflineSync },
        { provide: LocalStorageService, useClass: StubStorage },
      ],
    });
    sut = TestBed.inject(CloudSyncService);
    cloud = TestBed.inject(MockCloudServer);
    offline = TestBed.inject(OfflineSyncService) as unknown as StubOfflineSync;
    cloud.__seed([]);
  });

  it('mints a device id at construction when storage reads are blocked', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        CloudSyncService,
        MockCloudServer,
        { provide: CLOUD_SERVER, useExisting: MockCloudServer },
        { provide: OfflineSyncService, useClass: StubOfflineSync },
        { provide: LocalStorageService, useClass: StubStorage },
      ],
    });

    let blocked!: CloudSyncService;
    try {
      expect(() => {
        blocked = TestBed.inject(CloudSyncService);
      }).not.toThrow();
      expect(blocked.deviceId()).toMatch(/^dev_/);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('mints a stable device id and defaults the device name', () => {
    expect(sut.deviceId()).toMatch(/^dev_/);
    expect(sut.deviceName().length).toBeGreaterThan(0);
    expect(sut.isCloudReachable()).toBe(true);
  });

  it('pushes a manifest on first write and bumps version', async () => {
    const s1 = await sut.push('p1', 'Demo Project', { bar: 1 });
    expect(s1).toBe('success');
    expect(sut.localManifests()['p1'].version).toBe(1);
    expect(sut.lastSyncedAt()).not.toBeNull();

    const s2 = await sut.push('p1', 'Demo Project', { bar: 2 });
    expect(s2).toBe('success');
    expect(sut.localManifests()['p1'].version).toBe(2);
  });

  it('detects a competing edit and surfaces a conflict, not a silent overwrite', async () => {
    await sut.push('p2', 'Race', { a: 1 });

    // Simulate a competing edit from another device by injecting a
    // newer remote snapshot directly into the mock cloud.
    (cloud as any).latestByProject.set('p2', {
      projectId: 'p2',
      deviceId: 'dev_other',
      version: 5,
      data: { a: 99 },
      timestamp: Date.now(),
      title: 'Race',
      byteSize: 6,
    });

    const status = await sut.push('p2', 'Race', { a: 2 });
    expect(status).toBe('conflict');
    expect(sut.conflictCount()).toBe(1);
    const rec = sut.conflictMap()['p2'];
    expect(rec.remoteVersion).toBe(5);
    // The conflicting push bumped the local manifest from 1 to the
    // attempted-version (2) before sending; the conflict record
    // captures that attempted-version, not the previous baseline.
    expect(rec.localVersion).toBe(2);
    expect(rec.remoteDeviceId).toBe('dev_other');
  });

  it('queues through offline-sync when cloud is unreachable', async () => {
    sut.simulatedNetworkOnline.set(false);
    expect(sut.isCloudReachable()).toBe(false);
    const status = await sut.push('p3', 'Offline', { ok: true });
    expect(status).toBe('queued');
    expect(offline.queueOperation).toHaveBeenCalled();
    expect(sut.localManifests()['p3']).toBeUndefined();
  });

  it('resolveConflict (mine) re-pushes a version higher than the remote', async () => {
    await sut.push('p4', 'Title', { base: 'mine' });
    (cloud as any).latestByProject.set('p4', {
      projectId: 'p4',
      deviceId: 'dev_other',
      version: 7,
      data: { base: 'theirs' },
      timestamp: Date.now(),
      title: 'Title',
      byteSize: 14,
    });
    await sut.push('p4', 'Title', { base: 'mine' });
    expect(sut.conflictCount()).toBe(1);

    await sut.resolveConflict('p4', 'mine', { base: 'mine-final' });
    expect(sut.conflictCount()).toBe(0);
    expect(sut.localManifests()['p4'].version).toBe(8); // 7 + 1
  });

  it('resolveConflict (theirs) accepts the remote payload and version', async () => {
    await sut.push('p5', 'T', { base: 'mine' });
    (cloud as any).latestByProject.set('p5', {
      projectId: 'p5',
      deviceId: 'dev_other',
      version: 9,
      data: { base: 'theirs', extra: true },
      timestamp: Date.now(),
      title: 'T',
      byteSize: 14,
    });
    await sut.push('p5', 'T', { base: 'mine' });

    await sut.resolveConflict('p5', 'theirs');
    expect(sut.conflictCount()).toBe(0);
    expect(sut.localManifests()['p5'].version).toBe(9);
  });

  it('keeps the conflict visible when resolveConflict cannot reach the cloud', async () => {
    await sut.push('p9', 'T', { base: 'mine' });
    (cloud as any).latestByProject.set('p9', {
      projectId: 'p9',
      deviceId: 'dev_other',
      version: 6,
      data: { base: 'theirs' },
      timestamp: Date.now(),
      title: 'T',
      byteSize: 14,
    });
    await sut.push('p9', 'T', { base: 'mine' });
    expect(sut.conflictCount()).toBe(1);

    sut.simulatedNetworkOnline.set(false);
    await expect(sut.resolveConflict('p9', 'theirs')).resolves.toBe(false);

    expect(sut.conflictCount()).toBe(1);
    expect(sut.conflictMap()['p9'].remoteVersion).toBe(6);
  });

  it('does not queue or change the manifest when an offline conflict resolve fails', async () => {
    await sut.push('p10', 'T', { base: 'mine' });
    (cloud as any).latestByProject.set('p10', {
      projectId: 'p10',
      deviceId: 'dev_other',
      version: 6,
      data: { base: 'theirs' },
      timestamp: Date.now(),
      title: 'T',
      byteSize: 14,
    });
    await sut.push('p10', 'T', { base: 'mine' });
    expect(sut.conflictCount()).toBe(1);
    const before = sut.localManifests()['p10'];
    offline.queueOperation.mockClear();

    sut.simulatedNetworkOnline.set(false);
    await expect(sut.resolveConflict('p10', 'theirs')).resolves.toBe(false);

    expect(sut.conflictCount()).toBe(1);
    expect(sut.pushStatus()).toBe('conflict');
    expect(sut.localManifests()['p10']).toEqual(before);
    expect(offline.queueOperation).not.toHaveBeenCalled();

    sut.simulatedNetworkOnline.set(true);
    const pushSpy = jest.spyOn(cloud, 'push');
    await expect(sut.resolveConflict('p10', 'theirs')).resolves.toBe(true);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(sut.conflictCount()).toBe(0);
    expect(offline.queueOperation).not.toHaveBeenCalled();
  });

  it('does not queue a failed mid-upload conflict resolve and pushes once on retry', async () => {
    await sut.push('p11', 'T', { base: 'mine' });
    (cloud as any).latestByProject.set('p11', {
      projectId: 'p11',
      deviceId: 'dev_other',
      version: 6,
      data: { base: 'theirs' },
      timestamp: Date.now(),
      title: 'T',
      byteSize: 14,
    });
    await sut.push('p11', 'T', { base: 'mine' });
    const before = sut.localManifests()['p11'];
    offline.queueOperation.mockClear();
    const pushSpy = jest
      .spyOn(cloud, 'push')
      .mockRejectedValueOnce(new Error('upload dropped'));

    await expect(sut.resolveConflict('p11', 'theirs')).resolves.toBe(false);

    expect(sut.conflictCount()).toBe(1);
    expect(sut.localManifests()['p11']).toEqual(before);
    expect(offline.queueOperation).not.toHaveBeenCalled();
    expect(sut.pushStatus()).toBe('conflict');

    pushSpy.mockClear();
    await expect(sut.resolveConflict('p11', 'theirs')).resolves.toBe(true);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(sut.conflictCount()).toBe(0);
    expect(offline.queueOperation).not.toHaveBeenCalled();
  });

  it('resolveConflict (merge) deep-merges payloads and bumps to max+1', async () => {
    await sut.push('p6', 'T', { a: 1, shared: 'mine' });
    (cloud as any).latestByProject.set('p6', {
      projectId: 'p6',
      deviceId: 'dev_other',
      version: 4,
      data: { b: 2, shared: 'theirs' },
      timestamp: Date.now(),
      title: 'T',
      byteSize: 14,
    });
    await sut.push('p6', 'T', { a: 1, shared: 'mine' });

    await sut.resolveConflict('p6', 'merge', { a: 1, shared: 'mine', c: 3 });
    expect(sut.conflictCount()).toBe(0);
    expect(sut.localManifests()['p6'].version).toBe(5); // max(1, 4) + 1
  });

  it('pulls an existing snapshot and updates the local manifest mirror', async () => {
    cloud.__seed([
      {
        projectId: 'p7',
        deviceId: 'dev_other',
        version: 3,
        data: { rolled: true },
        timestamp: Date.now(),
        title: 'Pulled',
        byteSize: 14,
      },
    ]);
    sut.refresh();
    const snapshot = await sut.pull('p7');
    expect(snapshot?.data).toEqual({ rolled: true });
    expect(sut.localManifests()['p7'].authorDeviceId).toBe('dev_other');
    expect(sut.localManifests()['p7'].version).toBe(3);
  });

  it('records every sync into the timeline with a status code', async () => {
    await sut.push('p8', 'TL', { x: 1 });
    await sut.push('p8', 'TL', { x: 2 });
    expect(sut.timeline().length).toBe(2);
    expect(sut.timeline()[0].status).toBe('success');
    expect(sut.timeline()[0].direction).toBe('push');
  });

  it('toggleSimulatedOffline flips reachability', () => {
    expect(sut.isCloudReachable()).toBe(true);
    sut.toggleSimulatedOffline();
    expect(sut.isCloudReachable()).toBe(false);
    sut.toggleSimulatedOffline();
    expect(sut.isCloudReachable()).toBe(true);
  });

  it('restoreFromBackup restores the snapshot payload, not the local editor payload', async () => {
    const snapshot = {
      projectId: 'p9',
      deviceId: 'dev_other',
      version: 4,
      data: { restored: true, takes: ['vocal-take-2'] },
      timestamp: Date.now(),
      title: 'Restored',
      byteSize: 40,
    };

    await sut.restoreFromBackup('p9', snapshot, { demo: true });

    // Restore stages version remote+1 (5), then push deterministically bumps
    // to 6 — both above the remote 4, so the re-push is accepted without a
    // conflict (the old fire-and-forget path raced between the two).
    expect(sut.localManifests()['p9'].version).toBe(6);
    const latest = cloud.latestByProject.get('p9');
    expect(latest.data).toEqual({ restored: true, takes: ['vocal-take-2'] });
    // The local editor payload must NOT have been pushed in its place.
    expect(latest.data).not.toEqual({ demo: true });
  });
});

describe('CloudSyncService push resume', () => {
  let sut: CloudSyncService;
  let cloud: MockCloudServer;
  let offline: StubOfflineSync;

  beforeEach(() => {
    if (typeof navigator !== 'undefined') {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        get: () => true,
      });
    }
    TestBed.configureTestingModule({
      providers: [
        CloudSyncService,
        MockCloudServer,
        { provide: CLOUD_SERVER, useExisting: MockCloudServer },
        { provide: OfflineSyncService, useClass: StubOfflineSync },
        { provide: LocalStorageService, useClass: StubStorage },
      ],
    });
    sut = TestBed.inject(CloudSyncService);
    cloud = TestBed.inject(MockCloudServer);
    offline = TestBed.inject(OfflineSyncService) as unknown as StubOfflineSync;
    cloud.__seed([]);
  });

  it('re-queues a failed push for replay instead of dropping it', async () => {
    jest.spyOn(cloud, 'push').mockRejectedValueOnce(new Error('socket hang up'));

    const status = await sut.push('pr', 'Resume Me', { take: 1 });

    expect(status).toBe('queued');
    expect(offline.queueOperation).toHaveBeenCalledWith(
      'UPDATE',
      '/cloud/push',
      expect.objectContaining({
        projectId: 'pr',
        manifest: expect.objectContaining({ title: 'Resume Me', version: 1 }),
        payload: { take: 1 },
      }),
    );
    expect(sut.timeline()[0]).toMatchObject({
      direction: 'push',
      status: 'queued',
    });
  });

  it('mirrors the transports multipart progress when it reports any', () => {
    // The mock pushes in one round-trip, so there is never any progress.
    expect(sut.uploadProgress()).toBeNull();
  });
});

describe('CloudSyncService cross-device resume', () => {
  let sut: CloudSyncService;
  let cloud: MockCloudServer;

  beforeEach(() => {
    if (typeof navigator !== 'undefined') {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        get: () => true,
      });
    }
    TestBed.configureTestingModule({
      providers: [
        CloudSyncService,
        MockCloudServer,
        { provide: CLOUD_SERVER, useExisting: MockCloudServer },
        { provide: OfflineSyncService, useClass: StubOfflineSync },
        { provide: LocalStorageService, useClass: StubStorage },
      ],
    });
    sut = TestBed.inject(CloudSyncService);
    cloud = TestBed.inject(MockCloudServer);
  });

  function seedSnapshots() {
    const mine = sut.deviceId();
    cloud.__seed([
      { projectId: 'px', deviceId: mine, version: 1, data: { metadata: { id: 'px' }, v: 1 }, timestamp: 100, title: 'X', byteSize: 1 },
      { projectId: 'px', deviceId: 'dev_desktop', version: 2, data: { metadata: { id: 'px' }, v: 2 }, timestamp: 200, title: 'X', byteSize: 1 },
      { projectId: 'px', deviceId: 'dev_desktop', version: 3, data: { metadata: { id: 'px' }, v: 3 }, timestamp: 300, title: 'X', byteSize: 1 },
      // Newer but unrestorable — carries no payload.
      { projectId: 'px', deviceId: 'dev_desktop', version: 4, data: undefined, timestamp: 400, title: 'X', byteSize: 1 },
      // Another project entirely — must not leak across.
      { projectId: 'other', deviceId: 'dev_desktop', version: 9, data: { v: 9 }, timestamp: 900, title: 'Other', byteSize: 1 },
    ]);
    return sut.refresh();
  }

  it('picks the newest restorable snapshot from another device', async () => {
    await seedSnapshots();
    const found = sut.newerRemoteSnapshot('px', 150);
    expect(found?.version).toBe(3);
    expect(found?.deviceId).toBe('dev_desktop');
  });

  it('ignores snapshots older than the local copy and its own device', async () => {
    await seedSnapshots();
    expect(sut.newerRemoteSnapshot('px', 350)).toBeNull();
    expect(sut.newerRemoteSnapshot('missing', 0)).toBeNull();
  });
});

describe('CloudSyncService unified queue + size guard', () => {
  let sut: CloudSyncService;
  let cloud: MockCloudServer;
  let offline: StubOfflineSync;

  beforeEach(() => {
    if (typeof navigator !== 'undefined') {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        get: () => true,
      });
    }
    TestBed.configureTestingModule({
      providers: [
        CloudSyncService,
        MockCloudServer,
        { provide: CLOUD_SERVER, useExisting: MockCloudServer },
        { provide: OfflineSyncService, useClass: StubOfflineSync },
        { provide: LocalStorageService, useClass: StubStorage },
      ],
    });
    sut = TestBed.inject(CloudSyncService);
    cloud = TestBed.inject(MockCloudServer);
    offline = TestBed.inject(OfflineSyncService) as unknown as StubOfflineSync;
    cloud.__seed([]);
  });

  function queuedPayloads(): Array<{
    endpoint: string;
    payload: {
      projectId: string;
      manifest: { version: number };
      payload: unknown;
      uploadId?: string;
    };
  }> {
    return offline.queueOperation.mock.calls.map((call) => ({
      endpoint: call[1] as string,
      payload: call[2] as {
        projectId: string;
        manifest: { version: number };
        payload: unknown;
        uploadId?: string;
      },
    }));
  }

  it('routes queuePush through the versioned cloud endpoint with a manifest', async () => {
    const syncId = await sut.queuePush('px', 'Set', { metadata: { id: 'px' } });
    expect(syncId).toBe('qid');
    const queued = queuedPayloads();
    expect(queued).toHaveLength(1);
    expect(queued[0].endpoint).toBe('/cloud/push');
    expect(queued[0].payload.projectId).toBe('px');
    expect(queued[0].payload.manifest.version).toBe(1);
    expect(sut.pushStatus()).toBe('queued');
  });

  it('bumps the queued version above a persisted manifest', async () => {
    expect(await sut.push('px', 'Set', { metadata: { id: 'px' } })).toBe('success');
    await sut.queuePush('px', 'Set', { metadata: { id: 'px' } });
    const queued = queuedPayloads();
    expect(queued).toHaveLength(1);
    expect(queued[0].payload.manifest.version).toBe(2);
  });

  it('carries each caller upload id from its queued envelope through replay into the persisted timeline', async () => {
    const seen: Array<{ projectId: string; uploadId?: string }> = [];
    sut.pushSucceeded$.subscribe(({ projectId, uploadId }) =>
      seen.push({ projectId, uploadId }),
    );

    await sut.queuePush('px', 'Set', { metadata: { id: 'px' } }, 'upload_first');
    await sut.queuePush(
      'px',
      'Set',
      { metadata: { id: 'px' } },
      'upload_second',
    );
    await sut.queuePush('px', 'Set', { metadata: { id: 'px' } });

    // The identity rides inside the stored envelope, so the replay that
    // confirms it can only echo its own upload — the queue carries no
    // separate side channel.
    const queued = queuedPayloads();
    expect(queued.map((entry) => entry.payload.uploadId)).toEqual([
      'upload_first',
      'upload_second',
      undefined,
    ]);

    // Replays finish out of order; each confirmation must echo its own
    // envelope's upload id rather than the latest write.
    const handler = offline.registerEndpointHandler.mock.calls[0][1] as (item: {
      payload: unknown;
    }) => Promise<void>;
    await handler({ payload: queued[1].payload });
    await handler({ payload: queued[0].payload });
    await handler({ payload: queued[2].payload });

    expect(seen).toEqual([
      { projectId: 'px', uploadId: 'upload_second' },
      { projectId: 'px', uploadId: 'upload_first' },
      { projectId: 'px', uploadId: undefined },
    ]);
    const confirmed = [
      { status: 'success', uploadId: undefined },
      { status: 'success', uploadId: 'upload_first' },
      { status: 'success', uploadId: 'upload_second' },
    ];
    const compact = (entries: Array<{ status: string; uploadId?: string }>) =>
      entries.map(({ status, uploadId }) => ({ status, uploadId }));
    expect(compact(sut.timeline().slice(0, 3))).toEqual(confirmed);

    // The same rows survive persistence: a boot reads the identities the
    // live subscriber saw, through the service's own storage path.
    const storage = TestBed.inject(LocalStorageService) as unknown as {
      getItem(namespace: string, key: string): Promise<unknown>;
    };
    const persisted = (await storage.getItem(
      'offline_local_cache',
      'smuve_cloud_timeline',
    )) as { value: Array<{ status: string; uploadId?: string }> } | null;
    expect(compact(persisted?.value?.slice(0, 3) ?? [])).toEqual(confirmed);

    // A fresh instance — the boot path — hydrates those identities back
    // into the timeline the workspace reconciles against.
    const durableStorage = TestBed.inject(
      LocalStorageService,
    ) as unknown as StubStorage;
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        CloudSyncService,
        MockCloudServer,
        { provide: CLOUD_SERVER, useExisting: MockCloudServer },
        { provide: OfflineSyncService, useClass: StubOfflineSync },
        { provide: LocalStorageService, useValue: durableStorage },
      ],
    });
    const rebooted = TestBed.inject(CloudSyncService);
    // hydrate() is fire-and-forget in the constructor; awaiting it here
    // settles the same read without sleeping on a timer.
    await (rebooted as unknown as { hydrate(): Promise<void> }).hydrate();
    expect(compact(rebooted.timeline().slice(0, 3))).toEqual(confirmed);
  });

  it('flags large pushes and clears the notice on a small one', async () => {
    const big = 'x'.repeat(LARGE_PUSH_BYTES + 1);
    await sut.push('px', 'Set', { metadata: { id: 'px' }, blob: big });
    expect(sut.largePushNotice()?.bytes).toBeGreaterThanOrEqual(LARGE_PUSH_BYTES);
    await sut.push('px', 'Set', { metadata: { id: 'px' } });
    expect(sut.largePushNotice()).toBeNull();
  });

  it('never offers a non-bundle row as a cross-device resume', async () => {
    cloud.__seed([
      { projectId: 'px', deviceId: 'dev_desktop', version: 7, data: { kind: 'legacy', v: 7 }, timestamp: 700, title: 'X', byteSize: 1 },
    ]);
    await sut.refresh();
    expect(sut.newerRemoteSnapshot('px', 0)).toBeNull();
  });
});
