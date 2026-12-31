// == codexrImmersiveRigRuntime.js | headsetHeight (assembled per manifest.json; see COMPONENTS.md) ==
  // ---- Going up and down inside a headset ----------------------------------------
  //
  // What E and Q do on a desktop screen (job 5):
  //   - with two controllers, the right stick (or pad) up and down;
  //   - with one or none (bare hands, look and pinch), two buttons at the
  //     person's side, a step each: a stick alone walks and turns. Pressing the
  //     floor comes down too, for who walks by it.
  const CLIMB_SPEED = 1.5;
  const CLIMB_DEADZONE = 0.3;
  const CLIMB_STEP = 0.5;
  /** The buttons stay put until the person has walked this far in their own room. */
  const CLIMB_REACH = 0.25;

  function heldControllers(sceneEl) {
    const sources = Array.prototype.slice.call(sceneEl.systems?.['tracked-controls']?.controllers || []);
    return sources.filter(function (one) { return !!one?.gamepad && !one.hand && (one.gamepad.axes || []).length >= 2; });
  }

  function climbTo(component, y) {
    const object3D = component.el.object3D;
    object3D.position.y = Math.max(component.stance.lift, Math.min(component.data.maxY, y));
  }

  /** The person goes up or down as they ask; before followStance, which keeps them over the floor. */
  function climb(component, delta) {
    const held = heldControllers(component.el.sceneEl);
    const right = held.length > 1 ? held.find(function (one) { return one.handedness === 'right'; }) : null;
    if (right && !root.CodeXRStickGateRuntime?.claimed('right')) {
      const stick = stickOf(right.gamepad);
      if (Math.abs(stick.y) > CLIMB_DEADZONE && Math.abs(stick.y) > Math.abs(stick.x)) {
        const seconds = Math.min(100, Math.max(0, Number(delta) || 0)) / 1000;
        climbTo(component, component.el.object3D.position.y - stick.y * CLIMB_SPEED * seconds);
      }
    }
    showClimbButtons(component, held.length < 2 && !component.stance.inAR);
  }

  function climbEntity(tag, attributes) {
    const el = root.document.createElement(tag);
    Object.keys(attributes).forEach(function (name) { el.setAttribute(name, attributes[name]); });
    return el;
  }

  /** Made here: the DOM scene has this runtime and not the common one. */
  function climbButton(component, label, y, step) {
    const plate = climbEntity('a-plane', {
      class: 'babiaxraycasterclass', 'data-codexr-interactive': 'true', 'data-codexr-climb': label.toLowerCase(),
      width: 0.26, height: 0.13, position: '0 ' + y + ' 0', material: 'shader: flat; color: #1e3a5f; side: double',
    });
    plate.appendChild(climbEntity('a-text', { value: label, align: 'center', baseline: 'center', width: 1.1, color: '#e2e8f0', position: '0 0 0.004' }));
    plate.addEventListener('click', function (event) {
      event?.stopPropagation?.();
      if (component.stance) { climbTo(component, component.el.object3D.position.y + step); }
    });
    return plate;
  }

  function showClimbButtons(component, wanted) {
    const stance = component.stance;
    if (!stance.climb) {
      if (!wanted || !stance.head) { return; }
      const panel = climbEntity('a-entity', {});
      panel.appendChild(climbButton(component, 'Up', 0.08, CLIMB_STEP));
      panel.appendChild(climbButton(component, 'Down', -0.08, -CLIMB_STEP));
      component.el.appendChild(panel);
      stance.climb = { panel: panel, at: null, yaw: 0 };
    }
    const { panel } = stance.climb;
    if (!panel.object3D) { return; }
    panel.object3D.visible = wanted;
    const head = stance.head;
    const yaw = stance.heading - component.el.object3D.rotation.y;
    const at = stance.climb.at;
    if (!wanted || (at && stance.climb.yaw === yaw && Math.hypot(at.x - head.x, at.z - head.z) < CLIMB_REACH && Math.abs(at.y - head.y) < CLIMB_REACH)) {
      return;
    }
    stance.climb.at = { x: head.x, y: head.y, z: head.z };
    stance.climb.yaw = yaw;
    // To the right of what is in front and lower than a hand held out, so that no pointer to the table or the panels meets them.
    const side = yaw - 0.75;
    panel.object3D.position.set(head.x - Math.sin(side) * 1.1, head.y - 0.85, head.z - Math.cos(side) * 1.1);
    panel.object3D.rotation.set(-0.7, side, 0, 'YXZ');
  }

