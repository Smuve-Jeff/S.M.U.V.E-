import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CgiScenePanelComponent } from './cgi-scene-panel.component';
import {
  MAX_CGI_MODEL_DATA_URL,
  MAX_CGI_OBJECTS,
  createCgiPrimitive,
  createDefaultCgiScene,
  sanitizeCgiScene,
  setCgiKeyframe,
  type CgiSceneSettings,
} from '../../../services/cgi-scene';

describe('CgiScenePanelComponent', () => {
  const create = (scene: CgiSceneSettings, playhead = 0) => {
    TestBed.configureTestingModule({ imports: [CgiScenePanelComponent] });
    const fixture = TestBed.createComponent(CgiScenePanelComponent);
    fixture.componentRef.setInput('scene', scene);
    fixture.componentRef.setInput('playhead', playhead);
    fixture.detectChanges();
    const emitted: CgiSceneSettings[] = [];
    fixture.componentInstance.sceneChange.subscribe((value) =>
      emitted.push(value),
    );
    const seeks: number[] = [];
    fixture.componentInstance.seekRequest.subscribe((value) =>
      seeks.push(value),
    );
    return { component: fixture.componentInstance, emitted, seeks, fixture };
  };

  afterEach(() => TestBed.resetTestingModule());

  /**
   * A byte-exact, self-contained GLB: one triangle, no textures, no external
   * buffer. Built here so the import test carries a real model rather than a
   * string that only looks like one.
   */
  const minimalGlb = (): Uint8Array => {
    const bin = new Uint8Array(
      new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer,
    );
    const json = new TextEncoder().encode(
      JSON.stringify({
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: 'VEC3',
            min: [0, 0, 0],
            max: [1, 1, 0],
          },
        ],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
        buffers: [{ byteLength: bin.length }],
      }),
    );
    const jsonLength = json.length + ((4 - (json.length % 4)) % 4);
    const total = 12 + 8 + jsonLength + 8 + bin.length;
    const glb = new Uint8Array(total);
    const view = new DataView(glb.buffer);
    view.setUint32(0, 0x46546c67, true); // 'glTF'
    view.setUint32(4, 2, true);
    view.setUint32(8, total, true);
    view.setUint32(12, jsonLength, true);
    view.setUint32(16, 0x4e4f534a, true); // 'JSON'
    glb.set(json, 20);
    glb.fill(0x20, 20 + json.length, 20 + jsonLength);
    const binStart = 20 + jsonLength;
    view.setUint32(binStart, bin.length, true);
    view.setUint32(binStart + 4, 0x004e4942, true); // 'BIN\0'
    glb.set(bin, binStart + 8);
    return glb;
  };

  /** A stage already holding the maximum number of objects. */
  const fullScene = () => {
    const scene = createDefaultCgiScene();
    scene.objects = Array.from({ length: MAX_CGI_OBJECTS }, (_, index) =>
      createCgiPrimitive('cube', index),
    );
    return scene;
  };

  it('puts a new object in the first free slot beside the default torus', () => {
    const { component, emitted } = create(createDefaultCgiScene());

    component.addPrimitive();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].objects.map((object) => object.position)).toEqual([
      [0, 0, 0],
      [2.4, 0, 0],
    ]);
  });

  it('does not move objects that were already placed', () => {
    const scene = createDefaultCgiScene();
    scene.objects.push({
      id: 'existing',
      name: 'Existing Cube',
      kind: 'cube',
      color: '#f472b6',
      position: [2.4, 0, 0],
      scale: 1,
      spin: 1,
    });
    const { component, emitted } = create(scene);

    component.addPrimitive();

    expect(emitted[0].objects[0].position).toEqual([0, 0, 0]);
    expect(emitted[0].objects[1].position).toEqual([2.4, 0, 0]);
    expect(emitted[0].objects[2].position).toEqual([-2.4, 0, 0]);
  });

  it('refuses a 13th object instead of letting a reload truncate it', () => {
    const { component, emitted } = create(fullScene());

    expect(component.atObjectLimit()).toBe(true);
    component.addPrimitive();

    expect(emitted).toHaveLength(0);
    expect(component.sceneError()).toContain('cap');
  });

  it('refuses a model import at the object cap', () => {
    const { component, emitted } = create(fullScene());
    const file = new File(['glb'], 'hero.glb', {
      type: 'model/gltf-binary',
    });
    const event = {
      target: { files: [file], value: '' },
    } as unknown as Event;

    component.onModelFile(event);

    expect(emitted).toHaveLength(0);
    expect(component.sceneError()).toContain('cap');
  });

  it('imports a small GLB end to end and refuses an oversized or non-model file', async () => {
    const { component, emitted } = create(createDefaultCgiScene());
    const glb = minimalGlb();
    expect(String.fromCharCode(glb[0], glb[1], glb[2], glb[3])).toBe('glTF');

    const imported = new Promise<CgiSceneSettings>((resolve) => {
      const subscription = component.sceneChange.subscribe((scene) => {
        subscription.unsubscribe();
        resolve(scene);
      });
      component.onModelFile({
        target: {
          files: [new File([glb], 'hero.glb', { type: 'model/gltf-binary' })],
          value: '',
        },
      } as unknown as Event);
    });

    const scene = await imported;
    const model = scene.objects[scene.objects.length - 1];
    expect(model).toMatchObject({
      kind: 'model',
      name: 'hero.glb',
      spin: 0.4,
    });
    expect(model.modelDataUrl).toMatch(/^data:model\/gltf-binary;base64,/);
    // The embedded payload is the chosen file, byte for byte. A truncated or
    // re-encoded model here is what reaches the master as an empty slot later.
    const dataUrl = model.modelDataUrl ?? '';
    const decoded = Uint8Array.from(
      atob(dataUrl.slice(dataUrl.indexOf(',') + 1)),
      (char) => char.charCodeAt(0),
    );
    expect(decoded).toEqual(glb);
    // A saved project keeps the model rather than dropping it on reload.
    const restored = sanitizeCgiScene(JSON.parse(JSON.stringify(scene)));
    const restoredObjects = restored?.objects ?? [];
    expect(restoredObjects[restoredObjects.length - 1]).toMatchObject({
      kind: 'model',
      modelDataUrl: model.modelDataUrl,
    });
    expect(component.sceneError()).toBeNull();

    // An oversized model is refused before it is read, so a scene cannot carry
    // a payload the sanitizer would silently drop on the next reload.
    component.onModelFile({
      target: {
        files: [
          new File(
            [new Uint8Array(MAX_CGI_MODEL_DATA_URL * 0.75 + 1)],
            'huge.glb',
            { type: 'model/gltf-binary' },
          ),
        ],
        value: '',
      },
    } as unknown as Event);
    expect(component.sceneError()).toContain('too large');
    expect(emitted).toHaveLength(1);

    // A file that is not a model is refused with a reason, never embedded.
    component.onModelFile({
      target: {
        files: [new File(['not a model'], 'hero.png', { type: 'image/png' })],
        value: '',
      },
    } as unknown as Event);
    expect(component.sceneError()).toContain('.glb');
    expect(emitted).toHaveLength(1);
  });

  it('refuses a corrupt .glb instead of embedding a model that cannot render', async () => {
    const { component, emitted } = create(createDefaultCgiScene());

    component.onModelFile({
      target: {
        files: [
          new File(['this is not a model'], 'hero.glb', {
            type: 'model/gltf-binary',
          }),
        ],
        value: '',
      },
    } as unknown as Event);

    // The FileReader delivers the read asynchronously; wait for the refusal.
    for (
      let attempt = 0;
      attempt < 50 && !component.sceneError();
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    // The payload never reaches the scene, and the reason stays on screen.
    expect(component.sceneError()).toContain('corrupt');
    expect(emitted).toHaveLength(0);
  });

  it('drops an object\'s keyframe tracks when it is removed', () => {
    const scene = setCgiKeyframe(
      createDefaultCgiScene(),
      'cgi-torus',
      'position.x',
      0,
      2,
    );
    const { component, emitted } = create(scene);

    component.removeObject('cgi-torus');

    expect(emitted[0].objects).toHaveLength(0);
    expect(emitted[0].animation?.tracks ?? []).toHaveLength(0);
  });

  it('returns the keyframe editor to the scene when its target is removed', () => {
    const { component } = create(createDefaultCgiScene());
    component.setAnimTarget('cgi-torus');

    component.removeObject('cgi-torus');

    expect(component.animTarget()).toBe('');
    expect(component.channelSpec().scope).toBe('scene');
  });

  it('loads a key for editing when its chip is selected', () => {
    const scene = setCgiKeyframe(
      createDefaultCgiScene(),
      null,
      'camera.distance',
      2,
      4,
      'step',
    );
    const key = scene.animation!.tracks[0].keys[0];
    const { component } = create(scene, 0);

    component.selectKey('camera.distance', key.id);

    expect(component.animEasing()).toBe('step');
    expect(component.keyframeValue()).toBe(4);
    expect(component.selectedKey()?.id).toBe(key.id);
  });

  it('parks the playhead on a key when its chip is selected', () => {
    const scene = setCgiKeyframe(
      createDefaultCgiScene(),
      null,
      'camera.distance',
      3,
      4,
      'step',
    );
    const key = scene.animation!.tracks[0].keys[0];
    const { component, seeks } = create(scene);

    component.selectKey('camera.distance', key.id);

    expect(seeks).toEqual([3]);
  });

  it('updates a selected key in place instead of deleting and re-adding it', () => {
    const scene = setCgiKeyframe(
      createDefaultCgiScene(),
      null,
      'camera.distance',
      2,
      4,
    );
    const key = scene.animation!.tracks[0].keys[0];
    const { component, emitted } = create(scene, 0);
    component.selectKey('camera.distance', key.id);

    component.setAnimEasing('linear');
    component.setKeyframeValue('7');
    component.updateKeyframe();

    const keys = emitted[0].animation!.tracks[0].keys;
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ time: 2, value: 7, easing: 'linear' });
    expect(component.selectedKey()).toBeNull();
  });

  it('deletes the selected key from the actions row', () => {
    const scene = setCgiKeyframe(
      createDefaultCgiScene(),
      null,
      'camera.distance',
      1,
      6,
    );
    const key = scene.animation!.tracks[0].keys[0];
    const { component, emitted } = create(scene, 0);
    component.selectKey('camera.distance', key.id);

    component.deleteSelectedKey();

    expect(emitted[0].animation?.tracks ?? []).toHaveLength(0);
    expect(component.selectedKey()).toBeNull();
  });

  it('writes the selected easing onto a new key', () => {
    const { component, emitted } = create(createDefaultCgiScene(), 1);

    component.setAnimEasing('step');
    component.addKeyframe();

    expect(emitted[0].animation?.tracks[0].keys[0].easing).toBe('step');
  });

  it('writes a key at the playhead on the scene channel', () => {
    const { component, emitted } = create(createDefaultCgiScene(), 2);

    component.addKeyframe();

    expect(emitted).toHaveLength(1);
    const track = emitted[0].animation?.tracks[0];
    expect(track?.targetObjectId).toBeNull();
    expect(track?.channel).toBe('camera.distance');
    expect(track?.keys[0].time).toBe(2);
    // The value field is seeded from what the renderer shows at the playhead.
    expect(track?.keys[0].value).toBe(6);
  });

  it('keys an object channel and can clear the track again', () => {
    const { component, emitted } = create(createDefaultCgiScene(), 1);
    component.setAnimTarget('cgi-torus');
    expect(component.channelSpec().id).toBe('position.x');

    component.addKeyframe();
    expect(emitted[0].animation?.tracks[0].targetObjectId).toBe('cgi-torus');
    expect(emitted[0].animation?.tracks[0].channel).toBe('position.x');

    component.clearTrack('position.x');
    expect(emitted[1].animation?.tracks ?? []).toHaveLength(0);
  });

  it('keeps a typed value when the playhead moves', () => {
    const { component, emitted, fixture } = create(createDefaultCgiScene(), 0);
    component.setKeyframeValue('3');
    fixture.componentRef.setInput('playhead', 4);
    fixture.detectChanges();

    component.addKeyframe();

    expect(emitted[0].animation?.tracks[0].keys[0]).toMatchObject({
      time: 4,
      value: 3,
    });
  });

  it('removes a single key from a track', () => {
    const scene = setCgiKeyframe(
      createDefaultCgiScene(),
      null,
      'camera.distance',
      1,
      6,
    );
    const keyId = scene.animation!.tracks[0].keys[0].id;
    const { component, emitted } = create(scene, 1);

    component.removeKey('camera.distance', keyId);

    expect(emitted[0].animation?.tracks ?? []).toHaveLength(0);
  });

  it('opens the inspector for an object and selects a newly added one', () => {
    const { component, emitted } = create(createDefaultCgiScene());

    component.selectObject('cgi-torus');
    expect(component.selectedObject()?.name).toBe('Chrome Torus');

    component.addPrimitive();
    expect(component.selectedObjectId()).toBe(emitted[0].objects[1].id);
  });

  it('edits object placement, scale and finish through the sanitizer', () => {
    const { component, emitted } = create(createDefaultCgiScene());

    component.setObjectPosition('cgi-torus', 0, 2.5);
    expect(emitted[0].objects[0].position).toEqual([2.5, 0, 0]);

    component.setObjectScale('cgi-torus', 99);
    expect(emitted[1].objects[0].scale).toBe(5);

    component.setObjectMaterial('cgi-torus', 'metalness', -1);
    expect(emitted[2].objects[0].metalness).toBe(0);

    component.setObjectMaterial('cgi-torus', 'roughness', 0.65);
    expect(emitted[3].objects[0].roughness).toBe(0.65);
  });

  it('applies one finish to every primitive and inherits it on add', () => {
    const scene = createDefaultCgiScene();
    scene.objects.push(createCgiPrimitive('cube', 1));
    const { component, emitted, fixture } = create(scene);

    component.applySceneMaterialPreset('matte');

    expect(emitted[0].objects).toHaveLength(2);
    for (const object of emitted[0].objects) {
      expect(object).toMatchObject({
        metalness: 0.08,
        roughness: 0.82,
        emissive: 0,
      });
    }

    fixture.componentRef.setInput('scene', emitted[0]);
    fixture.detectChanges();
    component.addPrimitive();

    expect(emitted[1].objects[2]).toMatchObject({
      metalness: 0.08,
      roughness: 0.82,
      emissive: 0,
    });
  });

  it('applies a finish preset and clamps the glow control', () => {
    const { component, emitted } = create(createDefaultCgiScene());

    component.applyMaterialPreset('cgi-torus', 'neon');
    expect(emitted[0].objects[0]).toMatchObject({
      metalness: 0.14,
      roughness: 0.16,
      emissive: 0.55,
    });

    component.setObjectEmissive('cgi-torus', 99);
    expect(emitted[1].objects[0].emissive).toBe(4);

    component.setObjectBloom('cgi-torus', false);
    expect(emitted[2].objects[0].bloom).toBe(false);

    component.setObjectBloomStrength('cgi-torus', 9);
    expect(emitted[3].objects[0].bloomStrength).toBe(2);
  });

  it('persists bloom strength and radius', () => {
    const { component, emitted } = create(createDefaultCgiScene());

    component.patch({ bloomStrength: 0.8, bloomRadius: 1.6 });

    expect(emitted[0]).toMatchObject({
      bloomStrength: 0.8,
      bloomRadius: 1.6,
    });
  });

  it('clears the inherited scene finish', () => {
    const { component, emitted } = create(createDefaultCgiScene());

    component.applySceneMaterialPreset('neon');
    component.clearSceneMaterialPreset();

    expect(emitted[0].materialPreset).toBe('neon');
    expect(emitted[1].materialPreset).toBeUndefined();
  });

  it('opts one imported model into a finish and back to its own materials', () => {
    const scene = createDefaultCgiScene();
    scene.objects.push({
      id: 'hero',
      name: 'Hero',
      kind: 'model',
      color: '#ffffff',
      position: [0, 0, 0],
      scale: 1,
      spin: 0,
      modelDataUrl: 'data:model/gltf-binary;base64,AAAA',
    });
    const { component, emitted } = create(scene);

    component.applyMaterialPreset('hero', 'chrome');
    expect(emitted[0].objects[1].materialPreset).toBe('chrome');

    component.clearObjectMaterialPreset('hero');
    expect(emitted[1].objects[1].materialPreset).toBeUndefined();
  });

  it('applies a look preset while keeping the authored objects', () => {
    const { component, emitted } = create(createDefaultCgiScene());

    component.applyPreset('product-turntable');

    expect(emitted[0].cameraMove).toBe('static');
    expect(emitted[0].cameraDistance).toBe(5);
    expect(emitted[0].objects).toHaveLength(1);
    expect(emitted[0].objects[0].position).toEqual([0, 0, 0]);
  });

  it('writes a scene key when the remembered target is not in this scene', () => {
    const { component, emitted, fixture } = create(createDefaultCgiScene(), 1);
    component.setAnimTarget('cgi-torus');
    expect(component.activeTarget()).toBe('cgi-torus');

    const other = createDefaultCgiScene();
    other.objects = [createCgiPrimitive('cube', 1)];
    fixture.componentRef.setInput('scene', other);
    fixture.detectChanges();

    // No object-only channel can aim at an id the scene does not hold.
    expect(component.activeTarget()).toBeNull();
    expect(component.channelSpec().scope).toBe('scene');
    component.addKeyframe();

    expect(emitted[0].animation?.tracks[0]).toMatchObject({
      targetObjectId: null,
      channel: 'camera.distance',
    });
  });

  it('resets the keyframe editor when another CGI layer is selected', () => {
    const { component, fixture } = create(createDefaultCgiScene(), 1);
    fixture.componentRef.setInput('clipId', 'clip-a');
    fixture.detectChanges();
    TestBed.flushEffects();
    component.setAnimTarget('cgi-torus');
    component.selectObject('cgi-torus');

    fixture.componentRef.setInput('clipId', 'clip-b');
    fixture.detectChanges();
    TestBed.flushEffects();

    expect(component.animTarget()).toBe('');
    expect(component.selectedObjectId()).toBeNull();
  });

  it('refuses a key with the playhead outside the layer', () => {
    const { component, emitted, fixture } = create(createDefaultCgiScene(), 12);
    fixture.componentRef.setInput('inClip', false);
    fixture.detectChanges();

    component.addKeyframe();

    expect(emitted).toHaveLength(0);
    expect(component.keyframeValue()).toBeGreaterThan(0);
  });

  it('clamps a typed key value the way the saved key is clamped', () => {
    const { component } = create(createDefaultCgiScene(), 1);
    const spec = component.channelSpec();

    component.setKeyframeValue('9999');
    expect(component.keyframeValue()).toBe(spec.max);

    component.setKeyframeValue('-9999');
    expect(component.keyframeValue()).toBe(spec.min);
  });
});

describe('CgiScenePanel touch CSS', () => {
  const css = readFileSync(
    join(__dirname, 'cgi-scene-panel.component.css'),
    'utf8',
  );

  it('gives every control the 44px touch floor and 16px no-zoom size', () => {
    const touch = css.slice(css.indexOf('@media (hover: none), (pointer: coarse)'));

    expect(touch).toContain('.cgi-button');
    expect(touch).toContain('.cgi-select');
    expect(touch).toContain('.cgi-number');
    expect(touch).toContain(".cgi-field input[type='range']");
    expect(touch).toContain('.cgi-object-pick');
    expect(touch).toContain('.cgi-card button');
    expect(touch).toContain('.cgi-object-remove');
    expect(touch).toContain('.cgi-toggles label');
    expect(touch).toContain('min-height: 2.75rem');
    expect(touch).toContain('font-size: 16px');
  });

  it('wraps the rows and lets fields shrink at 320px', () => {
    expect(css).toMatch(/\.cgi-row \{[^}]*flex-wrap: wrap/s);
    expect(css).toMatch(/\.cgi-object \{[^}]*flex-wrap: wrap/s);
    expect(css).toMatch(/\.cgi-key-actions \{[^}]*flex-wrap: wrap/s);
    expect(css).toMatch(/\.cgi-field \{[^}]*min-width: 0/s);
    // A 7rem basis makes the object row wrap instead of squeezing the name.
    expect(css).toMatch(/\.cgi-object-pick \{[^}]*flex: 1 1 7rem/s);
  });

  it('wraps row fields and lets controls shrink at 200% text zoom', () => {
    // A zero flex basis let the primitive select stick out of its 35px field
    // and under ADD OBJECT on a 360px phone at 200% text zoom.
    expect(css).toMatch(/\.cgi-row \.cgi-field \{[^}]*flex: 1 1 6rem/s);
    expect(css).toMatch(
      /\.cgi-field > input,\s*\.cgi-field > select \{[^}]*min-width: 0/s,
    );
  });

  it('aligns wrapped Halo and remove across the second row', () => {
    expect(css).toMatch(/\.cgi-object-halo \{[^}]*margin-right: auto/s);
  });

  it('lets the object list grow on touch instead of hiding rows in an 8rem scroller', () => {
    const touch = css.slice(css.indexOf('@media (hover: none), (pointer: coarse)'));
    const list = touch.slice(touch.indexOf('.cgi-objects {'));

    expect(list).toContain('max-height: none');
    expect(list).toContain('overflow: visible');
  });

  it('keeps the CGI card and header inside the FX panel at 320px / 200% zoom', () => {
    expect(css).toMatch(
      /\.cgi-card\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s,
    );
    expect(css).toMatch(/\.cgi-head\s*\{[^}]*flex-wrap:\s*wrap/s);
  });

  it('keeps a long unbroken model filename inside the object row and editor', () => {
    // An imported GLB with a 70-character unbroken name used to widen the
    // object list and editor fieldset to ~1060px and scroll the shell.
    expect(css).toMatch(
      /\.cgi-objects\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s,
    );
    expect(css).toMatch(/\.cgi-object\s*\{[^}]*min-width:\s*0/s);
    expect(css).toMatch(
      /\.cgi-object-pick\s*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/s,
    );
    expect(css).toMatch(
      /\.cgi-object-editor\s*\{[^}]*min-width:\s*0/s,
    );
    expect(css).toMatch(
      /\.cgi-object-editor legend\s*\{[^}]*overflow-wrap:\s*anywhere/s,
    );
  });

  it('keeps every axis field at the touch floor at 200% text zoom', () => {
    // Three fixed columns shrank the X/Y/Z number inputs to 38px at 320px.
    expect(css).toMatch(
      /\.cgi-axis-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*2\.75rem\),\s*1fr\)\)/s,
    );
  });
});

describe('CgiScenePanel visible hints', () => {
  const template = readFileSync(
    join(__dirname, 'cgi-scene-panel.component.html'),
    'utf8',
  );

  const create = (scene: CgiSceneSettings, clipId: string | null = null) => {
    TestBed.configureTestingModule({ imports: [CgiScenePanelComponent] });
    const fixture = TestBed.createComponent(CgiScenePanelComponent);
    fixture.componentRef.setInput('scene', scene);
    fixture.componentRef.setInput('clipId', clipId);
    fixture.detectChanges();
    return { component: fixture.componentInstance, fixture };
  };

  afterEach(() => TestBed.resetTestingModule());

  it('replaces hover-only titles with focus and tap help lines', () => {
    expect(template).not.toMatch(/\[title\]=|\stitle="/);
    expect(template).toContain('id="cgi-stage-hint"');
    expect(template).toContain('id="cgi-finish-hint"');
    expect(template).toContain('id="cgi-object-finish-hint"');
    expect(template).toContain('id="cgi-primitive-finish-hint"');
    expect(template).toContain('id="cgi-halo-hint"');
    expect(template).toContain('(focus)="showPresetHint(\'stage\', preset)"');
    expect(template).toContain('(focus)="showClearFinishHint()"');
    expect(template).toContain('(focus)="showOwnFinishHint()"');
    expect(template).toContain('aria-describedby="cgi-halo-hint"');
  });

  it('updates only the hint group whose preset was used', () => {
    const { component } = create(createDefaultCgiScene());

    expect(component.hintFor('stage', 'fallback')).toBe('fallback');
    component.showHint('stage', 'Neon Noir: dark plate.');
    expect(component.hintFor('stage', 'fallback')).toBe(
      'Neon Noir: dark plate.',
    );
    expect(component.hintFor('finish', 'finish fallback')).toBe(
      'finish fallback',
    );

    component.applyPreset('product-turntable');
    expect(component.hintFor('stage', '')).toContain('Product Turntable:');
    component.applyMaterialPreset('cgi-torus', 'neon');
    expect(component.hintFor('object', '')).toContain('Neon:');
    component.clearSceneMaterialPreset();
    expect(component.hintFor('finish', '')).toContain('Clear:');
  });

  it('clears stale help when the object or layer changes', () => {
    const { component, fixture } = create(createDefaultCgiScene(), 'clip-a');

    component.applyMaterialPreset('cgi-torus', 'neon');
    component.selectObject('cgi-other');
    expect(component.hintFor('object', 'fallback')).toBe('fallback');

    component.applyPreset('neon-noir');
    fixture.componentRef.setInput('clipId', 'clip-b');
    fixture.detectChanges();
    expect(component.hintFor('stage', 'fallback')).toBe('fallback');

    component.applyMaterialPreset('cgi-torus', 'neon');
    fixture.componentRef.setInput('scene', null);
    fixture.detectChanges();
    expect(component.hints()).toEqual({});
  });
});
