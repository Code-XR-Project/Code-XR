// == agentFlowRuntime.js | skyLayers (assembled per manifest.json; see COMPONENTS.md) ==
  // The air above the city, in table-local Y, split in bands so nothing that
  // floats covers the buildings or each other (docs/agent-flow/legends.md):
  //   skyline      the highest roof of the whole session
  //   UFO lane     skyline + SKY.ufoLift: where the worker cruises
  //   legends      skyline + SKY.legendLift: the bottom edge of every legend
  //                card and of the current-step label
  // The skyline counts every building at its tallest (final or current
  // height, or the height it is growing to), so the bands do not move while
  // the playhead does; `v.skyExtra` lets a layer that lifts geometry above
  // the roofs (the floor accordion) push them up.

  //   planets    skyline + SKY.planetLift: the MCP servers' planets (mcpSky.js),
  //              behind the city and above the legend cards

  //   clouds     skyline + SKY.cloudLift: Code Forecast's weather (forecastWeather.js),
  //              flat puffs between the UFO lane and the legends (#633)

  var SKY = { ufoLift: 0.12, cloudLift: 0.21, legendLift: 0.3, planetLift: 0.72 };

  function skylineY(v) {
    // The stars of the dependencies view are the highest thing on the table then (dependencyView.js).
    if (placesOf(v)) { return placesOf(v).top; }
    var top = 0;
    var files = v?.files || [];
    for (var i = 0; i < files.length; i += 1) {
      var height = Math.max(Number(files[i].h) || 0, v.heights?.[i] || 0, v.heightAnims?.[i]?.to || 0);
      if (height > 0.0005) { top = Math.max(top, (v.baseY?.[i] || 0) + height); }
    }
    return top + Math.max(0, Number(v?.skyExtra) || 0);
  }

  function ufoAltitude(v) { return skylineY(v) + SKY.ufoLift; }

  function cloudAltitude(v) { return skylineY(v) + SKY.cloudLift; }

  function legendAltitude(v) { return skylineY(v) + SKY.legendLift; }

  function planetAltitude(v) { return skylineY(v) + SKY.planetLift; }
