# Readable XR text in the headless harnesses (#671)

Headless Chromium renders WebGL through SwiftShader. Its `fwidth()` breaks
A-Frame 1.7.1's msdf text shader, whose edge is

```glsl
float alpha = clamp(sigDist / fwidth(sigDist) + 0.5, 0.0, 1.0);
```

so every `a-text` in a harness screenshot comes out as boxes, and small or far
text looks doubled (#660). A fixed edge,

```glsl
float alpha = smoothstep(-0.06, 0.06, sigDist);
```

reads the same on a real GPU and survives the software renderer.

## Where the fix lives

Once, in `apps/vscode-extension/test/helpers/harnessBrowser.cjs`.
`launchHarnessChromium()` adds `patchMsdfForSoftwareGl` as a Playwright init
script to every context it opens (and so to every `browser.newPage()`), when
the browser is headless (the default; `headless: false` leaves a real-GPU
browser untouched).

The init script runs before any page script. A-Frame registers its shaders
while its bundle evaluates and then publishes `globalThis.AFRAME`, so the
script turns `AFRAME` into an accessor and, the moment A-Frame assigns it:

- rewrites every registered shader whose fragment source carries the `fwidth`
  edge (`msdf` among them);
- wraps `AFRAME.registerShader`, so a shader registered later by a runtime or
  library gets the same rewrite.

It patches shader source, never a font: it holds for the default Roboto atlas
and for any other MSDF font a scene loads (e.g. the text-font runtime, #664).

Before #671 the patch was copied into `forecast-harness.html`,
`agent-flow-harness.html`, `project-evolution-playback-harness.html` and
`run-voice-harness.cjs`; the other harnesses (mode cycle, containment, chart
bounds, panel placement, immersive, the evolution anomaly showcase) had none
and their screenshots showed garbled text. Those copies are gone.

## Scope

- Harness-only. Shipped scenes and templates never load it; real browsers and
  headsets keep A-Frame's own shader.
- `--serve` modes that print a URL for a real browser do not get it (no
  Playwright page is involved), which is what you want on a GPU.
- `test/helpers/harnessBrowser.test.cjs` checks the rewrite against a fake
  A-Frame and that the vendored A-Frame still carries the exact `fwidth` line,
  so an A-Frame bump that changes it fails loudly instead of silently
  un-patching the screenshots.
