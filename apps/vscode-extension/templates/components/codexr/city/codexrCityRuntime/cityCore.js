// == codexrCityRuntime.js | cityCore (assembled per manifest.json; see COMPONENTS.md) ==
// The Code-XR city: the one model of a city of files that every analysis draws.
// Agent Flow builds its live city from these parts (agent-flow/, which adds the
// floors, the ghosts and the demolitions), and the `codexr-code-city` chart
// draws the metrics of the other analyses with the same ground, districts,
// facades and rooftops.
(function registerCodeXRCityRuntime(root) {
  'use strict';

  // What a city stands on when nobody says otherwise: Agent Flow's table
  // (AGENT_FLOW_TABLE in agentFlowModels.ts), in metres.
  var CITY_BOX = { width: 4.7, depth: 2.35 };

  function three() { return root.AFRAME?.THREE || root.THREE || null; }
  function common() { return root.CodeXRCommonRuntime; }
  function track(owner, resource) { return common().trackResource(owner, resource); }
