(function (factory) {
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  const runtime = factory(root);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = runtime;
  }
  root.CodeXRAvatarRuntime = runtime;
  runtime.registerAFrameComponent();
})(function (global) {
  'use strict';

  const ASSET_MANIFEST = {
    id: 'robot-expressive',
    label: 'Robot Expressive',
    sourcePage: 'https://github.com/mrdoob/three.js/tree/dev/examples/models/gltf/RobotExpressive',
    modelUrl: '/api/collaboration/avatar-model',
    license: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    bytes: 463988,
    triangles: 3237,
  };
  // Eye height the presence data is expressed in: the model root hangs this far
  // below the tracked head so the feet land on the floor.
  const EYE_HEIGHT = 1.62;
  // Downloaded models arrive in wildly different units (this one is authored in
  // centimetres, ~4.6 units tall), so the runtime fits whatever it loads to a
  // human height instead of hardcoding a per-model scale.
  const DEFAULT_AVATAR_HEIGHT = 1.55;
  // How far the player colour overrides the model's own materials. Low values
  // leave the robot looking identical for everyone.
  const DEFAULT_TINT_STRENGTH = 0.55;
  // Name tags hang this far above the model's own crown, so they stay clear of
  // tall heads and antennae whatever model is loaded. The default covers the
  // procedural avatar, which is measured differently.
  const LABEL_MARGIN = 0.62;
  const LABEL_HEIGHT = 0.55;
  const LABEL_WIDTH = 0.9;
  const LABEL_COLOR = '#e2e8f0';
  const LABEL_LOOKS = {
    quiet: 'color: #0b1220; opacity: 0.55; transparent: true; shader: flat',
    speaking: 'color: #0369a1; opacity: 0.92; transparent: true; shader: flat',
    prompting: 'color: #15803d; opacity: 0.92; transparent: true; shader: flat',
  };
  const VOICE_CHECK_MS = 120;
  // The goodbye (#1563) is the model's own Wave with the hand going from side to
  // side for longer: this stretch of it, two swings that end as they begin
  // (seconds), is played twice more before the arm comes down.
  const SWINGS = { from: 2 / 3, to: 17 / 12, more: 2 };
  // Less than the clip takes, so the change back to idle starts before it repeats.
  const WAVE_MS = 3200;
  const SKINS = [
    { id: 'avatar-1', label: 'Azure', color: '#38bdf8' },
    { id: 'avatar-2', label: 'Amber', color: '#f59e0b' },
    { id: 'avatar-3', label: 'Emerald', color: '#22c55e' },
    { id: 'avatar-4', label: 'Violet', color: '#a78bfa' },
    { id: 'avatar-5', label: 'Rose', color: '#fb7185' },
    { id: 'avatar-6', label: 'Slate', color: '#94a3b8' },
  ];

  function formatBytes(bytes) {
    return `${(Number(bytes || 0) / (1024 * 1024)).toFixed(2)} MiB`;
  }

  function getSkin(avatarId) {
    return SKINS.find(function (skin) { return skin.id === avatarId; }) || SKINS[0];
  }

  /** `name` with the fonts of the device, on a plane of the size of the tag. */
  function drawName(document, name) {
    const T = global.THREE;
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.font = '600 76px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = LABEL_COLOR;
    ctx.fillText(name, canvas.width / 2, canvas.height / 2, canvas.width - 40);
    const texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.SRGBColorSpace;
    return new T.Mesh(
      new T.PlaneGeometry(LABEL_WIDTH, LABEL_WIDTH * canvas.height / canvas.width),
      new T.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }),
    );
  }

  function createAssetManager(win) {
    let available = false;
    let modelUrl = ASSET_MANIFEST.modelUrl;
    let objectUrl = '';
    let loadingPromise = null;
    const listeners = new Set();

    function notify() {
      const state = getState();
      listeners.forEach(function (listener) { listener(state); });
      win.document?.dispatchEvent(new win.CustomEvent('codexr-avatar-assets-changed', {
        detail: state,
      }));
    }

    async function readResponse() {
      const response = await win.fetch(modelUrl, { mode: 'cors' });
      if (!response.ok) {
        throw new Error(`Avatar model request failed with ${response.status}`);
      }
      return response;
    }

    async function load() {
      if (objectUrl) {
        return objectUrl;
      }
      if (!available) {
        return null;
      }
      if (loadingPromise) {
        return loadingPromise;
      }
      loadingPromise = readResponse()
        .then(function (response) { return response.blob(); })
        .then(function (blob) {
          objectUrl = win.URL.createObjectURL(blob);
          notify();
          return objectUrl;
        })
        .catch(function (error) {
          loadingPromise = null;
          notify();
          throw error;
        });
      return loadingPromise;
    }

    function configure(configuration) {
      available = configuration?.available === true;
      modelUrl = configuration?.modelUrl || ASSET_MANIFEST.modelUrl;
      if (!available && objectUrl) {
        win.URL.revokeObjectURL?.(objectUrl);
        objectUrl = '';
      }
      notify();
      return available ? load() : Promise.resolve(null);
    }

    function getState() {
      return {
        available,
        ready: !!objectUrl,
        loading: !!loadingPromise && !objectUrl,
        manifest: ASSET_MANIFEST,
        sizeLabel: formatBytes(ASSET_MANIFEST.bytes),
      };
    }

    return {
      getState,
      load,
      configure,
      subscribe(listener) {
        listeners.add(listener);
        return function () { listeners.delete(listener); };
      },
    };
  }

  function getAssetManager(win) {
    if (!win.__CODEXR_AVATAR_ASSET_MANAGER__) {
      win.__CODEXR_AVATAR_ASSET_MANAGER__ = createAssetManager(win);
    }
    return win.__CODEXR_AVATAR_ASSET_MANAGER__;
  }

  function createPrimitive(document, primitive, color, dimensions) {
    const entity = document.createElement('a-entity');
    entity.setAttribute('geometry', `primitive: ${primitive}; ${dimensions}`);
    entity.setAttribute('material', `color: ${color}; roughness: 0.82; metalness: 0.04;`);
    return entity;
  }

  // Visibility is decided every frame for every remote avatar part; writing
  // it through setAttribute only when it actually changes keeps a crowded
  // session from flooding A-Frame's attribute machinery each frame (PRF-6).
  function setVisible(entity, visible) {
    if (!entity) {
      return;
    }
    const value = visible === true;
    if (entity.object3D && entity.object3D.visible === value) {
      return;
    }
    entity.setAttribute('visible', value);
  }

  // One scratch vector per role, per avatar: tick runs every frame for every
  // remote person, so it allocates nothing once warm (PRF-6).
  function scratchVector(component, key) {
    if (!component.scratch) {
      component.scratch = {};
    }
    if (!component.scratch[key]) {
      component.scratch[key] = new global.THREE.Vector3();
    }
    return component.scratch[key];
  }

  // A malformed coordinate from the wire reads as 0, never NaN.
  function finiteOr(value) {
    return Number.isFinite(value) ? value : 0;
  }

  function resolveAnimationClip(model, preferredNames, fallbackIndex) {
    const clips = model?.animations || [];
    const preferred = clips.find(function (clip) {
      const normalized = String(clip.name || '').toLocaleLowerCase();
      return preferredNames.some(function (name) { return normalized.includes(name); });
    });
    return preferred?.name || (Number.isInteger(fallbackIndex) ? clips[fallbackIndex]?.name : '') || '';
  }

  /** The clip of the goodbye, made from the model's Wave; null when the model has none. */
  function goodbyeClip(clips) {
    const wave = (clips || []).find(function (clip) { return clip.name === 'Wave'; });
    if (!wave || !(wave.duration >= SWINGS.to)) {
      return null;
    }
    const span = SWINGS.to - SWINGS.from;
    // Half a frame: the keys sit on the ends of the stretch, give or take a rounding.
    const slack = 1 / 48;
    const tracks = wave.tracks.map(function (track) {
      const size = track.values.length / track.times.length;
      const times = [];
      const values = [];
      const copy = function (after, until, shift) {
        track.times.forEach(function (time, index) {
          if (time > after + slack && time <= until + slack) {
            times.push(time + shift);
            values.push(...track.values.slice(index * size, (index + 1) * size));
          }
        });
      };
      copy(-1, SWINGS.to, 0);
      for (let turn = 1; turn <= SWINGS.more; turn += 1) {
        copy(SWINGS.from, SWINGS.to, span * turn);
      }
      copy(SWINGS.to, Infinity, span * SWINGS.more);
      return new track.constructor(track.name, times, values);
    });
    return new global.THREE.AnimationClip('Goodbye', wave.duration + (span * SWINGS.more), tracks);
  }

  function registerAFrameComponent() {
    const AFRAME = global.AFRAME;
    if (!AFRAME || AFRAME.components['codexr-avatar']) {
      return;
    }

    AFRAME.registerComponent('codexr-avatar', {
      schema: {
        peerId: { type: 'string', default: '' },
        displayName: { type: 'string', default: '' },
        avatarId: { type: 'string', default: 'avatar-1' },
        smoothing: { type: 'number', default: 12 },
        avatarHeight: { type: 'number', default: DEFAULT_AVATAR_HEIGHT },
        tintStrength: { type: 'number', default: DEFAULT_TINT_STRENGTH },
        lodDistance: { type: 'number', default: 12 },
        hideDistance: { type: 'number', default: 32 },
      },

      init: function () {
        this.assetManager = getAssetManager(global);
        this.target = null;
        this.lastBodyPosition = null;
        this.lastMovementAt = 0;
        this.voiceShownAt = 0;
        this.labelLook = LABEL_LOOKS.quiet;
        this.currentAnimation = '';
        this.modelActive = false;
        this.clips = { idle: '', walk: '', run: '', wave: '' };
        this.waveLeft = 0;
        this.buildAvatar();
        this.unsubscribeAssets = this.assetManager.subscribe(() => this.syncModel());
        this.syncModel();
      },

      update: function (oldData) {
        if (!oldData || oldData.avatarId !== this.data.avatarId) {
          this.applySkin();
        }
        if (!oldData || oldData.displayName !== this.data.displayName) {
          this.showName();
        }
      },

      remove: function () {
        this.unsubscribeAssets?.();
        this.removeDrawnName();
      },

      buildAvatar: function () {
        const document = this.el.ownerDocument;
        const skin = getSkin(this.data.avatarId);
        this.bodyRoot = document.createElement('a-entity');
        this.modelEl = document.createElement('a-entity');
        this.proceduralRoot = document.createElement('a-entity');
        this.leftHandEl = createPrimitive(document, 'sphere', skin.color, 'radius: 0.065');
        this.rightHandEl = createPrimitive(document, 'sphere', skin.color, 'radius: 0.065');
        this.labelEl = document.createElement('a-text');

        const torso = createPrimitive(document, 'cylinder', skin.color, 'radius: 0.22; height: 0.72');
        const head = createPrimitive(document, 'sphere', skin.color, 'radius: 0.145');
        const hips = createPrimitive(document, 'box', skin.color, 'width: 0.38; height: 0.18; depth: 0.2');
        const leftLeg = createPrimitive(document, 'cylinder', skin.color, 'radius: 0.075; height: 0.72');
        const rightLeg = createPrimitive(document, 'cylinder', skin.color, 'radius: 0.075; height: 0.72');

        torso.setAttribute('position', '0 -0.54 0');
        head.setAttribute('position', '0 0 0');
        hips.setAttribute('position', '0 -0.91 0');
        leftLeg.setAttribute('position', '-0.11 -1.35 0');
        rightLeg.setAttribute('position', '0.11 -1.35 0');
        this.proceduralParts = [torso, head, hips, leftLeg, rightLeg];
        this.proceduralParts.forEach((part) => this.proceduralRoot.appendChild(part));

        // It has no arms; one shows while it waves, turning at the shoulder.
        const arm = createPrimitive(document, 'cylinder', skin.color, 'radius: 0.045; height: 0.5');
        const palm = createPrimitive(document, 'sphere', skin.color, 'radius: 0.075');
        arm.setAttribute('position', '0 0.25 0');
        palm.setAttribute('position', '0 0.54 0');
        this.waveArm = document.createElement('a-entity');
        this.waveArm.setAttribute('position', '0.24 -0.28 0');
        this.waveArm.setAttribute('visible', false);
        this.waveArm.appendChild(arm);
        this.waveArm.appendChild(palm);
        this.proceduralRoot.appendChild(this.waveArm);
        this.proceduralParts.push(arm, palm);

        this.modelEl.setAttribute('position', `0 ${-EYE_HEIGHT} 0`);
        this.modelEl.setAttribute('rotation', '0 180 0');
        this.modelEl.addEventListener('model-loaded', (event) => this.handleModelLoaded(event));
        this.modelEl.addEventListener('model-error', () => {
          this.modelActive = false;
          this.modelEl.setAttribute('visible', false);
          this.proceduralRoot.setAttribute('visible', true);
        });

        // The name tag rides above the head and is billboarded per viewer in
        // tick(), so every client reads every other player's name head-on.
        this.labelRoot = document.createElement('a-entity');
        this.labelRoot.setAttribute('position', `0 ${LABEL_HEIGHT} 0`);

        this.labelBackingEl = document.createElement('a-plane');
        this.labelBackingEl.setAttribute('width', String(LABEL_WIDTH));
        this.labelBackingEl.setAttribute('height', '0.18');
        this.labelBackingEl.setAttribute('material', LABEL_LOOKS.quiet);
        this.labelBackingEl.setAttribute('position', '0 0 -0.005');

        this.labelEl.setAttribute('align', 'center');
        this.labelEl.setAttribute('color', LABEL_COLOR);
        this.labelEl.setAttribute('width', '2.5');
        this.labelEl.setAttribute('position', '0 0 0');
        this.labelRoot.appendChild(this.labelBackingEl);
        this.labelRoot.appendChild(this.labelEl);
        this.showName();

        this.bodyRoot.appendChild(this.proceduralRoot);
        this.bodyRoot.appendChild(this.modelEl);
        this.bodyRoot.appendChild(this.labelRoot);
        this.el.appendChild(this.bodyRoot);
        this.el.appendChild(this.leftHandEl);
        this.el.appendChild(this.rightHandEl);
      },

      /** The name, in the scene font, or drawn when that font lacks a letter of it: it has the Latin ones only (#1386). */
      showName: function () {
        const name = this.data.displayName || this.data.peerId.slice(0, 6);
        const supports = global.CodeXRTextFont?.supports;
        const drawn = !!supports && !Array.from(name).every((character) => supports(character));
        this.removeDrawnName();
        this.labelEl.setAttribute('value', drawn ? '' : name);
        if (drawn) {
          this.drawnName = drawName(this.el.ownerDocument, name);
          this.labelRoot.object3D.add(this.drawnName);
        }
      },

      removeDrawnName: function () {
        if (this.drawnName) {
          this.drawnName.parent?.remove(this.drawnName);
          this.drawnName.geometry.dispose();
          this.drawnName.material.map.dispose();
          this.drawnName.material.dispose();
          this.drawnName = null;
        }
      },

      syncModel: function () {
        const state = this.assetManager.getState();
        if (!state.available) {
          this.modelActive = false;
          this.modelEl.setAttribute('visible', false);
          this.proceduralRoot.setAttribute('visible', true);
          return;
        }
        this.assetManager.load().then((url) => {
          if (url && this.modelEl.getAttribute('gltf-model') !== url) {
            this.modelEl.setAttribute('gltf-model', url);
          }
        }).catch(() => {
          this.modelActive = false;
          this.modelEl.setAttribute('visible', false);
          this.proceduralRoot.setAttribute('visible', true);
        });
      },

      handleModelLoaded: function (event) {
        const model = event.detail?.model;
        const goodbye = goodbyeClip(model?.animations);
        if (goodbye) {
          model.animations.push(goodbye);
        }
        this.clips = {
          idle: resolveAnimationClip(model, ['idle', 'stand', 'breath'], null),
          walk: resolveAnimationClip(model, ['walk'], 1),
          run: resolveAnimationClip(model, ['run', 'jog'], 2),
          wave: goodbye?.name || '',
        };
        this.modelActive = true;
        this.fitModelToAvatarHeight(model);
        this.applySkinToModel(model);
        this.modelEl.setAttribute('visible', true);
        this.proceduralRoot.setAttribute('visible', false);
        this.leftHandEl.setAttribute('visible', false);
        this.rightHandEl.setAttribute('visible', false);
        this.playAnimation('idle');
      },

      /**
       * Scale whatever model was downloaded to a human height and drop its feet
       * on the floor. Keeps the runtime independent of the asset's authoring
       * units, so swapping the model never needs a new magic number here.
       */
      fitModelToAvatarHeight: function (model) {
        const THREE = global.THREE;
        if (!model || !THREE?.Box3 || !this.modelEl?.object3D) {
          return;
        }
        const targetHeight = Number(this.data.avatarHeight) || DEFAULT_AVATAR_HEIGHT;

        // Measure unscaled: a re-load would otherwise compound the previous fit.
        this.modelEl.setAttribute('scale', '1 1 1');
        this.modelEl.object3D.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const height = box.max.y - box.min.y;
        if (!Number.isFinite(height) || height <= 0.001) {
          return;
        }

        const scale = targetHeight / height;
        this.modelEl.setAttribute('scale', `${scale} ${scale} ${scale}`);
        // Models whose origin is not exactly at the feet get the remainder back.
        const feetOffset = box.min.y * scale;
        this.modelEl.setAttribute('position', `0 ${-EYE_HEIGHT - feetOffset} 0`);

        // Park the name tag above this model's crown rather than at a fixed
        // height, so a taller model can never grow into it.
        const modelTop = -EYE_HEIGHT + targetHeight;
        this.labelRoot?.setAttribute(
          'position',
          `0 ${Math.max(LABEL_HEIGHT, modelTop + LABEL_MARGIN)} 0`,
        );
      },

      applySkin: function () {
        const skin = getSkin(this.data.avatarId);
        this.proceduralParts.concat([this.leftHandEl, this.rightHandEl]).forEach(function (entity) {
          entity?.setAttribute('material', 'color', skin.color);
        });
        this.applySkinToModel(this.modelEl.getObject3D('mesh'));
      },

      applySkinToModel: function (model) {
        const skin = getSkin(this.data.avatarId);
        const strength = Number.isFinite(this.data.tintStrength)
          ? Math.min(1, Math.max(0, this.data.tintStrength))
          : DEFAULT_TINT_STRENGTH;
        model?.traverse?.(function (node) {
          if (!node.isMesh || !node.material) {
            return;
          }
          const materials = Array.isArray(node.material) ? node.material : [node.material];
          const tintedMaterials = materials.map(function (material) {
            if (!material?.color) {
              return material;
            }
            const tinted = material.clone();
            tinted.color.lerp(new global.THREE.Color(skin.color), strength);
            return tinted;
          });
          node.material = Array.isArray(node.material) ? tintedMaterials : tintedMaterials[0];
        });
      },

      setPresenceState: function (presenceState) {
        this.target = {
          head: presenceState?.head || null,
          body: presenceState?.body || null,
          leftHand: presenceState?.leftHand || null,
          rightHand: presenceState?.rightHand || null,
        };
        if (presenceState?.displayName && presenceState.displayName !== this.data.displayName) {
          this.el.setAttribute('codexr-avatar', 'displayName', presenceState.displayName);
        }
        if (presenceState?.avatarId && presenceState.avatarId !== this.data.avatarId) {
          this.el.setAttribute('codexr-avatar', 'avatarId', presenceState.avatarId);
        }
      },

      tick: function (time, delta) {
        if (!this.target?.head?.position || !global.THREE) {
          setVisible(this.el, false);
          return;
        }
        setVisible(this.el, true);
        const factor = 1 - Math.exp(-Math.max(1, this.data.smoothing) * Math.max(0.001, delta / 1000));
        // The body root is the EYE point (the model hangs EYE_HEIGHT below
        // it). Peers publish it as `body`; without one, the head is that
        // point too — subtracting an eye height here sank the avatar twice.
        const eye = this.target.body?.position || this.target.head.position;
        const bodyPosition = this.bodyRoot.object3D.position;
        const previousPosition = scratchVector(this, 'previous').copy(bodyPosition);
        bodyPosition.lerp(
          scratchVector(this, 'target').set(finiteOr(eye.x), finiteOr(eye.y), finiteOr(eye.z)),
          factor,
        );

        // Shortest arc: a person turning from 179 to -179 degrees turns two
        // degrees, not a full circle the wrong way (COLLAB-ROOM-8).
        const yaw = global.THREE.MathUtils.degToRad(Number(this.target.head.rotation?.y || 0));
        const current = this.bodyRoot.object3D.rotation.y;
        const turn = Math.atan2(Math.sin(yaw - current), Math.cos(yaw - current));
        this.bodyRoot.object3D.rotation.y = current + (turn * factor);
        this.updateHand(this.leftHandEl, this.target.leftHand, factor);
        this.updateHand(this.rightHandEl, this.target.rightHand, factor);
        this.updateLod();
        this.showVoice(time);

        const horizontalDistance = Math.hypot(
          bodyPosition.x - previousPosition.x,
          bodyPosition.z - previousPosition.z,
        );
        const speed = horizontalDistance / Math.max(0.001, delta / 1000);
        this.waveLeft = speed > 0.08 ? 0 : Math.max(0, this.waveLeft - delta);
        this.moveWaveArm();
        if (speed > 1.4) {
          this.playAnimation('run');
          this.lastMovementAt = time;
        } else if (speed > 0.08) {
          this.playAnimation('walk');
          this.lastMovementAt = time;
        } else if (this.waveLeft > 0) {
          this.playAnimation('wave');
        } else if (time - this.lastMovementAt > 220) {
          this.playAnimation('idle');
        }
      },

      /** #1563: raises an arm and waves, until it is done or its person walks. */
      wave: function () {
        if (!(this.waveLeft > 0)) {
          this.waveLeft = WAVE_MS;
        }
      },

      moveWaveArm: function () {
        setVisible(this.waveArm, this.waveLeft > 0);
        if (this.waveLeft > 0 && this.waveArm.object3D) {
          this.waveArm.object3D.rotation.z = -0.35 + (Math.sin(this.waveLeft / 110) * 0.4);
        }
      },

      /** The name tag lights up while its person talks (#367), in the AI's green while it is to the AI (#1227). */
      showVoice: function (time) {
        if (time - this.voiceShownAt < VOICE_CHECK_MS || !global.CodeXRRoomVoice) {
          return;
        }
        this.voiceShownAt = time;
        const voice = global.CodeXRRoomVoice.person(this.data.peerId);
        const look = voice.prompting ? LABEL_LOOKS.prompting : voice.speaking ? LABEL_LOOKS.speaking : LABEL_LOOKS.quiet;
        if (look !== this.labelLook) {
          this.labelLook = look;
          this.labelBackingEl.setAttribute('material', look);
        }
      },

      // Pose only: whether a hand shows is decided once, in updateLod.
      updateHand: function (entity, pose, factor) {
        if (!pose?.position) {
          return;
        }
        const position = pose.position;
        entity.object3D.position.lerp(
          scratchVector(this, 'hand').set(finiteOr(position.x), finiteOr(position.y), finiteOr(position.z)),
          factor,
        );
        if (pose.rotation) {
          entity.object3D.rotation.set(
            global.THREE.MathUtils.degToRad(pose.rotation.x || 0),
            global.THREE.MathUtils.degToRad(pose.rotation.y || 0),
            global.THREE.MathUtils.degToRad(pose.rotation.z || 0),
          );
        }
      },

      /**
       * Turn the name tag toward this client's camera. Yaw only: a full look-at
       * tilts the text when the viewer crouches or flies above the scene. Each
       * client runs its own scene, so every viewer reads every name head-on.
       */
      faceLabelToCamera: function (camera) {
        if (!camera || !this.labelRoot?.object3D) {
          return;
        }
        const labelPosition = this.labelRoot.object3D.getWorldPosition(scratchVector(this, 'label'));
        const cameraPosition = camera.getWorldPosition(scratchVector(this, 'camera'));
        const yaw = Math.atan2(
          cameraPosition.x - labelPosition.x,
          cameraPosition.z - labelPosition.z,
        );
        // Undo the parent's yaw so the tag ignores which way the avatar turns.
        this.labelRoot.object3D.rotation.set(0, yaw - this.bodyRoot.object3D.rotation.y, 0);
      },

      // Owns every visibility decision of the avatar's parts, each written
      // once per frame and only when it changes (PRF-6).
      updateLod: function () {
        const hasLeft = !!this.target?.leftHand?.position;
        const hasRight = !!this.target?.rightHand?.position;
        const camera = this.el.sceneEl?.camera;
        if (!camera) {
          setVisible(this.leftHandEl, !this.modelActive && hasLeft);
          setVisible(this.rightHandEl, !this.modelActive && hasRight);
          return;
        }
        const distance = camera.getWorldPosition(scratchVector(this, 'lodCamera'))
          .distanceTo(this.bodyRoot.object3D.position);
        this.faceLabelToCamera(camera);
        const hidden = distance > this.data.hideDistance;
        setVisible(this.bodyRoot, !hidden);
        if (hidden) {
          setVisible(this.leftHandEl, false);
          setVisible(this.rightHandEl, false);
          return;
        }
        const modelReady = !!this.modelEl.getObject3D('mesh');
        const useModel = modelReady && distance <= this.data.lodDistance;
        this.modelActive = useModel;
        setVisible(this.modelEl, useModel);
        setVisible(this.proceduralRoot, !useModel);
        setVisible(this.leftHandEl, !useModel && hasLeft);
        setVisible(this.rightHandEl, !useModel && hasRight);
        setVisible(this.labelRoot, distance <= this.data.lodDistance * 1.5);
      },

      playAnimation: function (state) {
        const clip = this.clips[state] || (state === 'run' ? this.clips.walk : '');
        if (!clip) {
          if (state === 'idle' && this.currentAnimation) {
            this.currentAnimation = '';
            this.modelEl.removeAttribute('animation-mixer');
          }
          return;
        }
        if (clip === this.currentAnimation) {
          return;
        }
        this.currentAnimation = clip;
        this.modelEl.setAttribute('animation-mixer', {
          clip,
          loop: 'repeat',
          crossFadeDuration: 0.2,
        });
      },
    });
  }

  return {
    ASSET_MANIFEST,
    SKINS,
    formatBytes,
    getSkin,
    createAssetManager,
    goodbyeClip,
    getAssetManager: function (win) { return getAssetManager(win || global); },
    configureAsset: function (configuration) {
      return getAssetManager(global).configure(configuration || {});
    },
    registerAFrameComponent,
  };
});
