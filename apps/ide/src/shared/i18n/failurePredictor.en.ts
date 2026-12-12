/**
 * #1037: "Train failure predictor on this project" in English, in its own
 * module (as preview.en.ts). The consent text says what the VS Code dialog
 * says: what is installed and downloaded, how long it runs, and that nothing
 * leaves the machine.
 */
export const failurePredictorEn = {
    'command.codexr.trainFailurePredictor': 'Train Failure Predictor on This Project',
    'failurePredictor.consent.message': 'Train the Code-XR failure predictor on {project}?',
    'failurePredictor.consent.what': 'A small language model learns from this repository\'s own history (file paths, activity and commit subjects) which files are likely to need a bug fix next, and is checked on the project\'s last windows first.',
    'failurePredictor.consent.installEnv': 'install torch, transformers and peft into a separate Python environment (about 250 MB from PyPI)',
    'failurePredictor.consent.downloadModel': 'download the base model {model} ({licence}, about 270 MB, checked by SHA-256)',
    'failurePredictor.consent.first': 'First it will {steps}.',
    'failurePredictor.consent.and': ' and ',
    'failurePredictor.consent.ready': 'The environment and the base model are already installed.',
    'failurePredictor.consent.local': 'Training runs on your CPU (about 10 to 30 minutes). Nothing about your code or history is sent anywhere.',
    'failurePredictor.consent.full': 'Train and back-test',
    'failurePredictor.consent.fast': 'Train only (faster)',
    'failurePredictor.progressTitle': 'Code-XR failure predictor',
    'failurePredictor.phase.history': 'Reading the Git history…',
    'failurePredictor.phase.environment': 'Installing the training environment…',
    'failurePredictor.phase.model': 'Downloading the base model…',
    'failurePredictor.phase.backtest': 'Back-testing on the project\'s last windows…',
    'failurePredictor.phase.final': 'Training on the whole history…',
    'failurePredictor.phase.predict': 'Predicting the next bug fixes…',
    'failurePredictor.trained': 'The failure predictor is trained. Code Forecast now shows its predictions beside v2 (Bug fix tab, "Fine-tuned model").',
    'failurePredictor.noProject': 'Open a folder (or run an XR analysis of one) to train the failure predictor on it.',
    'failurePredictor.noPython': 'The failure predictor needs the Code-XR Python environment: set it up first (Code-XR: Set Up or Repair the Python Environment).',
    'failurePredictor.busy': 'The failure predictor is already being trained.',
    'failurePredictor.failed': 'The failure predictor could not be trained.',
} as const;
