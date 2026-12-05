import { qrDrawing } from '@codexr/core/xr/headsetQr';

// #518: on its own, so qrcode-generator loads with the first QR code drawn (sceneXrControls.ts, codexr/sceneSection.ts).

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The QR code of `text`, black on white whatever the theme (a camera reads it). #399: the Scene section draws one too. */
export function qrSvg(text: string, testId = 'scene-headset-qr'): SVGSVGElement {
    const drawing = qrDrawing(text);
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${drawing.size} ${drawing.size}`);
    svg.setAttribute('class', 'scene-qr');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `QR code of ${text}`);
    svg.setAttribute('data-testid', testId);
    svg.setAttribute('shape-rendering', 'crispEdges');
    const background = document.createElementNS(SVG_NS, 'rect');
    background.setAttribute('width', String(drawing.size));
    background.setAttribute('height', String(drawing.size));
    background.setAttribute('fill', '#fff');
    const modules = document.createElementNS(SVG_NS, 'path');
    modules.setAttribute('d', drawing.path);
    modules.setAttribute('fill', '#000');
    svg.append(background, modules);
    return svg;
}
