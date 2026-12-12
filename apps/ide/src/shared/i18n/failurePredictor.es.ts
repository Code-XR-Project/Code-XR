import type { failurePredictorEn } from './failurePredictor.en.ts';

/** #1037: el entrenamiento del predictor de fallos en español (España). */
export const failurePredictorEs: Readonly<Record<keyof typeof failurePredictorEn, string>> = {
    'command.codexr.trainFailurePredictor': 'Entrenar el predictor de fallos con este proyecto',
    'failurePredictor.consent.message': '¿Entrenar el predictor de fallos de Code-XR con {project}?',
    'failurePredictor.consent.what': 'Un modelo de lenguaje pequeño aprende del propio historial de este repositorio (rutas de archivos, actividad y asuntos de los commits) qué archivos es probable que necesiten pronto una corrección de errores, y antes se comprueba con las últimas ventanas del proyecto.',
    'failurePredictor.consent.installEnv': 'instalará torch, transformers y peft en un entorno de Python aparte (unos 250 MB desde PyPI)',
    'failurePredictor.consent.downloadModel': 'descargará el modelo base {model} ({licence}, unos 270 MB, comprobado con SHA-256)',
    'failurePredictor.consent.first': 'Primero {steps}.',
    'failurePredictor.consent.and': ' y ',
    'failurePredictor.consent.ready': 'El entorno y el modelo base ya están instalados.',
    'failurePredictor.consent.local': 'El entrenamiento se ejecuta en tu CPU (entre 10 y 30 minutos). No se envía nada de tu código ni de tu historial a ningún sitio.',
    'failurePredictor.consent.full': 'Entrenar y validar con el historial',
    'failurePredictor.consent.fast': 'Solo entrenar (más rápido)',
    'failurePredictor.progressTitle': 'Predictor de fallos de Code-XR',
    'failurePredictor.phase.history': 'Leyendo el historial de Git...',
    'failurePredictor.phase.environment': 'Instalando el entorno de entrenamiento...',
    'failurePredictor.phase.model': 'Descargando el modelo base...',
    'failurePredictor.phase.backtest': 'Validando con las últimas ventanas del proyecto...',
    'failurePredictor.phase.final': 'Entrenando con todo el historial...',
    'failurePredictor.phase.predict': 'Prediciendo las próximas correcciones de errores...',
    'failurePredictor.trained': 'El predictor de fallos está entrenado. Code Forecast muestra ahora sus predicciones junto a v2 (pestaña Bug fix, «Fine-tuned model»).',
    'failurePredictor.noProject': 'Abre una carpeta (o ejecuta un análisis XR de una) para entrenar con ella el predictor de fallos.',
    'failurePredictor.noPython': 'El predictor de fallos necesita el entorno de Python de Code-XR: prepáralo primero (Code-XR: Preparar o reparar el entorno de Python).',
    'failurePredictor.busy': 'El predictor de fallos ya se está entrenando.',
    'failurePredictor.failed': 'No se pudo entrenar el predictor de fallos.',
};
