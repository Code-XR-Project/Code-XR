import type { experimentEn } from './experiment.en.ts';

/** #1027: las palabras del modo experimento en el IDE, en español (España). */
export const experimentEs: Readonly<Record<keyof typeof experimentEn, string>> = {
    'experiment.open': 'Abrir el modo experimento',
    'experiment.recording': 'REC {participant}',
    'experiment.recordingPaused': 'REC {participant} (en pausa)',
    'experiment.recordingTitle': 'El modo experimento está grabando la sesión de {participant}. Haz clic para ver el panel del estudio.',
    'experiment.sceneOff': 'Las vistas de Code-XR están desactivadas en esta parte del estudio.',
    'experiment.panel': 'Experimento',
    'experiment.collapse': 'Minimizar el panel del estudio',
    'experiment.expand': 'Mostrar el panel del estudio',
    'experiment.close': 'Cerrar el modo experimento',
};
