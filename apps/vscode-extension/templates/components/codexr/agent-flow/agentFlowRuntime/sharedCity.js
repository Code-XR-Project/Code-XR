// == agentFlowRuntime.js | sharedCity (assembled per manifest.json; see COMPONENTS.md) ==
  // The city every analysis draws lives in codexrCityRuntime.js, loaded before
  // this runtime (COMPONENTS.md, load order). These are the parts of it that a
  // replayed session builds on.

  var cityKit = root.CodeXRCityRuntime;
  var CITY_DISTRICT = cityKit.DISTRICT;
  var mixHex = cityKit.mixHex;
  var rampColor = cityKit.rampColor;
  var FACADE_STRIPS = cityKit.FACADE_STRIPS;
  var FACADE_LIGHT = cityKit.FACADE_LIGHT;
  var buildingLook = cityKit.buildingLook;
  var floorPlanScale = cityKit.floorPlanScale;
  var floorEdges = cityKit.floorEdges;
  var facadeLight = cityKit.facadeLight;
  var floorLight = cityKit.floorLight;
  var facadeGeometry = cityKit.facadeGeometry;
  var facadeAttribute = cityKit.facadeAttribute;
  var writeFacade = cityKit.writeFacade;
  var setFacadeLight = cityKit.setFacadeLight;
  var patchFacadeMaterial = cityKit.patchFacadeMaterial;
  var rooftopPlan = cityKit.rooftopPlan;
  var buildRooftops = cityKit.buildRooftops;
  var flushRooftops = cityKit.flushRooftops;
  var setRooftopsVisible = cityKit.setRooftopsVisible;
  var PLATE_STEP = cityKit.PLATE_STEP;
  var FOOTPRINT_FILL = cityKit.FOOTPRINT_FILL;
  var containingDepth = cityKit.containingDepth;
  var plateHeightOf = cityKit.plateHeightOf;
  var buildCityBuildings = cityKit.buildCityBuildings;
  var topScaleOf = cityKit.topScaleOf;
  var writeCityRoof = cityKit.writeCityRoof;
  var inFolder = cityKit.inFolder;
  var districtPalette = cityKit.districtPalette;
  var districtTree = cityKit.districtTree;
  var groundPlates = cityKit.groundPlates;
  var buildPlates = cityKit.buildPlates;
  var writePlate = cityKit.writePlate;
  var streetNames = cityKit.streetNames;
  var createStreetNames = cityKit.createStreetNames;
  var registerTextBatchComponent = cityKit.registerTextBatchComponent;
  function track(owner, resource) { return common().trackResource(owner, resource); }
